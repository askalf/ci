// Tests for scripts/redline/post.mjs. Run: node scripts/redline/post.test.mjs
// GitHub is stubbed through ctx.fetch; nothing leaves the machine.

import { deflateRawSync } from 'node:zlib';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseDispatchTitle, pinOnlyPatchSha, callerPin, referencedPin, runFromApi, zipEntry, exitCode, postRun,
  ruleNotYetReviewed, rulePrRun, ruleDispatchRun, ruleNoCiChanges, ruleDispatchOnDefault, rulePinnedOnMain, ruleVerdictMatches,
  baseCallerChoice, CALLER_PATH, BASE_CALLER_COMMITS, plainLine, refusalReasons, commandData, logLine, literal, resultLines,
  readsSinceRun, ruleSmallBase, standingAtHead,
} from './post.mjs';
import { renderCapBody, renderCarriedBody, renderPinApprovalBody, renderSmallApprovalBody, REVIEWER_LOGIN } from './review.mjs';

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { console.log(`  ok   ${name}`); pass++; }
  else { console.log(`  FAIL ${name}`); fail++; }
}

const REPO = 'askalf/demo';
const HEAD = '47536435fb5c9540d8cb36fd26d81e101955b364';
const MAIN = '1111111111111111111111111111111111111111';
/** Commits to redline.yml on the base branch: the copy the run used, and a later one. */
const BASE_AT_RUN = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const BASE_LATER = 'cccccccccccccccccccccccccccccccccccccccc';
const X = '5305beec29bdd65ff79d5b431d8c3a25fe945bb1';
const Y = '34b7875f46525f7899a4e6601fbca4be75443903';
const RUN_ID = 900;
const ART_ID = 77;

const caller = (sha = X, ref = sha, repo = 'askalf/ci') => [
  'name: Redline',
  'jobs:',
  '  review:',
  `    uses: ${repo}/.github/workflows/redline-review.yml@${sha} # main`,
  '    with:',
  `      redline-ref: ${ref}`,
  '      runner-label: redline',
  '',
].join('\n');
const pinPatch = (from, to) => [
  '@@ -1,4 +1,4 @@',
  `-    uses: askalf/ci/.github/workflows/redline-review.yml@${from} # main`,
  `+    uses: askalf/ci/.github/workflows/redline-review.yml@${to} # main`,
  '     with:',
  `-      redline-ref: ${from}`,
  `+      redline-ref: ${to}`,
].join('\n');

/** A zip of one entry; deflated or stored. */
function makeZip(name, text, deflate = true) {
  const data = Buffer.from(text, 'utf8');
  const body = deflate ? deflateRawSync(data) : data;
  const n = Buffer.from(name, 'utf8');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(deflate ? 8 : 0, 8);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(deflate ? 8 : 0, 10);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(n.length, 28);
  central.writeUInt32LE(0, 42);
  const cdOffset = local.length + n.length + body.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + n.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, n, body, central, n, eocd]);
}

const verdict = (over = {}) => ({
  version: 1, repo: REPO, pr: 5, head_sha: HEAD, base_ref: 'main', event: 'APPROVE', body: 'Looks right.',
  comments: [], posted: false, ...over,
});

const prRunRaw = (over = {}) => ({
  id: RUN_ID, run_attempt: 1, display_title: 'Add a thing', path: CALLER_PATH, event: 'pull_request',
  status: 'completed', conclusion: 'success', actor: { login: 'someone' }, triggering_actor: { login: 'someone' },
  head_sha: HEAD, head_branch: 'feature', head_repository: { full_name: REPO }, repository: { full_name: REPO },
  created_at: '2026-11-01T10:00:00Z', pull_requests: [{ number: 5 }],
  referenced_workflows: [{ path: `askalf/ci/.github/workflows/redline-review.yml@${X}`, sha: X }],
  ...over,
});
const dispatchRunRaw = (over = {}) => prRunRaw({
  display_title: `Redline review ${REPO}#5 @ ${HEAD}`, event: 'workflow_dispatch', actor: { login: 'askalf' },
  triggering_actor: { login: 'askalf' }, head_sha: MAIN, head_branch: 'main', pull_requests: [], ...over,
});

const json = (status, body, headers = {}) => ({
  status, ok: status >= 200 && status < 300,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => body, text: async () => JSON.stringify(body),
  arrayBuffer: async () => new ArrayBuffer(0),
});
const bytes = (buf) => ({
  status: 200, ok: true, headers: { get: (k) => (k.toLowerCase() === 'content-length' ? String(buf.length) : null) },
  json: async () => ({}), text: async () => '', arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
});

/**
 * A stub GitHub for one PR. `o` overrides any fact; `o.reviews` may be a list of review lists, one
 * per read, the last repeating, and `o.prs` a list of PR states, one per read, the last repeating.
 * `o.baseCommits` answers the base branch's commits to redline.yml, newest first.
 */
function world(o = {}) {
  const s = {
    run: prRunRaw(), pr: { number: 5, state: 'open', head: { sha: HEAD, repo: { full_name: REPO } }, base: { ref: 'main' }, changed_files: 1 },
    files: [{ filename: 'src/a.js', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' }],
    callerAt: { main: caller(), [HEAD]: caller(), [MAIN]: caller() },
    pinCompare: 'behind', defaultCompare: 'identical', reviews: [[]], verdict: verdict(),
    artifact: { id: ART_ID, name: 'redline-verdict', expired: false, size_in_bytes: 500, workflow_run: { id: RUN_ID, head_sha: (o.run ?? prRunRaw()).head_sha } },
    postStatus: 200, commitPulls: null, failRead: null, prs: null,
    baseCommits: [{ sha: BASE_AT_RUN }],
    ...o,
  };
  s.callerAt = { [BASE_AT_RUN]: s.callerAt.main, ...s.callerAt };
  const calls = [];
  let reviewReads = 0;
  let prReads = 0;
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ url, method, init });
    if (url === 'https://storage.example/zip') return bytes(s.zip ?? makeZip('verdict.json', JSON.stringify(s.verdict)));
    const path = url.replace('https://api.github.com', '');
    if (s.failRead && s.failRead.test(path)) return json(404, { message: 'Not Found' });
    const [p, q = ''] = path.split('?');
    const params = new URLSearchParams(q);
    if (p === `/repos/${REPO}/actions/runs/${RUN_ID}`) return json(200, s.run);
    if (p === `/repos/${REPO}/actions/runs/${RUN_ID}/jobs`) {
      const pages = s.jobPages ?? [s.jobs ?? [{ name: 'review / redline', conclusion: s.run.conclusion }]];
      return json(200, { total_count: s.jobsTotal ?? pages.flat().length, jobs: pages[Number(params.get('page') ?? '1') - 1] ?? [] });
    }
    if (p === `/repos/${REPO}`) return json(200, { default_branch: 'main' });
    if (p === `/repos/${REPO}/pulls/5`) return json(200, s.prs ? s.prs[Math.min(prReads++, s.prs.length - 1)] : s.pr);
    if (p === `/repos/${REPO}/commits` && params.get('path') === CALLER_PATH) {
      return params.get('sha') === s.pr.base.ref && !params.has('until') && Number(params.get('per_page')) === BASE_CALLER_COMMITS ? json(200, s.baseCommits) : json(200, []);
    }
    if (p === `/repos/${REPO}/pulls/5/files`) return json(200, params.get('page') === '1' ? s.files.map((f) => ({ contents_url: `https://api.github.com/repos/${REPO}/contents/${f.filename}?ref=${f.status === 'removed' ? BASE_AT_RUN : s.listedAt ?? HEAD}`, ...f })) : []);
    if (p === `/repos/${REPO}/commits/${s.run.head_sha}/pulls`) return json(200, s.commitPulls ?? []);
    if (p === `/repos/${REPO}/contents/${CALLER_PATH}`) {
      const text = s.callerAt[params.get('ref')];
      return text === undefined ? json(404, {}) : json(200, { encoding: 'base64', content: Buffer.from(text).toString('base64') });
    }
    if (p.startsWith('/repos/askalf/ci/compare/main...')) return json(200, { status: s.pinCompare });
    if (p.startsWith(`/repos/${REPO}/compare/main...`)) return json(200, { status: s.defaultCompare });
    if (p === `/repos/${REPO}/actions/runs/${RUN_ID}/artifacts`) return json(200, { artifacts: s.artifact ? [s.artifact] : [] });
    if (p === `/repos/${REPO}/actions/artifacts/${ART_ID}/zip`) return json(302, {}, { location: 'https://storage.example/zip' });
    if (p === `/repos/${REPO}/pulls/5/reviews` && method === 'GET') {
      if (params.get('page') !== '1') return json(200, []);
      const list = s.reviews[Math.min(reviewReads, s.reviews.length - 1)];
      reviewReads++;
      return json(200, list);
    }
    if (p === `/repos/${REPO}/pulls/5/reviews` && method === 'POST') {
      return json(s.postStatus, s.postStatus === 200 ? { html_url: 'https://github.com/askalf/demo/pull/5#review' } : (s.postAnswer ?? { message: 'nope' }));
    }
    return json(404, { message: `no stub for ${method} ${p}` });
  };
  const ctx = { repo: REPO, runId: String(RUN_ID), readToken: 'read', reviewToken: 'review', fetch, sleep: async () => {}, now: () => 0, log: () => {} };
  return { s, ctx, calls, posts: () => calls.filter((c) => c.method === 'POST') };
}

