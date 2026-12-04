// Unit tests for fleet-status.mjs, and its CLI against a stubbed GitHub.
// Run: node scripts/fleet-status/fleet-status.test.mjs
// The checks on a caller's workflows are check.mjs, tested by check.test.mjs.

import {
  laneStatuses,
  isCodePath,
  isBotPr,
  latestByContext,
  statusesToPost,
  verifiedAtHead,
  CONTEXTS,
  requiredCiState,
  actionsRunHeld,
  keepHeldNote,
  REDLINE_LOGIN,
  VERIFIER_LOGIN,
  collectPages,
  prsFromHead,
  forkPrs,
  main,
  rotated,
  QUOTA_RESERVE,
  BudgetStop,
  batch,
  sharedLanes,
} from './fleet-status.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { console.log(`  ok   ${name}`); pass++; }
  else { console.log(`  FAIL ${name}`); fail++; }
}

const HEAD = '47536435fb5c9540d8cb36fd26d81e101955b364';
const OLD = '34b7875f46525f7899a4e6601fbca4be75443903';
const base = (over = {}) => ({
  head: HEAD, headRef: 'feat/opus-alias-5-5', author: 'askalf',
  files: ['src/proxy.ts', 'test/opus-alias-fallback.mjs', 'CHANGELOG.md'],
  labels: [], reviews: [], comments: [], ...over,
});
const verification = (sha, login = VERIFIER_LOGIN) => ({ login, body: `## Verification at ${sha}\n\nbody` });
const review = (login, state, commitId, body = '') => ({ login, state, commitId, body });
const by = (rows) => Object.fromEntries(rows.map((s) => [s.context, s]));

console.log('\n  isCodePath / isBotPr');
check('src is code', isCodePath('src/proxy.ts'));
check('markdown and images are not', !isCodePath('README.md') && !isCodePath('docs/art/x.PNG') && !isCodePath('docs/notes.txt'));
check('.github config is not', !isCodePath('.github/workflows/ci.yml') && !isCodePath('.github/labeler.yml'));
check('.github scripts are', isCodePath('.github/scripts/a.sh') && isCodePath('.github/workflows/helper.mjs'));
check('.gitattributes is not', !isCodePath('.gitattributes'));
check('askalf on bot/ is a bot PR', isBotPr('askalf', 'bot/cc-drift-v2.1.281'));
check('askalf on a feature branch is not', !isBotPr('askalf', 'feat/opus-alias-5-5'));
check('a person on bot/ is not', !isBotPr('someone', 'bot/cc-drift-v2.1.281'));
check('dependabot always is', isBotPr('dependabot[bot]', 'dependabot/npm/x'));

console.log('\n  verifiedAtHead');
check('label + comment at head', verifiedAtHead(base({ labels: ['verified'], comments: [verification(HEAD)] })));
check('a 7-char prefix counts', verifiedAtHead(base({ labels: ['verified'], comments: [verification(HEAD.slice(0, 7))] })));
check('the label alone does not', !verifiedAtHead(base({ labels: ['verified'] })));
check('a comment at an older head does not', !verifiedAtHead(base({ labels: ['verified'], comments: [verification(OLD)] })));
check('the latest comment wins', !verifiedAtHead(base({ labels: ['verified'], comments: [verification(HEAD), verification(OLD)] })));
check('another login does not count', !verifiedAtHead(base({ labels: ['verified'], comments: [verification(HEAD, 'someone')] })));
check('findings heading does not count', !verifiedAtHead(base({ labels: ['verified'], comments: [{ login: VERIFIER_LOGIN, body: `## Verification findings at ${HEAD}` }] })));

console.log('\n  code PR, not verified: everything waits on the Breaker');
{
  const s = by(laneStatuses(base({ reviews: [review(REDLINE_LOGIN, 'APPROVED', HEAD)] })));
  check('verify pending', s[CONTEXTS.verify].state === 'pending' && s[CONTEXTS.verify].description.includes('4753643'));
  check('review pending even with an approval at head', s[CONTEXTS.review].state === 'pending');
}

console.log('\n  verdicts on an older head');
{
  const s = by(laneStatuses(base({
    labels: ['verified'], comments: [verification(HEAD)],
    reviews: [
      review(REDLINE_LOGIN, 'CHANGES_REQUESTED', OLD),
    ],
  })));
  check('verify green', s[CONTEXTS.verify].state === 'success');
  check('an old CHANGES_REQUESTED is not a red at this head', s[CONTEXTS.review].state === 'pending' && s[CONTEXTS.review].description.includes('34b7875'));
}

console.log('\n  verdicts at the head');
{
  const s = by(laneStatuses(base({
    labels: ['verified'], comments: [verification(HEAD)],
    reviews: [
      review(REDLINE_LOGIN, 'CHANGES_REQUESTED', OLD),
      review(REDLINE_LOGIN, 'APPROVED', HEAD),
    ],
  })));
  check('Redline approved', s[CONTEXTS.review].state === 'success');
}
{
  const s = by(laneStatuses(base({
    labels: ['verified'], comments: [verification(HEAD)],
    reviews: [
      review(REDLINE_LOGIN, 'CHANGES_REQUESTED', HEAD),
    ],
  })));
  check('Redline changes requested is red', s[CONTEXTS.review].state === 'failure');
}

console.log('\n  deterministic approvals');
{
  const det = review(REDLINE_LOGIN, 'APPROVED', HEAD, '**Deterministic approval** low-risk');
  const code = by(laneStatuses(base({ labels: ['verified'], comments: [verification(HEAD)], reviews: [det] })));
  check('on code it is not Redline\'s verdict', code[CONTEXTS.review].state === 'pending');
  const docs = by(laneStatuses(base({ files: ['README.md'], reviews: [det] })));
  check('on docs it is', docs[CONTEXTS.review].state === 'success');
}

console.log('\n  exempt PRs');
{
  const docs = by(laneStatuses(base({ files: ['README.md', 'docs/routing.md'] })));
  check('docs: verify not required', docs[CONTEXTS.verify].state === 'success' && docs[CONTEXTS.verify].description.startsWith('Not required'));
  check('docs: review still waits on Redline', docs[CONTEXTS.review].state === 'pending');
  const bot = by(laneStatuses(base({ headRef: 'bot/cc-drift-v2.1.281', reviews: [review(REDLINE_LOGIN, 'APPROVED', HEAD)] })));
  check('bot branch: verify not required, approval counts', bot[CONTEXTS.verify].state === 'success' && bot[CONTEXTS.review].state === 'success');
  const many = Array.from({ length: 101 }, (_, i) => `docs/p${i}.md`);
  check('more than 100 files is code whatever they are', by(laneStatuses(base({ files: many })))[CONTEXTS.verify].state === 'pending');
  const hundred = Array.from({ length: 100 }, (_, i) => `docs/p${i}.md`);
  check('exactly 100 docs files is not code', by(laneStatuses(base({ files: hundred })))[CONTEXTS.verify].state === 'success');
  check('more than 100 docs files still verifies once required CI passes',
    by(laneStatuses(base({ files: many, requiredCi: 'passed' })))[CONTEXTS.verify].state === 'success');
}

console.log('\n  descriptions');
check('capped at 140 characters', laneStatuses(base()).every((r) => r.description.length <= 140));

console.log('\n  verifiedAtHead: the label and the comment are each required');
check('a comment at head without the label does not count', !verifiedAtHead(base({ comments: [verification(HEAD)] })));
check('an older comment followed by one at head counts', verifiedAtHead(base({ labels: ['verified'], comments: [verification(OLD), verification(HEAD)] })));
check('a blocked heading does not count', !verifiedAtHead(base({ labels: ['verified'], comments: [{ login: VERIFIER_LOGIN, body: `## Verification blocked at ${HEAD}` }] })));

console.log('\n  Redline reviews that are not verdicts, and verdicts in order');
{
  const s = by(laneStatuses(base({
    labels: ['verified'], comments: [verification(HEAD)],
    reviews: [review(REDLINE_LOGIN, 'APPROVED', OLD), review(REDLINE_LOGIN, 'DISMISSED', HEAD), review(REDLINE_LOGIN, 'COMMENTED', HEAD, 'notes')],
  })));
  check('a dismissal and a comment at head leave the older approval as the last verdict', s[CONTEXTS.review].state === 'pending' && s[CONTEXTS.review].description.includes('34b7875'));
}
{
  const s = by(laneStatuses(base({
    labels: ['verified'], comments: [verification(HEAD)],
    reviews: [review(REDLINE_LOGIN, 'APPROVED', HEAD), review(REDLINE_LOGIN, 'CHANGES_REQUESTED', HEAD)],
  })));
  check('changes requested after an approval at the same head is red', s[CONTEXTS.review].state === 'failure');
}
{
  const s = by(laneStatuses(base({ reviews: [review(REDLINE_LOGIN, 'CHANGES_REQUESTED', HEAD)] })));
  check('changes requested at an unverified head still waits on the Breaker', s[CONTEXTS.verify].state === 'pending' && s[CONTEXTS.review].state === 'pending');
}

console.log('\n  what counts as code');
check('.github actions are', isCodePath('.github/actions/retry/action.yml'));
check('a .txt outside docs is', isCodePath('notes.txt') && isCodePath('src/fixtures/a.txt'));
check('a .github script keeps its case', isCodePath('.github/workflows/helper.MJS'));

console.log('\n  bot PRs');
check('github-actions on bot/ is', isBotPr('github-actions[bot]', 'bot/x') && isBotPr('app/github-actions', 'bot/x'));
check('askalf on a release, receipts or dependabot branch is',
  isBotPr('askalf', 'release-v6.12.0') && isBotPr('askalf', 'release/6.12') && isBotPr('askalf', 'chore/release-v6.12.0') && isBotPr('askalf', 'receipts-2026-09-24') && isBotPr('askalf', 'dependabot/npm/x'));
{
  const docs = (n) => Array.from({ length: n }, (_, i) => `docs/p${i}.md`);
  // The bot rule is read before the file count: a bot PR over 100 files is still exempt, a person's is code.
  check('a bot PR with more than 100 files is still not code', by(laneStatuses(base({ headRef: 'bot/cc-drift-v2.1.281', files: docs(101) })))[CONTEXTS.verify].state === 'success');
  check('a person with more than 100 docs files is code', by(laneStatuses(base({ files: docs(101) })))[CONTEXTS.verify].state === 'pending');
  check('99 docs files are not code', by(laneStatuses(base({ files: docs(99) })))[CONTEXTS.verify].state === 'success');
}

console.log('\n  docs PRs still show Redline\'s verdict');
{
  const s = by(laneStatuses(base({ files: ['README.md'], reviews: [review(REDLINE_LOGIN, 'CHANGES_REQUESTED', HEAD)] })));
  check('changes requested on docs is red', s[CONTEXTS.review].state === 'failure');
  const old = by(laneStatuses(base({ files: ['README.md'], reviews: [review(REDLINE_LOGIN, 'CHANGES_REQUESTED', OLD)] })));
  check('changes requested on an older docs head is pending and says where', old[CONTEXTS.review].state === 'pending' && old[CONTEXTS.review].description.endsWith('(its last verdict was on 34b7875)'));
}

