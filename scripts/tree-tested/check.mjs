#!/usr/bin/env node
// Says whether the tree a push to the default branch carries was already tested green by this same
// workflow, on the pull request that merged it. The tree-tested action runs it as the first step of
// a job; the steps that build and test then take `if: steps.<id>.outputs.tested != 'true'`.
//
// Why. A pull request runs its workflow, merges, and the push to main runs the same workflow again
// on, often, exactly the same files: GitHub tested the head merged into main, and when main did not
// move before the merge, that merge is what main gets. On the askalf runner host on 2026-11-11 that
// second run was about 300 of a day's CPU-heavy runner minutes, across four repositories, on a host
// whose runner slice was waiting on CPU a quarter of the time.
//
// The caller's declaration. GitHub does not record what a job's steps did with their inputs, so the
// one thing this cannot read is whether a job runs the same commands on a push as on a pull request.
// The caller says so, with the action's same-on-pull-request input set to true, and with nothing set
// the answer is always false. It holds when the job's steps, their commands and their inputs do not
// depend on the event: no step or command that runs only on push, no matrix that a push widens, no
// checkout of anything but the event's own commit, and nothing after that checkout that moves the
// tests onto other files (a branch switch, a reset, a second checkout). What the rules below can
// check, they check; the rest is the caller's word.
// One more checkout is allowed when the caller names its repository in pinned-checkouts: another
// repository, checked out into a directory of its own at a full commit sha that the tree itself
// names (it reads that repository's sha from a file of its own checkout). The same tree then
// names the same commit on the push. That the sha comes from the tree is the caller's word; that the
// checkout was at a full sha, in its own directory, and of a repository named, the log shows.
//
// The rule, all of it read from the GitHub API with the job's own token:
//   0. The caller declared the job the same on push and on pull request (above).
//   1. The event is a push to the default branch. Anything else is tested=false.
//   2. A pull request of this repository was merged as this commit (its merge_commit_sha is the
//      pushed sha). A direct push has none, and is tested=false.
//   3. The commit that run tested has the same tree as the pushed commit: the same files, byte for
//      byte, git's own hash of them. Which commit that was, rule 6 reads.
//   4. The newest completed pull_request run of this workflow file at that head concluded success,
//      on its latest attempt, and every job in it, and every step of every job, concluded success,
//      all pages of them. A job or a step that was skipped did not test anything (a step that runs
//      only on push, a job a change did not need), so a run with one is not taken.
//      With the action's evidence input set to job, the run must still have concluded success, and
//      "every job" is this job alone: the one of rule 5 and every step of it. That is the caller's
//      word that this job's result does not depend on another job: it reads no output, artifact or
//      cache that another job of the run made. A workflow with a job that a pull request skips by
//      design never passes the rule for the whole run. The caller that leaves evidence alone may
//      count on it: other jobs can be skipped on this job's answer.
//   5. This job, the one asking (found in this run by its runner's name), has a name no other job
//      of this run has, and exactly one job of that run has it. A job the push runs and the pull
//      request did not is not there, and two jobs under one display name (a matrix whose entries
//      share a name) cannot be told apart, so neither is taken. That job asked for the same runner
//      labels as this one: a job whose runs-on depends on who opened the pull request (a fork's or
//      a bot's pull request on a hosted runner, its push on a self-hosted one) tested on another
//      machine than the push would, and is not taken.
//   6. That job's log shows what its checkouts made. Every "HEAD is now at" line in the log is
//      inside an actions/checkout step, one to a step. Exactly one of those steps checks out this
//      repository, and its line reads "Merge <head> into <base>": GitHub's merge of the pull
//      request. Each other checkout step (its repository, ref and path read from the inputs the
//      runner prints under "with:") is of a repository named in pinned-checkouts, at a ref that is
//      a full commit sha, into a relative path that is a directory of its own, and its line is at
//      that commit. The head there is the pull request's head. The step also prints the full sha of
//      the commit it left checked out ("git log -1 --format=%H" and its answer), and the line's
//      short sha is that one's. GitHub's commit at that sha has the base and the head of the line
//      as its parents, in that order, and its tree is the one rule 3 compares. So the base may be
//      any commit, held by the head or not: a run that merged the head into another main, or into
//      another branch, tested another tree and is not taken, unless the files are the same.
//      A second visible "HEAD is now at" line (a later detached checkout or hard reset, or a test
//      that prints one) is caught. Not everything that moves a checkout prints that line:
//      a switch to a branch prints "Switched to branch", and a quiet checkout or reset prints
//      nothing. That the tests ran on what the checkout made is the caller's declaration above,
//      not something this log can show.
// Every read that fails, and every rule that does not hold, is tested=false: the job runs in full.
// Nothing here can turn a red run green; at worst it runs a test it could have skipped.
//
// CLI: GITHUB_REPOSITORY=owner/name GITHUB_EVENT_NAME=push GITHUB_REF=refs/heads/main GITHUB_SHA=<sha> \
//   GITHUB_WORKFLOW_REF=owner/name/.github/workflows/ci.yml@refs/heads/main DEFAULT_BRANCH=main \
//   GITHUB_TOKEN=... [GITHUB_OUTPUT=file] node check.mjs

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const SHA_RE = /^[0-9a-f]{40}$/;
/** owner/name/.github/workflows/<file>@<ref>: the file this run's workflow came from. */
const WORKFLOW_REF_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/\.github\/workflows\/([A-Za-z0-9._-]+\.ya?ml)@/;