console.log('\n  parseDispatchTitle');
{
  const t = parseDispatchTitle(`Redline review askalf/ci#12 @ ${HEAD} (re-read)`);
  check('owner/name, PR, head and re-read', t.repo === 'askalf/ci' && t.pr === 12 && t.head === HEAD && t.reread === true);
  check('not a re-read', parseDispatchTitle(`Redline review askalf/ci#12 @ ${HEAD}`).reread === false);
  check('a short sha is no title', parseDispatchTitle('Redline review askalf/ci#12 @ 4753643') === null);
  check('a PR title is no title', parseDispatchTitle('Fix the thing') === null);
}

console.log('\n  pinOnlyPatchSha');
{
  check('a bump of both lines names the new sha', pinOnlyPatchSha(pinPatch(Y, X)) === X);
  check('a bump to two shas is not a pin bump', pinOnlyPatchSha(pinPatch(Y, X).replace(`redline-ref: ${X}`, `redline-ref: ${Y}`)) === null);
  check('any other changed line is not a pin bump', pinOnlyPatchSha(`${pinPatch(Y, X)}\n+    secrets: inherit`) === null);
  check('no patch is not a pin bump', pinOnlyPatchSha(null) === null);
}

console.log('\n  callerPin and referencedPin');
{
  check('a caller pins one repo and sha', JSON.stringify(callerPin(caller())) === JSON.stringify({ repo: 'askalf/ci', uses: X, ref: X }));
  check('two uses lines are no pin', callerPin(caller() + caller()) === null);
  check('a commented uses line is ignored', callerPin(`# uses: askalf/ci/.github/workflows/redline-review.yml@${Y}\n${caller()}`)?.uses === X);
  check('the run\'s one referenced workflow', referencedPin(runFromApi(prRunRaw()))?.sha === X);
  check('a referenced workflow at a branch is no pin', referencedPin(runFromApi(prRunRaw({ referenced_workflows: [{ path: 'askalf/ci/.github/workflows/redline-review.yml@main', sha: X }] }))) === null);
  check('a referenced workflow from another repo is no pin', referencedPin(runFromApi(prRunRaw({ referenced_workflows: [{ path: `evil/ci/.github/workflows/redline-review.yml@${X}`, sha: X }] }))) === null);
  check('two referenced workflows are no pin', referencedPin(runFromApi(prRunRaw({ referenced_workflows: [prRunRaw().referenced_workflows[0], prRunRaw().referenced_workflows[0]] }))) === null);
}