console.log('\n  required CI is the verification where the base branch requires checks');
{
  const REQ = ['test', 'build (22)', 'live-test'];
  const ok = (name) => ({ name, state: 'success' });
  check('no required checks -> none', requiredCiState([], [ok('test')]) === 'none');
  check('all required passed -> passed', requiredCiState(REQ, REQ.map(ok)) === 'passed');
  check('a required check not reported yet -> pending', requiredCiState(REQ, [ok('test'), ok('build (22)')]) === 'pending');
  check('a required check still running -> pending', requiredCiState(REQ, [ok('test'), ok('build (22)'), { name: 'live-test', state: 'in_progress' }]) === 'pending');
  check('a required check failed -> failed, even with another pending',
    requiredCiState(REQ, [{ name: 'test', state: 'failure' }, ok('build (22)')]) === 'failed');
  check('the last result per check counts (a rerun that passed)',
    requiredCiState(['test'], [{ name: 'test', state: 'failure' }, ok('test')]) === 'passed');
  check('a check run and a status of one name are both held to passing',
    requiredCiState(['test'], [ok('test')], [{ name: 'test', state: 'failure' }]) === 'failed'
    && requiredCiState(['test'], [{ name: 'test', state: 'failure' }], [ok('test')]) === 'failed'
    && requiredCiState(['test'], [ok('test')], [{ name: 'test', state: 'pending' }]) === 'pending'
    && requiredCiState(['test'], [ok('test')], [ok('test')]) === 'passed'
    && requiredCiState(['test'], [], [ok('test')]) === 'passed');
  check('a required check that names its app counts only that app\'s check runs',
    requiredCiState([{ name: 'test', app: 5 }], [{ ...ok('test'), app: 6 }]) === 'pending'
    && requiredCiState([{ name: 'test', app: 5 }], [{ ...ok('test'), app: 5 }]) === 'passed'
    && requiredCiState([{ name: 'test', app: 5 }], [{ name: 'test', state: 'failure', app: 5 }, { ...ok('test'), app: 6 }]) === 'failed'
    && requiredCiState([{ name: 'test', app: 5 }], [], [ok('test')]) === 'pending'
    && requiredCiState([{ name: 'test', app: null }], [{ ...ok('test'), app: 6 }]) === 'passed');
  check('skipped and neutral pass', requiredCiState(['a', 'b'], [{ name: 'a', state: 'skipped' }, { name: 'b', state: 'neutral' }]) === 'passed');
  check('checks nobody requires do not hold it', requiredCiState(['test'], [ok('test'), { name: 'fleet/verify', state: 'pending' }]) === 'passed');

  // GitHub's hold on an outside contributor's workflow runs: a github-actions suite completed as
  // action_required at the head.
  const heldSuite = { app: 'github-actions', status: 'completed', conclusion: 'action_required' };
  check('actionsRunHeld: a github-actions suite completed as action_required is a hold',
    actionsRunHeld([heldSuite]) === true && actionsRunHeld([{ app: 'github-actions', status: 'completed', conclusion: 'success' }, heldSuite]) === true);
  check('actionsRunHeld: no such suite is no hold',
    actionsRunHeld([]) === false
    && actionsRunHeld([{ app: 'github-actions', status: 'completed', conclusion: 'success' }]) === false
    && actionsRunHeld([{ app: 'github-actions', status: 'queued', conclusion: 'action_required' }]) === false
    && actionsRunHeld([{ ...heldSuite, app: 'another-app' }]) === false);
  {
    const h40 = 'a'.repeat(40);
    const plain = { context: CONTEXTS.verify, state: 'pending', description: 'Waiting on required CI at aaaaaaa' };
    const noted = 'Waiting on required CI at aaaaaaa; a workflow run there is held for a maintainer\'s approval';
    const review = { context: CONTEXTS.review, state: 'pending', description: 'Waiting on Redline at aaaaaaa' };
    const have = (description, state = 'pending') => new Map([[CONTEXTS.verify, { state, description }]]);
    check('keepHeldNote: a hold the head names beside the same wait is kept',
      keepHeldNote([plain, review], have(noted), h40)[0].description === noted && keepHeldNote([plain, review], have(noted), h40)[1] === review);
    check('keepHeldNote: nothing is added where the head names no hold, and a lane that moved on is as computed',
      keepHeldNote([plain], have(plain.description), h40)[0].description === plain.description
      && keepHeldNote([{ ...plain, state: 'success', description: 'Required CI passed at aaaaaaa' }], have(noted), h40)[0].state === 'success'
      && keepHeldNote([plain], have(noted, 'success'), h40)[0].description === plain.description
      && keepHeldNote([plain], new Map(), h40)[0].description === plain.description);
  }

  const lanes = (over) => by(laneStatuses(base(over)));
  const passed = lanes({ requiredCi: 'passed' });
  check('CI passed: fleet/verify green with no label or comment', passed[CONTEXTS.verify].state === 'success'
    && passed[CONTEXTS.verify].description === 'Required CI passed at 4753643');
  check('CI passed: Redline is waited on, not held for a Breaker',
    passed[CONTEXTS.review].description === 'Waiting on Redline at 4753643');
  check('CI pending: fleet/verify waits on CI, not the Breaker', lanes({ requiredCi: 'pending' })[CONTEXTS.verify].description === 'Waiting on required CI at 4753643');
  check('CI failed: fleet/verify red', lanes({ requiredCi: 'failed' })[CONTEXTS.verify].state === 'failure');
  check('CI pending: an old Breaker label and comment do not count',
    lanes({ requiredCi: 'pending', labels: ['verified'], comments: [verification(HEAD)] })[CONTEXTS.verify].state === 'pending');
  check('no required checks: the label and comment still verify',
    lanes({ requiredCi: 'none', labels: ['verified'], comments: [verification(HEAD)] })[CONTEXTS.verify].description === 'Verified at 4753643');
}

{
  // The dispatcher exempts a bot-shaped branch only when one of our identities opened it.
  check('a person on a bot-shaped branch is not a bot PR', !isBotPr('contributor', 'bot/maintenance'));
  check('a person on release/1.2 is not a bot PR', !isBotPr('someone', 'release/1.2'));
  check('askalf on bot/drift is a bot PR', isBotPr('askalf', 'bot/drift'));
  check('github-actions on receipts-2026 is a bot PR', isBotPr('github-actions[bot]', 'receipts-2026'));
  check('dependabot on any branch is a bot PR', isBotPr('dependabot[bot]', 'feature/x'));
}

{
  // With the fleet/* lanes listed as required checks, they must not wait on themselves.
  const ci = ['test', 'analyze'];
  const own = [CONTEXTS.verify, CONTEXTS.review];
  const green = ci.map((name) => ({ name, state: 'SUCCESS' }));
  check('own lanes required, CI green: passed', requiredCiState([...ci, ...own], green) === 'passed');
  check('own lanes required and pending, CI green: still passed',
    requiredCiState([...ci, ...own], [...green, ...own.map((name) => ({ name, state: 'PENDING' }))]) === 'passed');
  check('only own lanes required: none (the Breaker rule applies)', requiredCiState(own, []) === 'none');
  check('own lanes required, a real check running: pending',
    requiredCiState([...ci, ...own], [{ name: 'test', state: 'SUCCESS' }, { name: 'analyze', state: 'IN_PROGRESS' }]) === 'pending');
  let posted = [];
  let states = [];
  for (let round = 0; round < 3; round++) {
    const requiredCi = requiredCiState([...ci, ...own], [...green, ...posted]);
    const out = laneStatuses(base({ requiredCi, reviews: [
      review(REDLINE_LOGIN, 'APPROVED', HEAD),
    ] }));
    posted = out.map((x) => ({ name: x.context, state: x.state.toUpperCase() }));
    states = out.map((x) => x.state);
  }
  check('own lanes required, three rounds: both green', states.join() === 'success,success');
}

{
  // Post-then-verify ordering: what differs from the head's newest status per context is posted.
  const have = latestByContext([
    { context: 'fleet/review', state: 'success', description: 'Redline approved abc1234' },
    { context: 'fleet/review', state: 'pending', description: 'older' },
    { context: 'fleet/verify', state: 'success', description: 'Required CI passed at abc1234' },
  ]);
  check('latestByContext keeps the newest per context', have.get('fleet/review').state === 'success' && have.size === 2);
  const want = [
    { context: 'fleet/verify', state: 'success', description: 'Required CI passed at abc1234' },
    { context: 'fleet/review', state: 'pending', description: 'Waiting on Redline at abc1234' },
  ];
  const todo = statusesToPost(want, have).map((s) => s.context);
  check('an identical status is not posted again', !todo.includes('fleet/verify'));
  check('a differing state is posted', todo.includes('fleet/review'));
  check('a missing context is posted', statusesToPost([{ context: 'fleet/new', state: 'pending', description: 'x' }], have).length === 1);
  check('same state, new description is posted',
    statusesToPost([{ context: 'fleet/verify', state: 'success', description: 'Verified at abc1234' }], have).length === 1);
  // A stale run posted after a fresh one: the fresh run's verify pass sees the difference and corrects it.
  const stale = latestByContext([{ context: 'fleet/review', state: 'pending', description: 'Waiting on Redline at abc1234' }]);
  const fresh = [{ context: 'fleet/review', state: 'success', description: 'Redline approved abc1234' }];
  check('a stale overwrite is corrected on the next pass', statusesToPost(fresh, stale).length === 1);
  check('and then left alone', statusesToPost(fresh, latestByContext(fresh)).length === 0);
}

{
  // Paging reads to the first short page, so a required check on page 2 still counts.
  const pager = (sizes) => async (n) => Array.from({ length: sizes[n - 1] ?? 0 }, (_, i) => ({ name: `check-${n}-${i}`, state: 'SUCCESS' }));
  const two = await collectPages(pager([100, 1]));
  check('101 rows over two pages are all read', two.length === 101);
  check('a full last page reads one more, empty, page', (await collectPages(pager([100, 100]))).length === 200);
  check('a short first page is the only page', (await collectPages(pager([5]))).length === 5);
  check('a required check on page 2 counts', requiredCiState(['check-2-0'], two) === 'passed');
}