/** The facts the decision starts from, from the runner's environment. Pure. */
export function factsOf(env) {
  const text = (k) => String(env?.[k] ?? '').trim();
  return {
    repo: text('GITHUB_REPOSITORY'),
    event: text('GITHUB_EVENT_NAME'),
    ref: text('GITHUB_REF'),
    sha: text('GITHUB_SHA'),
    workflowFile: WORKFLOW_REF_RE.exec(text('GITHUB_WORKFLOW_REF'))?.[1] ?? '',
    defaultBranch: text('DEFAULT_BRANCH'),
    runId: text('GITHUB_RUN_ID'),
    runnerName: text('RUNNER_NAME'),
    declared: text('SAME_ON_PULL_REQUEST'),
    pinned: text('PINNED_CHECKOUTS'),
    // Absent is the default. Set but empty (an expression that came out empty) is not a value.
    evidence: env?.EVIDENCE === undefined ? 'run' : text('EVIDENCE'),
  };
}

/** Why this run is not one to look up at all, or '' when it is. Pure. */
export function notEligible(f) {
  if (f.declared !== 'true') return 'the caller has not declared this job the same on a push as on a pull request (same-on-pull-request: true)';
  if (f.evidence !== 'run' && f.evidence !== 'job') return `evidence is ${JSON.stringify(f.evidence)}, not run or job`;
  if (!REPO_RE.test(f.repo)) return `GITHUB_REPOSITORY is not owner/name (${JSON.stringify(f.repo)})`;
  if (f.event !== 'push') return `a ${f.event || 'run with no event'} is tested in full`;
  if (!f.defaultBranch || f.ref !== `refs/heads/${f.defaultBranch}`) return `a push to ${f.ref || 'no ref'} is tested in full; only a push to the default branch repeats a pull request's run`;
  if (!SHA_RE.test(f.sha)) return 'the pushed commit is not a full sha';
  if (!f.workflowFile) return 'the workflow file could not be read from GITHUB_WORKFLOW_REF';
  if (!/^[1-9][0-9]*$/.test(f.runId)) return 'GITHUB_RUN_ID is not a run id';
  if (!f.runnerName) return 'RUNNER_NAME is not set, so this job cannot be found in its run';
  return '';
}

/** The pull request merged as this commit, from the commit's pull request list, or null. Pure. */
export function mergedAs(pulls, repo, sha) {
  return (Array.isArray(pulls) ? pulls : []).find((p) => p?.merged_at && p?.merge_commit_sha === sha
    && p?.base?.repo?.full_name === repo && SHA_RE.test(String(p?.head?.sha ?? ''))) ?? null;
}

/**
 * The run that tested the head, from the workflow's runs at that head sha: the newest completed
 * pull_request run for this pull request. Null when there is none. Pure.
 */
