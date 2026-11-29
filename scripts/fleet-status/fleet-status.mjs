#!/usr/bin/env node
// Computes fleet review-lane commit statuses from pull-request metadata: one status per lane on
// the PR head, pending while the lane waits, success once it has spoken at the head, failure when
// it said no. Reads labels, comments and reviews; writes statuses.
//
// The rules match the fleet dispatcher's:
//   - A code PR (anything beyond docs, assets and .github config, from a person, on a non-bot
//     branch) is verified first. Where the base branch requires status checks, it is verified
//     when every required check has passed at the head. Elsewhere it needs the `verified` label
//     AND a "## Verification at <sha>" comment by askalf naming the live head.
//   - Redline's verdict counts only at the head. On code, its deterministic low-risk approval is
//     not a verdict.
//   - A fork PR (an outside contributor's) is never verified by a seat. Its code is verified when
//     every required check has passed at the head; where the base branch requires none, fleet/verify
//     stays pending and the operator verifies and merges. Redline's verdict on it is not held for
//     verification.
//
// Reads and writes go through the REST API only: the caller runs this file from actions/fleet-status
// at a pinned commit of this repository, and for a fork PR it must never check out or execute the
// PR's code.
//
// CLI (main(); the action runs it through actions/fleet-status/main.mjs):
//   GITHUB_TOKEN=... REPO=owner/name PR=<number> node fleet-status.mjs [--dry-run]
//   GITHUB_TOKEN=... REPO=owner/name HEAD_REPO=fork/name HEAD_BRANCH=<ref> node fleet-status.mjs
//   GITHUB_TOKEN=... REPO=owner/name HEAD_REPO=owner/name node fleet-status.mjs
//   GITHUB_TOKEN=... REPO=owner/name ALL_OPEN=true node fleet-status.mjs
// The second form is the workflow_run path for a fork head, whose event lists no pull requests.
// The third is the workflow_run path for a run in this repository that names no pull request: a
// fork PR's review relay, whose run GitHub files under this repository and the fork's branch name,
// and the verdict post, which runs on the default branch. Neither says which PR it was for, so
// every open fork PR is computed. The fourth is the backfill: every open same-repo PR, every page.

import { pathToFileURL } from 'node:url';

export const REDLINE_LOGIN = 'sprayberry-redline';
export const VERIFIER_LOGIN = 'askalf';
export const DETERMINISTIC_APPROVAL_MARKER = '**Deterministic approval';
export const CONTEXTS = { verify: 'fleet/verify', review: 'fleet/review' };
const OWN_CONTEXTS = new Set(Object.values(CONTEXTS));
export const FORK_UNVERIFIED = "an outside contributor's PR: the operator verifies and merges";

const BOT_BRANCH = /^(bot\/|release\/|release-v?[0-9]|chore\/release-v?[0-9]|dependabot\/|receipts-)/;
const SCRIPT_EXT = /\.(js|mjs|cjs|ts|mts|cts|py|sh|bash|go|rb|ps1)$/i;