console.log('\n  the rules');
{
  const run = runFromApi(prRunRaw());
  const facts = { repo: REPO, pr: 5, prState: 'open', prHead: HEAD, prHeadRepo: REPO, defaultBranch: 'main', run };
  check('rule 1 holds for the PR\'s own run', rulePrRun(facts) === null);
  check('rule 1 skips a run at an older head', rulePrRun({ ...facts, prHead: Y })?.action === 'skip');
  check('rule 1 skips a fork head', rulePrRun({ ...facts, prHeadRepo: 'fork/demo' })?.action === 'skip');
  check('rule 1 skips a closed PR', rulePrRun({ ...facts, prState: 'closed' })?.action === 'skip');
  const drun = runFromApi(dispatchRunRaw());
  check('dispatch rule 1 holds for askalf\'s dispatch', ruleDispatchRun({ ...facts, run: drun }) === null);
  check('dispatch rule 1 skips anyone else\'s dispatch', ruleDispatchRun({ ...facts, run: { ...drun, triggeringActor: 'mallory' } })?.action === 'skip');
  check('dispatch rule 1 skips a dispatch on another branch', ruleDispatchRun({ ...facts, run: { ...drun, headBranch: 'feature' } })?.action === 'skip');
  check('dispatch rule 1 skips a title for another repo', ruleDispatchRun({ ...facts, run: { ...drun, title: `Redline review askalf/other#5 @ ${HEAD}` } })?.action === 'skip');
  check('dispatch rule 1 allows a fork head', ruleDispatchRun({ ...facts, prHeadRepo: 'fork/demo', run: drun }) === null);
  check('rule 5 skips a reviewed head', ruleNotYetReviewed({ prHead: HEAD, reviewsAtHead: 1 })?.action === 'skip');
  check('rule 5 lets a re-read past an older review', ruleNotYetReviewed({ prHead: HEAD, reviewsAtHead: 1, reviewsSinceRun: 0, reread: true }) === null);
  {
    // The dispatched run was created at 10:00Z (dispatchRunRaw).
    const C = '2026-11-01T10:00:00Z';
    const at = (submitted_at, o = {}) => ({ user: { login: 'sprayberry-redline' }, commit_id: HEAD, state: 'CHANGES_REQUESTED', submitted_at,
      body: `**Verdict: request changes.** The loop skips the last item.\n\nrule:blocking-finding\n\n<!-- redline:head=${HEAD} -->`, ...o });
    const cap = (submitted_at) => at(submitted_at, { body: renderCapBody(8, 8, { commit_id: Y, body: 'The loop skips the last item.' }, HEAD) });
    const hold = (submitted_at) => at(submitted_at, { body: renderCapBody(2, 2, { commit_id: Y, body: 'The loop skips the last item.' }, HEAD, { full: 8 }) });
    check('readsSinceRun: a cap notice posted after the dispatch is not a read', readsSinceRun([cap('2026-11-01T10:00:02Z')], C) === 0);
    check('readsSinceRun: nor is a notice of the hold for a local review', readsSinceRun([hold('2026-11-01T10:00:02Z')], C) === 0);
    check('readsSinceRun: a request for changes after the dispatch is a read, and one in the second it was created',
      readsSinceRun([at('2026-11-01T10:30:00Z')], C) === 1 && readsSinceRun([at(C)], C) === 1);
    check('readsSinceRun: nor is an approval carried to a merge of the base, posted after the dispatch',
      readsSinceRun([at('2026-11-01T10:00:02Z', { state: 'APPROVED', body: renderCarriedBody(Y, 'main', HEAD) })], C) === 0);
    check('readsSinceRun: nor is a deterministic approval of a pin move, posted after the dispatch',
      readsSinceRun([at('2026-11-01T10:00:02Z', { state: 'APPROVED', body: renderPinApprovalBody([Y], HEAD) })], C) === 0);
    check('readsSinceRun: nor is the approval of a small change, posted after the dispatch',
      readsSinceRun([at('2026-11-01T10:00:02Z', { state: 'APPROVED', body: renderSmallApprovalBody({ lines: 3, files: 1, limit: 30, base: { ref: 'main', sha: BASE_AT_RUN } }, HEAD) })], C) === 0);
    check('readsSinceRun: an approval after the dispatch is a read',
      readsSinceRun([at('2026-11-01T10:30:00Z', { state: 'APPROVED', body: '**Verdict: approve.** Fine.' })], C) === 1);
    check('readsSinceRun: reviews from before the dispatch are not counted', readsSinceRun([at('2026-11-01T09:59:59Z'), cap('2026-11-01T09:00:00Z')], C) === 0);
    check('readsSinceRun: a read with the rule line on its own in a finding is still a read',
      readsSinceRun([at('2026-11-01T10:30:00Z', { body: '**Verdict: request changes.** The loop skips the last item.\n\n### 1. Blocking: `a.js:3`\n\n> x\n\nThe comment says\nrule:round-cap\nand nothing reads it.\n\nrule:blocking-finding' })], C) === 1);
    check('readsSinceRun: a read whose summary opens as a notice, with no rule line, is still a read',
      readsSinceRun([at('2026-11-01T10:30:00Z', { body: '**Verdict: request changes.** This pull request has had 3 rounds of requested changes and the cap is 8, so this head is not read.\n\nrule:blocking-finding' })], C) === 1);
    check('readsSinceRun: a time that cannot be read counts the read, and still not the notice',
      readsSinceRun([at('2026-11-01T10:30:00Z'), cap('2026-11-01T10:00:02Z')], 'not a time') === 1 && readsSinceRun([at(undefined)], C) === 1);
  }
  check('rule 2 holds for code only', ruleNoCiChanges({ files: [{ filename: 'src/a.js', status: 'modified' }] }) === null);
  check('rule 2 holds for a pin bump', ruleNoCiChanges({ files: [{ filename: CALLER_PATH, status: 'modified', patch: pinPatch(Y, X) }] }) === null);
  check('rule 2 skips a workflow change', ruleNoCiChanges({ files: [{ filename: '.github/workflows/ci.yml', status: 'modified', patch: '' }] })?.action === 'skip');
  check('rule 2 skips a file renamed out of .github/actions', ruleNoCiChanges({ files: [{ filename: 'x.yml', previousFilename: '.github/actions/a/action.yml', status: 'renamed' }] })?.action === 'skip');
  check('rule 2 waits on an unread file list', ruleNoCiChanges({ files: null })?.action === 'retry');
  check('dispatch rule 2 refuses a commit off the default branch', ruleDispatchOnDefault({ run: drun, defaultBranch: 'main', runOnDefault: 'diverged' })?.action === 'refuse');
  check('dispatch rule 2 holds on the default branch', ruleDispatchOnDefault({ run: drun, defaultBranch: 'main', runOnDefault: 'behind' }) === null);
  const r3 = (o) => rulePinnedOnMain({ run, caller: caller(), where: 'the base branch', pinCompare: 'behind', ...o });
  check('rule 3 holds', r3({}) === null);
  check('rule 3 refuses a caller pinned elsewhere', r3({ caller: caller(Y) })?.action === 'refuse');
  check('rule 3 refuses a split pin', r3({ caller: caller(X, Y) })?.action === 'refuse');
  check('rule 3 refuses a sha off main', r3({ pinCompare: 'diverged' })?.action === 'refuse');
  check('rule 3 refuses a pin patch to another sha', r3({ patch: pinPatch(X, Y) })?.action === 'refuse');
  check('rule 3 waits on an unread caller', r3({ caller: null })?.action === 'retry');
  const r4 = (o = {}, v = verdict()) => ruleVerdictMatches({
    repo: REPO, pr: 5, prHead: HEAD, baseRef: 'main', run,
    artifact: { runId: RUN_ID, headSha: HEAD, expired: false, sizeInBytes: 500 }, verdictText: JSON.stringify(v), ...o,
  });
  check('rule 4 posts the verdict at the head', r4().action === 'post' && r4().review.commit_id === HEAD && r4().review.event === 'APPROVE');
  check('rule 4 refuses REQUEST_CHANGES on a successful run', r4({}, verdict({ event: 'REQUEST_CHANGES', comments: [{ path: 'a', line: 1, side: 'RIGHT', body: 'b', extra: 1 }] })).action === 'refuse');
  {
    const failed = ruleVerdictMatches({ repo: REPO, pr: 5, prHead: HEAD, run: { ...run, conclusion: 'failure' },
      artifact: { runId: RUN_ID, headSha: HEAD, expired: false, sizeInBytes: 500 },
      verdictText: JSON.stringify(verdict({ event: 'REQUEST_CHANGES', comments: [{ path: 'a', line: 1, side: 'RIGHT', body: 'b', extra: 1 }] })) });
    check('rule 4 posts REQUEST_CHANGES on a failed run', failed.action === 'post' && failed.review.event === 'REQUEST_CHANGES' && !('extra' in failed.review.comments[0]));
  }
  check('rule 4 refuses an APPROVE on a failed run', r4({ run: { ...run, conclusion: 'failure' } }).action === 'refuse');
  check('rule 4 refuses a verdict for another head', r4({}, verdict({ head_sha: Y })).action === 'refuse');
  check('rule 4 refuses a verdict for another PR', r4({}, verdict({ pr: 6 })).action === 'refuse');
  check('rule 4 refuses a verdict already posted', r4({}, verdict({ posted: true })).action === 'refuse');
  check('rule 4 refuses an artifact of another run', r4({ artifact: { runId: 1, headSha: HEAD, expired: false, sizeInBytes: 500 } }).action === 'refuse');
  check('rule 4 refuses a missing artifact', r4({ artifact: null }).action === 'refuse');
  check('rule 4 refuses text that is not JSON', r4({ verdictText: '{' }).action === 'refuse');
  // The second lens: its verdict never set the run's conclusion, and it reads only an approved head.
  const asks = verdict({ event: 'REQUEST_CHANGES' });
  check('rule 4, second lens: an approval and a request are both posted from a run that succeeded',
    r4({ lens: 'second' }).action === 'post' && r4({ lens: 'second' }, asks).action === 'post' && r4({ lens: 'second' }, asks).review.event === 'REQUEST_CHANGES');
  check('rule 4, second lens: a run that failed is not one to post, whatever the artifact says',
    r4({ lens: 'second', run: { ...run, conclusion: 'failure' } }).action === 'skip' && r4({ lens: 'second', run: { ...run, conclusion: 'failure' } }, asks).action === 'skip'
    && r4({ lens: 'second', run: { ...run, conclusion: 'cancelled' } }).action === 'skip');
  check('rule 4, second lens: a run with no second artifact is a skip, not a refusal', r4({ lens: 'second', artifact: null }).action === 'skip');
  check('rule 4, second lens: every other check still refuses',
    [r4({ lens: 'second' }, verdict({ head_sha: Y })), r4({ lens: 'second' }, verdict({ pr: 6 })), r4({ lens: 'second' }, verdict({ posted: true })),
      r4({ lens: 'second', artifact: { runId: 1, headSha: HEAD, expired: false, sizeInBytes: 500 } }), r4({ lens: 'second', verdictText: '{' })].every((d) => d.action === 'refuse'));
  check('rule 4 without a lens is unchanged by it: a request on a successful run is still refused', r4({ lens: '' }, asks).action === 'refuse');
}