export function runAtHead(runs, { head, number }) {
  return (Array.isArray(runs) ? runs : [])
    .filter((r) => r?.event === 'pull_request' && r?.status === 'completed' && r?.head_sha === head
      && (!Array.isArray(r?.pull_requests) || r.pull_requests.length === 0 || r.pull_requests.some((p) => p?.number === number)))
    .sort((a, b) => Date.parse(b.created_at ?? 0) - Date.parse(a.created_at ?? 0))[0] ?? null;
}

/**
 * Why the run's jobs do not show this tree tested, or '' when every job, and every step of every job,
 * concluded success. A job with no steps listed is not taken either: nothing shows what it ran. Pure.
 */
export function jobsProblem(jobs) {
  const list = Array.isArray(jobs) ? jobs : [];
  if (list.length === 0) return 'the run lists no jobs';
  const off = list.filter((j) => j?.conclusion !== 'success');
  if (off.length) return `not every job passed there (${off.slice(0, 4).map((j) => `${j?.name ?? '?'}: ${j?.conclusion ?? j?.status ?? '?'}`).join(', ')})`;
  const bare = list.find((j) => !Array.isArray(j?.steps) || j.steps.length === 0);
  if (bare) return `the job ${bare?.name ?? '?'} lists no steps`;
  for (const j of list) {
    const step = j.steps.find((st) => st?.conclusion !== 'success');
    if (step) return `not every step ran and passed there (${j?.name ?? '?'}: ${step?.name ?? '?'} ${step?.conclusion ?? step?.status ?? '?'})`;
  }
  return '';
}

/**
 * Why a commit, as GitHub's git API gives it, is not the merge of head into base whose files are
 * tree, or '' when it is. Pure.
 */
export function mergeProblem(commit, { sha, base, head, tree }) {
  if (commit?.sha !== sha) return `GitHub gave another commit for ${sha.slice(0, 7)}`;
  const parents = Array.isArray(commit.parents) ? commit.parents.map((p) => p?.sha) : [];
  if (parents.length !== 2 || parents[0] !== base || parents[1] !== head) return `${sha.slice(0, 7)} is not the merge of ${head.slice(0, 7)} into ${base.slice(0, 7)}`;
  const its = String(commit.tree?.sha ?? '');
  if (!SHA_RE.test(its) || !SHA_RE.test(tree)) return `GitHub gave no tree for ${SHA_RE.test(its) ? 'the pushed commit' : sha.slice(0, 7)}`;
  if (its !== tree) return `${head.slice(0, 7)} was tested merged into ${base.slice(0, 7)}, and those are not the pushed files: main had moved, or the run was for another base`;
  return '';
}

/** How many pages of jobs (100 a page) a run may have before it is not read at all. */
export const MAX_JOB_PAGES = 5;
/** The largest job log read for its checkout line. */
export const MAX_LOG_BYTES = 32 * 1024 * 1024;

/** This job in its own run: the one in progress on this runner. Null when there is not exactly one. Pure. */
export function thisJob(jobs, runnerName) {
  const mine = (Array.isArray(jobs) ? jobs : []).filter((j) => j?.status === 'in_progress' && j?.runner_name === runnerName);
  return mine.length === 1 ? mine[0] : null;
}

/** The runner labels a job asked for (its runs-on), lower case and sorted, or null when none are listed. */
const labelsOf = (j) => (Array.isArray(j?.labels) && j.labels.length
  ? [...new Set(j.labels.map((l) => String(l).toLowerCase()))].sort() : null);

/**
 * Why the pull request's job ran on another kind of runner than the job asking, or ''. Labels are
 * compared as a set, ignoring case, as GitHub matches them. Pure.
 */
export function runnerProblem(me, twin) {
  const mine = labelsOf(me), theirs = labelsOf(twin);
  if (!mine || !theirs) return `the runner labels of "${me?.name ?? '?'}" are not listed for both runs`;
  if (mine.join('\n') !== theirs.join('\n')) return `"${me?.name ?? '?'}" there ran on [${theirs.join(', ')}], this job on [${mine.join(', ')}]: another machine`;
  return '';
}

