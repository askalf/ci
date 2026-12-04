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
//   GITHUB_TOKEN=... REPO=owner/name PR=<number> [PER_COMMIT=true [FORMER_HEAD=<sha>]] node fleet-status.mjs [--dry-run]
//   GITHUB_TOKEN=... REPO=owner/name HEAD_REPO=fork/name HEAD_BRANCH=<ref> node fleet-status.mjs
//   GITHUB_TOKEN=... REPO=owner/name HEAD_REPO=owner/name node fleet-status.mjs
//   GITHUB_TOKEN=... REPO=owner/name ALL_OPEN=true node fleet-status.mjs
// The second form is the workflow_run path for a fork head, whose event lists no pull requests.
// The third is the workflow_run path for a run in this repository that names no pull request: a
// fork PR's review relay, whose run GitHub files under this repository and the fork's branch name,
// and the verdict post, which runs on the default branch. Neither says which PR it was for, so
// every open fork PR is chosen. The fourth is the backfill: every open same-repo PR, every page,
// and with PER_COMMIT every open PR, a fork's included.
//
// A status sits on a commit, not on a PR. With PER_COMMIT=true the run reports commits: the PRs it
// was run for choose the heads, and each head's lanes come from every open PR at it (sharedLanes).
// A PR that arrives at a head or leaves one changes what the PRs there show, so that is only right
// where the caller hears those events: a PR opening, reopening, closing and being pushed to. A PR
// that leaves has the head it left computed too: FORMER_HEAD is the head a push moved it from, and
// a named PR that has closed gives the head it closed at. Without PER_COMMIT each PR is computed
// on its own and the last one computed stands at a shared head, which is what a caller that does
// not hear those events gets; every form above takes PER_COMMIT.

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

/**
 * Whether GitHub Actions holds a workflow run at the head for a maintainer's approval: one of its
 * check suites there completed as action_required, the hold GitHub puts on an outside contributor's
 * runs until a maintainer approves them. Only the hold itself: a held suite can belong to another
 * event than the pull request's own runs (a review's, say), so it does not tell why a required check
 * has not reported, and the lanes do not say it does. Pure.
 * @param {Array<{app:string, status:string, conclusion:string|null}>} suites
 */
export function actionsRunHeld(suites) {
  return suites.some((s) => s.app === 'github-actions' && s.status === 'completed' && s.conclusion === 'action_required');
}

/** fleet/verify's wait on required CI at a head, with the hold beside it when one is known. */
const ciWait = (h, held) => (held ? `Waiting on required CI at ${h}; a workflow run there is held for a maintainer's approval` : `Waiting on required CI at ${h}`);

/**
 * For a run that does not read the head's check suites (the backfill), where whether a run is held
 * is not known: a hold the head's fleet/verify already names beside the same wait is kept, not
 * taken back. Every other lane is as computed. Pure.
 * @param {Array<{context:string, state:string, description:string}>} want
 * @param {Map<string, {state:string, description:string}>} have
 * @param {string} head
 */