console.log('\n  baseCallerChoice');
{
  const x = { repo: 'askalf/ci', sha: X };
  const c = (sha, text) => ({ sha, text });
  check('the newest copy that pins X', baseCallerChoice([c('1', caller(Y)), c('2', caller(X)), c('3', caller(X))], x).sha === '2');
  check('a copy that names X with another ref wins over one that pins X', baseCallerChoice([c('1', caller(X)), c('2', caller(X, Y))], x).sha === '2');
  check('a copy that names X twice is judged', baseCallerChoice([c('1', caller(X)), c('2', caller(X) + caller(X))], x).sha === '2');
  check('a commented line naming X is not a copy that names X', baseCallerChoice([c('1', caller(Y)), c('2', `# uses: askalf/ci/.github/workflows/redline-review.yml@${X}\n${caller(Y)}`)], x).sha === '1');
  check('X from another tooling repository is not X', baseCallerChoice([c('1', caller(Y)), c('2', caller(X).replace('askalf/ci/', 'askalf/askalf/'))], x).sha === '1');
  check('no copy names X: the newest copy', baseCallerChoice([c('1', caller(Y)), c('2', caller(Y))], x).sha === '1');
}

console.log('\n  zipEntry');
{
  check('a deflated entry', zipEntry(makeZip('verdict.json', '{"a":1}'), 'verdict.json')?.toString() === '{"a":1}');
  check('a stored entry', zipEntry(makeZip('verdict.json', '{"a":1}', false), 'verdict.json')?.toString() === '{"a":1}');
  check('an absent entry', zipEntry(makeZip('other.json', '{}'), 'verdict.json') === null);
  check('an entry over the cap', zipEntry(makeZip('verdict.json', 'x'.repeat(100)), 'verdict.json', 50) === null);
  check('not a zip', zipEntry(Buffer.from('nope'), 'verdict.json') === null);
}

console.log('\n  postRun, a pull_request run that reviewed nothing');
{
  // A self-hosted caller's pull_request run skips the review job (redline-review.yml): green, no verdict.
  const w = world({ jobs: [{ name: 'review / redline', conclusion: 'skipped' }] });
  const out = await postRun(w.ctx);
  check('is skipped, not failed, and nothing is posted', out.length === 1 && out[0].outcome === 'skipped' && /reviewed nothing/.test(out[0].reason) && w.posts().length === 0);
  check('exit 0', exitCode(out) === 0);
  const empty = world({ jobs: [] });
  check('a run that lists no job at all is the same', (await postRun(empty.ctx))[0].outcome === 'skipped' && empty.posts().length === 0);
  const broken = world({ run: { ...prRunRaw(), conclusion: 'failure' }, jobs: [], artifact: null });
  const brokenOut = await postRun(broken.ctx);
  check('a run that failed with no job (a workflow GitHub could not start) is not taken for a skip', brokenOut[0].outcome === 'refused' && /has no redline-verdict artifact/.test(brokenOut[0].reason));
  const ran = world({ jobs: [{ name: 'review / redline', conclusion: 'skipped' }, { name: 'review / other', conclusion: 'success' }] });
  check('a run with one job that ran is read as before', (await postRun(ran.ctx))[0].outcome === 'posted');
  const skipped100 = Array.from({ length: 100 }, (_, i) => ({ name: `other / ${i}`, conclusion: 'skipped' }));
  const second = world({ jobPages: [skipped100, [{ name: 'review / redline', conclusion: 'success' }]] });
  check('a review job that ran on the second page of jobs is read, not skipped', (await postRun(second.ctx))[0].outcome === 'posted');
  const allSkipped = world({ jobPages: [skipped100, [{ name: 'review / redline', conclusion: 'skipped' }]] });
  check('every page skipped is skipped', (await postRun(allSkipped.ctx))[0].outcome === 'skipped');
  const ten = Array.from({ length: 10 }, () => skipped100);
  check('exactly 1000 skipped jobs is skipped, not failed', (await postRun(world({ jobPages: ten }).ctx))[0].outcome === 'skipped');
  const over = (await postRun(world({ jobPages: ten, jobsTotal: 1001 }).ctx))[0];
  check('more than 1000, none of the first 1000 run, fails and says the rest were not checked', over.outcome === 'failed' && /the first 1000 were skipped and the rest were not checked/.test(over.reason));
  const unread = world({ failRead: /\/runs\/\d+\/jobs/ });
  check('jobs that cannot be listed fail the post', (await postRun(unread.ctx))[0].outcome === 'failed');
}