const STEP_START = /##\[group\]Run (.*)$/;
const CHECKOUT_STEP = /^actions\/checkout@/;
const HEAD_LINE = /HEAD is now at ([0-9a-f]{7,40}) /;
const MERGE_LINE = /HEAD is now at ([0-9a-f]{7,40}) Merge ([0-9a-f]{40}) into ([0-9a-f]{40})\s*$/;
/**
 * actions/checkout's last command; the next line is the full sha of what it left checked out. The
 * runner prints the command with the path of its git, quoted when it has a space, as on Windows.
 * Its versions before 4.2 put the format, and so the answer, in single quotes.
 */
const ASKED_SHA = /^\[command\].* log -1 --format='?%H'?$/;
/** The runner's timestamp at the start of every log line. */
const STAMP = /^\d{4}-\d\d-\d\dT[0-9:.]+Z /;
/** One input of a step's "with:" block, as the runner prints it: two spaces, name, colon, value. */
const WITH_INPUT = /^ {2}([A-Za-z0-9_-]+): ?(.*)$/;

/**
 * The repositories a caller named in pinned-checkouts: owner/name words, lower case, split on
 * whitespace or commas. A word that is not owner/name is dropped, so it names nothing. Pure.
 */
export function pinnedList(text) {
  return [...new Set(String(text ?? '').split(/[\s,]+/).map((w) => w.trim().toLowerCase()).filter((w) => REPO_RE.test(w)))];
}

/** Why a pinned checkout's path is not a directory of its own under the workspace, or ''. Pure. */
function pathProblem(path) {
  const p = String(path ?? '').trim();
  if (!p) return 'no path, so it checks out over the workspace';
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.startsWith('~')) return `the path ${p} is not under the workspace`;
  const parts = p.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.every((x) => x === '.') || parts.includes('..')) return `the path ${p} is not a directory of its own under the workspace`;
  return '';
}

/**
 * What a job's log shows its tests ran on: { head, base, sha } of the pull request merge its checkout
 * of this repository made, sha being that merge's own, or { why }. The log is cut into steps at each "##[group]Run <step>" line,
 * and each actions/checkout step's "with:" block (the inputs the runner prints, expressions already
 * filled in) says what it checked out. Every "HEAD is now at" line must be inside an actions/checkout
 * step, and each of those steps must have exactly one. Exactly one checkout is of this repository
 * (its repository input, or none, which is this repository), its line names a merge, and the step
 * prints one full sha, which that line's short one begins. Every
 * other checkout is of a repository the caller named in pinned-checkouts, into a path of its own
 * under the workspace, at a ref that is a full commit sha, and its line is at that commit. Pure.
 * opts: { repo: owner/name, pinned: [owner/name, ...] (lower case) }.
 */