export function keepHeldNote(want, have, head) {
  const h = short(head);
  const now = have.get(CONTEXTS.verify);
  const kept = now?.state === 'pending' && now.description === fit(ciWait(h, true));
  return want.map((s) => (kept && s.context === CONTEXTS.verify && s.state === 'pending' && s.description === ciWait(h, false)
    ? { ...s, description: now.description } : s));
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
 * The open PRs, in `pulls` (the repository's open PRs), whose head is in `headRepo` and, when
 * `headBranch` is given, is that branch.
 * @param {Array<{number:number, state?:string, head?:{ref?:string, repo?:{full_name?:string}|null}}>} pulls
 * @param {string} headRepo
 * @param {string} [headBranch]
 */
export function prsFromHead(pulls, headRepo, headBranch) {
  return pulls.filter((p) => (p.state ?? 'open') === 'open' && p.head?.repo?.full_name === headRepo
    && (headBranch === undefined || p.head?.ref === headBranch)).map((p) => p.number);
}

/**
 * `items` starting somewhere else each turn, wrapping round. The reconciliation stops when it
 * nears the request allowance, and keeps nothing from one run to the next, so the start moves by
 * the golden ratio of the list each turn: successive starts spread evenly, and a head past where
 * one run stopped is early in a run soon after, however many heads a run gets through.
 * @param {string[]} items in a fixed order
 * @param {number} turn a number that grows by one each run
 */
export function rotated(items, turn) {
  if (items.length < 2) return [...items];
  const start = Math.floor(((turn * 0.6180339887498949) % 1) * items.length);
  return [...items.slice(start), ...items.slice(0, start)];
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
 *          comments:Array<{login:string,body:string}>, requiredCi?:'none'|'pending'|'failed'|'passed',
 *          approvalHeld?:boolean}} facts
 * @returns {Array<{context:string, state:'pending'|'success'|'failure', description:string}>}
 */
export function laneStatuses(facts) {
  const h = short(facts.head);
  const code = needsVerify(facts);
  const ci = facts.requiredCi ?? 'none';
  const fork = facts.fork === true;
  // Pending required CI at a head where GitHub holds a workflow run for a maintainer's approval
  // (actionsRunHeld): fleet/verify names the hold beside the wait, as a fact seen at the head, not as
  // the reason the required checks have not reported.
  const held = ci === 'pending' && facts.approvalHeld === true;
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
          ? { context: CONTEXTS.verify, state: 'pending', description: ciWait(h, held) }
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
/**
 * The token's hourly request allowance, as far as this run knows it: every answer from GitHub
 * carries the limit and what is left, and each request sent takes one off before its answer is
 * in, so requests made together are all counted. `held` is set for the reconciliation alone.
 */
const quota = { limit: null, remaining: null, held: false };
/**
 * The share of the hourly allowance a reconciliation leaves alone. A repository's workflow token
 * has one allowance for everything that runs in the hour (1,000 requests, as GitHub documents it),
 * and the status jobs that answer events draw on it too: a sweep that spent it would stop them.
 */
export const QUOTA_RESERVE = 0.4;
/**
 * The reconciliation has reached the reserve: not a failed read, and nothing more is sent.
 * `failed` holds what did fail among the requests sent with the one that was stopped: a stop is
 * reported beside a failure, never in place of one.
 */
export class BudgetStop extends Error {
  /** @param {string} message @param {unknown[]} [failed] */
  constructor(message, failed = []) { super(message); this.failed = failed; }
}

/**
 * The values of a batch of reads sent together, once every one of them has an answer. With none
 * stopped at the reserve, a failure among them is thrown: the one, or an AggregateError of them
 * all when there are several, so none is dropped. With one stopped, the stop is thrown carrying
 * the failures: a stop cut the batch short, and a request of it that GitHub refused is still a
 * failure of this run.
 * @param {PromiseSettledResult<unknown>[]} settled
 * @param {(i: number) => boolean} [fatal] which reads fail the batch when they fail; all by default
 */
export function batch(settled, fatal = () => true) {
  const stop = settled.find((r) => r.status === 'rejected' && r.reason instanceof BudgetStop)?.reason;
  const failed = settled.filter((r, i) => r.status === 'rejected' && !(r.reason instanceof BudgetStop) && fatal(i)).map((r) => r.reason);
  if (stop) throw new BudgetStop(stop.message, [...stop.failed, ...failed]);
  if (failed.length === 1) throw failed[0];
  if (failed.length) throw new AggregateError(failed, failed.map((e) => (e instanceof Error ? e.message : String(e))).join('; '));
  return settled;
}

/** Each failure in what a read threw: the errors of an AggregateError, or the one error. */
const eachFailure = (err) => (err instanceof AggregateError ? err.errors : [err]);

async function gh(path, token, init = {}) {
  // Held to the reserve on every request of the run: a list, a page, a read or a post, on any pass.
  if (quota.held && quota.limit !== null && quota.remaining <= quota.limit * QUOTA_RESERVE) throw new BudgetStop(`${init.method ?? 'GET'} ${path}: not sent, the request reserve is reached`);
  if (quota.remaining !== null) quota.remaining--;
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(init.headers ?? {}) },
  });
  // An answer can arrive after a later request was sent, so the lower of the two counts stands.
  const [limit, remaining] = ['x-ratelimit-limit', 'x-ratelimit-remaining'].map((h) => res.headers?.get?.(h));
  if (/^\d+$/.test(limit ?? '') && /^\d+$/.test(remaining ?? '')) {
    quota.remaining = quota.remaining === null || quota.limit !== Number(limit) ? Number(remaining) : Math.min(quota.remaining, Number(remaining));
    quota.limit = Number(limit);
  }
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: HTTP ${res.status} ${await res.text()}`);
  return res;
}

function ghAll(path, token) {
  return collectPages(async (n) => (await gh(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${n}`, token)).json());
}