/** A changed path that is not docs, an asset, .github config or .gitattributes. */
export function isCodePath(path) {
  if (/\.(md|svg|png|jpe?g|webp|gif)$/i.test(path)) return false;
  if (/^docs\/.*\.txt$/i.test(path)) return false;
  if (path === '.gitattributes') return false;
  if (path.startsWith('.github/') && !/^\.github\/(actions|scripts)\//.test(path) && !SCRIPT_EXT.test(path)) return false;
  return true;
}

/**
 * Dependabot, or a bot-shaped branch opened by askalf or github-actions: verification-exempt.
 * The branch name alone is not enough, because anyone can name a branch `release-x`. This is
 * the dispatcher's rule: one of our identities AND a bot-shaped branch.
 */
export function isBotPr(author, headRef) {
  if (/^(app\/)?dependabot(\[bot\])?$/i.test(author ?? '')) return true;
  return /^(askalf|(app\/)?github-actions(\[bot\])?)$/i.test(author ?? '') && BOT_BRANCH.test(headRef ?? '');
}

export function needsVerify(facts) {
  if (isBotPr(facts.author, facts.headRef)) return false;
  // More than 100 files: the dispatcher reads the first 100 and fails closed on the rest, so the
  // lanes do the same.
  return facts.files.length > 100 || facts.files.some(isCodePath);
}

/** The label AND the verifier's latest "## Verification at <sha>" comment naming this head. */
export function verifiedAtHead(facts) {
  if (!facts.labels.includes('verified') || !facts.head) return false;
  let at = null;
  for (const c of facts.comments) {
    if (c.login !== VERIFIER_LOGIN) continue;
    const m = /^## Verification at ([0-9a-f]{7,40})/.exec(c.body ?? '');
    if (m) at = m[1];
  }
  return at !== null && facts.head.startsWith(at);
}

const CHECK_WAITING = /^(PENDING|EXPECTED|QUEUED|IN_PROGRESS|WAITING|REQUESTED)$/;
const CHECK_PASSED = /^(SUCCESS|NEUTRAL|SKIPPED)$/;

/**
 * The head's required checks: 'none' (the branch requires none), 'pending' (one has not reported
 * or is still running), 'failed', or 'passed'. `checks` (check runs) and `statuses` (commit
 * statuses) are each in the order GitHub reported them, and the last result per name counts within
 * each. They are kept apart: when both report a required name, both must pass, so a passing check
 * run never hides a failing status of the same name, or the reverse. A required check may name
 * the app that must report it (`app`): then only that app's check runs count, and no commit
 * status does, since the statuses API does not say which app posted one; until that app reports,
 * the check is pending. The lanes this script posts (CONTEXTS) are never CI: once they are
 * required checks themselves, counting them would leave fleet/verify waiting on itself forever.
 * @param {Array<string|{name:string, app?:number|null}>} required
 * @param {Array<{name:string, state:string, app?:number|null}>} checks
 * @param {Array<{name:string, state:string}>} [statuses]
 */
export function requiredCiState(required, checks, statuses = []) {
  required = required.map((r) => (typeof r === 'string' ? { name: r, app: null } : { name: r.name, app: r.app ?? null }))
    .filter((r) => !OWN_CONTEXTS.has(r.name));
  if (!required.length) return 'none';
  const lastOf = (list) => {
    const last = new Map();
    for (const c of list) if (c.name) last.set(c.name, String(c.state ?? '').toUpperCase());
    return last;
  };
  const anyApp = [lastOf(checks), lastOf(statuses)];
  let pending = false;
  for (const { name: r, app } of required) {
    const sources = app === null ? anyApp : [lastOf(checks.filter((c) => (c.app ?? null) === app))];
    const states = sources.filter((m) => m.has(r)).map((m) => m.get(r));
    if (!states.length) { pending = true; continue; }
    if (states.some((s) => s !== '' && !CHECK_WAITING.test(s) && !CHECK_PASSED.test(s))) return 'failed';
    if (states.some((s) => s === '' || CHECK_WAITING.test(s))) pending = true;
  }
  return pending ? 'pending' : 'passed';
}

/** Redline's latest verdict review, or null. On code, its deterministic approval does not count. */
export function redlineVerdict(facts, code) {
  let v = null;
  for (const r of facts.reviews) {
    if (r.login !== REDLINE_LOGIN) continue;
    if (r.state !== 'APPROVED' && r.state !== 'CHANGES_REQUESTED') continue;
    if (code && (r.body ?? '').startsWith(DETERMINISTIC_APPROVAL_MARKER)) continue;
    v = r;
  }
  return v;
}

/** The newest status per context. GitHub lists a commit's statuses newest first. */
export function latestByContext(statuses) {
  const out = new Map();
  for (const s of statuses) {
    if (!out.has(s.context)) out.set(s.context, { state: s.state, description: s.description ?? '' });
  }
  return out;
}

/** The statuses in `want` that the head does not already show exactly (state and description). */
export function statusesToPost(want, have) {
  return want.filter((s) => {
    const h = have.get(s.context);
    return !h || h.state !== s.state || h.description !== s.description;
  });
}

/**
 * The open PRs, in `pulls` (from `GET /pulls?head=owner:branch`), whose head is `headRepo`'s
 * branch. The head filter matches the owner, not the repository, so the repository is checked too.
 * @param {Array<{number:number, state?:string, head?:{repo?:{full_name?:string}|null}}>} pulls
 * @param {string} headRepo
 */
export function prsFromHead(pulls, headRepo) {
  return pulls.filter((p) => (p.state ?? 'open') === 'open' && p.head?.repo?.full_name === headRepo).map((p) => p.number);
}

/**
 * The open PRs in `pulls` whose head is not in `repo`: the fork PRs. A deleted fork leaves
 * head.repo null, and that is still not this repository.
 * @param {Array<{number:number, state?:string, head?:{repo?:{full_name?:string}|null}}>} pulls
 * @param {string} repo
 */
export function forkPrs(pulls, repo) {
  return pulls.filter((p) => (p.state ?? 'open') === 'open' && p.head?.repo?.full_name !== repo).map((p) => p.number);
}

const WORST_FIRST = { failure: 0, pending: 1, success: 2 };

/**
 * One set of lanes for a head that several open PRs share. A commit status sits on the commit, not
 * on a PR, so those PRs show the same statuses, while reviews and labels belong to each PR. Per
 * context the least favourable lane stands (failure, then pending, then success): no PR at the head
 * shows a green lane that is not its own. Among equals the first PR's stands, so pass the PRs'
 * lanes in a fixed order.
 * @param {Array<Array<{context:string, state:string, description:string}>>} wants each PR's lanes
 */
export function sharedLanes(wants) {
  const out = new Map();
  for (const want of wants) {
    for (const s of want) {
      const has = out.get(s.context);
      if (!has || WORST_FIRST[s.state] < WORST_FIRST[has.state]) out.set(s.context, s);
    }
  }
  return [...out.values()];
}

/**
 * Every row across pages. `page(n)` returns page n's rows; a page shorter than `size` is the last.
 * @param {(n: number) => Promise<unknown[]>} page
 */
export async function collectPages(page, size = 100) {
  const out = [];
  for (let n = 1; ; n++) {
    const rows = await page(n);
    out.push(...rows);
    if (rows.length < size) return out;
  }
}

const short = (sha) => (sha ?? '').slice(0, 7);
const fit = (s) => (s.length <= 140 ? s : `${s.slice(0, 137)}...`);

/**
 * The two statuses for a PR, from what GitHub says about it.
 * @param {{head:string, headRef:string, author:string, fork?:boolean, files:string[], labels:string[],
 *          reviews:Array<{login:string,state:string,commitId:string,body:string}>,
 *          comments:Array<{login:string,body:string}>, requiredCi?:'none'|'pending'|'failed'|'passed'}} facts
 * @returns {Array<{context:string, state:'pending'|'success'|'failure', description:string}>}
 */
export function laneStatuses(facts) {
  const h = short(facts.head);
  const code = needsVerify(facts);
  const ci = facts.requiredCi ?? 'none';
  const fork = facts.fork === true;
  // No seat verifies a fork: only required CI passing at its head can, never the label and comment.
  const verified = code && (ci === 'passed' || (ci === 'none' && !fork && verifiedAtHead(facts)));
  const out = [];

  out.push(!code
    ? { context: CONTEXTS.verify, state: 'success', description: 'Not required: docs, assets, .github config or a bot branch' }
    : verified
      ? { context: CONTEXTS.verify, state: 'success', description: ci === 'passed' ? `Required CI passed at ${h}` : `Verified at ${h}` }
      : ci === 'failed'
        ? { context: CONTEXTS.verify, state: 'failure', description: `A required check failed at ${h}` }
        : ci === 'pending'
          ? { context: CONTEXTS.verify, state: 'pending', description: `Waiting on required CI at ${h}` }
          : fork
            ? { context: CONTEXTS.verify, state: 'pending', description: FORK_UNVERIFIED }
            : { context: CONTEXTS.verify, state: 'pending', description: `Waiting on the Breaker to verify ${h}` });

  // Redline reads a fork without waiting on verification, so its verdict there stands alone.
  const gated = code && !verified && !fork;
  const rv = redlineVerdict(facts, code);
  if (gated) {
    out.push({ context: CONTEXTS.review, state: 'pending', description: `Redline reads ${h} once it is verified` });
  } else if (rv && rv.commitId === facts.head) {
    out.push(rv.state === 'APPROVED'
      ? { context: CONTEXTS.review, state: 'success', description: `Redline approved ${h}` }
      : { context: CONTEXTS.review, state: 'failure', description: `Redline requested changes at ${h}` });
  } else {
    const was = rv ? ` (its last verdict was on ${short(rv.commitId)})` : '';
    out.push({ context: CONTEXTS.review, state: 'pending', description: `Waiting on Redline at ${h}${was}` });
  }


  return out.map((s) => ({ ...s, description: fit(s.description) }));
}

// CLI
async function gh(path, token, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: HTTP ${res.status} ${await res.text()}`);
  return res;
}

function ghAll(path, token) {
  return collectPages(async (n) => (await gh(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${n}`, token)).json());
}