export function checkoutMerge(log, opts = {}) {
  const repo = String(opts.repo ?? '').toLowerCase();
  const pinned = Array.isArray(opts.pinned) ? opts.pinned : [];
  const lines = String(log ?? '').split(/\r?\n/);
  const steps = [];
  let cur = { name: '', checkout: false, inputs: {}, heads: [], shas: [] };
  let inWith = false;
  let asked = false;
  let first = false;
  for (const raw of lines) {
    const s = STEP_START.exec(raw);
    if (s) {
      cur = { name: s[1].trim(), inputs: {}, heads: [], shas: [] };
      cur.checkout = CHECKOUT_STEP.test(cur.name);
      steps.push(cur);
      inWith = false; first = true; asked = false;
      continue;
    }
    const line = raw.replace(STAMP, '');
    if (first && cur.checkout && line === 'with:') { inWith = true; first = false; continue; }
    first = false;
    if (inWith) {
      const w = WITH_INPUT.exec(line);
      if (w) { if (!(w[1] in cur.inputs)) cur.inputs[w[1]] = w[2].trim(); continue; }
      inWith = false;
    }
    if (asked) cur.shas.push(line.trim().replace(/^'(.*)'$/, '$1'));
    asked = cur.checkout && ASKED_SHA.test(line.trim());
    if (HEAD_LINE.test(line)) {
      if (!cur.checkout) return { why: `a "HEAD is now at" line is outside every checkout step (in ${cur.name ? `"${cur.name.slice(0, 60)}"` : 'the job\'s setup'}), so something after the checkout may have moved what the tests ran on` };
      cur.heads.push(line);
    }
  }
  const checkouts = steps.filter((st) => st.checkout);
  const repoOf = (st) => String(st.inputs.repository || repo).toLowerCase();
  const own = checkouts.filter((st) => repoOf(st) === repo);
  if (own.length !== 1) return { why: `the job has ${own.length} actions/checkout steps of ${repo || 'this repository'}, not one` };
  for (const st of checkouts) {
    if (st.heads.length !== 1) return { why: `a checkout of ${repoOf(st)} printed ${st.heads.length} "HEAD is now at" lines, not one` };
    if (st === own[0]) continue;
    const other = repoOf(st);
    if (!pinned.includes(other)) return { why: `the job also checks out ${other}, which the caller has not named in pinned-checkouts` };
    const ref = String(st.inputs.ref ?? '');
    if (!SHA_RE.test(ref)) return { why: `its checkout of ${other} is at ${ref ? `the ref ${ref.slice(0, 60)}` : 'no ref'}, not a full commit sha, so a later run may get another commit` };
    const where = pathProblem(st.inputs.path);
    if (where) return { why: `its checkout of ${other} has ${where}` };
    const at = HEAD_LINE.exec(st.heads[0])[1];
    if (!ref.startsWith(at)) return { why: `its checkout of ${other} asked for ${ref.slice(0, 7)} and is at ${at}` };
  }
  const m = MERGE_LINE.exec(own[0].heads[0]);
  if (!m) return { why: 'the checkout did not check out a pull request merge' };
  const sha = own[0].shas.length === 1 ? own[0].shas[0] : '';
  if (!SHA_RE.test(sha) || !sha.startsWith(m[1])) return { why: `the checkout did not print the full sha of ${m[1]}` };
  return { head: m[2], base: m[3], sha };
}