/**
 * The CLI, and the action's step through actions/fleet-status/main.mjs. `env` holds GITHUB_TOKEN,
 * REPO and one of PR, HEAD_REPO with HEAD_BRANCH, HEAD_REPO equal to REPO, or ALL_OPEN=true;
 * PER_COMMIT=true, FORMER_HEAD (with PER_COMMIT), DRY_RUN=true and TARGET_URL are optional.
 * Resolves to the exit code: 0, 2 for a usage error, or 1 when a run that was not for one named
 * PR could not report some of what it chose (the PRs are named on stderr and the rest are still
 * reported). It rejects when the list of open PRs cannot be read; when a named PR cannot be looked
 * up (a number that names no pull request is GitHub's 404) or is open while two lists of the open
 * PRs do not hold it; and, in a run for one named PR, with the first error of a read or a post,
 * after everything that run reports has been tried.
 * @param {Record<string, string|undefined>} env
 * @param {string[]} args
 */
export async function main(env = process.env, args = process.argv.slice(2)) {
  const { GITHUB_TOKEN: token, REPO: repo, PR: prArg, HEAD_REPO: headRepo, HEAD_BRANCH: headBranch, TARGET_URL: targetUrl } = env;
  const dryRun = args.includes('--dry-run') || env.DRY_RUN === 'true';
  const allOpen = env.ALL_OPEN === 'true';
  const fromFork = Boolean(headRepo && headBranch && headRepo !== repo);
  const hasPr = /^\d+$/.test(prArg ?? '');
  // A run in this repository that names no PR: see the header. Every fork PR is chosen only when
  // the PR input is empty: one that is not a number is a mistake, never a reason to read them all.
  const everyFork = Boolean(repo) && !allOpen && (prArg ?? '').trim() === '' && headRepo === repo;
  // The head a push moved the PR from: a full sha, or empty. Git's all-zero sha names no commit.
  const formerHead = (env.FORMER_HEAD ?? '').trim();
  // Lanes per commit, for a caller that hears every PR arrive at a head and leave one.
  const perCommit = env.PER_COMMIT === 'true';
  if (!token || !repo || (!allOpen && !fromFork && !everyFork && !hasPr) || !['', 'true', 'false'].includes(env.PER_COMMIT ?? '')
    || (formerHead !== '' && (!perCommit || !/^[0-9a-f]{40}$/.test(formerHead)))) {
    console.error('usage: GITHUB_TOKEN=... REPO=owner/name (PR=<number> | HEAD_REPO=fork/name HEAD_BRANCH=<ref> | HEAD_REPO=owner/name | ALL_OPEN=true) [PER_COMMIT=true [FORMER_HEAD=<full sha>]] node fleet-status.mjs [--dry-run]');
    return 2;
  }

  /**
   * Everything the lanes depend on, read fresh, and the head's statuses as listed (newest first).
   * Null when the PR is closed. The reads go in two parallel rounds, one per thing they need: the
   * PR number, then the PR's base branch and head. A status job's time is mostly these round trips.
   */
  // What a base branch requires is the same for every PR on it, so a pass per commit reads it once
  // per base. It is read again on the next pass, which is there to see what changed since this
  // one. A run that computes each PR on its own reads it with the PR.
  let baseReads = new Map();
  const readBase = (base) => {
    const read = () => Promise.allSettled([
      gh(`/repos/${repo}/rules/branches/${base}?per_page=100`, token).then((r) => r.json()),
      gh(`/repos/${repo}/branches/${base}`, token).then((r) => r.json()),
    ]);
    if (!perCommit) return read();
    if (!baseReads.has(base)) baseReads.set(base, read());
    return baseReads.get(base);
  };

  /**
   * The note on fleet/verify's wait (actionsRunHeld): whether GitHub holds a workflow run at the
   * head for a maintainer's approval. It is asked only when one of the head's PRs judged its required
   * CI pending from what it read (ciRead), and, once seen, it is shown on every PR at the head whose
   * verify lane shows the wait (a code PR with pending required CI): the hold is a fact of the
   * commit, whichever PR's reads led to it. Asked once per head per pass in a run by
   * commit, after the head's other reads, and once per PR per pass in a run that computes each PR on
   * its own. The backfill, the one run held to the request allowance, never asks: an optional read
   * there could take a later head's reads or posts, so the note is left unknown and a note the head
   * already shows is kept (keepHeldNote). A failed read leaves the note unknown, and the lanes as
   * they are without it.
   */
  async function noteHold(head, factsList) {
    if (quota.held) return;
    const wanting = factsList.filter((f) => f.requiredCi === 'pending' && needsVerify(f));
    if (!wanting.some((f) => f.ciRead === true)) return;
    let suites;
    try {
      suites = await collectPages(async (n) =>
        (await (await gh(`/repos/${repo}/commits/${head}/check-suites?per_page=100&page=${n}`, token)).json()).check_suites ?? []);
    } catch {
      return;
    }
    const held = actionsRunHeld(suites.map((s) => ({ app: String(s.app?.slug ?? ''), status: String(s.status ?? ''), conclusion: s.conclusion ?? null })));
    for (const f of wanting) f.approvalHeld = held;
  }

  async function readFacts(pr) {
    // Settled, then judged together (batch): a stop at the reserve on one of these must not come
    // back before a failure of another that was already sent.
    const [p, files, reviews, comments] = batch(await Promise.allSettled([
      gh(`/repos/${repo}/pulls/${pr}`, token).then((r) => r.json()),
      ghAll(`/repos/${repo}/pulls/${pr}/files`, token),
      ghAll(`/repos/${repo}/pulls/${pr}/reviews`, token),
      ghAll(`/repos/${repo}/issues/${pr}/comments`, token),
    ])).map((r) => r.value);
    if (p.state !== 'open') { console.log(`#${pr} is ${p.state}; nothing to report`); return null; }
    // Settled, not all: a failed read is judged where it is used, and never cuts the others short.
    // The check runs are read before it is known whether any check is required; a fleet branch
    // requires its own lanes, so they are nearly always needed, and waiting for the rules first
    // would add a round trip.
    const base = encodeURIComponent(p.base.ref);
    const baseRead = readBase(base);
    const [statusesRead, runsRead] = await Promise.allSettled([
      ghAll(`/repos/${repo}/commits/${p.head.sha}/statuses`, token),
      collectPages(async (n) =>
        (await (await gh(`/repos/${repo}/commits/${p.head.sha}/check-runs?per_page=100&page=${n}`, token)).json()).check_runs ?? []),
    ]);
    const [rulesRead, branchRead] = await baseRead;
    // A read the reserve stopped is not a read that failed: it must not be taken for rules or
    // checks that could not be read, which would compute lanes from part of the facts. Of these
    // four only the statuses failing fails a head that is posted to (the others read as pending),
    // so with a stop among them that is the failure the stop carries. With no stop nothing is
    // thrown here: each failed read is judged where it is used, below and by the caller.
    if ([rulesRead, branchRead, statusesRead, runsRead].some((r) => r.status === 'rejected' && r.reason instanceof BudgetStop)) {
      // The status list is a head's, and this PR may no longer be at the head it was listed at:
      // the failure says which head it read, for the caller to count it or not.
      if (statusesRead.status === 'rejected' && statusesRead.reason instanceof Error) statusesRead.reason.head = p.head.sha;
      batch([rulesRead, branchRead, statusesRead, runsRead], (i) => i === 2 && !dryRun);
    }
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
    let ciRead = required !== null;
    let approvalHeld = false;
    if (required?.length) {
      if (statusesRead.status === 'rejected' || runsRead.status === 'rejected') { requiredCi = 'pending'; ciRead = false; }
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
        // Whether required CI was judged from what was read: the base's rules and, when it requires
        // any check, the head's statuses and check runs. A read that failed leaves CI pending unjudged.
        ciRead,
        approvalHeld,
      },
    };
  }

  // The open PRs, read fresh for each pass: which PRs the run is for, and which PRs sit at each
  // head. A commit status is on the commit, not on a PR, so every open PR at a head shows the same
  // lanes, while reviews and labels belong to each PR.
  const openPulls = async () => (await ghAll(`/repos/${repo}/pulls?state=open`, token))
    .filter((p) => (p.state ?? 'open') === 'open' && p.head?.sha).sort((a, b) => a.number - b.number);
  // A fork head's workflow_run event lists no pull requests, so they are found by the head branch.
  // The backfill of a caller that computes each PR on its own keeps the same-repo PRs: a fork's
  // lanes follow its own events, and a run in this repository that names no PR is one of them, so
  // it keeps the fork PRs. Per commit the backfill is the reconciliation: every open PR, so every
  // head any of them is at is computed again, whatever event for it was never heard.
  const named = !allOpen && !fromFork && !everyFork;
  const nothing = () => console.log(allOpen ? `no open ${perCommit ? '' : 'same-repo '}PR; nothing to report`
    : everyFork ? 'no open fork PR; nothing to report' : `no open PR from ${headRepo}:${headBranch}; nothing to report`);
  const said = (err) => (err instanceof Error ? err.message : String(err));
  const chosen = (pulls) => (allOpen ? (perCommit ? pulls.map((p) => p.number) : prsFromHead(pulls, repo))
    : fromFork ? prsFromHead(pulls, headRepo, headBranch)
      : everyFork ? forkPrs(pulls, repo)
        : [Number(prArg)]);

  // Each PR on its own, as a caller that does not hear PRs arrive at a head and leave one needs:
  // there the last PR computed stands at a shared head, and no PR's lane waits on another PR's
  // event that the caller would never hear. A run over several PRs keeps going past one it cannot
  // read or post to; a run for one named PR rejects on its first error, and reads no list.
  // The allowance is this run's to learn: nothing is kept from an earlier call of main in the same
  // process, whichever way this one reports.
  Object.assign(quota, { limit: null, remaining: null, held: allOpen && perCommit });
  if (!perCommit) {
    const prs = named ? [Number(prArg)] : chosen(await openPulls());
    if (!prs.length) nothing();
    const failed = new Map();
    for (const pr of prs) {
      if (prs.length > 1) console.log(`#${pr}`);
      try {
        for (let pass = 1; pass <= 3; pass++) {
          const read = await readFacts(pr);
          if (!read) break;
          await noteHold(read.facts.head, [read.facts]);
          const want = laneStatuses(read.facts);
          if (pass === 1) for (const s of want) console.log(`${s.context.padEnd(18)} ${s.state.padEnd(8)} ${s.description}`);
          if (dryRun) break;
          if (read.statuses.status === 'rejected') throw read.statuses.reason;
          const todo = statusesToPost(want, latestByContext(read.statuses.value));
          if (!todo.length) break;
          if (pass > 1) console.log(`pass ${pass}: correcting ${todo.map((s) => s.context).join(', ')}`);
          // One context each, so the order of the posts does not matter.
          await Promise.all(todo.map((s) => gh(`/repos/${repo}/statuses/${read.facts.head}`, token, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...s, target_url: targetUrl || read.url }),
          })));
        }
      } catch (err) {
        if (named) throw err;
        failed.set(pr, said(err));
      }
    }
    for (const [pr, why] of failed) console.error(`#${pr}: not reported: ${why}`);
    return failed.size ? 1 : 0;
  }

  // The run chooses PRs; heads are what it reports. The heads of a run are where its PRs are, the
  // head a push moved its PR from (FORMER_HEAD), and the head its named PR closed at: a PR that
  // leaves a head changes what the PRs still there show. Before a head gets a status, every open
  // PR at it is read, whichever PRs the run chose, and per lane the least favourable result stands
  // (sharedLanes). When one of them cannot be read the head gets no post, since its lanes are not
  // known. A head no open PR is at gets nothing, and a PR at no head of the run is never read.
  //
  // Post, then read everything again and correct what differs. Another run can read older data
  // and post after this one; the run that acts last re-reads after its own writes, so what stays
  // on a head matches data at least as new as anything posted. A pass that wrote is followed by
  // one that lists the open PRs again and computes the heads written, and, for a chosen PR that
  // has moved since, the head it is at and the head it left. Three passes bound a busy PR; the next event covers anything after that.
  // What the head shows is the statuses list read with the facts; a write between that read and
  // this run's post is what the next pass corrects.
  //
  // One head that cannot be read or posted to does not stop the others.
  const errors = [];
  // A number that grows by one each run: the workflow's run number, or the half hour it is.
  const turn = /^\d+$/.test(env.RUN_NUMBER ?? '') ? Number(env.RUN_NUMBER) : Math.floor(Date.now() / 1800000);
  let stopped = null;
  const where = new Map();
  const shown = new Set();
  let ours = [];
  let heads = new Set(formerHead && !/^0+$/.test(formerHead) ? [formerHead] : []);
  for (let pass = 1; pass <= 3; pass++) {
    let pulls;
    try { pulls = await openPulls(); } catch (err) {
      // A list is held to the reserve like any other request, its later pages included. Without
      // the whole list there is no telling which PRs are at a head, so no head of this pass is
      // done, and on the first pass not even how many there are.
      if (err instanceof BudgetStop) { stopped = { pass, list: true }; break; }
      // A list that cannot be read on the first pass leaves nothing to report, and rejects. On a
      // correction pass it is one more failure of a run that may already have some to report.
      if (pass === 1) throw err;
      errors.push({ members: [], err });
      break;
    }
    if (pass === 1) {
      ours = chosen(pulls);
      if (!named && !ours.length) nothing();
      // A named PR the list does not hold is looked up: a number that names no pull request is
      // GitHub's 404 and fails the run, and a closed one gives the head it left. One the lookup
      // finds open was opened or reopened between the two reads, so the open PRs are listed again
      // to count it among the PRs at its head; if that list does not hold it either, what stands
      // at its head cannot be told, and the run fails rather than report without it.
      if (named && !pulls.some((p) => p.number === ours[0])) {
        const p = await gh(`/repos/${repo}/pulls/${ours[0]}`, token).then((r) => r.json());
        if (p.state === 'open') {
          pulls = await openPulls();
          if (!pulls.some((q) => q.number === ours[0])) throw new Error(`#${ours[0]} is open, and the list of open PRs does not hold it`);
        } else {
          console.log(`#${ours[0]} is ${p.state}; nothing to report for it`);
          if (p.head?.sha) heads.add(p.head.sha);
        }
      }
    }
    const at = new Map();
    for (const p of pulls) {
      if (!at.has(p.head.sha)) at.set(p.head.sha, []);
      at.get(p.head.sha).push(p.number);
      // A chosen PR's head, and after the first pass the head it has moved to and the one it left.
      if (ours.includes(p.number) && where.get(p.number) !== p.head.sha) {
        if (where.has(p.number)) heads.add(where.get(p.number));
        heads.add(p.head.sha);
        where.set(p.number, p.head.sha);
      }
    }
    const next = new Set();
    // The reconciliation is the one run sized by how many PRs are open, so it is the one held to
    // the request allowance (`held`, in gh): once the unspent allowance is down to QUOTA_RESERVE
    // of the hour's, no request of the run is sent, on any pass. The balance is learned from the
    // first answer, so the first request, a page of the list, is always sent. A stop is not a
    // failure: the head being read gets no post, the heads after it are left for a later run, and
    // each run starts further round the heads (rotated), so those come early in a run soon after.
    // A read or post that failed before the stop still fails the run.
    const order = allOpen && pass === 1 ? rotated([...heads].sort(), turn) : [...heads];
    let done = 0;
    for (const head of order) {
      if (stopped) break;
      done++;
      const members = at.get(head) ?? [];
      if (!members.length) continue;
      // Everything that failed for this head, a read or a post, whichever way the head ends: read
      // whole and posted, read whole and not posted, cut short by the reserve, or thrown out of.
      // Each is reported, and none is lost to a stop that comes after it.
      const failures = [];
      try {
        // In turn, so a pass reads one PR's two rounds at a time.
        const reads = [];
        for (const n of members) {
          const read = await readFacts(n);
          // A status list that could not be read fails a head that is posted to. It counts for
          // this head only while the PR is at it: one that has moved was read at its new head.
          if (read && !dryRun && read.facts.head === head && read.statuses.status === 'rejected') failures.push(read.statuses.reason);
          reads.push(read);
        }
        // A PR that closed or moved since the list is no longer at this head; the head is computed
        // from the PRs still there, and again on the next pass.
        const here = reads.filter((r) => r && r.facts.head === head);
        if (here.length !== members.length) next.add(head);
        if (!here.length) continue;
        // Once per head, after all of its other reads. A live run skips it when a failed status read
        // already keeps the head from being posted to; a dry run, which posts nothing, still looks.
        if (dryRun || !failures.length) await noteHold(head, here.map((r) => r.facts));
        // The run held to the allowance does not read the suites, so it keeps a hold the head already names (keepHeldNote),
        // in what it prints as in what it posts.
        const shownNow = here[0].statuses.status === 'fulfilled' ? latestByContext(here[0].statuses.value) : new Map();
        const computed = sharedLanes(here.map((r) => laneStatuses(r.facts)));
        const want = quota.held ? keepHeldNote(computed, shownNow, head) : computed;
        if (!shown.has(head)) {
          shown.add(head);
          if (!named || heads.size > 1 || members.length > 1) console.log(members.map((n) => `#${n}`).join(', '));
          for (const s of want) console.log(`${s.context.padEnd(18)} ${s.state.padEnd(8)} ${s.description}`);
        }
        if (dryRun) continue;
        // What the head shows could not be read for one of its PRs: nothing is posted there.
        if (failures.length) { next.delete(head); continue; }
        const { url } = here[0];
        const todo = statusesToPost(want, shownNow);
        if (!todo.length) continue;
        if (pass > 1) console.log(`pass ${pass}: correcting ${todo.map((s) => s.context).join(', ')}`);
        // A head's lanes are sent together or not at all: short of the reserve by fewer requests
        // than there are lanes to post, none is sent. That is a check before sending, not a
        // transaction: each lane is its own request, and GitHub can take one and refuse another.
        if (quota.held && quota.limit !== null && quota.remaining - todo.length < quota.limit * QUOTA_RESERVE) {
          throw new BudgetStop(`${todo.length} posts for ${short(head)}: not sent, the request reserve is too near`);
        }
        // One context each, so the order of the posts does not matter. Settled, so that each
        // refusal is kept, not the first alone.
        const sent = await Promise.allSettled(todo.map((s) => gh(`/repos/${repo}/statuses/${head}`, token, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...s, target_url: targetUrl || url }),
        })));
        const refused = sent.filter((r) => r.status === 'rejected').map((r) => r.reason);
        failures.push(...refused.filter((e) => !(e instanceof BudgetStop)));
        const cut = refused.find((e) => e instanceof BudgetStop);
        if (cut) throw cut;
        if (!refused.length) next.add(head);
      } catch (err) {
        next.delete(head);
        // A stop is not a failure, and carries what failed among the requests sent with it.
        if (err instanceof BudgetStop) {
          stopped = { pass, left: order.length - done + 1, of: order.length };
          // A status list read for a PR that has left this head is that other head's failure.
          failures.push(...err.failed.filter((f) => f?.head === undefined || f.head === head));
        } else failures.push(...eachFailure(err));
      } finally {
        for (const failure of failures) errors.push({ members, err: failure });
      }
    }
    if (stopped || dryRun || !next.size) break;
    heads = next;
    baseReads = new Map();
  }
  if (stopped) {
    const undone = stopped.list ? `the open PRs could not be listed whole, so no head of pass ${stopped.pass} is done`
      : `${stopped.left} of the ${stopped.of} heads of pass ${stopped.pass} cut short or not started`;
    console.log(`::notice::stopped at the request reserve, ${quota.remaining} of ${quota.limit} left this hour: ${undone}; a later run starts further round`);
  }
  if (errors.length && named) throw errors[0].err;
  for (const { members, err } of errors) {
    for (const n of members) console.error(`#${n}: not reported: ${said(err)}`);
    if (!members.length) console.error(`not reported: ${said(err)}`);
  }
  return errors.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