console.log('\n  postRun, pull_request');
{
  const w = world();
  const out = await postRun(w.ctx);
  check('posts the verdict', out.length === 1 && out[0].outcome === 'posted' && w.posts().length === 1);
  const post = w.posts()[0];
  check('as the reviewer token', post.init.headers.authorization === 'Bearer review');
  check('at the head', JSON.parse(post.init.body).commit_id === HEAD && JSON.parse(post.init.body).event === 'APPROVE');
  check('reads with the read token only', w.calls.filter((c) => c.method === 'GET' && new URL(c.url).host === 'api.github.com').every((c) => c.init.headers.authorization === 'Bearer read'));
  check('the storage download carries no token', !w.calls.find((c) => c.url === 'https://storage.example/zip').init.headers);
  check('exit 0', exitCode(out) === 0);
}
{
  const w = world({ reviews: [[{ user: { login: 'sprayberry-redline' }, commit_id: HEAD, submitted_at: '2026-11-01T10:05:00Z' }]] });
  const out = await postRun(w.ctx);
  check('a reviewed head is skipped, nothing posted', out[0].outcome === 'skipped' && w.posts().length === 0);
}
{
  const w = world({ reviews: [[], [{ user: { login: 'sprayberry-redline' }, commit_id: HEAD, submitted_at: '2026-11-01T10:05:00Z' }]] });
  const out = await postRun(w.ctx);
  check('a review that lands while this one reads stops the post', out[0].outcome === 'skipped' && w.posts().length === 0);
}
{
  const w = world({ run: prRunRaw({ conclusion: 'failure' }) });
  const out = await postRun(w.ctx);
  check('an APPROVE from a failed run is refused, nothing posted', out[0].outcome === 'refused' && w.posts().length === 0 && exitCode(out) === 0);
}
{
  const w = world({ files: [{ filename: '.github/workflows/ci.yml', status: 'modified', patch: '+x' }] });
  const out = await postRun(w.ctx);
  check('a PR that changes CI is skipped for dispatch mode', out[0].outcome === 'skipped' && w.posts().length === 0);
}
{
  const w = world({
    files: [{ filename: CALLER_PATH, status: 'modified', patch: pinPatch(Y, X) }],
    callerAt: { main: caller(Y), [HEAD]: caller(X) },
  });
  const out = await postRun(w.ctx);
  check('a pin bump is judged by the caller at the head', out[0].outcome === 'posted');
}
{
  const w = world({ callerAt: { main: caller(Y) } });
  const out = await postRun(w.ctx);
  check('a run whose pin the base caller does not name is refused', out[0].outcome === 'refused' && w.posts().length === 0);
}
{
  // The run used X; a bump to Y merged on the base branch before this job read the caller.
  const w = world({ callerAt: { main: caller(Y), [BASE_LATER]: caller(Y), [BASE_AT_RUN]: caller(X) }, baseCommits: [{ sha: BASE_LATER }, { sha: BASE_AT_RUN }] });
  const out = await postRun(w.ctx);
  check('a pin bump merged after the run does not refuse its verdict', out[0].outcome === 'posted' && w.posts().length === 1);
  check('every copy in the base branch\'s commits to redline.yml is read, never the base tip by name',
    w.calls.some((c) => c.url.includes(`/contents/${CALLER_PATH}?ref=${BASE_AT_RUN}`)) && w.calls.some((c) => c.url.includes(`/contents/${CALLER_PATH}?ref=${BASE_LATER}`))
    && !w.calls.some((c) => c.url.includes(`/contents/${CALLER_PATH}?ref=main`)));
  check('the history is read with no date filter', w.calls.some((c) => /\/commits\?/.test(c.url) && !c.url.includes('until=')));
}
{
  // A merge after the run brought in a commit to redline.yml dated before the run: by date it is
  // the newest before the run, but it is not the copy the run used. Its order in the list does not matter.
  for (const order of [[BASE_LATER, BASE_AT_RUN], [BASE_AT_RUN, BASE_LATER]]) {
    const w = world({ callerAt: { main: caller(Y), [BASE_LATER]: caller(Y), [BASE_AT_RUN]: caller(X) }, baseCommits: order.map((sha) => ({ sha })) });
    const out = await postRun(w.ctx);
    check(`a caller-changing commit merged later with an older date does not refuse the verdict (${order[0] === BASE_LATER ? 'listed first' : 'listed last'})`,
      out[0].outcome === 'posted' && w.posts().length === 1);
  }
}
{
  const w = world({ callerAt: { main: caller(X), [BASE_LATER]: caller(X), [BASE_AT_RUN]: caller(X, Y) }, baseCommits: [{ sha: BASE_LATER }, { sha: BASE_AT_RUN }] });
  const out = await postRun(w.ctx);
  check('a base copy that names X with another redline-ref refuses, though another pins X in both lines', out[0].outcome === 'refused' && w.posts().length === 0
    && new RegExp(`at the base branch at ${BASE_AT_RUN.slice(0, 7)}`).test(out[0].reason));
}
{
  const w = world({ callerAt: { main: caller(Y), [BASE_LATER]: caller(Y), [BASE_AT_RUN]: caller(Y) }, baseCommits: [{ sha: BASE_LATER }, { sha: BASE_AT_RUN }] });
  const out = await postRun(w.ctx);
  check('no base copy that names the run\'s sha is a refusal', out[0].outcome === 'refused' && w.posts().length === 0);
}
{
  const w = world({ baseCommits: [] });
  const out = await postRun(w.ctx);
  check('no base commit to redline.yml fails the run, nothing posted', out[0].outcome === 'failed' && w.posts().length === 0);
}
{
  const w = world({ failRead: /\/commits\?/ });
  const out = await postRun(w.ctx);
  check('an unread base history fails the run, nothing posted', out[0].outcome === 'failed' && w.posts().length === 0);
}
{
  const w = world({ callerAt: { main: caller(X), [BASE_AT_RUN]: caller(X) }, baseCommits: [{ sha: BASE_LATER }, { sha: BASE_AT_RUN }] });
  const out = await postRun(w.ctx);
  check('one unread base copy fails the run, nothing posted', out[0].outcome === 'failed' && w.posts().length === 0);
}
{
  const pr = { number: 5, state: 'open', head: { sha: HEAD, repo: { full_name: REPO } }, base: { ref: 'main' }, changed_files: 1 };
  const w = world({ prs: [pr, { ...pr, head: { sha: Y, repo: { full_name: REPO } } }] });
  const out = await postRun(w.ctx);
  check('a push while the artifact was read stops the post', out[0].outcome === 'skipped' && /head changed/.test(out[0].reason) && w.posts().length === 0);
  const w2 = world({ prs: [pr, { ...pr, base: { ref: 'release' } }] });
  const out2 = await postRun(w2.ctx);
  check('a base changed while this one read stops the post', out2[0].outcome === 'skipped' && /base changed/.test(out2[0].reason) && w2.posts().length === 0);
  // A small change approval names the base it was measured on; the post holds both its reads to it.
  const measured = { ref: 'main', sha: BASE_AT_RUN };
  const small = verdict({ body: renderSmallApprovalBody({ lines: 3, files: 1, limit: 30, base: measured }, HEAD) });
  const onBase = { ...pr, base: { ...measured } };
  const ws = world({ verdict: small, prs: [onBase, onBase] });
  const outS = await postRun(ws.ctx);
  check('a small change approval is posted while the base is the one it was measured on', outS[0].outcome === 'posted' && ws.posts().length === 1);
  const retargeted = { ...pr, base: { ref: 'feature', sha: BASE_LATER } };
  const wr = world({ verdict: small, pr: retargeted, prs: [retargeted] });
  const outR = await postRun(wr.ctx);
  check('one whose pull request was retargeted after the record was written, before the post read it, is not posted',
    outR[0].outcome === 'refused' && /approves against main, and the PR's base is feature/.test(outR[0].reason) && wr.posts().length === 0);
  const wc = world({ verdict: small, prs: [{ ...pr, base: { ref: 'main', sha: BASE_LATER } }] });
  check('nor one whose base moved to another commit', (await postRun(wc.ctx))[0].outcome === 'skipped' && wc.posts().length === 0);
  const unnamed = verdict({ body: renderSmallApprovalBody({ lines: 3, files: 1, limit: 30, base: measured }, HEAD).replace(/<!-- redline:base=[^>]*-->\n/, '') });
  const wu = world({ verdict: unnamed, prs: [onBase, onBase] });
  const outU = await postRun(wu.ctx);
  check('nor one that names no base: it is refused', outU[0].outcome === 'refused' && /names no base/.test(outU[0].reason) && wu.posts().length === 0);
  check('ruleSmallBase: any other review passes as it is, a small change approval only on its base in every read',
    ruleSmallBase({ review: { event: 'APPROVE', body: '**Verdict: approve.** Fine.' }, bases: [{ ref: 'x' }] }).action === 'post'
    && ruleSmallBase({ review: { event: 'APPROVE', body: small.body }, bases: [measured, measured] }).action === 'post'
    && ruleSmallBase({ review: { event: 'APPROVE', body: small.body }, bases: [measured, { ref: 'main', sha: BASE_LATER }] }).action === 'skip');
  // A small change approval posted on the old base, then a retarget at the same head: the new
  // review's request replaces it, since the old approval no longer stands.
  const REVIEWER = REVIEWER_LOGIN;
  const oldApproval = { id: 1, user: { login: REVIEWER }, state: 'APPROVED', commit_id: HEAD, submitted_at: '2026-11-01T09:00:00Z', body: renderSmallApprovalBody({ lines: 3, files: 1, limit: 30, base: { ref: 'feature', sha: BASE_LATER } }, HEAD) };
  const request = verdict({ event: 'REQUEST_CHANGES', body: '**Verdict: request changes.** The manifest change needs a read.' });
  const wReplace = world({ verdict: request, run: prRunRaw({ conclusion: 'failure' }), pr: onBase, prs: [onBase, onBase], reviews: [[oldApproval]] });
  const outReplace = await postRun(wReplace.ctx);
  check('a request at the head of a small change approval measured on another base is posted in its place',
    outReplace[0].outcome === 'posted' && wReplace.posts().length === 1);
  const sameBase = { ...oldApproval, body: small.body };
  check('standingAtHead: a small change approval keeps out only another small change approval, and only on its own base; any other review keeps out every post',
    standingAtHead([oldApproval], measured, true).length === 0 && standingAtHead([sameBase], measured, true).length === 1
    && standingAtHead([sameBase], measured).length === 0 && standingAtHead([{ ...oldApproval, body: '**Verdict: approve.** Fine.' }], measured).length === 1);
  // A small change approval on this base at the head, and a fresh model read there asking for changes (review.mjs read the head again).
  const wFresh = world({ verdict: request, run: prRunRaw({ conclusion: 'failure' }), pr: onBase, prs: [onBase, onBase], reviews: [[sameBase]] });
  const outFresh = await postRun(wFresh.ctx);
  check('a model\'s request at the head of a small change approval on the same base is posted', outFresh[0].outcome === 'posted' && wFresh.posts().length === 1);
  const wTwice = world({ verdict: small, pr: onBase, prs: [onBase, onBase], reviews: [[], [sameBase]] });
  const outTwice = await postRun(wTwice.ctx);
  check('a small change approval is not posted twice: one on the same base that landed while this run read keeps it out', outTwice[0].outcome === 'skipped' && wTwice.posts().length === 0);
  const w3 = world({ prs: [pr, { ...pr, state: 'closed' }] });
  const out3 = await postRun(w3.ctx);
  check('a PR closed while this one read stops the post', out3[0].outcome === 'skipped' && /state changed/.test(out3[0].reason) && w3.posts().length === 0);
  const w4 = world({ failRead: null });
  const order = (await postRun(w4.ctx), w4.calls.map((c) => `${c.method} ${c.url.replace('https://api.github.com', '').split('?')[0]}`));
  const lastPrRead = order.lastIndexOf(`GET /repos/${REPO}/pulls/5`);
  check('the PR is read again after the artifact, just before the post',
    lastPrRead > order.findIndex((c) => c.includes('/artifacts/')) && order[lastPrRead + 1] === `POST /repos/${REPO}/pulls/5/reviews`);
}
{
  const w = world({ pinCompare: 'ahead' });
  const out = await postRun(w.ctx);
  check('a pin off askalf/ci main is refused', out[0].outcome === 'refused' && w.posts().length === 0);
}
{
  const w = world({ postStatus: 422 });
  const out = await postRun(w.ctx);
  check('a failed post fails the run, sent once', out[0].outcome === 'failed' && w.posts().length === 1 && exitCode(out) === 1);
  check('with no errors list the reason is the status and the message', out[0].reason === 'the post failed: HTTP 422 nope');
}
{
  const w = world({ postStatus: 422, postAnswer: { message: 'Unprocessable Entity', errors: ['Can not approve your own pull request'] } });
  const out = await postRun(w.ctx);
  check("a refused post says GitHub's reason", out[0].outcome === 'failed' && out[0].reason === 'the post failed: HTTP 422 Unprocessable Entity: Can not approve your own pull request' && w.posts().length === 1);
}
{
  check('reasons: strings and objects with a message, joined', refusalReasons({ errors: ['one', { message: 'two' }] }) === ': one; two');
  check('reasons: entries with no text are left out', refusalReasons({ errors: [null, 7, {}, { message: 9 }, '', '  ', 'kept'] }) === ': kept');
  check('reasons: no list, no reasons', refusalReasons({}) === '' && refusalReasons(null) === '' && refusalReasons({ errors: 'x' }) === '' && refusalReasons({ errors: [] }) === '');
  const hostile = refusalReasons({ errors: ['line one\n::error::made up\r\n![x](https://e.example/a) <img src=x> `c` | [l](u)'] });
  check('reasons: one line of printable text, left for the outputs to encode', hostile === ': line one ::error::made up ![x](https://e.example/a) <img src=x> `c` | [l](u)');
  check('reasons: each is bounded, and so is the whole', refusalReasons({ errors: ['a'.repeat(500)] }).length === 2 + 120 && refusalReasons({ errors: Array.from({ length: 50 }, () => 'b'.repeat(100)) }).length === 2 + 300);
  const eleven = Array.from({ length: 11 }, (_, i) => `r${i + 1}`);
  check('reasons: only the first ten entries are read', refusalReasons({ errors: eleven }) === `: ${eleven.slice(0, 10).join('; ')}`);
  check('plainLine: a non-string is empty, text is trimmed and cut', plainLine(undefined, 10) === '' && plainLine({ a: 1 }, 10) === '' && plainLine('  abc\tdef  ', 5) === 'abc d');
}
{
  check('an annotation: a literal %0A stays text, a line break is encoded', commandData('50% of a%0Ab\r\nc') === '50%25 of a%250Ab%0D%0Ac');
  check('a plain log line: one line, and no older-form command in it', logLine('a\r\nb ##[add-mask]x ###[error]y') === 'a b ## [add-mask]x ### [error]y');
  check('the summary: a bare URL is inside a code span', literal('see https://e.example/a') === '` see https://e.example/a `');
  check('the summary: the fence outruns the backticks in the text', literal('a `b` ``c``') === '``` a `b` ``c`` ```');
  check('the summary: a code span is one line', literal('a\r\nb') === '` a b `');
  const refusedPost = { outcome: 'failed', pr: 5, reason: 'the post failed: HTTP 422 Unprocessable Entity: see https://e.example/a %0A::error::made up' };
  const lines = resultLines('askalf/demo', '77', refusedPost);
  check('a failed result is one error annotation whose percent signs are data',
    lines.log === '::error::askalf/demo#5: failed: the post failed: HTTP 422 Unprocessable Entity: see https://e.example/a %250A::error::made up');
  check('and its reason is literal text in the summary',
    lines.summary === 'askalf/demo#5: failed: ` the post failed: HTTP 422 Unprocessable Entity: see https://e.example/a %0A::error::made up `');
  const refused = resultLines('askalf/demo', '77', { outcome: 'refused', pr: 5, reason: 'a\nb' });
  check('a refused result is one warning annotation', refused.log === '::warning::askalf/demo#5: refused: a%0Ab' && refused.summary === 'askalf/demo#5: refused: ` a b `');
  const posted = resultLines('askalf/demo', '77', { outcome: 'posted', pr: 5, reason: 'posted APPROVE at abc1234', url: 'https://github.com/askalf/demo/pull/5#review' });
  check('a posted result keeps its link outside the code span',
    posted.log === 'askalf/demo#5: posted: posted APPROVE at abc1234 https://github.com/askalf/demo/pull/5#review'
    && posted.summary === 'askalf/demo#5: posted: ` posted APPROVE at abc1234 ` https://github.com/askalf/demo/pull/5#review');
  const link = (url) => resultLines('askalf/demo', '77', { outcome: 'posted', pr: 5, reason: 'r', url });
  const none = { log: 'askalf/demo#5: posted: r', summary: 'askalf/demo#5: posted: ` r `' };
  const same = (a, b) => a.log === b.log && a.summary === b.summary;
  check('a link with a line break, or one that ends in one, is left out', same(link('https://github.com/a\n::error::made up'), none) && same(link('https://github.com/a\n'), none));
  check('a link to another host is left out', same(link('https://github.com.e.example/a'), none) && same(link('http://github.com/a'), none) && same(link('https://e.example/github.com/a'), none));
  check('a link carrying markup is left out', same(link('https://github.com/a](https://e.example)'), none) && same(link('https://github.com/a<img src=x>'), none) && same(link('https://github.com/a b'), none));
  check('a link that is not text, or is too long, is left out', same(link({ a: 1 }), none) && same(link(undefined), none) && same(link(`https://github.com/${'a'.repeat(281)}`), none));
  const titled = resultLines('askalf/demo', '77', { outcome: 'skipped', pr: 5, reason: 'run 9 is titled "##[error]made up", which names no review' });
  check('a skipped result cannot carry a command from a title', titled.log === 'askalf/demo#5: skipped: run 9 is titled "## [error]made up", which names no review');
  const skipped = resultLines('askalf/demo', '77', { outcome: 'skipped', pr: 0, reason: 'one\ntwo' });
  check('a result for no pull request names the run, and a plain log line stays one line', skipped.log === 'askalf/demo run 77: skipped: one two' && skipped.summary === 'askalf/demo run 77: skipped: ` one two `');
}
{
  const w = world({ postStatus: 422, postAnswer: { message: 'Unprocessable\nEntity', errors: ['a\nb'] } });
  const out = await postRun(w.ctx);
  check('neither the message nor a reason can add a line to the result', out[0].reason === 'the post failed: HTTP 422 Unprocessable Entity: a b');
}
{
  const w = world({ failRead: /\/contents\// });
  const out = await postRun(w.ctx);
  check('an unread caller fails the run, nothing posted', out[0].outcome === 'failed' && w.posts().length === 0 && exitCode(out) === 1);
}
{
  const w = world({ artifact: null });
  const out = await postRun(w.ctx);
  check('a run with no artifact is refused', out[0].outcome === 'refused' && w.posts().length === 0);
}
{
  const w = world({ run: prRunRaw({ pull_requests: [] }), commitPulls: [{ number: 5, state: 'open', head: { sha: HEAD } }] });
  const out = await postRun(w.ctx);
  check('the PR is found by its commit when the run lists none', out[0].outcome === 'posted' && out[0].pr === 5);
}
{
  const w = world({ run: prRunRaw({ pull_requests: [] }) });
  const out = await postRun(w.ctx);
  check('no open PR at the commit is a skip', out[0].outcome === 'skipped' && out[0].pr === 0);
}
{
  const w = world({ run: prRunRaw({ conclusion: 'cancelled' }) });
  const out = await postRun(w.ctx);
  check('a cancelled run is a skip', out[0].outcome === 'skipped' && w.calls.length === 1);
}
{
  const w = world({ run: prRunRaw({ path: '.github/workflows/other.yml' }) });
  const out = await postRun(w.ctx);
  check('another workflow\'s run is a skip', out[0].outcome === 'skipped');
}
{
  const w = world();
  const out = await postRun({ ...w.ctx, reviewToken: '' });
  check('no reviewer token fails before any read', out[0].outcome === 'failed' && w.calls.length === 0);
}

console.log('\n  postRun, dispatch');
{
  const w = world({ run: dispatchRunRaw() });
  const out = await postRun(w.ctx);
  check('posts askalf\'s dispatched verdict', out[0].outcome === 'posted' && out[0].pr === 5 && w.posts().length === 1);
  check('reads redline.yml at the run\'s commit', w.calls.some((c) => c.url.includes(`/contents/${CALLER_PATH}?ref=${MAIN}`)));
}
{
  const w = world({ run: dispatchRunRaw({ actor: { login: 'mallory' }, triggering_actor: { login: 'mallory' } }) });
  const out = await postRun(w.ctx);
  check('anyone else\'s dispatch is a skip', out[0].outcome === 'skipped' && w.posts().length === 0);
}
{
  const w = world({ run: dispatchRunRaw(), defaultCompare: 'ahead' });
  const out = await postRun(w.ctx);
  check('a dispatch at a commit off the default branch is refused', out[0].outcome === 'refused' && w.posts().length === 0);
}
{
  const w = world({ run: dispatchRunRaw({ display_title: `Redline review ${REPO}#5 @ ${HEAD} (re-read)` }),
    reviews: [[{ user: { login: 'sprayberry-redline' }, commit_id: HEAD, submitted_at: '2026-11-01T09:00:00Z' }]] });
  const out = await postRun(w.ctx);
  check('a re-read posts past a review from before it', out[0].outcome === 'posted');
}
{
  const w = world({ run: dispatchRunRaw({ display_title: `Redline review ${REPO}#5 @ ${HEAD} (re-read)` }),
    reviews: [[{ user: { login: 'sprayberry-redline' }, commit_id: HEAD, submitted_at: '2026-11-01T10:30:00Z' }]] });
  const out = await postRun(w.ctx);
  check('a re-read already answered is a skip', out[0].outcome === 'skipped' && w.posts().length === 0);
}
{
  // The PR's own run reached the cap at the head and posted its notice two seconds after the re-read was dispatched.
  const notice = { user: { login: 'sprayberry-redline' }, commit_id: HEAD, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-01T10:00:02Z',
    body: renderCapBody(8, 8, { commit_id: Y, body: 'The loop skips the last item.' }, HEAD) };
  const reread = () => dispatchRunRaw({ display_title: `Redline review ${REPO}#5 @ ${HEAD} (re-read)` });
  let w = world({ run: reread(), reviews: [[notice]] });
  let out = await postRun(w.ctx);
  check('a re-read posts past a cap notice that landed after it was dispatched', out[0].outcome === 'posted' && w.posts().length === 1);
  w = world({ run: reread(), reviews: [[], [notice]] });
  out = await postRun(w.ctx);
  check('a re-read posts when the notice lands while it reads', out[0].outcome === 'posted' && w.posts().length === 1);
  w = world({ run: reread(), reviews: [[notice, { user: { login: 'sprayberry-redline' }, commit_id: HEAD, state: 'APPROVED', submitted_at: '2026-11-01T10:30:00Z', body: '**Verdict: approve.** Fine.' }]] });
  out = await postRun(w.ctx);
  check('a re-read is still a skip when a read follows the notice', out[0].outcome === 'skipped' && w.posts().length === 0);
}
{
  const w = world({ run: dispatchRunRaw({ display_title: `Redline review ${REPO}#5 @ ${Y}` }) });
  const out = await postRun(w.ctx);
  check('a dispatch for an older head is a skip', out[0].outcome === 'skipped' && w.posts().length === 0);
}
{
  const pr = { number: 5, state: 'open', head: { sha: HEAD, repo: { full_name: REPO } }, base: { ref: 'main' }, changed_files: 1 };
  const w = world({ run: dispatchRunRaw(), prs: [pr, { ...pr, head: { sha: Y, repo: { full_name: REPO } } }] });
  const out = await postRun(w.ctx);
  check('a push while a dispatched verdict was read stops the post', out[0].outcome === 'skipped' && w.posts().length === 0);
}

console.log('\n  redline-post-verdict.yml');
{
  // Two runs for one head finish together: their post jobs must not both pass rule 5 and both post.
  const yml = readFileSync(fileURLToPath(new URL('../../.github/workflows/redline-post-verdict.yml', import.meta.url)), 'utf8');
  const job = yml.slice(yml.indexOf('\n  post:\n'));
  const group = /\n    concurrency:\n      group: (.+)\n      cancel-in-progress: (.+)\n/.exec(job);
  check('the post job waits on the key job', /\n    needs: key\n/.test(job));
  check('the post job alone runs in the environment redline-post, and records no deployment',
    /\n    environment:\n      name: redline-post\n      deployment: false\n/.test(job) && yml.split('environment:').length === 2);
  check('a running post is never cancelled', group?.[2].trim() === 'false');
  {
    const steps = job.split(/\n      - /).slice(1);
    const firstAt = steps.findIndex((s) => s.startsWith('name: Post the verdict\n'));
    const secondAt = steps.findIndex((s) => s.startsWith('name: Post the second lens\'s verdict\n'));
    const first = steps[firstAt] ?? '';
    const second = steps[secondAt] ?? '';
    check('the second verdict is posted after the first, by the same script, only for a caller that names the second account',
      firstAt >= 0 && secondAt === firstAt + 1 && second.includes('run: node .redline/scripts/redline/post.mjs')
      && second.includes("\n        if: ${{ !cancelled() && inputs.second-reviewer-login != '' }}\n"));
    check('it posts as the second account with the second token, and names the lens',
      ['REDLINE_LENS: second', 'REDLINE_REVIEWER_TOKEN: ${{ secrets.second-reviewer-token }}', 'REDLINE_REVIEWER_LOGIN: ${{ inputs.second-reviewer-login }}']
        .every((l) => second.includes(`          ${l}\n`)) && !second.includes('secrets.reviewer-token'));
    check('the first post never sees the second token or the lens', !first.includes('secrets.second-reviewer-token') && !first.includes('inputs.second-reviewer-login') && !first.includes('REDLINE_LENS'));
    check('the second token is an optional secret and the second login defaults to none',
      /\n      second-reviewer-token:\n(?:        .*\n)*?        required: false\n/.test(yml) && /\n      second-reviewer-login:\n(?:        .*\n)*?        required: false\n        default: ''\n        type: string\n/.test(yml));
  }
  check('the group is the repository and the key job\'s head, nothing else',
    group?.[1].trim() === 'redline-post-${{ github.repository }}-${{ needs.key.outputs.head }}');

  // The key step, run as the workflow runs it.
  const lines = yml.split('\n');
  const at = lines.findIndex((l) => l.includes('- name: Name the head the run reviewed'));
  const runAt = lines.findIndex((l, i) => i > at && l.trim() === 'run: |');
  const script = [];
  for (const l of lines.slice(runAt + 1)) { if (l.trim() && !l.startsWith('          ')) break; script.push(l.slice(10)); }
  if (spawnSync('bash', ['-c', 'true']).status !== 0) {
    console.log('  skip the key step run: no bash here');
  } else {
    const d = mkdtempSync(join(tmpdir(), 'post-key-'));
    let n = 0;
    const key = (env) => {
      const out = join(d, `out${n++}`);
      const r = spawnSync('bash', ['-c', script.join('\n')], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: out, RUN_ID: '77', TITLE: '', HEAD_SHA: '', ...env } });
      if (r.status !== 0) return `exit ${r.status}: ${r.stderr}`;
      try { return /^head=(.*)$/m.exec(readFileSync(out, 'utf8'))?.[1] ?? ''; } catch { return ''; }
    };
    const prKey = (head) => key({ EVENT: 'pull_request', HEAD_SHA: head });
    const dispatchKey = (head, reread = false) => key({ EVENT: 'workflow_dispatch', HEAD_SHA: MAIN, TITLE: `Redline review ${REPO}#5 @ ${head}${reread ? ' (re-read)' : ''}` });
    check('a pull_request run, a dispatch and a re-read at one head share one key',
      prKey(HEAD) === HEAD && dispatchKey(HEAD) === HEAD && dispatchKey(HEAD, true) === HEAD);
    check('runs at different heads get different keys, whatever the mode',
      prKey(Y) === Y && dispatchKey(Y) === Y && prKey(HEAD) !== prKey(Y) && dispatchKey(HEAD) !== dispatchKey(Y, true));
    check('two dispatches at one default-branch commit for different heads do not share a key', dispatchKey(HEAD) !== dispatchKey(Y));
    check('a dispatch whose title names no head gets a key of its own',
      key({ EVENT: 'workflow_dispatch', HEAD_SHA: MAIN, TITLE: 'Redline review by hand' }) === 'run-77'
      && key({ EVENT: 'workflow_dispatch', HEAD_SHA: MAIN, TITLE: `Redline review ${REPO}#5 @ ${HEAD} (again)` }) === 'run-77');
    check('a run on another event gets a key of its own', key({ EVENT: 'push', HEAD_SHA: HEAD }) === 'run-77');
    check('a title cannot add lines to the step output',
      key({ EVENT: 'workflow_dispatch', HEAD_SHA: MAIN, TITLE: `Redline review ${REPO}#5 @ ${HEAD}\nhead=evil` }) === 'run-77');
    rmSync(d, { recursive: true, force: true });
  }
}

console.log('\n  the base an approval was given for');
{
  for (const [name, run] of [['pull_request', prRunRaw()], ['dispatched', dispatchRunRaw()]]) {
    for (const [what, v, why] of [['another base', verdict({ base_ref: 'release' }), /release/], ['no base', verdict({ base_ref: undefined }), /no named base/]]) {
      const w = world({ run, verdict: v });
      const out = await postRun(w.ctx);
      check(`a ${name} run's approval that names ${what} is not posted`, out[0].outcome === 'refused' && why.test(out[0].reason) && w.posts().length === 0);
    }
    const ok = world({ run });
    check(`a ${name} run's approval that names the PR's base is posted`, (await postRun(ok.ctx))[0].outcome === 'posted' && ok.posts().length === 1);
  }
  const asks = world({ run: prRunRaw({ conclusion: 'failure' }), verdict: verdict({ event: 'REQUEST_CHANGES', base_ref: undefined }) });
  check('a request for changes that names no base is still posted', (await postRun(asks.ctx))[0].outcome === 'posted');
}

console.log('\n  the head the post\'s file list was read at');
{
  const w = world({ listedAt: '6'.repeat(40) });
  const out = await postRun(w.ctx);
  check('files listed at another head are not judged, and nothing is posted', out[0].outcome === 'failed' && w.posts().length === 0);
}

console.log('\n  removed files in the post\'s file list');
{
  const w = world({ files: [{ filename: 'src/a.js', status: 'removed', patch: '@@ -1 +0,0 @@\n-a' }] });
  check('a pull request that only deletes a file has its verdict posted', (await postRun(w.ctx))[0].outcome === 'posted');
}

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