/** GET from the API as the token. Throws on a status that is not 2xx. */
async function get(io, env, path) {
  const api = (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const res = await io.fetch(`${api}${path}`, {
    headers: { authorization: `Bearer ${env.GITHUB_TOKEN ?? ''}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`GET ${path.split('?')[0]}: HTTP ${res.status}`);
  return res.json();
}

/** A job's log as text; the API answers with a redirect to storage, which fetch follows. */
async function getLog(io, env, repo, jobId) {
  const api = (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const res = await io.fetch(`${api}/repos/${repo}/actions/jobs/${jobId}/logs`, {
    headers: { authorization: `Bearer ${env.GITHUB_TOKEN ?? ''}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`GET the log of job ${jobId}: HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_LOG_BYTES) throw new Error(`the log of job ${jobId} is over ${MAX_LOG_BYTES} bytes`);
  return text;
}

/** Every job of a run's latest attempt, all pages, or { why } when they cannot all be read. */
async function allJobs(io, env, repo, runId) {
  const jobs = [];
  for (let page = 1; ; page++) {
    if (page > MAX_JOB_PAGES) return { why: `run ${runId} has more than ${MAX_JOB_PAGES * 100} jobs; not read` };
    const got = await get(io, env, `/repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100&page=${page}`);
    const batch = Array.isArray(got?.jobs) ? got.jobs : [];
    jobs.push(...batch);
    const total = Number(got?.total_count);
    if (batch.length < 100 || (Number.isFinite(total) && jobs.length >= total)) {
      if (Number.isFinite(total) && jobs.length !== total) return { why: `read ${jobs.length} of run ${runId}'s ${total} jobs` };
      return { jobs };
    }
  }
}

/**
 * The decision: { tested, why, run? }. tested is true only when every rule in the header holds.
 * io: { fetch }.
 */
export async function decide(env, io = { fetch: globalThis.fetch }) {
  const f = factsOf(env);
  const skip = notEligible(f);
  if (skip) return { tested: false, why: skip };
  try {
    const pulls = await get(io, env, `/repos/${f.repo}/commits/${f.sha}/pulls`);
    const pr = mergedAs(pulls, f.repo, f.sha);
    if (!pr) return { tested: false, why: `no pull request of ${f.repo} was merged as ${f.sha.slice(0, 7)} (a direct push is tested in full)` };
    const head = pr.head.sha;
    const listed = await get(io, env, `/repos/${f.repo}/actions/workflows/${f.workflowFile}/runs?head_sha=${head}&event=pull_request&per_page=50`);
    const run = runAtHead(listed?.workflow_runs, { head, number: pr.number });
    if (!run) return { tested: false, why: `${f.workflowFile} has no finished pull_request run at #${pr.number}'s head ${head.slice(0, 7)}` };
    if (run.conclusion !== 'success') return { tested: false, why: `${f.workflowFile} ended ${run.conclusion} at #${pr.number}'s head (${run.html_url ?? run.id})` };
    const theirs = await allJobs(io, env, f.repo, run.id);
    if (theirs.why) return { tested: false, why: theirs.why };
    const bad = f.evidence === 'job' ? '' : jobsProblem(theirs.jobs);
    if (bad) return { tested: false, why: `${bad} in ${run.html_url ?? run.id}` };
    // This job, and the job of the same name there.
    const ours = await allJobs(io, env, f.repo, f.runId);
    if (ours.why) return { tested: false, why: ours.why };
    const me = thisJob(ours.jobs, f.runnerName);
    if (!me) return { tested: false, why: `this job was not found in run ${f.runId} by its runner ${f.runnerName}` };
    const namesakes = ours.jobs.filter((j) => j?.name === me.name).length;
    if (namesakes !== 1) return { tested: false, why: `${namesakes} jobs of this run are named "${me.name}", so the one the pull request ran cannot be told apart` };
    const twins = theirs.jobs.filter((j) => j?.name === me.name);
    if (twins.length !== 1) return { tested: false, why: `the job "${me.name}" is ${twins.length ? 'not one job' : 'not a job'} in ${run.html_url ?? run.id}: the pull request did not run it` };
    const badTwin = jobsProblem(twins);
    if (badTwin) return { tested: false, why: `${badTwin} in ${run.html_url ?? run.id}` };
    const elsewhere = runnerProblem(me, twins[0]);
    if (elsewhere) return { tested: false, why: `${elsewhere} (${run.html_url ?? run.id})` };
    // What that job checked out.
    const seen = checkoutMerge(await getLog(io, env, f.repo, twins[0].id), { repo: f.repo, pinned: pinnedList(f.pinned) });
    if (seen.why) return { tested: false, why: `in the log of "${me.name}" there, ${seen.why}; what it tested is not known` };
    const { head: tHead, base: tBase, sha: tSha } = seen;
    if (tHead !== head) return { tested: false, why: `"${me.name}" there checked out a merge of ${tHead.slice(0, 7)}, not of #${pr.number}'s head ${head.slice(0, 7)}` };
    // Whether that is the pushed tree.
    const [pushed, merged] = await Promise.all([
      get(io, env, `/repos/${f.repo}/git/commits/${f.sha}`),
      get(io, env, `/repos/${f.repo}/git/commits/${tSha}`),
    ]);
    const other = mergeProblem(merged, { sha: tSha, base: tBase, head, tree: String(pushed?.tree?.sha ?? '') });
    if (other) return { tested: false, why: `#${pr.number}: ${other}` };
    return { tested: true, why: `"${me.name}" of #${pr.number} tested this tree (its head ${head.slice(0, 7)} merged into ${tBase.slice(0, 7)}, as ${tSha.slice(0, 7)}), and every ${f.evidence === 'job' ? 'step of that job' : 'job and step of that run'} passed`, run: run.html_url ?? String(run.id) };
  } catch (e) {
    return { tested: false, why: `${e.message}; tested in full` };
  }
}

export async function main(env, io = {}) {
  const log = io.log ?? ((l) => console.log(l));
  const d = await decide(env, { fetch: io.fetch ?? globalThis.fetch });
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `tested=${d.tested ? 'true' : 'false'}\nrun=${d.run ?? ''}\n`);
  log(d.tested ? `::notice::this tree already passed: ${d.why} (${d.run}). The steps that test it are skipped.` : `tested in full: ${d.why}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.env).then((code) => { process.exitCode = code; }, (e) => {
    // Even a failure of this script runs the job in full: it never fails the job.
    console.log(`tested in full: ${e.message}`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'tested=false\nrun=\n');
  });
}