{
  // The CLI, end to end, against a stubbed GitHub: the rules read fails closed, check runs page,
  // and a run posts only what differs, then re-reads and corrects a stale overwrite.
  const script = fileURLToPath(new URL('./fleet-status.mjs', import.meta.url));
  const stub = `
    const fx = JSON.parse(process.env.FLEET_STATUS_FIXTURE);
    const posted = [];
    const pageOf = (u) => Number(new URL(u).searchParams.get('page') ?? 1);
    const slice = (rows, u) => rows.slice((pageOf(u) - 1) * 100, pageOf(u) * 100);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
    // Every request waits a moment, so requests made together overlap and the peak counts them.
    let inflight = 0, peak = 0, gets = 0, posting = 0, postPeak = 0;
    globalThis.fetch = async (url, init = {}) => {
      const post = init.method === 'POST';
      inflight++; peak = Math.max(peak, inflight);
      if (post) { posting++; postPeak = Math.max(postPeak, posting); } else gets++;
      await new Promise((r) => setTimeout(r, 5));
      try { return await answer(url, init); } finally { inflight--; if (post) posting--; }
    };
    const answer = async (url, init) => {
      const p = new URL(url).pathname;
      if (init.method === 'POST') { posted.push({ path: p, ...JSON.parse(init.body) }); return json({}, 201); }
      if (p.endsWith('/files')) return json(slice(fx.files, url));
      if (p.endsWith('/reviews')) return json(slice(fx.reviews, url));
      if (p.endsWith('/comments')) return json(slice(fx.comments, url));
      if (p.includes('/rules/branches/')) return fx.rules === null ? json({ message: 'no' }, 500) : json(fx.rules);
      if (/[/]branches[/][^/]+$/.test(p)) return json(fx.branch ?? { protected: false });
      if (p.endsWith('/statuses')) return json(slice(fx.statuses.length > 1 ? fx.statuses.shift() : fx.statuses[0], url));
      if (p.endsWith('/check-runs')) return fx.checkRuns === null ? json({ message: 'no' }, 502) : json({ check_runs: slice(fx.checkRuns, url) });
      if (p.endsWith('/check-suites')) return fx.checkSuites === null ? json({ message: 'no' }, 500) : json({ check_suites: slice(fx.checkSuites ?? [], url) });
      if (/[/]pulls[/][0-9]+$/.test(p)) return json(fx.pr);
      if (p.endsWith('/pulls')) return json(pageOf(url) > 1 || fx.pr.state !== 'open' ? [] : [fx.pr]);
      return json({ message: 'unexpected ' + p }, 404);
    };
    process.on('exit', () => process.stdout.write('POSTED ' + JSON.stringify(posted) + '\\nPEAK ' + peak + '\\nGETS ' + gets + '\\nPOSTPEAK ' + postPeak + '\\n'));
  `;
  const spawn = (file, env, args) => {
    const r = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(stub)}`, file, ...args], { env, encoding: 'utf8' });
    const posted = JSON.parse(/^POSTED (.*)$/m.exec(r.stdout)?.[1] ?? '[]');
    const count = (k) => Number(new RegExp(`^${k} (\\d+)$`, 'm').exec(r.stdout)?.[1] ?? -1);
    return {
      status: r.status, out: r.stdout + r.stderr, posted, peak: count('PEAK'), gets: count('GETS'), postPeak: count('POSTPEAK'),
      lane: (c) => new RegExp(`^${c}\\s+(\\S+)\\s+(.*)$`, 'm').exec(r.stdout)?.slice(1) ?? [],
    };
  };
  const run = (fixture, ...args) =>
    spawn(script, { ...process.env, GITHUB_TOKEN: 't', REPO: 'o/r', PR: '7', PER_COMMIT: 'true', FLEET_STATUS_FIXTURE: JSON.stringify(fixture) }, args);
  // The same run for a caller that has not moved: each PR on its own, and no list of the open PRs.
  const runAlone = (fixture, ...args) =>
    spawn(script, { ...process.env, GITHUB_TOKEN: 't', REPO: 'o/r', PR: '7', FLEET_STATUS_FIXTURE: JSON.stringify(fixture) }, args);
  const pr = (over = {}) => ({
    state: 'open', number: 7, html_url: 'https://x/pull/7',
    head: { sha: HEAD, ref: 'feat/x', repo: { full_name: 'o/r' } }, base: { ref: 'main' },
    user: { login: 'askalf' }, labels: [{ name: 'verified' }], ...over,
  });
  const fixture = (over = {}) => ({
    pr: pr(), files: [{ filename: 'src/a.ts' }], reviews: [], rules: [],
    comments: [{ user: { login: VERIFIER_LOGIN }, body: `## Verification at ${HEAD}` }],
    statuses: [[]], checkRuns: [], ...over,
  });
  const requireTest = [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test' }] } }];
  const filler = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, name: `lint-${i}`, status: 'completed', conclusion: 'success' }));

  const unreadable = run(fixture({ rules: null }), '--dry-run');
  check('rules that cannot be read leave verify pending, label and comment notwithstanding',
    unreadable.status === 0 && unreadable.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${HEAD.slice(0, 7)}`);
  const paged = run(fixture({ rules: requireTest, checkRuns: [...filler, { id: 101, name: 'test', status: 'completed', conclusion: 'success' }] }), '--dry-run');
  check('a required check run on the second page is read', paged.status === 0 && paged.lane(CONTEXTS.verify)[0] === 'success');
  const running = run(fixture({ rules: requireTest, checkRuns: [{ id: 1, name: 'test', status: 'in_progress', conclusion: null }] }), '--dry-run');
  check('a required check still running is pending, not failed', running.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${HEAD.slice(0, 7)}`);
  check('a dry run posts nothing', unreadable.posted.length === 0 && paged.posted.length === 0);
  {
    const forkPr = pr({ head: { sha: HEAD, ref: 'feat/x', repo: { full_name: 'else/r' } } });
    const actionsHeld = { id: 9, app: { slug: 'github-actions' }, status: 'completed', conclusion: 'action_required' };
    const h7 = HEAD.slice(0, 7);
    const held = run(fixture({ pr: forkPr, rules: requireTest, checkSuites: [actionsHeld] }), '--dry-run');
    check('a fork head where GitHub holds a workflow run for approval: verify names the hold beside the wait, review promises nothing',
      held.status === 0 && held.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${h7}; a workflow run there is held for a maintainer's approval`
      && held.lane(CONTEXTS.review).join(' ') === `pending Waiting on Redline at ${h7}`);
    const approved = run(fixture({ pr: forkPr, rules: requireTest, checkSuites: [actionsHeld],
      checkRuns: [{ id: 1, name: 'test', status: 'in_progress', conclusion: null }] }), '--dry-run');
    check('a held suite with the PR\'s required check running: the hold is still only named as seen, not as the cause',
      approved.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${h7}; a workflow run there is held for a maintainer's approval`
      && approved.lane(CONTEXTS.review).join(' ') === `pending Waiting on Redline at ${h7}`);
    const requireTwo = [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test' }, { context: 'ext' }] } }];
    const external = run(fixture({ pr: forkPr, rules: requireTwo, checkSuites: [actionsHeld], statuses: [[{ context: 'ext', state: 'success' }]] }), '--dry-run');
    check('a required check from outside Actions that already reported does not hide a hold on the Actions runs',
      external.status === 0 && external.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${h7}; a workflow run there is held for a maintainer's approval`);
    const runsUnread = run(fixture({ pr: forkPr, rules: requireTest, checkRuns: null, checkSuites: [actionsHeld] }), '--dry-run');
    check('check runs that could not be read leave CI pending without asking for the suites',
      runsUnread.status === 0 && runsUnread.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${h7}` && runsUnread.gets === held.gets - 1);
    const rulesUnread = run(fixture({ pr: forkPr, rules: null, checkSuites: [actionsHeld] }), '--dry-run');
    check('rules that could not be read leave CI pending without asking for the suites',
      rulesUnread.status === 0 && rulesUnread.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${h7}` && rulesUnread.gets === held.gets - 1);
    const docsOnly = run(fixture({ pr: forkPr, rules: requireTest, checkSuites: [actionsHeld], files: [{ filename: 'README.md' }] }), '--dry-run');
    check('a head whose verify lane does not wait on CI (no code) is not asked for its suites',
      docsOnly.status === 0 && docsOnly.lane(CONTEXTS.verify)[0] === 'success' && docsOnly.gets === held.gets - 1);
    const unread = run(fixture({ pr: forkPr, rules: requireTest, checkSuites: null }), '--dry-run');
    check('check suites that cannot be read leave the lanes as they were',
      unread.status === 0 && unread.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${h7}`);
    const passing = run(fixture({ pr: forkPr, rules: requireTest, checkSuites: [actionsHeld],
      checkRuns: [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }] }), '--dry-run');
    check('the suites are read only for a head whose required CI is pending, one request more',
      passing.lane(CONTEXTS.verify)[0] === 'success' && held.gets === passing.gets + 1);
  }
  const passingRun = [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }];
  const classic = (enforcement_level = 'non_admins') => ({ protected: true, protection: { enabled: true, required_status_checks: { enforcement_level, contexts: ['test'], checks: [{ context: 'test', app_id: null }] } } });
  const classicFailing = run(fixture({ branch: classic(), checkRuns: [{ ...passingRun[0], conclusion: 'failure' }] }), '--dry-run');
  check('a check classic branch protection requires, failing, fails verify though the label and comment are there',
    classicFailing.status === 0 && classicFailing.lane(CONTEXTS.verify).join(' ') === `failure A required check failed at ${HEAD.slice(0, 7)}`);
  const classicPassing = run(fixture({ branch: classic(), checkRuns: passingRun, pr: pr({ head: { sha: HEAD, ref: 'feat/x', repo: { full_name: 'else/r' } } }) }), '--dry-run');
  check('a fork PR whose classic required check passed is verified',
    classicPassing.status === 0 && classicPassing.lane(CONTEXTS.verify).join(' ') === `success Required CI passed at ${HEAD.slice(0, 7)}`);
  const classicOff = run(fixture({ branch: classic('off'), checkRuns: [{ ...passingRun[0], conclusion: 'failure' }] }), '--dry-run');
  check('classic protection that enforces nothing requires nothing',
    classicOff.status === 0 && classicOff.lane(CONTEXTS.verify)[0] === 'success');
  // A required check that names its app: only that app's check run counts.
  const APP = 15368;
  const byApp = (app, conclusion) => ({ id: app, name: 'test', status: 'completed', conclusion, app: { id: app } });
  const rulesFrom = (app) => [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test', integration_id: app }] } }];
  const classicFrom = (app) => ({ protected: true, protection: { enabled: true, required_status_checks: { enforcement_level: 'everyone', contexts: ['test'], checks: [{ context: 'test', app_id: app }] } } });
  const forkPr = pr({ head: { sha: HEAD, ref: 'feat/x', repo: { full_name: 'else/r' } } });
  for (const [how, req] of [['a ruleset', { rules: rulesFrom(APP) }], ['classic protection', { branch: classicFrom(APP) }]]) {
    const wrongApp = run(fixture({ ...req, pr: forkPr, checkRuns: [byApp(999, 'success')] }), '--dry-run');
    check(`${how}: a passing check of the required name from another app, the required app absent, is pending`,
      wrongApp.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${HEAD.slice(0, 7)}`);
    const appFailing = run(fixture({ ...req, pr: forkPr, checkRuns: [byApp(APP, 'failure'), byApp(999, 'success')] }), '--dry-run');
    check(`${how}: the required app failing fails verify, whatever another app reports`,
      appFailing.lane(CONTEXTS.verify).join(' ') === `failure A required check failed at ${HEAD.slice(0, 7)}`);
    const appPassing = run(fixture({ ...req, pr: forkPr, checkRuns: [byApp(APP, 'success')] }), '--dry-run');
    check(`${how}: the required app passing verifies a fork PR`,
      appPassing.lane(CONTEXTS.verify).join(' ') === `success Required CI passed at ${HEAD.slice(0, 7)}`);
    const statusOnly = run(fixture({ ...req, pr: forkPr, statuses: [[{ context: 'test', state: 'success' }]] }), '--dry-run');
    check(`${how}: a commit status cannot stand in for a check the required app must report`,
      statusOnly.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${HEAD.slice(0, 7)}`);
  }
  const anyApp = run(fixture({ branch: classicFrom(-1), pr: forkPr, checkRuns: [byApp(999, 'success')] }), '--dry-run');
  check('classic protection with app_id -1 takes any app', anyApp.lane(CONTEXTS.verify)[0] === 'success');
  const hidden = run(fixture({ branch: { protected: true } }), '--dry-run');
  check('a protected branch that shows no protection leaves verify pending',
    hidden.status === 0 && hidden.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${HEAD.slice(0, 7)}`);
  const failingStatus = run(fixture({ rules: requireTest, statuses: [[{ context: 'test', state: 'failure' }]], checkRuns: passingRun }), '--dry-run');
  check('a failing status beside a passing check run of the same required name fails verify',
    failingStatus.status === 0 && failingStatus.lane(CONTEXTS.verify).join(' ') === `failure A required check failed at ${HEAD.slice(0, 7)}`);
  const failingRun = run(fixture({ rules: requireTest, statuses: [[{ context: 'test', state: 'success' }]], checkRuns: [{ ...passingRun[0], conclusion: 'failure' }] }), '--dry-run');
  check('a failing check run beside a passing status of the same required name fails verify',
    failingRun.status === 0 && failingRun.lane(CONTEXTS.verify).join(' ') === `failure A required check failed at ${HEAD.slice(0, 7)}`);

  const want = (context, state, description) => ({ context, state, description });
  const settled = [
    want(CONTEXTS.verify, 'success', `Verified at ${HEAD.slice(0, 7)}`),
    want(CONTEXTS.review, 'pending', `Waiting on Redline at ${HEAD.slice(0, 7)}`),
  ];
  const stale = [want(CONTEXTS.review, 'pending', 'older'), ...settled];
  const posting = run(fixture({ statuses: [[], stale, settled] }));
  check('the first pass posts both lanes on the head',
    posting.status === 0 && posting.posted.slice(0, 2).every((s) => s.path === `/repos/o/r/statuses/${HEAD}` && s.target_url === 'https://x/pull/7'));
  check('the second pass re-posts only the lane a stale run overwrote',
    posting.posted.length === 3 && posting.posted[2].context === CONTEXTS.review && /^pass 2: correcting fleet\/review$/m.test(posting.out));
  const quiet = run(fixture({ statuses: [settled] }));
  check('a head already showing the right statuses gets no post', quiet.status === 0 && quiet.posted.length === 0);
  const closed = run(fixture({ pr: pr({ state: 'closed' }) }));
  check('a closed PR gets no post', closed.status === 0 && closed.posted.length === 0 && /nothing to report/.test(closed.out));
  const fork = run(fixture({ pr: pr({ head: { sha: HEAD, ref: 'feat/x', repo: { full_name: 'else/r' } } }) }));
  check('a fork PR is computed: with no required checks its label and comment do not verify it',
    fork.status === 0 && fork.lane(CONTEXTS.verify).join(' ') === "pending an outside contributor's PR: the operator verifies and merges");

  // A status job's time is its round trips: a pass lists the open PRs, to know which share the
  // head, reads in two rounds of four requests at once (what the PR number names, then what its
  // base branch and head name) and posts its lanes together.
  check('a pass lists the open PRs, then reads in two rounds of four requests at once', quiet.peak === 4 && quiet.gets === 9);
  const quietAlone = runAlone(fixture({ statuses: [settled] }));
  check('each PR on its own: a pass is the two rounds alone, and a posting run two passes', quietAlone.posted.length === 0 && quietAlone.gets === 8
    && runAlone(fixture({ statuses: [[], settled] })).gets === 16);
  const closedAlone = runAlone(fixture({ pr: pr({ state: 'closed' }) }));
  check('each PR on its own: a closed PR gets no post', closedAlone.status === 0 && closedAlone.posted.length === 0 && /#7 is closed; nothing to report/.test(closedAlone.out));
  const twoPasses = run(fixture({ statuses: [[], settled] }));
  check('a run that posts reads one pass, posts both lanes at once, and reads one pass again',
    twoPasses.status === 0 && twoPasses.posted.length === 2 && twoPasses.postPeak === 2 && twoPasses.gets === 18);
  const verifiedByCi = [
    want(CONTEXTS.verify, 'success', `Required CI passed at ${HEAD.slice(0, 7)}`),
    want(CONTEXTS.review, 'pending', `Waiting on Redline at ${HEAD.slice(0, 7)}`),
  ];
  const settledByCi = run(fixture({ rules: requireTest, checkRuns: passingRun, statuses: [verifiedByCi] }));
  check('required checks add no read: one statuses read serves the checks and the lanes',
    settledByCi.status === 0 && settledByCi.lane(CONTEXTS.verify)[0] === 'success' && settledByCi.posted.length === 0 && settledByCi.gets === 9);

  // The action's entry: the runner hands inputs over as INPUT_<NAME> with the hyphens kept, and an
  // empty target-url links the run.
  const entry = fileURLToPath(new URL('../../actions/fleet-status/main.mjs', import.meta.url));
  const action = (fx, inputs = {}) => spawn(entry, {
    ...process.env, GITHUB_REPOSITORY: 'o/r', GITHUB_SERVER_URL: 'https://github.example', GITHUB_RUN_ID: '42',
    INPUT_TOKEN: 't', INPUT_PR: '7', 'INPUT_HEAD-REPO': '', 'INPUT_HEAD-BRANCH': '', 'INPUT_ALL-OPEN': 'false',
    'INPUT_DRY-RUN': 'false', 'INPUT_TARGET-URL': '', 'INPUT_PER-COMMIT': 'true', FLEET_STATUS_FIXTURE: JSON.stringify(fx), ...inputs,
  }, []);
  const viaAction = action(fixture({ statuses: [[], settled] }));
  check('action: posts both lanes, each linking the run',
    viaAction.status === 0 && viaAction.posted.length === 2 && viaAction.posted.every((s) => s.target_url === 'https://github.example/o/r/actions/runs/42'));
  const linked = action(fixture({ statuses: [[], settled] }), { 'INPUT_TARGET-URL': ' https://t.example/x ' });
  check('action: a target-url input is where each status links', linked.posted.length === 2 && linked.posted.every((s) => s.target_url === 'https://t.example/x'));
  const dry = action(fixture(), { 'INPUT_DRY-RUN': 'true' });
  check('action: dry-run prints the lanes and posts nothing', dry.status === 0 && dry.posted.length === 0 && dry.lane(CONTEXTS.verify)[0] === 'success');
  check('action: no pr and no head is a usage error', action(fixture(), { INPUT_PR: '' }).status === 2);
  check('action: without per-commit a run for one PR reads no list of the open PRs, as before',
    action(fixture({ statuses: [settled] }), { 'INPUT_PER-COMMIT': 'false' }).gets === 8 && action(fixture({ statuses: [settled] }), { 'INPUT_PER-COMMIT': '' }).gets === 8
    && action(fixture({ statuses: [settled] })).gets === 9);
  check('action: a former head without per-commit is a usage error', action(fixture(), { 'INPUT_PER-COMMIT': 'false', 'INPUT_FORMER-HEAD': 'a'.repeat(40) }).status === 2);
  check('action: the former-head input reaches the script (one that is not a full sha is a usage error)',
    action(fixture(), { 'INPUT_FORMER-HEAD': 'abc1234' }).status === 2 && action(fixture({ statuses: [settled] }), { 'INPUT_FORMER-HEAD': 'a'.repeat(40) }).status === 0);
}

{
  // requiredCi drives the verify lane ahead of the label and comment.
  const at = (requiredCi) => by(laneStatuses(base({ requiredCi, labels: ['verified'], comments: [verification(HEAD)] })));
  check('a failed required check is red even at a verified head',
    at('failed')[CONTEXTS.verify].state === 'failure' && at('failed')[CONTEXTS.verify].description === 'A required check failed at 4753643');
  check('pending required CI holds every lane', Object.values(at('pending')).every((s) => s.state === 'pending'));
}

console.log('\n  fork PRs: an outside contributor\'s PR');
{
  const FORK = "an outside contributor's PR: the operator verifies and merges";
  const fork = (over = {}) => by(laneStatuses(base({ fork: true, author: 'contributor', headRef: 'fix/typo', ...over })));
  const green = fork({ requiredCi: 'passed', reviews: [review(REDLINE_LOGIN, 'APPROVED', HEAD)] });
  check('fork, Redline approved at head, required CI green: verify green',
    green[CONTEXTS.verify].state === 'success' && green[CONTEXTS.verify].description === 'Required CI passed at 4753643');
  check('fork, Redline approved at head, required CI green: review green',
    green[CONTEXTS.review].state === 'success' && green[CONTEXTS.review].description === 'Redline approved 4753643');
  const red = fork({ requiredCi: 'passed', reviews: [review(REDLINE_LOGIN, 'CHANGES_REQUESTED', HEAD)] });
  check('fork, Redline requested changes at head: review red', red[CONTEXTS.review].state === 'failure');
  check('fork, changes requested while required CI still runs: review red, not held',
    fork({ requiredCi: 'pending', reviews: [review(REDLINE_LOGIN, 'CHANGES_REQUESTED', HEAD)] })[CONTEXTS.review].state === 'failure');
  const none = fork({ requiredCi: 'none', reviews: [review(REDLINE_LOGIN, 'APPROVED', HEAD)] });
  check('fork, no required checks: verify pending for the operator',
    none[CONTEXTS.verify].state === 'pending' && none[CONTEXTS.verify].description === FORK);
  check('fork, no required checks: Redline\'s approval still shows', none[CONTEXTS.review].state === 'success');
  check('fork, no required checks: a label and verification comment do not verify it',
    fork({ requiredCi: 'none', labels: ['verified'], comments: [verification(HEAD)] })[CONTEXTS.verify].description === FORK);
  check('fork, no verdict: review waits on Redline at the head',
    fork({ requiredCi: 'passed' })[CONTEXTS.review].description === 'Waiting on Redline at 4753643');
  check('fork, approval on an older head: review pending',
    fork({ requiredCi: 'passed', reviews: [review(REDLINE_LOGIN, 'APPROVED', OLD)] })[CONTEXTS.review].state === 'pending');
  check('fork, required CI failed: verify red', fork({ requiredCi: 'failed' })[CONTEXTS.verify].state === 'failure');
  const heldFork = fork({ requiredCi: 'pending', approvalHeld: true });
  check('fork, a run held for a maintainer: verify names it beside the wait, review only waits on Redline',
    heldFork[CONTEXTS.verify].state === 'pending' && heldFork[CONTEXTS.verify].description === 'Waiting on required CI at 4753643; a workflow run there is held for a maintainer\'s approval'
    && heldFork[CONTEXTS.review].state === 'pending' && heldFork[CONTEXTS.review].description === 'Waiting on Redline at 4753643');
  check('fork, a run held: the last verdict on an older head is still named',
    /^Waiting on Redline at 4753643 \(its last verdict was on [0-9a-f]{7}\)$/.test(
      fork({ requiredCi: 'pending', approvalHeld: true, reviews: [review(REDLINE_LOGIN, 'APPROVED', OLD)] })[CONTEXTS.review].description));
  check('fork, a hold counts only while required CI is pending',
    fork({ requiredCi: 'passed', approvalHeld: true })[CONTEXTS.review].description === 'Waiting on Redline at 4753643'
    && fork({ requiredCi: 'passed', approvalHeld: true })[CONTEXTS.verify].state === 'success'
    && fork({ requiredCi: 'failed', approvalHeld: true })[CONTEXTS.verify].state === 'failure');
  check('fork, a verdict at the head stands over a hold',
    fork({ requiredCi: 'pending', approvalHeld: true, reviews: [review(REDLINE_LOGIN, 'APPROVED', HEAD)] })[CONTEXTS.review].state === 'success');
  check('fork, required CI running: verify waits on it', fork({ requiredCi: 'pending' })[CONTEXTS.verify].description === 'Waiting on required CI at 4753643');
  check('fork, docs only: verify not required', fork({ files: ['README.md'] })[CONTEXTS.verify].description.startsWith('Not required'));
  check('fork, deterministic approval on code is not a verdict',
    fork({ requiredCi: 'passed', reviews: [review(REDLINE_LOGIN, 'APPROVED', HEAD, '**Deterministic approval** low-risk')] })[CONTEXTS.review].state === 'pending');
  check('fork, another login\'s approval is not Redline\'s',
    fork({ requiredCi: 'passed', reviews: [review('someone', 'APPROVED', HEAD)] })[CONTEXTS.review].state === 'pending');
  const same = by(laneStatuses(base({ fork: false, requiredCi: 'none', reviews: [review(REDLINE_LOGIN, 'APPROVED', HEAD)] })));
  check('same-repo, unchanged: waits on the Breaker, review held',
    same[CONTEXTS.verify].description === 'Waiting on the Breaker to verify 4753643' && same[CONTEXTS.review].state === 'pending');

  const pull = (number, repo, state = 'open') => ({ number, state, head: { repo: repo === null ? null : { full_name: repo } } });
  check('a fork head resolves to its open PRs from that repository',
    prsFromHead([pull(7, 'someone/r'), pull(8, 'someone/other'), pull(9, 'someone/r', 'closed'), pull(10, null)], 'someone/r').join() === '7');
  check('and, given a branch, to the ones from that branch alone',
    prsFromHead([{ ...pull(7, 'someone/r'), head: { ref: 'a', repo: { full_name: 'someone/r' } } }, { ...pull(8, 'someone/r'), head: { ref: 'b', repo: { full_name: 'someone/r' } } }], 'someone/r', 'b').join() === '8');
  check('no open PR from the fork head resolves to none', prsFromHead([], 'someone/r').length === 0);
  check('the fork PRs are the open ones whose head is another repository, a deleted fork\'s included',
    forkPrs([pull(7, 'someone/r'), pull(8, 'o/r'), pull(9, 'someone/r', 'closed'), pull(10, null), pull(11, 'else/other')], 'o/r').join() === '7,10,11');
  check('no open fork PR resolves to none', forkPrs([pull(8, 'o/r')], 'o/r').length === 0);
}

console.log('\n  fork PRs through the CLI, against a stubbed GitHub');
{
  const script = fileURLToPath(new URL('./fleet-status.mjs', import.meta.url));
  const stub = `
    const fx = JSON.parse(process.env.FLEET_STATUS_FIXTURE);
    // seed: statuses a head already shows. pullsThen: the open PRs as each later list finds them.
    const posted = [...(fx.seed ?? [])];
    const seeded = posted.length;
    let open = fx.pulls;
    let lists = 0;
    // quota: the hourly request allowance GitHub reports on every answer, one less each request.
    // With none left GitHub refuses the request, as it does a token that has spent its hour.
    // rulesThen: what the base branch requires from the second read of it on.
    let left = fx.quota?.remaining ?? 0;
    let rules = 0;
    let refused = 0;
    let statusReads = 0;
    const json = (body, status = 200) => {
      if (fx.quota && left <= 0) { refused++; return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), { status: 403 }); }
      return new Response(JSON.stringify(body), { status,
        headers: fx.quota ? { 'x-ratelimit-limit': String(fx.quota.limit), 'x-ratelimit-remaining': String(--left) } : {} });
    };
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(url);
      const p = u.pathname;
      if (init.method !== 'POST' && Number(u.searchParams.get('page') ?? 1) > 1) return p.endsWith('/check-runs') ? json({ check_runs: [] }) : json([]);
      if (p.endsWith('/pulls')) {
        fx.asked = u.searchParams.get('head');
        if (lists++ > 0 && fx.pullsThen?.length) open = fx.pullsThen.shift();
        // listDownAt: the lists of open PRs that fail, counted from one.
        if ((fx.listDownAt ?? []).includes(lists)) return json({ message: 'no' }, 500);
        return json(open);
      }
      // A fixture with several PRs names each one's reviews, and the PRs whose reviews GitHub
      // fails to serve or whose head takes no status; the list entry is the PR as read on its own.
      const n = Number(/[/]pulls[/]([0-9]+)/.exec(p)?.[1] ?? 0);
      if (init.method === 'POST' && (fx.refuse ?? []).some((sha) => p.endsWith(sha))) return json({ message: 'no' }, 422);
      if (init.method === 'POST') { posted.push({ path: p, ...JSON.parse(init.body) }); return json({}, 201); }
      if (p.endsWith('/files')) return (fx.filesDown ?? []).includes(n) ? json({ message: 'no' }, 502) : json(fx.files);
      if (p.endsWith('/reviews')) return (fx.unreadable ?? []).includes(n) ? json({ message: 'no' }, 502) : json(fx.reviewsOf?.[n] ?? fx.reviews);
      if (p.endsWith('/comments')) return json(fx.commentsOf?.[Number(/[/]issues[/]([0-9]+)/.exec(p)?.[1] ?? 0)] ?? []);
      if (p.includes('/rules/branches/')) { rules++; return json(rules > 1 && fx.rulesThen ? fx.rulesThen : fx.rules); }
      if (/[/]branches[/][^/]+$/.test(p)) return json(fx.branch ?? { protected: false });
      // statusesDown: every read of a status list fails, or with a number that many do and the rest
      // answer. statusesDownAt: the reads of a status list that fail, counted from one.
      if (p.endsWith('/statuses')) statusReads++;
      if (p.endsWith('/statuses') && (fx.statusesDownAt ?? []).includes(statusReads)) return json({ message: 'no' }, 502);
      if (p.endsWith('/statuses') && fx.statusesDown && (fx.statusesDown === true || fx.statusesDown-- > 0)) return json({ message: 'no' }, 502);
      if (p.endsWith('/statuses')) return json(posted.filter((s) => s.path.endsWith(p.split('/').at(-2))).reverse());
      if (p.endsWith('/check-runs')) return json({ check_runs: fx.checkRuns });
      if (p.endsWith('/check-suites')) return json({ check_suites: fx.checkSuites ?? [] });
      // left: PRs that are no longer open, as a lookup by number finds them. detail: a PR as a
      // read of it finds it, where that differs from what the list held a moment earlier.
      if (n && fx.left?.[n]) return json(fx.left[n]);
      if (n && fx.detail?.[n]) return json(fx.detail[n]);
      if (fx.several && n) return json(open.find((x) => x.number === n) ?? { message: 'Not Found' }, open.some((x) => x.number === n) ? 200 : 404);
      if (/[/]pulls[/]7$/.test(p)) return json(fx.pr);
      return json({ message: 'unexpected ' + p }, 404);
    };
    process.on('exit', () => process.stdout.write('ASKED ' + JSON.stringify(fx.asked ?? null) + '\\nLISTS ' + lists + '\\nRULES ' + rules + '\\nLEFT ' + left + '\\nREFUSED ' + refused + '\\nPOSTED ' + JSON.stringify(posted.slice(seeded)) + '\\n'));
  `;
  const run = (fixture, env, ...args) => {
    const r = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(stub)}`, script, ...args], {
      env: { ...process.env, GITHUB_TOKEN: 't', REPO: 'o/r', PR: '', HEAD_REPO: '', HEAD_BRANCH: '', PER_COMMIT: 'true', FLEET_STATUS_FIXTURE: JSON.stringify(fixture), ...env },
      encoding: 'utf8',
    });
    return {
      status: r.status, out: r.stdout + r.stderr,
      asked: JSON.parse(/^ASKED (.*)$/m.exec(r.stdout)?.[1] ?? 'null'),
      lists: Number(/^LISTS (\d+)$/m.exec(r.stdout)?.[1] ?? -1),
      rules: Number(/^RULES (\d+)$/m.exec(r.stdout)?.[1] ?? -1),
      left: Number(/^LEFT (-?\d+)$/m.exec(r.stdout)?.[1] ?? NaN),
      refused: Number(/^REFUSED (\d+)$/m.exec(r.stdout)?.[1] ?? -1),
      posted: JSON.parse(/^POSTED (.*)$/m.exec(r.stdout)?.[1] ?? '[]'),
      lane: (c) => new RegExp(`^${c}\\s+(\\S+)\\s+(.*)$`, 'm').exec(r.stdout)?.slice(1) ?? [],
    };
  };
  const forkPr = { state: 'open', number: 7, html_url: 'https://x/pull/7', user: { login: 'contributor' }, labels: [],
    head: { sha: HEAD, ref: 'fix/typo', repo: { full_name: 'contributor/r' } }, base: { ref: 'main' } };
  const fixture = (over = {}) => ({
    pr: forkPr, pulls: [forkPr], files: [{ filename: 'src/a.ts' }],
    reviews: [{ user: { login: REDLINE_LOGIN }, state: 'APPROVED', commit_id: HEAD, body: 'ok' }],
    rules: [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test' }, { context: CONTEXTS.verify }] } }],
    checkRuns: [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }], ...over,
  });
  const approved = run(fixture(), { PR: '7' }, '--dry-run');
  check('CLI: a fork PR, approved at head with required CI green, reads both lanes green',
    approved.status === 0 && approved.lane(CONTEXTS.verify)[0] === 'success' && approved.lane(CONTEXTS.review)[0] === 'success');
  const posting = run(fixture(), { PR: '7' });
  check('CLI: and posts both on the fork head',
    posting.status === 0 && posting.posted.length === 2 && posting.posted.every((s) => s.path === `/repos/o/r/statuses/${HEAD}` && s.state === 'success'));
  const noChecks = run(fixture({ rules: [] }), { PR: '7' }, '--dry-run');
  check('CLI: a fork PR where no checks are required leaves verify to the operator',
    noChecks.lane(CONTEXTS.verify).join(' ') === "pending an outside contributor's PR: the operator verifies and merges");
  const viaHead = run(fixture(), { HEAD_REPO: 'contributor/r', HEAD_BRANCH: 'fix/typo' }, '--dry-run');
  check('CLI: a fork head with no PR number finds its PR by repository and branch among the open PRs',
    viaHead.status === 0 && viaHead.asked === null && viaHead.lane(CONTEXTS.review)[0] === 'success');
  const otherBranch = run(fixture({ pulls: [{ ...forkPr, head: { ...forkPr.head, ref: 'fix/other' } }] }), { HEAD_REPO: 'contributor/r', HEAD_BRANCH: 'fix/typo' });
  check('CLI: another branch of the same fork is not the PR',
    otherBranch.status === 0 && otherBranch.posted.length === 0 && /nothing to report/.test(otherBranch.out));
  const elsewhere = run(fixture({ pulls: [{ ...forkPr, head: { ...forkPr.head, repo: { full_name: 'contributor/other' } } }] }),
    { HEAD_REPO: 'contributor/r', HEAD_BRANCH: 'fix/typo' });
  check('CLI: a same-named branch in another of the owner\'s repos is not the PR',
    elsewhere.status === 0 && elsewhere.posted.length === 0 && /nothing to report/.test(elsewhere.out));
  check('CLI: no PR number and no fork head is a usage error', run(fixture(), {}).status === 2);

  // A run in this repository that names no PR. GitHub files a fork PR's pull_request_review run
  // under the base repository and the fork's branch name, and lists no pull request on it; the
  // verdict post runs on the default branch. Either way every open fork PR is computed, and a
  // same-repo PR, which its own events cover, is not read.
  const ELSE = 'c'.repeat(40);
  const ownPr = { ...forkPr, number: 9, html_url: 'https://x/pull/9', user: { login: 'askalf' }, head: { sha: ELSE, ref: 'feat/x', repo: { full_name: 'o/r' } } };
  for (const [what, branch] of [['a fork PR\'s review relay', 'fix/typo'], ['the verdict post', 'main']]) {
    const swept = run(fixture({ pulls: [ownPr, forkPr] }), { HEAD_REPO: 'o/r', HEAD_BRANCH: branch });
    check(`CLI: ${what}, a run in this repository with no PR number, posts the lanes on the open fork PR alone`,
      swept.status === 0 && swept.asked === null && swept.posted.length === 2 && !/unexpected/.test(swept.out)
      && swept.posted.every((s) => s.path === `/repos/o/r/statuses/${HEAD}` && s.state === 'success'));
  }
  const noForks = run(fixture({ pulls: [ownPr] }), { HEAD_REPO: 'o/r', HEAD_BRANCH: 'main' });
  check('CLI: with no fork PR open it reports nothing',
    noForks.status === 0 && noForks.posted.length === 0 && /no open fork PR; nothing to report/.test(noForks.out));
  const named = run(fixture({ several: true, pulls: [forkPr, ownPr], unreadable: [9] }), { PR: '7', HEAD_REPO: 'o/r', HEAD_BRANCH: 'feat/x' });
  check('CLI: a run in this repository that names its PR reports that PR\'s head, and reads no PR at another head',
    named.status === 0 && named.posted.length === 2 && named.posted.every((s) => s.path === `/repos/o/r/statuses/${HEAD}`));
  check('CLI: a PR input that is not a number is a usage error beside this repository as the head, and posts nothing',
    ['#7', '7a', 'seven'].every((bad) => {
      const r = run(fixture({ pulls: [forkPr] }), { PR: bad, HEAD_REPO: 'o/r', HEAD_BRANCH: 'main' });
      return r.status === 2 && r.posted.length === 0 && r.lists === 0;
    }));
  check('CLI: a PR input of spaces alone is an empty one',
    run(fixture({ pulls: [forkPr] }), { PR: '  ', HEAD_REPO: 'o/r', HEAD_BRANCH: 'main' }).posted.length === 2);

  // Two fork PRs at one head (the same branch tip pushed to two forks) share its statuses, so
  // the list's order must decide nothing: the least favourable lane stands, whichever comes first.
  const approvedAt = (sha) => [{ user: { login: REDLINE_LOGIN }, state: 'APPROVED', commit_id: sha, body: 'ok' }];
  const twin = { ...forkPr, number: 8, html_url: 'https://x/pull/8', head: { ...forkPr.head, repo: { full_name: 'other/r' } } };
  const sweep = { HEAD_REPO: 'o/r', HEAD_BRANCH: 'main' };
  for (const [order, pulls] of [['approved first', [forkPr, twin]], ['approved last', [twin, forkPr]]]) {
    const shared = run(fixture({ several: true, pulls, reviewsOf: { 7: approvedAt(HEAD), 8: [] } }), sweep);
    check(`CLI: two fork PRs at one head, one approved and one waiting (${order}): the head shows the review pending, posted once`,
      shared.status === 0 && shared.posted.length === 2
      && shared.posted.find((s) => s.context === CONTEXTS.review)?.state === 'pending'
      && shared.posted.find((s) => s.context === CONTEXTS.verify)?.state === 'success' && /^#7, #8$/m.test(shared.out));
  }
  const sharedRed = run(fixture({ several: true, pulls: [forkPr, twin],
    reviewsOf: { 7: approvedAt(HEAD), 8: [{ user: { login: REDLINE_LOGIN }, state: 'CHANGES_REQUESTED', commit_id: HEAD, body: 'no' }] } }), sweep);
  check('CLI: one approved and one with changes requested at a shared head shows the review red',
    sharedRed.status === 0 && sharedRed.posted.find((s) => s.context === CONTEXTS.review)?.state === 'failure');
  const sharedGreen = run(fixture({ several: true, pulls: [forkPr, twin] }), sweep);
  check('CLI: both approved at a shared head shows it green',
    sharedGreen.status === 0 && sharedGreen.posted.length === 2 && sharedGreen.posted.every((s) => s.state === 'success'));

  // One fork PR that cannot be read, or whose head takes no status, does not stop the next one.
  const OTHER = 'b'.repeat(40);
  const later = { ...forkPr, number: 8, html_url: 'https://x/pull/8', head: { sha: OTHER, ref: 'fix/other', repo: { full_name: 'other/r' } } };
  const laterOk = { 7: approvedAt(HEAD), 8: approvedAt(OTHER) };
  const firstUnread = run(fixture({ several: true, pulls: [forkPr, later], reviewsOf: laterOk, unreadable: [7] }), sweep);
  check('CLI: a first fork PR whose reviews cannot be read leaves the next one its lanes, and the run fails naming it',
    firstUnread.status === 1 && firstUnread.posted.length === 2 && firstUnread.posted.every((s) => s.path === `/repos/o/r/statuses/${OTHER}` && s.state === 'success')
    && /^#7: not reported: GET .*reviews.*HTTP 502/m.test(firstUnread.out) && !/^#8: not reported/m.test(firstUnread.out));
  const firstRefused = run(fixture({ several: true, pulls: [forkPr, later], reviewsOf: laterOk, refuse: [HEAD] }), sweep);
  check('CLI: a first fork PR whose head takes no status leaves the next one its lanes, and the run fails naming it',
    firstRefused.status === 1 && firstRefused.posted.length === 2 && firstRefused.posted.every((s) => s.path === `/repos/o/r/statuses/${OTHER}`)
    && /^#7: not reported: POST .*HTTP 422/m.test(firstRefused.out));
  const twinUnread = run(fixture({ several: true, pulls: [forkPr, twin, { ...later, number: 9 }], reviewsOf: { 7: approvedAt(HEAD), 9: approvedAt(OTHER) }, unreadable: [8] }), sweep);
  check('CLI: a head shared with a PR that cannot be read gets no post, since that PR\'s lanes are not known; another head still does',
    twinUnread.status === 1 && twinUnread.posted.length === 2 && twinUnread.posted.every((s) => s.path === `/repos/o/r/statuses/${OTHER}`)
    && /^#7: not reported: GET .*pulls[/]8[/]reviews.*HTTP 502/m.test(twinUnread.out) && /^#8: not reported: GET/m.test(twinUnread.out));

  // Every open PR at a head counts toward what is posted there, whichever PRs the run chose: a
  // same-repo PR at a fork PR's head is not one the fork sweep chooses, and still shows its lanes.
  const sameHead = { ...ownPr, head: { ...ownPr.head, sha: HEAD } };
  for (const [order, pulls] of [['fork first', [forkPr, sameHead]], ['fork last', [sameHead, forkPr]]]) {
    const across = run(fixture({ several: true, pulls, reviewsOf: { 7: approvedAt(HEAD), 9: [] } }), sweep);
    check(`CLI: an approved fork PR and an unapproved same-repo PR at one head (${order}): the head shows the review pending`,
      across.status === 0 && across.posted.find((s) => s.context === CONTEXTS.review)?.state === 'pending'
      && !across.posted.some((s) => s.context === CONTEXTS.review && s.state === 'success') && /^#7, #9$/m.test(across.out));
  }
  const acrossOne = run(fixture({ several: true, pulls: [forkPr, sameHead], reviewsOf: { 7: approvedAt(HEAD), 9: [] } }), { PR: '7' });
  check('CLI: a run for one PR counts the other open PR at its head too',
    acrossOne.status === 0 && acrossOne.posted.find((s) => s.context === CONTEXTS.review)?.state === 'pending');
  const acrossUnread = run(fixture({ several: true, pulls: [forkPr, sameHead], reviewsOf: { 7: approvedAt(HEAD) }, unreadable: [9] }), { PR: '7' });
  check('CLI: a run for one PR posts nothing and fails when the other PR at its head cannot be read',
    acrossUnread.status !== 0 && acrossUnread.posted.length === 0 && /HTTP 502/.test(acrossUnread.out));

  // A PR that moves between passes is counted where it now is. #7's head already shows the right
  // lanes, so pass one writes only #8's; by pass two #8 has moved onto #7's head with no verdict there.
  const green = (sha) => [CONTEXTS.verify, CONTEXTS.review].map((context) => ({ path: `/repos/o/r/statuses/${sha}`, context,
    state: 'success', description: context === CONTEXTS.verify ? `Required CI passed at ${sha.slice(0, 7)}` : `Redline approved ${sha.slice(0, 7)}` }));
  const moved = run(fixture({ several: true, pulls: [forkPr, later], pullsThen: [[forkPr, { ...later, head: { ...later.head, sha: HEAD } }]],
    reviewsOf: { 7: approvedAt(HEAD), 8: approvedAt(OTHER) }, seed: green(HEAD) }), sweep);
  check('CLI: a PR that moves onto another PR\'s head between passes does not leave its own result there: both are read',
    moved.status === 0 && moved.posted.filter((s) => s.path.endsWith(OTHER)).length === 2
    && moved.posted.filter((s) => s.path.endsWith(HEAD)).map((s) => `${s.context} ${s.state}`).join() === `${CONTEXTS.review} pending`
    && /^pass 2: correcting fleet\/review$/m.test(moved.out));
  const loneUnread = run(fixture({ unreadable: [7] }), { PR: '7' });
  check('CLI: a run for one PR still fails on its first error', loneUnread.status !== 0 && loneUnread.posted.length === 0 && /HTTP 502/.test(loneUnread.out));

  check('sharedLanes keeps the least favourable lane per context, and the first among equals',
    JSON.stringify(sharedLanes([
      [{ context: 'a', state: 'success', description: '1' }, { context: 'b', state: 'pending', description: '1' }],
      [{ context: 'a', state: 'pending', description: '2' }, { context: 'b', state: 'pending', description: '2' }],
      [{ context: 'a', state: 'failure', description: '3' }, { context: 'b', state: 'success', description: '3' }],
    ]).map((s) => `${s.context}:${s.state}:${s.description}`)) === '["a:failure:3","b:pending:1"]');
  // A PR that leaves a head changes what the PRs still there show, so the head it left is computed
  // too. #9, approved, shares a head with #7, which has no verdict and has held the review pending.
  const held = (sha) => [
    { path: `/repos/o/r/statuses/${sha}`, context: CONTEXTS.verify, state: 'success', description: `Required CI passed at ${sha.slice(0, 7)}` },
    { path: `/repos/o/r/statuses/${sha}`, context: CONTEXTS.review, state: 'pending', description: `Waiting on Redline at ${sha.slice(0, 7)}` },
  ];
  const stays = { several: true, reviewsOf: { 9: approvedAt(HEAD), 7: [] }, seed: held(HEAD) };
  const closedOne = run(fixture({ ...stays, pulls: [sameHead], left: { 7: { ...forkPr, state: 'closed' } } }), { PR: '7' });
  check('CLI: the only unapproved PR at a head closes: its event turns the head green for the PR still there, with no run on that PR',
    closedOne.status === 0 && /^#7 is closed; nothing to report for it$/m.test(closedOne.out)
    && closedOne.posted.map((s) => `${s.path.slice(-40)} ${s.context} ${s.state} ${s.description}`).join()
      === `${HEAD} ${CONTEXTS.review} success Redline approved ${HEAD.slice(0, 7)}`);
  const movedAway = run(fixture({ ...stays, pulls: [{ ...forkPr, head: { ...forkPr.head, sha: OTHER } }, sameHead] }), { PR: '7', FORMER_HEAD: HEAD });
  check('CLI: the only unapproved PR at a head is pushed to a new commit: its event computes the new head and turns the old one green',
    movedAway.status === 0
    && movedAway.posted.filter((s) => s.path.endsWith(HEAD)).map((s) => `${s.context} ${s.state}`).join() === `${CONTEXTS.review} success`
    && movedAway.posted.filter((s) => s.path.endsWith(OTHER)).map((s) => `${s.context} ${s.state}`).sort().join() === `${CONTEXTS.review} pending,${CONTEXTS.verify} success`);
  const stillHeld = run(fixture({ ...stays, pulls: [sameHead, { ...twin, head: { ...twin.head, sha: HEAD } }], reviewsOf: { 9: approvedAt(HEAD), 8: [] },
    left: { 7: { ...forkPr, state: 'closed' } } }), { PR: '7' });
  check('CLI: one unapproved PR closes and another is still at the head: the head stays pending',
    stillHeld.status === 0 && stillHeld.posted.length === 0);
  const nobodyLeft = run(fixture({ several: true, pulls: [{ ...forkPr, head: { ...forkPr.head, sha: OTHER } }], reviewsOf: { 7: approvedAt(OTHER) } }), { PR: '7', FORMER_HEAD: HEAD });
  check('CLI: a former head no open PR is at gets nothing, and the new head its lanes',
    nobodyLeft.status === 0 && nobodyLeft.posted.length === 2 && nobodyLeft.posted.every((s) => s.path.endsWith(OTHER)));
  const formerUnread = run(fixture({ ...stays, pulls: [{ ...forkPr, head: { ...forkPr.head, sha: OTHER } }, sameHead], unreadable: [9] }), { PR: '7', FORMER_HEAD: HEAD });
  check('CLI: a former head whose PR cannot be read gets no post and fails the run, after the new head got its lanes',
    formerUnread.status !== 0 && /HTTP 502/.test(formerUnread.out) && formerUnread.posted.length === 2 && formerUnread.posted.every((s) => s.path.endsWith(OTHER)));
  check('CLI: a FORMER_HEAD that is not a full sha is a usage error: nothing is listed or posted',
    ['abc1234', 'main', `${HEAD}0`].every((bad) => {
      const r = run(fixture({ pulls: [forkPr] }), { PR: '7', FORMER_HEAD: bad });
      return r.status === 2 && r.posted.length === 0 && r.lists === 0;
    }));
  check('CLI: the all-zero sha as FORMER_HEAD names no commit and is passed over',
    run(fixture({ pulls: [forkPr] }), { PR: '7', FORMER_HEAD: '0'.repeat(40) }).posted.length === 2);
  const noSuch = run(fixture({ several: true, pulls: [forkPr] }), { PR: '12' });
  check('CLI: a PR number that names no pull request fails with GitHub\'s 404 and posts nothing',
    noSuch.status !== 0 && noSuch.posted.length === 0 && /pulls[/]12: HTTP 404/.test(noSuch.out));
  const mergedOne = run(fixture({ several: true, pulls: [], left: { 7: { ...forkPr, state: 'closed' } } }), { PR: '7' });
  check('CLI: a closed PR with nobody else at its head reports nothing and exits 0',
    mergedOne.status === 0 && mergedOne.posted.length === 0 && /nothing to report/.test(mergedOne.out));
  // A named PR the list does not hold and the lookup finds open: opened or reopened between the
  // two reads. The open PRs are listed again, and it is counted with the PR already at its head.
  const reopened = run(fixture({ several: true, pulls: [sameHead], pullsThen: [[forkPr, sameHead]], left: { 7: forkPr },
    reviewsOf: { 9: approvedAt(HEAD), 7: [] }, seed: green(HEAD) }), { PR: '7' });
  // Three lists: the first, the one after the lookup, and the pass that follows the write.
  check('CLI: a named PR reopened between the list and the lookup is listed again and counted at its head',
    reopened.status === 0 && reopened.lists === 3
    && reopened.posted.map((s) => `${s.context} ${s.state}`).join() === `${CONTEXTS.review} pending`);
  const unlisted = run(fixture({ several: true, pulls: [sameHead], left: { 7: forkPr }, reviewsOf: { 9: approvedAt(HEAD) } }), { PR: '7' });
  check('CLI: a named PR that is open and in neither list fails the run and posts nothing',
    unlisted.status !== 0 && unlisted.posted.length === 0 && /#7 is open, and the list of open PRs does not hold it/.test(unlisted.out));

  // Arrival: an unreviewed fork PR opens at a commit that is already green for an approved PR.
  // Its own event, with no CI run finishing after it, takes the head back to pending.
  const arrived = run(fixture({ several: true, pulls: [forkPr, sameHead], reviewsOf: { 9: approvedAt(HEAD), 7: [] }, seed: green(HEAD) }), { PR: '7' });
  check('CLI: an unreviewed fork PR opening at a green commit takes the review back to pending on its own event',
    arrived.status === 0 && arrived.posted.map((s) => `${s.context} ${s.state}`).join() === `${CONTEXTS.review} pending`);

  // A caller that has not moved (no PER_COMMIT): each PR on its own, as before this change. An
  // unapproved fork PR does not hold an approved PR at its head pending, so nothing waits on a
  // close this caller would not hear.
  const alone = { PER_COMMIT: '' };
  const aloneNamed = run(fixture({ several: true, pulls: [forkPr, sameHead], reviewsOf: { 9: approvedAt(HEAD), 7: [] } }), { PR: '9', ...alone });
  check('CLI, each PR on its own: an approved PR is green at a head an unapproved fork PR shares, and no list is read',
    aloneNamed.status === 0 && aloneNamed.lists === 0 && aloneNamed.posted.length === 2 && aloneNamed.posted.every((s) => s.state === 'success'));
  const aloneSweep = run(fixture({ several: true, pulls: [forkPr, sameHead, later], reviewsOf: { 7: approvedAt(HEAD), 8: approvedAt(OTHER) }, unreadable: [9] }), { ...sweep, ...alone });
  check('CLI, each PR on its own: the fork sweep computes the fork PRs and never reads the same-repo PR at one\'s head',
    aloneSweep.status === 0 && aloneSweep.lists === 1 && aloneSweep.posted.length === 4 && /^#7$/m.test(aloneSweep.out) && /^#8$/m.test(aloneSweep.out));
  const aloneUnread = run(fixture({ several: true, pulls: [forkPr, later], reviewsOf: { 7: approvedAt(HEAD), 8: approvedAt(OTHER) }, unreadable: [7] }), { ...sweep, ...alone });
  check('CLI, each PR on its own: a first fork PR that cannot be read leaves the next its lanes, and the run exits 1 naming it',
    aloneUnread.status === 1 && aloneUnread.posted.length === 2 && aloneUnread.posted.every((s) => s.path.endsWith(OTHER)) && /^#7: not reported: GET/m.test(aloneUnread.out));
  check('CLI, each PR on its own: a former head is a usage error, and so is a PER_COMMIT that is neither true nor false',
    run(fixture(), { PR: '7', FORMER_HEAD: HEAD, ...alone }).status === 2 && run(fixture(), { PR: '7', PER_COMMIT: 'yes' }).status === 2);
  check('CLI, each PR on its own: a PR number that names no pull request fails with the 404',
    /pulls[/]12: HTTP 404/.test(run(fixture({ several: true, pulls: [forkPr] }), { PR: '12', ...alone }).out));
  // The backfill, with the inputs a caller's backfill passes. It chooses the same-repo PRs, and a
  // head one of them shares with an unapproved fork PR stays pending: every open PR there counts.
  const backfillShared = { several: true, pulls: [forkPr, sameHead], reviewsOf: { 9: approvedAt(HEAD), 7: [] }, seed: held(HEAD) };
  const backfillPerCommit = run(fixture(backfillShared), { ALL_OPEN: 'true' });
  check('CLI: the backfill per commit leaves a head an unapproved fork PR shares pending, and reads that PR though it did not choose it',
    backfillPerCommit.status === 0 && backfillPerCommit.posted.length === 0 && /^#7, #9$/m.test(backfillPerCommit.out)
    && backfillPerCommit.lane(CONTEXTS.review)[0] === 'pending');
  const backfillUnread = run(fixture({ ...backfillShared, unreadable: [7] }), { ALL_OPEN: 'true' });
  check('CLI: the backfill per commit posts nothing on a head whose fork PR cannot be read, and exits 1',
    backfillUnread.status === 1 && backfillUnread.posted.length === 0);
  const backfillAlone = run(fixture(backfillShared), { ALL_OPEN: 'true', ...alone });
  check('CLI, each PR on its own: the backfill computes the same-repo PR alone, as a caller that has not moved gets',
    backfillAlone.status === 0 && backfillAlone.posted.map((s) => `${s.context} ${s.state}`).join() === `${CONTEXTS.review} success`);
  check('CLI: ALL_OPEN beside this repository as the head is still the backfill',
    /no open same-repo PR/.test(run(fixture({ pulls: [forkPr] }), { ALL_OPEN: 'true', HEAD_REPO: 'o/r', HEAD_BRANCH: 'main', ...alone }).out)
    && /no open PR; nothing to report/.test(run(fixture({ pulls: [] }), { ALL_OPEN: 'true', HEAD_REPO: 'o/r', HEAD_BRANCH: 'main' }).out));

  // The backfill: every open PR is read, and only the same-repo ones get lanes.
  const samePr = { ...forkPr, user: { login: 'askalf' }, head: { ...forkPr.head, ref: 'feat/x', repo: { full_name: 'o/r' } } };
  const both = fixture({ pr: samePr, pulls: [samePr, { ...forkPr, number: 8, head: { ...forkPr.head, sha: OTHER } }] });
  const backfill = run(both, { ALL_OPEN: 'true', PER_COMMIT: '' });
  check('CLI, each PR on its own: ALL_OPEN reads the open PRs without a head filter',
    backfill.status === 0 && backfill.asked === null);
  check('CLI, each PR on its own: ALL_OPEN posts the lanes on the same-repo PR alone',
    backfill.posted.length === 2 && backfill.posted.every((s) => s.path === `/repos/o/r/statuses/${HEAD}`) && !/unexpected/.test(backfill.out));
  check('CLI: DRY_RUN=true posts nothing', run(both, { ALL_OPEN: 'true', DRY_RUN: 'true', PER_COMMIT: '' }).posted.length === 0);
  const forksOnly = run(fixture({ pulls: [forkPr] }), { ALL_OPEN: 'true', PER_COMMIT: '' });
  check('CLI, each PR on its own: ALL_OPEN with only fork PRs open reports nothing',
    forksOnly.status === 0 && forksOnly.posted.length === 0 && /no open same-repo PR/.test(forksOnly.out));

  // Per commit the backfill is the reconciliation: every open PR, a fork's included, so a head
  // only fork PRs are at is computed too. It is what puts right a head whose event was never
  // heard: an unreviewed fork PR opened at a green commit, with no run of its own.
  const forkAt = (number, sha, repo) => ({ ...forkPr, number, html_url: `https://x/pull/${number}`, head: { sha, ref: `b${number}`, repo: { full_name: repo } } });
  const OWN = 'd'.repeat(40);
  const everyHead = run(fixture({ several: true, pulls: [forkAt(7, HEAD, 'contributor/r'), forkAt(8, OTHER, 'other/r'), { ...samePr, number: 9, head: { ...samePr.head, sha: OWN } }],
    reviewsOf: { 7: [{ user: { login: REDLINE_LOGIN }, state: 'APPROVED', commit_id: HEAD, body: 'ok' }], 8: [], 9: [] } }), { ALL_OPEN: 'true' });
  check('CLI: the backfill per commit reports every open PR\'s head, a head only a fork PR is at included',
    everyHead.status === 0 && [HEAD, OTHER, OWN].every((sha) => everyHead.posted.filter((s) => s.path.endsWith(sha)).length === 2));
  // Three PRs on one base, all needing a write, so two passes: the rules are read once a pass.
  check('CLI: the backfill per commit reads what the base branch requires once a pass, not once a PR',
    everyHead.rules === 2);
  // What the base requires can change while a run is going. The first pass posts verify green from
  // rules that require one check, which passed; by the correction pass the base requires a second.
  const twoChecks = [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test' }, { context: 'lint' }] } }];
  const rulesMoved = run(fixture({ several: true, pulls: [forkAt(7, HEAD, 'contributor/r')], reviewsOf: { 7: [] }, rulesThen: twoChecks }), { ALL_OPEN: 'true' });
  check('CLI: the correction pass reads what the base requires again, and takes back a green the new rules do not give',
    rulesMoved.status === 0 && rulesMoved.rules === 3
    && rulesMoved.posted.filter((s) => s.context === CONTEXTS.verify).map((s) => s.state).join() === 'success,pending'
    && /^pass 2: correcting fleet\/verify$/m.test(rulesMoved.out));

  // The reconciliation is held to the hour's request allowance on every request of the run. Ten
  // open PRs, each at its own head and each needing both lanes posted; the allowance is 1,000,
  // and the stub refuses a request once none is left, as GitHub does.
  const many = Array.from({ length: 10 }, (_, i) => forkAt(20 + i, String(i).repeat(40), `c${i}/r`));
  const manyReviews = Object.fromEntries(many.map((p) => [p.number, []]));
  const FLOOR = 1000 * QUOTA_RESERVE;
  const budget = (turn, remaining = 430) => run(fixture({ several: true, pulls: many, reviewsOf: manyReviews, quota: { limit: 1000, remaining } }), { ALL_OPEN: 'true', RUN_NUMBER: String(turn) });
  const headsOf = (r) => [...new Set(r.posted.map((s) => s.path.slice(-40)))];
  const short1 = budget(1);
  check('CLI: the reconciliation stops at the reserve, says how many heads were not done, and is not a failed run',
    short1.status === 0 && headsOf(short1).length > 0 && headsOf(short1).length < 10
    && /^::notice::stopped at the request reserve, 400 of 1000 left this hour: \d+ of the 10 heads of pass 1 cut short or not started/m.test(short1.out)
    && !/not reported/.test(short1.out));
  check('CLI: after the whole run the reserve is unspent to the request, and GitHub refused none',
    short1.left === FLOOR && short1.refused === 0);
  check('CLI: a head is posted whole or not at all: no head has one lane alone',
    headsOf(short1).every((h) => short1.posted.filter((s) => s.path.endsWith(h)).length === 2));
  // Room for the first pass and its writes, not for the correction pass that follows them.
  const midPass = budget(1, 500);
  check('CLI: the correction pass is held to the reserve too: the first pass posts every head, and the run stops in the second with the reserve unspent',
    midPass.status === 0 && midPass.left === FLOOR && midPass.refused === 0 && headsOf(midPass).length === 10
    && /heads of pass 2 cut short or not started/.test(midPass.out) && !/of pass 1 cut short or not started/.test(midPass.out));
  const atFloor = budget(1, FLOOR + 1);
  check('CLI: with nothing above the reserve but the list, it reads the list, posts nothing and exits 0',
    atFloor.status === 0 && atFloor.posted.length === 0 && atFloor.left === FLOOR && /10 of the 10 heads of pass 1 cut short or not started/.test(atFloor.out));
  // A stop inside a head's reads is a stop, whichever read it lands on. One open PR, and exactly
  // enough above the reserve for the list and every read but the check runs; the head already
  // shows what unread checks would compute, so nothing would be posted either way.
  const lone = forkAt(20, HEAD, 'c0/r');
  const waiting = [
    { path: `/repos/o/r/statuses/${HEAD}`, context: CONTEXTS.verify, state: 'pending', description: `Waiting on required CI at ${HEAD.slice(0, 7)}` },
    { path: `/repos/o/r/statuses/${HEAD}`, context: CONTEXTS.review, state: 'pending', description: `Waiting on Redline at ${HEAD.slice(0, 7)}` },
  ];
  const cutAtChecks = run(fixture({ several: true, pulls: [lone], reviewsOf: { 20: [] }, seed: waiting, quota: { limit: 1000, remaining: FLOOR + 8 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: a stop on a head\'s last read is not taken for checks that could not be read: the head is not done, and the run says so',
    cutAtChecks.status === 0 && cutAtChecks.posted.length === 0 && cutAtChecks.left === FLOOR && cutAtChecks.refused === 0
    && /1 of the 1 heads of pass 1 cut short or not started/.test(cutAtChecks.out));
  // One more above the reserve and the check runs are read; the required check has not reported.
  // The backfill does not read check suites, so nothing more is asked, and the head is done.
  const noSuitesRead = run(fixture({ several: true, pulls: [lone], reviewsOf: { 20: [] }, checkRuns: [], seed: waiting, quota: { limit: 1000, remaining: FLOOR + 9 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: the backfill asks for no check suites: with the head\'s reads done at the reserve, the head is done',
    noSuitesRead.status === 0 && noSuitesRead.posted.length === 0 && noSuitesRead.left === FLOOR && noSuitesRead.refused === 0
    && !/heads of pass 1 cut short or not started/.test(noSuitesRead.out));
  // A Redline approval waiting to be posted, with one request left above the reserve after the
  // head's reads: no optional read comes first, and the approval is posted.
  const verdictAtEdge = run(fixture({ several: true, pulls: [lone], reviewsOf: { 20: [{ user: { login: REDLINE_LOGIN }, state: 'APPROVED', commit_id: HEAD, body: 'ok' }] }, checkRuns: [], seed: waiting, quota: { limit: 1000, remaining: FLOOR + 10 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: at the reserve\'s edge in the backfill, an approval at the head is posted',
    verdictAtEdge.status === 0 && verdictAtEdge.refused === 0 && verdictAtEdge.left === FLOOR
    && verdictAtEdge.posted.length === 1 && verdictAtEdge.posted[0].context === CONTEXTS.review && verdictAtEdge.posted[0].state === 'success');
  // The backfill keeps a hold the head already names, and adds none: it does not know.
  const notedSeed = [{ ...waiting[0], description: `Waiting on required CI at ${HEAD.slice(0, 7)}; a workflow run there is held for a maintainer's approval` }, waiting[1]];
  const heldSuites = [{ id: 1, app: { slug: 'github-actions' }, status: 'completed', conclusion: 'action_required' }];
  const keptNote = run(fixture({ several: true, pulls: [lone], reviewsOf: { 20: [] }, checkRuns: [], checkSuites: [], seed: notedSeed }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  const noNote = run(fixture({ several: true, pulls: [lone], reviewsOf: { 20: [] }, checkRuns: [], checkSuites: heldSuites, seed: waiting }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: the backfill leaves a hold the head names as it is, and names none it was not told of',
    keptNote.status === 0 && keptNote.posted.length === 0 && noNote.status === 0 && noNote.posted.length === 0);
  // A run by commit that is not the backfill looks the hold up once per head per pass: two PRs at
  // one commit cost one lookup between them.
  const twinAt = [forkAt(20, HEAD, 'c0/r'), forkAt(21, HEAD, 'c1/r')];
  const twinsOf = (checkRuns) => run(fixture({ several: true, pulls: twinAt, reviewsOf: { 20: [], 21: [] }, checkRuns, checkSuites: heldSuites, quota: { limit: 1000, remaining: 900 } }), { ...sweep }, '--dry-run');
  const twinsPending = twinsOf([]);
  const twinsPassed = twinsOf([{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }]);
  // Two PRs at one commit on different bases, the first's rules unreadable: the second's read leads
  // to the lookup, and the hold it sees is shown on the shared verify lane.
  const split = [forkAt(20, HEAD, 'c0/r'), { ...forkAt(21, HEAD, 'c1/r'), base: { ref: 'dev' } }];
  const splitRules = [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test' }] } }];
  const twoBases = run(fixture({ several: true, pulls: split, reviewsOf: { 20: [], 21: [] }, rules: null, rulesThen: splitRules, checkRuns: [], checkSuites: heldSuites }), { ...sweep }, '--dry-run');
  check('CLI: a hold seen through one PR at a commit is shown on the shared lane, whichever PR\'s reads led to it',
    twoBases.status === 0 && twoBases.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${HEAD.slice(0, 7)}; a workflow run there is held for a maintainer's approval`);
  // A run that computes each PR on its own (PER_COMMIT unset) looks the hold up for the PR it reads,
  // posts it beside the wait, and its correction pass finds it posted and posts nothing more.
  const perPrRules = [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test' }] } }];
  const perPr = run(fixture({ rules: perPrRules, checkRuns: [], checkSuites: heldSuites }), { PR: '7', PER_COMMIT: '' });
  const perPrVerify = perPr.posted.filter((s) => s.context === CONTEXTS.verify);
  check('CLI: a run per PR posts the hold beside the wait on fleet/verify, once',
    perPr.status === 0 && perPrVerify.length === 1 && perPrVerify[0].state === 'pending'
    && perPrVerify[0].description === `Waiting on required CI at ${HEAD.slice(0, 7)}; a workflow run there is held for a maintainer's approval`);
  check('CLI: two PRs at one head with pending CI: one check suites lookup for the head, and both read the hold',
    twinsPending.status === 0 && twinsPassed.status === 0 && twinsPending.left === twinsPassed.left - 1
    && twinsPending.lane(CONTEXTS.verify).join(' ') === `pending Waiting on required CI at ${HEAD.slice(0, 7)}; a workflow run there is held for a maintainer's approval`);
  for (const short of [1, 2, 3, 4, 5, 6, 7]) {
    const r = run(fixture({ several: true, pulls: [lone], reviewsOf: { 20: [] }, seed: waiting, quota: { limit: 1000, remaining: FLOOR + short } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
    check(`CLI: ${short} above the reserve: the head is not done, nothing is posted, and nothing is spent below the reserve`,
      r.status === 0 && r.posted.length === 0 && r.left === FLOOR && r.refused === 0 && /1 of the 1 heads of pass 1 cut short or not started/.test(r.out));
  }
  // A list of a hundred open PRs has a second page. With one request above the reserve the first
  // page is read and the second is not: how many heads there are is not known.
  const hundred = Array.from({ length: 100 }, (_, i) => forkAt(100 + i, String(i).padStart(40, 'e'), `c${i}/r`));
  const cutList = run(fixture({ several: true, pulls: hundred, reviewsOf: {}, quota: { limit: 1000, remaining: FLOOR + 1 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: a stop between pages of the list reads no head and says the list is not whole, not that no head was left',
    cutList.status === 0 && cutList.posted.length === 0 && cutList.left === FLOOR && cutList.refused === 0
    && /the open PRs could not be listed whole, so no head of pass 1 is done/.test(cutList.out) && !/0 of 0/.test(cutList.out));
  // A stop and a failure in the same batch of reads. One PR, nine requests above the reserve: the
  // list, the PR's four reads, the base's two, the status list, which GitHub answers 502, and a
  // full first page of check runs, whose second page is the request the reserve stops.
  const fullPage = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, name: `lint-${i}`, status: 'completed', conclusion: 'success' }));
  const failAndStop = run(fixture({ several: true, pulls: [lone], reviewsOf: { 20: [] }, checkRuns: fullPage, statusesDown: true, quota: { limit: 1000, remaining: FLOOR + 9 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: a failed status read and a stopped page in one batch: the failure is not hidden by the stop, both are reported, the run exits 1 and posts nothing',
    failAndStop.status === 1 && failAndStop.posted.length === 0 && failAndStop.left === FLOOR
    && /^#20: not reported: GET .*statuses.*HTTP 502/m.test(failAndStop.out) && /::notice::stopped at the request reserve/.test(failAndStop.out));
  // The failure and the stop on different PRs of one head. Two PRs at one commit and nine requests
  // above the reserve: the list, then the first PR's reads, whose status list answers 502; the
  // second PR's first read is the request stopped, and its stop carries nothing of the first PR's.
  const pair = [forkAt(20, HEAD, 'c0/r'), forkAt(21, HEAD, 'c1/r')];
  const acrossMembers = run(fixture({ several: true, pulls: pair, reviewsOf: { 20: [], 21: [] }, statusesDown: 1, quota: { limit: 1000, remaining: FLOOR + 9 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: one PR of a head fails a read and the next PR of that head hits the reserve: the failure is reported with the stop, the run exits 1 and posts nothing',
    acrossMembers.status === 1 && acrossMembers.posted.length === 0 && acrossMembers.left === FLOOR && acrossMembers.refused === 0
    && /^#20: not reported: GET .*statuses.*HTTP 502/m.test(acrossMembers.out) && /::notice::stopped at the request reserve/.test(acrossMembers.out));
  // Every failure the stop carries is reported, not the first alone: the PR's files and its
  // reviews both answer 502, and its comments are the request stopped.
  const twoWithStop = run(fixture({ several: true, pulls: [lone], reviewsOf: { 20: [] }, unreadable: [20], filesDown: [20], quota: { limit: 1000, remaining: FLOOR + 4 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: two reads fail and a third is stopped in one batch: both failures are printed beside the stop',
    twoWithStop.status === 1 && twoWithStop.posted.length === 0
    && /^#20: not reported: GET .*files.*HTTP 502/m.test(twoWithStop.out) && /^#20: not reported: GET .*reviews.*HTTP 502/m.test(twoWithStop.out)
    && /::notice::stopped at the request reserve/.test(twoWithStop.out));
  // The same two refusals with the allowance to spare, so nothing is stopped: both are printed.
  const twoNoStop = run(fixture({ several: true, pulls: [lone, forkAt(22, OTHER, 'c2/r')], reviewsOf: { 20: [], 22: [] }, unreadable: [20], filesDown: [20] }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: two reads of one PR fail with no stop: both are printed, the head gets no post, and the next head still gets its lanes',
    twoNoStop.status === 1 && /^#20: not reported: GET .*files.*HTTP 502/m.test(twoNoStop.out) && /^#20: not reported: GET .*reviews.*HTTP 502/m.test(twoNoStop.out)
    && twoNoStop.posted.length === 2 && twoNoStop.posted.every((s) => s.path.endsWith(OTHER)));
  // A failure recorded on the first pass is still reported when the list that opens the
  // correction pass cannot be read: #20 fails a read, #22 is posted, and the second list answers 500.
  const listDownLater = run(fixture({ several: true, pulls: [lone, forkAt(22, OTHER, 'c2/r')], reviewsOf: { 20: [], 22: [] }, unreadable: [20], listDownAt: [2] }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: the list for the correction pass fails: the failure of the first pass and the failed list are both reported, and the run exits 1',
    listDownLater.status === 1 && /^#20: not reported: GET .*reviews.*HTTP 502/m.test(listDownLater.out)
    && /^not reported: GET .*pulls\?state=open.*HTTP 500/m.test(listDownLater.out) && listDownLater.posted.length === 2);
  const listDownFirst = run(fixture({ several: true, pulls: [lone], reviewsOf: { 20: [] }, listDownAt: [1] }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: the first list failing leaves nothing to report, and the run rejects', listDownFirst.status !== 0 && listDownFirst.posted.length === 0 && /HTTP 500/.test(listDownFirst.out));
  // A failure with no stop on its head is kept too. Two PRs at one head that already shows the
  // right lanes: the first PR's status list is read, the second's answers 502. Nothing would be
  // posted either way, and the head still failed to be read.
  const secondDown = run(fixture({ several: true, pulls: pair, reviewsOf: { 20: [], 21: [] }, seed: waiting, statusesDownAt: [2] }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: the second PR of a head fails its status read with no stop anywhere: the run exits 1 and reports it, and nothing is posted there',
    secondDown.status === 1 && secondDown.posted.length === 0 && /^#21: not reported: GET .*statuses.*HTTP 502/m.test(secondDown.out));
  // ... and it is still there when a later head hits the reserve.
  const downThenStop = run(fixture({ several: true, pulls: [...pair, forkAt(22, OTHER, 'c2/r')], reviewsOf: { 20: [], 21: [], 22: [] }, seed: waiting, statusesDownAt: [2],
    quota: { limit: 1000, remaining: FLOOR + 17 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: that failure is still reported when the next head is the one the reserve stops',
    downThenStop.status === 1 && /not reported: GET .*statuses.*HTTP 502/.test(downThenStop.out) && /::notice::stopped at the request reserve/.test(downThenStop.out)
    && downThenStop.left === FLOOR);
  // Both lanes refused: each refusal is reported.
  const bothRefused = run(fixture({ several: true, pulls: [lone], reviewsOf: { 20: [] }, refuse: [HEAD] }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: GitHub refuses both of a head\'s posts: both refusals are reported, not the first alone',
    bothRefused.status === 1 && (bothRefused.out.match(/^#20: not reported: POST .*HTTP 422/gm) ?? []).length === 2);
  // A failed read counts for the head the PR is at. #20 was listed at one commit and is read at
  // another, whose status list answers 502; the next PR of the listed head is then stopped.
  const movedAndDown = run(fixture({ several: true, pulls: pair, detail: { 20: { ...pair[0], head: { ...pair[0].head, sha: OTHER } } }, reviewsOf: { 20: [], 21: [] }, statusesDownAt: [1],
    quota: { limit: 1000, remaining: FLOOR + 9 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: a status read that failed for a PR which has left the head is not reported against that head',
    movedAndDown.status === 0 && !/not reported/.test(movedAndDown.out) && /::notice::stopped at the request reserve/.test(movedAndDown.out));
  // The same when the stop is in that very batch: the moved PR's status list answers 502 and the
  // second page of its check runs is the request stopped.
  const movedDownSameBatch = run(fixture({ several: true, pulls: [lone], detail: { 20: { ...lone, head: { ...lone.head, sha: OTHER } } }, reviewsOf: { 20: [] },
    checkRuns: fullPage, statusesDownAt: [1], quota: { limit: 1000, remaining: FLOOR + 9 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: nor when the stop lands in the same batch as that failed status read',
    movedDownSameBatch.status === 0 && !/not reported/.test(movedDownSameBatch.out) && /::notice::stopped at the request reserve/.test(movedDownSameBatch.out)
    && movedDownSameBatch.left === FLOOR);
  // The same in the first batch: the reviews answer 502 and the comments are the request stopped.
  const bothFirst = run(fixture({ several: true, pulls: [lone], reviewsOf: { 20: [] }, unreadable: [20], quota: { limit: 1000, remaining: FLOOR + 4 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: a failed review read and a stopped comments read in one batch: both are reported, and the run exits 1',
    bothFirst.status === 1 && bothFirst.posted.length === 0 && bothFirst.left === FLOOR
    && /^#20: not reported: GET .*reviews.*HTTP 502/m.test(bothFirst.out) && /::notice::stopped at the request reserve/.test(bothFirst.out));
  // A failed read that only reads as pending (the check runs, here) is not a failure to report.
  {
    const ok = (value) => ({ status: 'fulfilled', value });
    const no = (reason) => ({ status: 'rejected', reason });
    const stop = new BudgetStop('stopped');
    const thrown = (fn) => { try { fn(); return null; } catch (e) { return e; } };
    const e1 = thrown(() => batch([ok(1), no(new Error('502')), no(stop)]));
    check('batch: a stop among the reads is thrown carrying what failed beside it', e1 instanceof BudgetStop && e1.failed.length === 1 && e1.failed[0].message === '502');
    const e2 = thrown(() => batch([no(new Error('a')), ok(1), no(new Error('b'))]));
    check('batch: with no stop and several failures they are thrown together, none dropped',
      e2 instanceof AggregateError && e2.errors.map((e) => e.message).join() === 'a,b' && e2.message === 'a; b');
    const e2b = thrown(() => batch([ok(1), no(new Error('only'))]));
    check('batch: with no stop and one failure that failure is thrown itself', !(e2b instanceof AggregateError) && e2b.message === 'only');
    const e3 = thrown(() => batch([no(new Error('rules')), no(stop), no(new Error('statuses'))], (i) => i === 2));
    check('batch: only the reads that fail the head are carried', e3 instanceof BudgetStop && e3.failed.map((x) => x.message).join() === 'statuses');
    check('batch: all read, the answers come back', batch([ok(1), ok(2)]).map((r) => r.value).join() === '1,2');
  }

  // A failure before the stop is still a failure: the stop alone is what exits 0.
  const failThenStop = run(fixture({ several: true, pulls: many, reviewsOf: manyReviews, unreadable: [many[0].number], quota: { limit: 1000, remaining: 430 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: a head that failed before the stop still fails the run, and both are reported',
    failThenStop.status === 1 && /^#20: not reported: GET/m.test(failThenStop.out) && /::notice::stopped at the request reserve/.test(failThenStop.out) && failThenStop.left >= FLOOR && failThenStop.refused === 0);

  // Each PR at a head is read itself, after the list. A same-repo code PR, verified by label and
  // comment, shows green; the list still holds the label, and by the read of the PR it is gone.
  const labelled = { ...samePr, number: 9, html_url: 'https://x/pull/9', labels: [{ name: 'verified' }] };
  const labelGone = run(fixture({ several: true, rules: [], pulls: [labelled], detail: { 9: { ...labelled, labels: [] } },
    reviewsOf: { 9: approvedAt(HEAD) }, commentsOf: { 9: [{ user: { login: VERIFIER_LOGIN }, body: `## Verification at ${HEAD}` }] },
    seed: [{ path: `/repos/o/r/statuses/${HEAD}`, context: CONTEXTS.verify, state: 'success', description: `Verified at ${HEAD.slice(0, 7)}` },
      { path: `/repos/o/r/statuses/${HEAD}`, context: CONTEXTS.review, state: 'success', description: `Redline approved ${HEAD.slice(0, 7)}` }] }), { ALL_OPEN: 'true' });
  check('CLI: a label removed after the list and before the PR is read counts: the newer read decides, and verify goes back to pending',
    labelGone.status === 0 && labelGone.posted.some((s) => s.context === CONTEXTS.verify && s.state === 'pending' && /Waiting on the Breaker/.test(s.description)));
  const labelKept = run(fixture({ several: true, rules: [], pulls: [labelled],
    reviewsOf: { 9: approvedAt(HEAD) }, commentsOf: { 9: [{ user: { login: VERIFIER_LOGIN }, body: `## Verification at ${HEAD}` }] },
    seed: [{ path: `/repos/o/r/statuses/${HEAD}`, context: CONTEXTS.verify, state: 'success', description: `Verified at ${HEAD.slice(0, 7)}` },
      { path: `/repos/o/r/statuses/${HEAD}`, context: CONTEXTS.review, state: 'success', description: `Redline approved ${HEAD.slice(0, 7)}` }] }), { ALL_OPEN: 'true' });
  check('CLI: with the label still there the same head needs no post', labelKept.status === 0 && labelKept.posted.length === 0);

  const reached = new Set();
  let runs = 0;
  for (let turn = 1; reached.size < 10 && turn <= 12; turn++, runs++) for (const h of headsOf(budget(turn))) reached.add(h);
  check('CLI: later runs start further round, so every head is reached within a few runs though no run reaches them all',
    reached.size === 10 && runs <= 8);
  const roomy = budget(1, 1000);
  check('CLI: with the allowance to spare the reconciliation reaches every head', roomy.status === 0 && headsOf(roomy).length === 10 && !/::notice::stopped/.test(roomy.out));
  const eventRun = run(fixture({ several: true, pulls: many, reviewsOf: manyReviews, quota: { limit: 1000, remaining: 100 } }), { PR: '20' });
  check('CLI: a run that answers an event is not held to the reserve: it is what the reserve is for',
    eventRun.status === 0 && eventRun.posted.length === 2 && !/::notice::stopped/.test(eventRun.out));
  // One list, eight reads for the first head, and then one request short of its two posts.
  const onePostShort = run(fixture({ several: true, pulls: many.slice(0, 2), reviewsOf: manyReviews, quota: { limit: 1000, remaining: FLOOR + 10 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: one request short of a head\'s two posts, neither lane is posted',
    onePostShort.status === 0 && onePostShort.posted.length === 0 && onePostShort.left === FLOOR + 1 && onePostShort.refused === 0);
  const partway = run(fixture({ several: true, pulls: many.slice(0, 2), reviewsOf: manyReviews, quota: { limit: 1000, remaining: FLOOR + 5 } }), { ALL_OPEN: 'true', RUN_NUMBER: '0' });
  check('CLI: a head that runs out partway through its reads gets no post, and is counted as not done',
    partway.status === 0 && partway.posted.length === 0 && partway.left === FLOOR && partway.refused === 0 && /2 of the 2 heads of pass 1 cut short or not started/.test(partway.out));
  check('rotated starts somewhere else each turn, keeps every item, and leaves a short list alone',
    rotated(['a', 'b', 'c', 'd', 'e'], 1).join('') === 'deabc' && rotated(['a', 'b', 'c', 'd', 'e'], 2).join('') === 'bcdea'
    && [0, 1, 2, 3, 4, 5, 6].every((t) => rotated(['a', 'b', 'c', 'd', 'e'], t).sort().join('') === 'abcde') && rotated(['a'], 9).join('') === 'a');

  const unheard = run(fixture({ several: true, pulls: [forkAt(7, HEAD, 'contributor/r'), forkAt(8, HEAD, 'other/r')],
    reviewsOf: { 7: [{ user: { login: REDLINE_LOGIN }, state: 'APPROVED', commit_id: HEAD, body: 'ok' }], 8: [] },
    seed: [CONTEXTS.verify, CONTEXTS.review].map((context) => ({ path: `/repos/o/r/statuses/${HEAD}`, context, state: 'success',
      description: context === CONTEXTS.verify ? `Required CI passed at ${HEAD.slice(0, 7)}` : `Redline approved ${HEAD.slice(0, 7)}` })) }), { ALL_OPEN: 'true' });
  check('CLI: the backfill per commit takes a green head back to pending for an unreviewed fork PR whose opening was never heard',
    unheard.status === 0 && unheard.posted.map((s) => `${s.context} ${s.state}`).join() === `${CONTEXTS.review} pending`);
}

console.log('\n  main called twice in one process');
{
  // The allowance is each run's own. A reconciliation that stops at the reserve leaves nothing
  // behind for a later call in the same process: a run for one PR, each PR on its own, is not
  // held to a reserve at all, whatever the call before it learned.
  const HEAD2 = 'f'.repeat(40);
  const pr = { state: 'open', number: 7, html_url: 'https://x/pull/7', user: { login: 'contributor' }, labels: [],
    head: { sha: HEAD2, ref: 'fix/x', repo: { full_name: 'contributor/r' } }, base: { ref: 'main' } };
  let left = 0;
  const posted = [];
  const realFetch = globalThis.fetch;
  const realLog = console.log;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const p = u.pathname;
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'x-ratelimit-limit': '1000', 'x-ratelimit-remaining': String(--left) } });
    if (init.method === 'POST') { posted.push(JSON.parse(init.body)); return json({}, 201); }
    if (p.endsWith('/statuses')) return json([...posted].reverse());
    if (Number(u.searchParams.get('page') ?? 1) > 1) return p.endsWith('/check-runs') ? json({ check_runs: [] }) : json([]);
    if (p.endsWith('/pulls')) return json([pr]);
    if (p.endsWith('/check-runs')) return json({ check_runs: [] });
    if (p.includes('/rules/branches/')) return json([]);
    if (/[/]branches[/][^/]+$/.test(p)) return json({ protected: false });
    if (/[/]pulls[/]7$/.test(p)) return json(pr);
    return json([]);
  };
  const lines = [];
  console.log = (...a) => { lines.push(a.join(' ')); };
  let first, second;
  try {
    left = 1000 * QUOTA_RESERVE + 3;
    first = await main({ GITHUB_TOKEN: 't', REPO: 'o/r', ALL_OPEN: 'true', PER_COMMIT: 'true', RUN_NUMBER: '0' }, []);
    const afterFirst = posted.length;
    left = 50;
    second = await main({ GITHUB_TOKEN: 't', REPO: 'o/r', PR: '7' }, []).catch((e) => e);
    console.log = realLog;
    check('a reconciliation that stopped at the reserve exits 0 and posted nothing', first === 0 && afterFirst === 0 && lines.some((l) => /::notice::stopped at the request reserve/.test(l)));
    check('a later run for one PR in the same process is not held to that reserve: it reads and posts', second === 0 && posted.length === 2);
  } finally {
    console.log = realLog;
    globalThis.fetch = realFetch;
  }
}

console.log(`\n  ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