/**
 * The CLI, and the action's step through actions/fleet-status/main.mjs. `env` holds GITHUB_TOKEN,
 * REPO and one of PR, HEAD_REPO with HEAD_BRANCH, HEAD_REPO equal to REPO, or ALL_OPEN=true;
 * DRY_RUN=true and TARGET_URL are optional. Resolves to the exit code; a GitHub error rejects.
 * @param {Record<string, string|undefined>} env
 * @param {string[]} args
 */
export async function main(env = process.env, args = process.argv.slice(2)) {
  const { GITHUB_TOKEN: token, REPO: repo, PR: prArg, HEAD_REPO: headRepo, HEAD_BRANCH: headBranch, TARGET_URL: targetUrl } = env;
  const dryRun = args.includes('--dry-run') || env.DRY_RUN === 'true';
  const allOpen = env.ALL_OPEN === 'true';
  const fromFork = Boolean(headRepo && headBranch && headRepo !== repo);
  const hasPr = /^\d+$/.test(prArg ?? '');
  // A run in this repository that names no PR: see the header. A PR number, where there is one,
  // wins, and a PR input that is not a number is a mistake, never a reason to read every fork PR.
  const everyFork = Boolean(repo) && !allOpen && (prArg ?? '').trim() === '' && headRepo === repo;
  if (!token || !repo || (!allOpen && !fromFork && !everyFork && !hasPr)) {
    console.error('usage: GITHUB_TOKEN=... REPO=owner/name (PR=<number> | HEAD_REPO=fork/name HEAD_BRANCH=<ref> | HEAD_REPO=owner/name | ALL_OPEN=true) node fleet-status.mjs [--dry-run]');
    return 2;
  }

  /**
   * Everything the lanes depend on, read fresh, and the head's statuses as listed (newest first).
   * Null when the PR is closed. The reads go in two parallel rounds, one per thing they need: the
   * PR number, then the PR's base branch and head. A status job's time is mostly these round trips.
   */
  async function readFacts(pr) {
    const [p, files, reviews, comments] = await Promise.all([
      gh(`/repos/${repo}/pulls/${pr}`, token).then((r) => r.json()),
      ghAll(`/repos/${repo}/pulls/${pr}/files`, token),
      ghAll(`/repos/${repo}/pulls/${pr}/reviews`, token),
      ghAll(`/repos/${repo}/issues/${pr}/comments`, token),
    ]);
    if (p.state !== 'open') { console.log(`#${pr} is ${p.state}; nothing to report`); return null; }
    // Settled, not all: a failed read is judged where it is used, and never cuts the others short.
    // The check runs are read before it is known whether any check is required; a fleet branch
    // requires its own lanes, so they are nearly always needed, and waiting for the rules first
    // would add a round trip.
    const base = encodeURIComponent(p.base.ref);
    const [rulesRead, branchRead, statusesRead, runsRead] = await Promise.allSettled([
      gh(`/repos/${repo}/rules/branches/${base}?per_page=100`, token).then((r) => r.json()),
      gh(`/repos/${repo}/branches/${base}`, token).then((r) => r.json()),
      ghAll(`/repos/${repo}/commits/${p.head.sha}/statuses`, token),
      collectPages(async (n) =>
        (await (await gh(`/repos/${repo}/commits/${p.head.sha}/check-runs?per_page=100&page=${n}`, token)).json()).check_runs ?? []),
    ]);
    // Unreadable rules or checks count as pending, as the dispatcher waits on them; neither can
    // turn fleet/verify green. A branch requires checks two ways, and both count: rulesets, and
    // classic branch protection, whose enforced contexts the branch itself lists. A protected
    // branch that shows no protection to read is unreadable. Each required check keeps the app
    // that must report it (a ruleset's integration_id, classic protection's app_id; none, or -1,
    // is any app). Classic protection's contexts list repeats its checks without the app, so it
    // is read only when there are no checks.
    let required = null;
    try {
      if (rulesRead.status === 'rejected' || branchRead.status === 'rejected') throw new Error('unreadable');
      const rules = rulesRead.value;
      const branch = branchRead.value;
      if (!Array.isArray(rules) || typeof branch?.protected !== 'boolean' || (branch.protected && !branch.protection)) throw new Error('unreadable');
      const appOf = (id) => (typeof id === 'number' && id !== -1 ? id : null);
      const rsc = branch.protection?.enabled && branch.protection.required_status_checks?.enforcement_level !== 'off'
        ? branch.protection.required_status_checks : null;
      const classic = !rsc ? []
        : rsc.checks?.length ? rsc.checks.map((c) => ({ name: c.context, app: appOf(c.app_id) }))
          : (rsc.contexts ?? []).map((name) => ({ name, app: null }));
      const ruled = rules.filter((r) => r.type === 'required_status_checks')
        .flatMap((r) => (r.parameters?.required_status_checks ?? []).map((c) => ({ name: c.context, app: appOf(c.integration_id) })));
      const seen = new Set();
      required = [...ruled, ...classic].filter((r) => { const k = `${r.name}\n${r.app}`; return !seen.has(k) && seen.add(k); });
    } catch { required = null; }
    let requiredCi = required === null ? 'pending' : 'none';
    if (required?.length) {
      if (statusesRead.status === 'rejected' || runsRead.status === 'rejected') requiredCi = 'pending';
      else {
        const statuses = [...statusesRead.value].reverse().map((s) => ({ name: s.context, state: s.state }));
        const checks = [...runsRead.value].sort((a, b) => a.id - b.id)
          .map((c) => ({ name: c.name, state: c.status === 'completed' ? (c.conclusion ?? '') : c.status, app: c.app?.id ?? null }));
        requiredCi = requiredCiState(required, checks, statuses);
      }
    }
    return {
      url: p.html_url,
      statuses: statusesRead,
      facts: {
        head: p.head.sha,
        headRef: p.head.ref,
        author: p.user?.login ?? '',
        // A deleted fork leaves head.repo null; that is still not this repository.
        fork: p.head?.repo?.full_name !== repo,
        files: files.map((f) => f.filename),
        labels: (p.labels ?? []).map((l) => l.name),
        reviews: reviews.map((r) => ({ login: r.user?.login ?? '', state: r.state, commitId: r.commit_id ?? '', body: r.body ?? '' })),
        comments: comments.map((c) => ({ login: c.user?.login ?? '', body: c.body ?? '' })),
        requiredCi,
      },
    };
  }

  // A fork head's workflow_run event lists no pull requests, so they are found by the head branch.
  // The backfill reads every open PR and keeps the same-repo ones: a fork's lanes follow its own
  // events, and a run in this repository that names no PR is one of them, so it keeps the fork PRs.
  // `listed` keeps the head each listed PR was at, for a PR that then cannot be read.
  const listed = new Map();
  const list = async (query, pick) => {
    const pulls = await ghAll(`/repos/${repo}/pulls?state=open${query}`, token);
    for (const p of pulls) if (p.head?.sha) listed.set(p.number, p.head.sha);
    return pick(pulls).sort((a, b) => a - b);
  };
  const prs = allOpen
    ? await list('', (pulls) => prsFromHead(pulls, repo))
    : fromFork
      ? await list(`&head=${encodeURIComponent(`${headRepo.split('/')[0]}:${headBranch}`)}`, (pulls) => prsFromHead(pulls, headRepo))
      : everyFork
        ? await list('', (pulls) => forkPrs(pulls, repo))
        : [Number(prArg)];
  if (!prs.length) {
    console.log(allOpen ? 'no open same-repo PR; nothing to report'
      : everyFork ? 'no open fork PR; nothing to report' : `no open PR from ${headRepo}:${headBranch}; nothing to report`);
  }

  // Post, then read everything again and correct what differs. Another run can read older data
  // and post after this one; the run that acts last re-reads after its own writes, so what stays
  // on the head matches data at least as new as anything posted. Three passes bound a busy PR;
  // the next event covers anything after that. What the head shows is the statuses list read with
  // the facts; a write between that read and this run's post is what the next pass corrects.
  //
  // With several PRs, each pass reads them all and posts per head, not per PR: PRs at one head
  // share its statuses (sharedLanes), so the order they are listed in decides nothing. One PR that
  // cannot be read or posted to does not stop the others: it is named at the end and the run
  // fails. A head it was listed at gets no post from the PRs beside it, since its lanes are not
  // known. A run for one PR fails on its first error, as before.
  const several = prs.length > 1;
  const failed = new Map();
  const fail = (numbers, err) => {
    if (!several) throw err;
    for (const n of numbers) failed.set(n, err instanceof Error ? err.message : String(err));
  };
  let waiting = prs;
  for (let pass = 1; pass <= 3 && waiting.length; pass++) {
    const heads = new Map();
    const unread = new Set();
    for (const pr of waiting) {
      let read = null;
      try { read = await readFacts(pr); } catch (err) { fail([pr], err); if (listed.has(pr)) unread.add(listed.get(pr)); }
      if (!read) continue;
      if (!heads.has(read.facts.head)) heads.set(read.facts.head, []);
      heads.get(read.facts.head).push({ pr, read });
    }
    waiting = [];
    for (const [head, at] of heads) {
      const numbers = at.map((a) => a.pr);
      const want = sharedLanes(at.map((a) => laneStatuses(a.read.facts)));
      if (pass === 1) {
        if (several) console.log(numbers.map((n) => `#${n}`).join(', '));
        for (const s of want) console.log(`${s.context.padEnd(18)} ${s.state.padEnd(8)} ${s.description}`);
      }
      if (dryRun) continue;
      if (unread.has(head)) { fail(numbers, new Error(`a PR at ${short(head)} could not be read, so its lanes are not known`)); continue; }
      try {
        const { statuses, url } = at[0].read;
        if (statuses.status === 'rejected') throw statuses.reason;
        const todo = statusesToPost(want, latestByContext(statuses.value));
        if (!todo.length) continue;
        if (pass > 1) console.log(`pass ${pass}: correcting ${todo.map((s) => s.context).join(', ')}`);
        // One context each, so the order of the posts does not matter.
        await Promise.all(todo.map((s) => gh(`/repos/${repo}/statuses/${head}`, token, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...s, target_url: targetUrl || url }),
        })));
        waiting.push(...numbers);
      } catch (err) { fail(numbers, err); }
    }
  }
  for (const [n, why] of failed) console.error(`#${n}: not reported: ${why}`);
  return failed.size ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
