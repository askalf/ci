// Redline before the push: the same review as review.mjs, of a local branch that has no PR head yet.
//
// A finding that reaches the author only after CI costs a push, a CI run and a dispatch per round.
// This runs the review first, so the rounds happen before the push.
//
// Two halves, because the model, its keys and the reviewer's rubric live on the host and never on a
// workstation:
//
//   pack    runs in the repository to review. It writes a tar to stdout: change.json (the PR as
//           review.mjs reads it from GitHub: files with per-file patches, commits, the base's
//           .gitattributes, the default branch's trust boundary, and with --pr the PR's title, body, author and earlier reviews) and tree/ (the
//           head's files as committed, for the read tools). --earlier <file>, given once per
//           file and oldest first, adds an earlier Redline verdict the author kept: a CI
//           review's verdict.json, or the saved output of an earlier `review` here. A review
//           here records nothing, and on a private repository none is posted, so without
//           them each review of a branch starts with no memory of the last. With one, pack
//           also records what moved since the head it judged (the difference of the two
//           trees, so a squash or a rebase in between does not widen it), and review shows
//           that first, as a round after a verdict does in CI. That head has to be a commit
//           in this repository: keep it on a branch or a tag until the next review.
//           With --reads <dir>, pack also passes every read kept in that directory (read,
//           keep), oldest first and before the --earlier files, and says so on stderr.
//   review  runs on the host, on an unpacked tar: reviewChange() from review.mjs with the host's
//           env file (REDLINE_ENV_FILE) and prompt (REDLINE_PROMPT_FILE), the same model pins
//           (hostSettings), the same model routing, the same grounding. It posts nothing and
//           writes no verdict.json. Exit 0 on APPROVE, 1 on REQUEST_CHANGES, 2 when no review
//           finished. With REDLINE_LOCAL_REPO (owner/name) in its environment, a pack of any
//           other repository is refused, exit 2, before a model is called: the host that runs
//           the review for someone else (a review door on the runner host) says whose it may be.
//
//   read    is pack, the review and the capture in one command. With --reads <dir> (it has to
//           be given) and pack's other flags it packs, runs the command after `--` (its words
//           are the argv, no shell) with the pack on stdin, prints the review as it comes and
//           keeps it in <dir> for the next read: the bytes as printed, in a numbered file, and,
//           when the commit it judged is one of the repository, a ref on that commit
//           (refs/redline/reads/<sha>), so a squash or a rebase does not leave it to be pruned
//           before the next read compares the two trees. It exits with the command's status,
//           and 3 when the command ended 0 or 1 and its output was not kept.
//   keep    keeps a verdict fetched by hand (a CI review's verdict.json) in <dir> the same way.
//
//   node <ci>/scripts/redline/local.mjs pack [--base <ref>] [--pr <n>] [--title <t>] [--body-file <f>] [--earlier <file>]... \
//     | ssh <host> /opt/askalf/redline-local.sh
//   node <ci>/scripts/redline/local.mjs read --reads <dir> [pack's other flags] -- ssh <host> /opt/askalf/redline-local.sh
//   node <ci>/scripts/redline/local.mjs keep --reads <dir> <verdict.json>
//
// Only committed work is reviewed: the head commit and the commits since its merge base with the base
// branch (origin's default branch unless --base names one).

import { readFileSync, existsSync, mkdirSync, readdirSync, writeFileSync, linkSync, rmSync, openSync, closeSync, fchmodSync, fchownSync, renameSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  parseEnvFile, readPrompt, darioAccess, modelContext, routeModel, reviewChange, renderBody, protectedIn, PROTECTED_ATTR, TRUST_QUERY, trustVariables, trustFromAnswer, trustWithin, withModelsFile, localReadsDir, localReadFile, localReadRecord, LOCAL_READS_KEY, REVIEWER_LOGIN, lastJudged, groundsOf, GROUNDS_KEYS, ownFiles,
} from './review.mjs';

const SHA = /^[0-9a-f]{40}$/;

/** git in `cwd`, stdout as text; throws with git's own message when it fails. */
export function git(cwd, args, { allowFail = false } = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) {
    if (allowFail) return null;
    throw new Error(`git ${args[0]} failed: ${(r.stderr || r.error?.message || '').trim().slice(0, 300)}`);
  }
  return r.stdout;
}

/** `gh` with `args`, as spawnSync returns it. */
function ghRun(args) {
  return spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/**
 * The trust boundary a pack carries, and the line that says so on stderr: { text, note }. It is
 * carried only for the repository `--repo` names (`repo`; null without the flag), as owner/name.
 * Neither the clone nor its origin is read for it: which repository's boundary a review is held
 * to is said outright or not at all. github.com, where the gate asks, is asked the gate's
 * question (TRUST_QUERY, through `gh api --hostname github.com graphql`, whatever host gh is set
 * to) about that repository, and the answer is read by the gate's own trustFromAnswer. gh ends
 * with a status other than 0 when the answer carries an error, the missing path among them, and
 * still prints the answer, so the answer is read whatever the status. No `--repo`, one that is
 * not owner/name, no answer, an error in it and a text past the limit all pack no boundary, and
 * the note says which.
 */
export function packedTrust(repo, { run = ghRun } = {}) {
  if (repo === null) return { text: '', note: 'no trust boundary is packed: --repo names no repository (origin is not read for it)' };
  const named = String(repo);
  if (!/^[\w.-]+\/[\w.-]+$/.test(named)) return { text: '', note: 'no trust boundary is packed: --repo is not an owner/name' };
  const v = trustVariables(named);
  const r = run(['api', '--hostname', 'github.com', 'graphql', '-f', `query=${TRUST_QUERY}`, '-f', `owner=${v.owner}`, '-f', `name=${v.name}`, '-f', `path=${v.path}`]);
  const said = [];
  try {
    let answer;
    try { answer = JSON.parse(String(r?.stdout ?? '')); } catch { throw new Error(`gh gave no answer for ${named} (is gh installed and signed in?)`); }
    const text = trustFromAnswer(answer, named, (line) => said.push(line));
    if (text) return { text, note: `trust boundary: ${text.length} characters from the default branch of ${named} on GitHub` };
    return { text: '', note: said.length ? `no trust boundary is packed: ${said[0]}` : '' };
  } catch (e) {
    return { text: '', note: `no trust boundary is packed: ${e.message}` };
  }
}

/** owner/name from a GitHub remote URL (https or ssh), or null. Pure. */
export function repoFromUrl(url) {
  const m = String(url ?? '').trim().match(/github\.com[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * The changed files between base and head as GitHub lists a PR's files: filename, status,
 * previous_filename on a rename, additions, deletions, changes, and patch (the hunks from the first
 * @@, as GitHub sends them; absent for a binary file or a rename without changes).
 */
export function changedFiles(at, base, head) {
  const STATUS = { A: 'added', M: 'modified', D: 'removed', R: 'renamed', C: 'copied', T: 'changed' };
  // From the root: a pathspec resolves against the working directory, so in src/ the name
  // src/keep.js would be src/src/keep.js.
  const cwd = git(at, ['rev-parse', '--show-toplevel']).trim();
  // The committed text from the repository root, as GitHub diffs it: no external diff, no textconv
  // driver, no diff.relative and no diff.ignoreSubmodules from the local config.
  const DIFF = ['--no-ext-diff', '--no-textconv', '--no-relative', '--ignore-submodules=none', '-M'];
  // A patch in git's default form, whatever the local diff.* settings: three lines of context and
  // hunks apart (diff.context, diff.interHunkContext), myers with the indent heuristic
  // (diff.algorithm, diff.indentHeuristic), a blank context line kept as one space
  // (diff.suppressBlankEmpty), a submodule as its commit line (diff.submodule).
  const PATCH = ['-c', 'diff.suppressBlankEmpty=false', '-c', 'core.quotePath=false', '--literal-pathspecs', 'diff', '--no-color',
    '-U3', '--inter-hunk-context=0', '--diff-algorithm=myers', '--indent-heuristic', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/'];
  const names = git(cwd, ['diff', '-z', '--name-status', ...DIFF, base, head]).split('\0');
  const files = [];
  for (let i = 0; i < names.length - 1;) {
    const code = names[i++];
    const kind = code[0];
    if (kind === 'R' || kind === 'C') files.push({ status: STATUS[kind], previous_filename: names[i++], filename: names[i++] });
    else files.push({ status: STATUS[kind] ?? 'modified', filename: names[i++] });
  }
  const numstat = git(cwd, ['diff', '-z', '--numstat', ...DIFF, base, head]).split('\0');
  const counts = new Map();
  for (let i = 0; i < numstat.length - 1;) {
    // `add\tdel\tpath`, split at the first two tabs only: a name can hold a tab. A rename is
    // `add\tdel\t` followed by the old and the new path as their own fields.
    const rec = numstat[i++];
    const t1 = rec.indexOf('\t');
    const t2 = rec.indexOf('\t', t1 + 1);
    const [add, del, path] = [rec.slice(0, t1), rec.slice(t1 + 1, t2), rec.slice(t2 + 1)];
    const name = path === '' ? (i++, numstat[i++]) : path;
    counts.set(name, { additions: Number(add) || 0, deletions: Number(del) || 0 });
  }
  for (const f of files) {
    const c = counts.get(f.filename) ?? { additions: 0, deletions: 0 };
    Object.assign(f, c, { changes: c.additions + c.deletions });
    const paths = f.previous_filename ? [f.previous_filename, f.filename] : [f.filename];
    // Literal pathspecs: a name like src/[id].js is otherwise a glob that also matches src/i.js.
    // The a/ and b/ prefixes and unquoted non-ASCII names are the headers fileRecords() matches,
    // whatever diff.noprefix or core.quotePath say.
    const out = git(cwd, [...PATCH, ...DIFF, base, head, '--', ...paths]);
    const patches = fileRecords(out, f).map(patchOf).filter((p) => p !== undefined);
    if (patches.length) f.patch = patches.join('\n');
  }
  return files;
}

/**
 * The file records of `out` (git diff output for f's paths) that are f's own: those whose header
 * is exactly `diff --git a/<from> b/<to>`. A path's diff can hold other records: a rename's old
 * path can hold a new file, and a path is also a directory prefix (src/item removed for
 * src/item/child.js). A type change is two records under one header. Pure.
 */
export function fileRecords(out, f) {
  const header = `diff --git ${gitQuoted(`a/${f.previous_filename ?? f.filename}`)} ${gitQuoted(`b/${f.filename}`)}\n`;
  return out.split(/^(?=diff --git )/m).filter((r) => r.startsWith(header));
}

/** A path as a git diff header writes it with core.quotePath off: C-quoted when it holds a quote, a backslash or a control character. Pure. */
export function gitQuoted(path) {
  if (!/[\x00-\x1f"\\\x7f]/.test(path)) return path;
  const esc = { '\x07': 'a', '\b': 'b', '\t': 't', '\n': 'n', '\v': 'v', '\f': 'f', '\r': 'r', '"': '"', '\\': '\\' };
  return `"${[...path].map((c) => (esc[c] ? `\\${esc[c]}` : /[\x00-\x1f\x7f]/.test(c) ? `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}` : c)).join('')}"`;
}

/** A file record's hunks from the first @@, as GitHub sends a patch; undefined when it has none. Pure. */
export function patchOf(record) {
  const at = record.search(/^@@/m);
  return at < 0 ? undefined : record.slice(at).replace(/\n$/, '');
}

/** The commits base..head, oldest first, as GitHub lists a PR's commits: { sha, commit: { message } }. */
export function branchCommits(cwd, base, head) {
  return git(cwd, ['log', '--reverse', '--format=%H%x00%B%x1e', `${base}..${head}`])
    .split('\x1e').map((c) => c.replace(/^\n/, '')).filter((c) => c.includes('\0'))
    .map((c) => { const [sha, message] = c.split('\0'); return { sha, commit: { message: message.replace(/\n+$/, '') } }; });
}

/** The base ref to compare against: --base, else origin's default branch, else origin/main. */
export function baseRef(cwd, given) {
  if (given) return given;
  const head = git(cwd, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { allowFail: true });
  return head?.trim() || 'origin/main';
}

/** The repository kinds GitHub's `visibility` names. */
const VISIBILITIES = new Set(['public', 'private', 'internal']);

/** A repository's kind as GitHub gives it: `visibility`, else `private`; null when neither tells. Pure. */
export function visibilityOf(repo) {
  if (VISIBILITIES.has(repo?.visibility)) return repo.visibility;
  return repo?.private === true ? 'private' : repo?.private === false ? 'public' : null;
}

/** gh api, parsed; null when gh is missing or the call fails. */
/**
 * A REST read through gh, every page of it; null when gh fails or prints no JSON. It asks
 * github.com whatever host gh is set to (GH_HOST), as packedTrust does, so a pack's pull request,
 * reviews, visibility and trust boundary all come from the one host.
 */
export function ghApi(path, run = ghRun) {
  const r = run(['api', '--hostname', 'github.com', '--paginate', '--slurp', path]);
  if (r.status !== 0) return null;
  try { const pages = JSON.parse(r.stdout); return pages.length === 1 && !Array.isArray(pages[0]) ? pages[0] : pages.flat(); } catch { return null; }
}

/**
 * The line a local review prints above its verdict text, and the marker every verdict ends with:
 * the head is read from that footer, its own last line, never from a marker a finding quotes. A
 * saved file holds one review: one such line, a blank line, then verdict text, then the footer.
 * A review starts at a whole banner line (model, "(nothing posted)" and its verdict) followed by
 * the blank line; a line in a finding that only starts like a banner is verdict text.
 */
const BANNER = /^Redline local review on [^\n]* \(nothing posted\): (APPROVE|REQUEST_CHANGES)\n\n/gm;
const HEAD_FOOTER = /(?:^|\n)<!-- redline:head=([0-9a-f]{40}) -->[ \t]*$/;

/**
 * An earlier Redline verdict the author kept, as { state, commit_id, body }. Two forms: the
 * verdict.json a CI review uploads (its redline-verdict artifact: event, body, head_sha), and the
 * output of an earlier `local.mjs review` saved as printed, whose head is the marker its verdict
 * ends with. Anything else is an error that names the file: a row with no head or no verdict
 * would be an earlier request the review cannot place, and a blank body one it cannot read. The
 * row carries no login: the host gives it the reviewer login it reads reviews by (reviewLocal). Pure.
 */
export function earlierReview(text, name = 'the file') {
  let v = null;
  try { v = JSON.parse(text); } catch { v = null; }
  if (v !== null && typeof v === 'object') {
    const state = v.event === 'APPROVE' ? 'APPROVED' : v.event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : null;
    if (!state || typeof v.body !== 'string' || !v.body.trim() || typeof v.head_sha !== 'string' || !SHA.test(v.head_sha)) {
      throw new Error(`${name} is JSON but not a verdict.json: it needs event (APPROVE or REQUEST_CHANGES), a body that is not blank and a full head_sha`);
    }
    return { state, commit_id: v.head_sha, body: v.body };
  }
  const saved = String(text).replace(/\r\n/g, '\n');
  // Two runs in one file (tee -a) would give one run's verdict and another's head: refused, as is
  // any file whose single review is not verdict text ending in its footer.
  const runs = [...saved.matchAll(BANNER)];
  if (runs.length > 1) throw new Error(`${name} holds ${runs.length} local reviews; keep one review per file and give each its own --earlier`);
  const m = runs[0] ?? null;
  const body = m ? saved.slice(m.index + m[0].length).trimEnd() : '';
  const footer = HEAD_FOOTER.exec(body);
  if (!m || !footer) throw new Error(`${name} is neither a verdict.json nor the saved output of a local review (its "Redline local review on ..." line and the head marker the verdict ends with)`);
  if (!body.slice(0, footer.index).trim()) throw new Error(`${name} has a local review line and a head marker but no verdict text between them`);
  return { state: m[1] === 'APPROVE' ? 'APPROVED' : 'CHANGES_REQUESTED', commit_id: footer[1], body: body.trim() };
}

/**
 * Everything review needs about the change, from the repository at `cwd`. opts: base, pr, title,
 * body, repo, fetchPr(repo, n) -> { pr, reviews } (gh by default) for --pr, and earlier: the
 * verdicts the author kept (earlierReview), packed apart from the PR's reviews and in the order
 * given; the host merges them after those, under its own reviewer login.
 *
 * `since` is what a round after a verdict reads first: { head, files } for the head last judged
 * (review.mjs lastJudged over the PR's reviews and then the kept ones) and the files that differ
 * between that commit's tree and HEAD's, or null when there is no such verdict, its commit is not
 * in this repository, or the two trees are the same. As the gate's deltaSince does, it leaves out
 * a file the change does not touch, at HEAD or at that commit (from its merge base with the base
 * branch): a merge of the base branch brought it. When that commit has no merge base with the
 * base branch here, every file is kept; when nothing is left, there is no delta.
 */
export function buildChange(cwd, opts = {}) {
  // The commit reviewed: HEAD, or opts.head, a full sha (the fix lane packs a commit it has not
  // checked out), with opts.headRef as its branch's name.
  if (opts.head !== undefined && !SHA.test(String(opts.head))) throw new Error('the head to pack is not a full commit sha');
  const head = opts.head ?? git(cwd, ['rev-parse', 'HEAD']).trim();
  const headRef = opts.headRef ?? git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  const ref = baseRef(cwd, opts.base);
  const base = git(cwd, ['merge-base', ref, head]).trim();
  if (base === head) throw new Error(`HEAD is ${ref}: there is nothing to review (commit the change on a branch first)`);
  // The repository as named: null when neither --repo nor origin names one, and only then is the
  // placeholder shown, so a repository that is really called that is still looked up.
  const named = opts.repo || repoFromUrl(git(cwd, ['remote', 'get-url', 'origin'], { allowFail: true })) || null;
  const repo = named ?? 'local/repository';
  const files = changedFiles(cwd, base, head);
  if (!files.length) throw new Error(`no file differs between ${ref} and HEAD`);
  const commits = branchCommits(cwd, base, head);
  // The protected paths come from the base branch's tip, as CI reads them at pr.base.sha; the
  // merge base only bounds the diff, and the tip may have changed .gitattributes since.
  const tip = git(cwd, ['rev-parse', `${ref}^{commit}`]).trim();
  const attributes = git(cwd, ['show', `${tip}:.gitattributes`], { allowFail: true }) ?? '';
  // The trust boundary of the repository --repo names, from GitHub (fetchTrust; the command line
  // passes packedTrust): null is passed without the flag, whatever origin names. Without a
  // fetchTrust none is packed.
  const trust = String(opts.fetchTrust?.(opts.repo || null)?.text ?? '');
  let pr = null;
  let reviews = [];
  // What kind of repository it is, for the brief's first line as the gate writes it (review.mjs
  // repositoryLine): from the PR when one is read, else one read of the repository (fetchRepo; the
  // command line passes gh's); null when no read told. And where the branch is: the PR's head
  // repository, and null without a PR, since nothing here says where an unpushed branch will go
  // (a fork's checkout can name the upstream as its base).
  let visibility = null;
  let headRepo = null;
  if (opts.pr) {
    const got = (opts.fetchPr ?? ((r, n) => ({ pr: ghApi(`repos/${r}/pulls/${n}`), reviews: ghApi(`repos/${r}/pulls/${n}/reviews?per_page=100`) })))(repo, opts.pr);
    if (!got?.pr?.number) throw new Error(`could not read ${repo}#${opts.pr} (is gh signed in?)`);
    // A failed read is not an empty history: the review would go ahead without Redline's open requests.
    if (!Array.isArray(got.reviews)) throw new Error(`could not read the reviews of ${repo}#${opts.pr}`);
    pr = got.pr;
    visibility = visibilityOf(pr.base?.repo);
    headRepo = typeof pr.head?.repo?.full_name === 'string' && pr.head.repo.full_name ? pr.head.repo.full_name : null;
    reviews = got.reviews.map((r) => ({ user: { login: r.user?.login ?? '' }, state: r.state, commit_id: r.commit_id, body: r.body ?? '' }));
  }
  if (visibility === null && named !== null && opts.fetchRepo) visibility = visibilityOf(opts.fetchRepo(named));
  // The trees are compared, not the histories: after a squash or a rebase the head last judged is no
  // ancestor of HEAD, and a compare from their merge base would be the whole change again.
  const judged = lastJudged([...reviews, ...(opts.earlier ?? []).map((e) => ({ ...e, user: { login: REVIEWER_LOGIN } }))], head);
  let since = null;
  if (judged && git(cwd, ['cat-file', '-e', `${judged.commit_id}^{commit}`], { allowFail: true }) !== null) {
    let moved = changedFiles(cwd, judged.commit_id, head);
    if (ownFiles(moved, files).length < moved.length) {
      const from = git(cwd, ['merge-base', ref, judged.commit_id], { allowFail: true })?.trim();
      if (from) {
        // Names only, both sides of a rename apart: ownFiles matches either name.
        const before = git(cwd, ['diff', '-z', '--name-only', '--no-renames', '--no-ext-diff', '--no-relative', '--ignore-submodules=none', from, judged.commit_id])
          .split('\0').filter(Boolean).map((filename) => ({ filename }));
        moved = ownFiles(moved, files, before);
      }
    }
    if (moved.length) since = { head: judged.commit_id, files: moved };
  }
  const last = commits.at(-1)?.commit.message ?? '';
  return {
    repo,
    visibility,
    headRepo,
    number: pr?.number ?? 0,
    title: opts.title ?? pr?.title ?? last.split('\n')[0],
    body: opts.body ?? pr?.body ?? '',
    author: pr?.user?.login ?? (git(cwd, ['config', 'user.name'], { allowFail: true })?.trim() || 'local'),
    // GitHub's account type for the author, which review.mjs asks for before it reads a description
    // as Dependabot's. Empty when the body is not the PR's own (--body-file) or there is no PR.
    authorType: opts.body === undefined ? String(pr?.user?.type ?? '') : '',
    head: { ref: headRef, sha: head },
    base: { ref: ref.replace(/^origin\//, ''), sha: base },
    files, commits, attributes, trust, reviews, earlier: opts.earlier ?? [], since,
  };
}

/**
 * The tracked files of commit `sha` with their committed bytes: every blob `git ls-tree -r` lists,
 * read with `git cat-file`. git archive and a checkout would apply export-ignore, export-subst,
 * eol and filter settings, so the files read would not be the commit's. A symlink comes back as a
 * file holding its target, as the CI checkout of a fork head writes one; a submodule is left out.
 * Returns [{ path, executable, data }].
 */
export function committedTree(cwd, sha) {
  const entries = [];
  for (const line of git(cwd, ['ls-tree', '-r', '-z', '--full-tree', sha]).split('\0')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, obj] = line.slice(0, tab).split(' ');
    if (type === 'blob') entries.push({ path: line.slice(tab + 1), executable: mode === '100755', obj });
  }
  if (!entries.length) return [];
  // One cat-file for every blob; each answer is the line "<sha> blob <size>", the bytes, a newline.
  const r = spawnSync('git', ['cat-file', '--batch'], { cwd, input: `${entries.map((e) => e.obj).join('\n')}\n`, maxBuffer: 2 * 1024 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git cat-file failed: ${String(r.stderr ?? '').trim().slice(0, 300)}`);
  let at = 0;
  for (const e of entries) {
    const nl = r.stdout.indexOf(0x0a, at);
    const [obj, type, size] = r.stdout.toString('latin1', at, nl).split(' ');
    if (obj !== e.obj || type !== 'blob') throw new Error(`git cat-file answered ${obj} ${type} for ${e.path}`);
    e.data = r.stdout.subarray(nl + 1, nl + 1 + Number(size));
    at = nl + 1 + Number(size) + 1;
    delete e.obj;
  }
  return entries;
}

/**
 * A tar of [{ path, data, executable }] and directories [{ path, dir: true }]: ustar headers, with a
 * pax record for a path that is longer than 100 bytes or not printable ASCII. Owners are 0 and
 * times 0; the host unpacks without either. Pure.
 */
export function tarOf(entries) {
  const parts = [];
  const pad = (n) => Buffer.alloc((512 - (n % 512)) % 512);
  const header = (name, size, type, mode) => {
    const h = Buffer.alloc(512);
    h.write(name, 0, 100, 'utf8');
    h.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 'ascii');
    h.write('0000000\0', 108, 'ascii');
    h.write('0000000\0', 116, 'ascii');
    h.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
    h.write('00000000000\0', 136, 'ascii');
    h.write('        ', 148, 'ascii');
    h.write(type, 156, 'ascii');
    h.write('ustar\0', 257, 'ascii');
    h.write('00', 263, 'ascii');
    let sum = 0;
    for (const byte of h) sum += byte;
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
    return h;
  };
  entries.forEach((e, i) => {
    let name = e.path;
    if (Buffer.byteLength(e.path) > 100 || /[^\x20-\x7e]/.test(e.path)) {
      // A pax record is "<length> path=<path>" and a newline, the length counting its own digits.
      const body = ` path=${e.path}\n`;
      let len = Buffer.byteLength(body);
      while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
      const rec = Buffer.from(`${len}${body}`);
      parts.push(header(`PaxHeaders/${i}`, rec.length, 'x', 0o644), rec, pad(rec.length));
      name = `pax-path-${i}`;
    }
    if (e.dir) parts.push(header(name, 0, '5', 0o755));
    else parts.push(header(name, e.data.length, '0', e.executable ? 0o755 : 0o644), e.data, pad(e.data.length));
  });
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

/**
 * The pack: change.json at the top, the head's tracked files as committed under tree/. tree/ is its
 * own entry, so a head that removed every file still unpacks with one to read.
 */
export function packChange(cwd, change) {
  const tree = committedTree(cwd, change.head.sha).map((e) => ({ ...e, path: `tree/${e.path}` }));
  return tarOf([{ path: 'change.json', data: Buffer.from(JSON.stringify(change)), executable: false }, { path: 'tree/', dir: true }, ...tree]);
}

/** A change.json read back, checked for the fields review uses. Returns { change } or { error }. Pure. */
export function checkChange(change) {
  if (!change || typeof change !== 'object') return { error: 'change.json is not an object' };
  if (typeof change.repo !== 'string' || !change.repo) return { error: 'change.json has no repo' };
  if (!SHA.test(change.head?.sha ?? '') || !SHA.test(change.base?.sha ?? '')) return { error: 'change.json needs full head and base shas' };
  if (!Array.isArray(change.files) || !change.files.length || change.files.some((f) => typeof f?.filename !== 'string')) return { error: 'change.json has no files' };
  if (!Array.isArray(change.commits)) return { error: 'change.json has no commits' };
  if (change.visibility != null && !VISIBILITIES.has(change.visibility)) return { error: 'change.json names a visibility that is not public, private, internal or null' };
  if (change.headRepo != null && (typeof change.headRepo !== 'string' || !change.headRepo)) return { error: 'change.json has a head repository that is not a name' };
  const earlier = change.earlier ?? [];
  if (!Array.isArray(earlier) || earlier.some((e) => !['APPROVED', 'CHANGES_REQUESTED'].includes(e?.state) || typeof e.commit_id !== 'string' || !SHA.test(e.commit_id) || typeof e.body !== 'string' || !e.body.trim())) {
    return { error: 'change.json has an earlier verdict without a state, a full head sha and a body' };
  }
  const since = change.since ?? null;
  if (since !== null && (typeof since !== 'object' || !SHA.test(String(since.head ?? '')) || !Array.isArray(since.files) || !since.files.length || since.files.some((f) => typeof f?.filename !== 'string'))) {
    return { error: 'change.json has a delta without a full head sha and files' };
  }
  return { change };
}

/**
 * Review an unpacked change. ctx is a review ctx without the PR fields (modelContext(), system,
 * log); dir holds change.json and tree/. Returns { verdict, body }.
 */
export async function reviewLocal(ctx, dir) {
  const checked = checkChange(JSON.parse(readFileSync(join(dir, 'change.json'), 'utf8')));
  if (checked.error) throw new Error(checked.error);
  const c = checked.change;
  if (ctx.expectRepo && c.repo.toLowerCase() !== ctx.expectRepo.toLowerCase()) throw new Error(`the pack is not of ${ctx.expectRepo}, the one repository this review is for`);
  const repoRef = { full_name: c.repo, ...(VISIBILITIES.has(c.visibility) ? { visibility: c.visibility } : {}) };
  // Where the branch is, only as the pack recorded it: a pack without headRepo says nothing of it.
  const headRef = typeof c.headRepo === 'string' ? { full_name: c.headRepo } : null;
  const pr = {
    number: c.number || 0, title: String(c.title ?? ''), body: String(c.body ?? ''), user: { login: String(c.author ?? ''), ...(c.authorType ? { type: String(c.authorType) } : {}) },
    head: { ref: String(c.head.ref ?? ''), sha: c.head.sha, repo: headRef }, base: { ref: String(c.base.ref ?? ''), sha: c.base.sha, repo: repoRef },
  };
  const review = { ...ctx, repo: c.repo, checkout: join(dir, 'tree') };
  if (!existsSync(review.checkout)) throw new Error('the pack has no tree/');
  let protectedSet = new Set();
  try {
    protectedSet = protectedIn(String(c.attributes ?? ''), c.files.filter((f) => f.status !== 'removed').map((f) => f.filename));
  } catch (e) {
    ctx.log?.(`no path counts as ${PROTECTED_ATTR}: ${e.message}`);
  }
  routeModel(review, c.files);
  // The verdicts the author kept are Redline's by the login this host reads Redline's reviews by,
  // whatever the login was where they were packed; they follow the PR's own reviews.
  const kept = (c.earlier ?? []).map((e) => ({ user: { login: REVIEWER_LOGIN }, state: e.state, commit_id: e.commit_id, body: e.body }));
  const reviews = [...(c.reviews ?? []), ...kept];
  // The delta is shown only when it starts at the head this host's own rule picks from those reviews.
  const judged = lastJudged(reviews, c.head.sha);
  const since = c.since && judged?.commit_id === c.since.head ? c.since : null;
  if (c.since && !since) ctx.log?.(`the pack's delta starts at ${c.since.head.slice(0, 7)}, which is not the head last judged, so the whole change is shown`);
  const { review: r, verdict, notes } = await reviewChange(review, { pr, files: c.files, commits: c.commits, reviews, protectedSet, since, trust: trustWithin(c.trust, ctx.log) });
  return { verdict, body: renderBody(r, verdict, c.head.sha, notes), model: review.model, head: c.head.sha, repo: c.repo };
}

/**
 * Put an approving review of `headSha` on record in `dir` (review.mjs approvedLocally reads it
 * when the pull request's review holds a head for one). The record is written whole under another
 * name and moved into place. It is given to the directory's group and made readable by that
 * group, whatever the writer's own group and umask are: the review in CI runs under its own
 * account, and the directory's group is how the host lets that account read. Both changes are
 * made on the file this call opened, never by its name: another writer of the directory can put
 * something else under that name, and this writer's rights must not reach what is put there.
 * Where the writer may not give a file to that group, that is an error. The move into place and
 * the removal after a failed step are by name, so they move or remove whatever is under the
 * temporary name by then; a name another writer held before this call made its file is left
 * alone (the exclusive create fails first).
 * The record names the commit, the repository the review read it as and the model it was read
 * on (`head`, `repo`, `model`); the review in CI takes it only for that repository and a model its
 * host pins. The directory is the host's to make; one that is not there is an error, as is a sha
 * that is not a full one, a repository that is no owner/name or no model. Returns the record's path. `io` replaces the group change and the other name in
 * tests.
 */
export function recordLocalApprove(dir, { head: headSha, repo, model } = {}, at = new Date().toISOString(), io = {}) {
  if (!SHA.test(String(headSha))) throw new Error('the reviewed head is not a full sha');
  if (typeof repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || typeof model !== 'string' || !model) {
    throw new Error('a record names the repository (owner/name) and the model the review was read on');
  }
  const fs = { fchown: fchownSync, tmpName: () => `.${headSha}.${randomBytes(6).toString('hex')}.tmp`, ...io };
  const file = localReadFile(dir, headSha, repo, model);
  const tmp = join(dir, fs.tmpName());
  let made = false;
  try {
    const fd = openSync(tmp, 'wx', 0o640);
    made = true;
    try {
      writeFileSync(fd, `${JSON.stringify(localReadRecord(headSha, at, repo, model))}\n`);
      // Nothing to give where the system has no user and group ids.
      if (typeof process.getuid === 'function') fs.fchown(fd, process.getuid(), statSync(dir).gid);
      fchmodSync(fd, 0o640);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } catch (e) {
    if (made) rmSync(tmp, { force: true });
    throw e;
  }
  return file;
}

/** --name value pairs; a flag without a value is an error. Pure. */
/**
 * The host's settings for a review here, read as review.mjs reads them in CI: the env file's, with
 * the model pins of the file its REDLINE_MODELS_FILE names laid over them (withModelsFile). A host
 * may keep model keys in the env file for callers pinned to an older Redline; the models file is
 * what the review in CI reads on, so the review here reads on it too. `readFile` reads the models
 * file (the file system's by default). Returns { secrets, notes } or { error }.
 */
export function hostSettings(envText, readFile) {
  const pinned = withModelsFile(parseEnvFile(envText), readFile);
  return pinned.error ? { error: pinned.error } : { secrets: pinned.secrets, notes: pinned.notes };
}

// ---------- reads kept between reviews ----------

const KEPT = /^(\d{4,})\.txt$/;

/**
 * The reads kept in `dir`, oldest first, as [{ file, bytes, text }] (text is the bytes read as
 * UTF-8): none when no directory is named or there is none by that name. A directory that is
 * there and cannot be listed throws: its reads are not known, which is not the same as none.
 * Only a file named by a number is a read.
 */
export function keptReads(dir) {
  if (!dir) return [];
  let names;
  try { names = readdirSync(dir); } catch (e) {
    if (e?.code === 'ENOENT') return [];
    throw new Error(`the reads in ${dir} cannot be listed (${e?.code ?? e?.message})`);
  }
  const n = (f) => Number(KEPT.exec(f)[1]);
  return names.filter((f) => KEPT.test(f)).sort((a, b) => n(a) - n(b)).map((f) => {
    const bytes = readFileSync(join(dir, f));
    return { file: join(dir, f), bytes, text: bytes.toString('utf8') };
  });
}

const KEEP_IO = { open: openSync, write: writeFileSync, close: closeSync, link: linkSync, remove: rmSync };

/**
 * Whether a read can be kept in `dir`, found out the way keepRead will keep one: the directory is
 * made, and a file is made in it with `wx` and removed again. Throws what stopped it. `read` calls
 * this before it runs the command, so a directory that is there and cannot be written costs no
 * review. `io` replaces the file calls (the tests pass their own).
 */
export function probeReads(dir, io = {}) {
  const fs = { ...KEEP_IO, ...io };
  mkdirSync(dir, { recursive: true });
  const probe = join(dir, `.keeping-${process.pid}-${randomBytes(6).toString('hex')}`);
  fs.close(fs.open(probe, 'wx'));
  fs.remove(probe, { force: true });
}

/**
 * Keep one review in `dir`, the directory the caller names with --reads. `bytes` is what a review
 * printed (a Buffer, or a string) or a verdict.json. It has to read as one review (earlierReview:
 * anything else throws and nothing is written); with `head`, as a review of that commit; with
 * `state`, as a review with that verdict.
 *
 * The bytes are written whole to a file no pack reads, opened so that it is this call's alone, and
 * the read gets its number by a hard link, which makes the numbered file with all of its bytes or
 * fails because the number is taken. So a pack finds a kept read whole or not at all, and two
 * keepers never share a number: the one that lost looks again and takes the next. Bytes that are
 * kept already are not kept twice. Once the unnumbered file is this call's it is removed whatever
 * happens next; a removal that fails does not undo a read that got its number, and `leftover`
 * says so. The file name is the number. The one part of a review that reaches git is the commit
 * its footer names, which earlierReview takes only as 40 hex characters: it is the argument of
 * `git cat-file` and, when that finds a commit, of `git update-ref`.
 *
 * The commit the review judged gets the ref refs/redline/reads/<sha> when it is a commit of the
 * repository at `cwd`. Returns { file, head, count, known, pinned, leftover }: known is whether
 * the commit is one of that repository, pinned whether the ref was written. `io` replaces the file
 * calls (the tests pass their own).
 */
export function keepRead(cwd, bytes, { dir = null, head = null, state = null, name = 'the review', io = {} } = {}) {
  const fs = { ...KEEP_IO, ...io };
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), 'utf8');
  const row = earlierReview(buf.toString('utf8'), name);
  if (head && row.commit_id !== head) throw new Error(`${name} is a review of ${row.commit_id.slice(0, 7)}, not of ${head.slice(0, 7)}`);
  if (state && row.state !== state) throw new Error(`${name} is a review that ${row.state === 'APPROVED' ? 'approves' : 'asks for changes'}, and the command's status says the other`);
  if (!dir) throw new Error('no directory to keep the read in: name one with --reads');
  mkdirSync(dir, { recursive: true });
  const whole = join(dir, `.keeping-${process.pid}-${randomBytes(6).toString('hex')}`);
  // Opened so that it fails when the name is taken: then the file is another keeper's, and nothing here is removed.
  const fd = fs.open(whole, 'wx');
  let file = null;
  let count = 0;
  let leftover = false;
  try {
    try { fs.write(fd, buf); } finally { fs.close(fd); }
    for (let tries = 0; file === null; tries++) {
      const kept = keptReads(dir);
      const same = kept.find((k) => k.bytes.equals(buf));
      if (same) { file = same.file; count = kept.length; break; }
      if (tries >= 50) throw new Error(`no number could be taken in ${dir}: ${tries} were taken by others in turn`);
      const next = join(dir, `${String((kept.length ? Number(KEPT.exec(basename(kept.at(-1).file))[1]) : 0) + 1).padStart(4, '0')}.txt`);
      try { fs.link(whole, next); file = next; count = kept.length + 1; } catch (e) { if (e?.code !== 'EEXIST') throw e; }
    }
  } finally {
    try { fs.remove(whole, { force: true }); } catch { leftover = true; }
  }
  const known = git(cwd, ['cat-file', '-e', `${row.commit_id}^{commit}`], { allowFail: true }) !== null;
  const pinned = known && git(cwd, ['update-ref', `refs/redline/reads/${row.commit_id}`, row.commit_id], { allowFail: true }) !== null;
  return { file, head: row.commit_id, count, known, pinned, leftover };
}

/**
 * The earlier verdicts a pack carries: the reads kept in `dir` (none without one), oldest first,
 * then each --earlier file in the order given, one that repeats a kept read left out. A kept file
 * that no longer reads as a review throws by its name. Returns { rows, kept }.
 */
export function earlierRows(files = [], dir = null) {
  const kept = keptReads(dir).map((k) => earlierReview(k.text, k.file));
  const same = (a, b) => a.commit_id === b.commit_id && a.state === b.state && a.body === b.body;
  const given = files.map((f) => earlierReview(readFileSync(f, 'utf8'), f)).filter((g) => !kept.some((k) => same(k, g)));
  return { rows: [...kept, ...given], kept: kept.length };
}

/** argv cut at its first `--`: { own, command }, command null when there is none. Pure. */
export function splitCommand(argv) {
  const cut = argv.indexOf('--');
  return cut < 0 ? { own: argv, command: null } : { own: argv.slice(0, cut), command: argv.slice(cut + 1) };
}

/**
 * Run `command` (its argv, no shell) with the pack on its stdin. Its stdout is passed on as it comes
 * and returned whole, as the bytes it was; its stderr is this process's. Passing on and capturing
 * are apart: when whoever reads `stdout` goes away (a closed pipe), the passing on stops and the
 * command is still read to its end, so its review is not lost with its reader. The listener that
 * hears the reader go stays on `stdout` after the command has ended: a write can still be queued
 * then, and its failure must find someone listening. Resolves { status,
 * out, error }: status is the command's exit status, or null when it could not be started or a
 * signal ended it.
 */
export function runReview(command, tar, { stdout = process.stdout } = {}) {
  return new Promise((done) => {
    const child = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'inherit'] });
    const chunks = [];
    let passing = true;
    stdout.on('error', () => { passing = false; });
    child.on('error', (e) => done({ status: null, out: Buffer.alloc(0), error: e.message }));
    child.stdout.on('data', (d) => {
      chunks.push(d);
      if (passing) { try { stdout.write(d); } catch { passing = false; } }
    });
    // A command that ends before it has read the whole pack closes the pipe; its status says what happened.
    child.stdin.on('error', () => {});
    child.on('close', (status) => done({ status, out: Buffer.concat(chunks), error: null }));
    child.stdin.end(tar);
  });
}

/** The line that says a read was kept, and what did not follow: the ref on its commit, the removal of the unnumbered file. Pure. */
export const keptLine = (k) => `redline local: kept as ${k.file}; ${k.count} read(s) are kept there${k.pinned ? ''
  : k.known ? `, but the ref that holds ${k.head.slice(0, 7)} could not be written` : `, and ${k.head.slice(0, 7)} is not a commit of this repository, so no ref holds it`}${
  k.leftover ? '; the unnumbered file it was written to could not be removed (no pack reads it)' : ''}`;

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
    // --earlier is given once per file; every other flag once.
    if (a === '--earlier') (out.earlier ??= []).push(v);
    else out[a.slice(2)] = v;
    i++;
  }
  return out;
}

/** Exits 2, saying where to run `mode`, when the working directory is in no git repository. */
function needRepository(mode) {
  if (git(process.cwd(), ['rev-parse', '--show-toplevel'], { allowFail: true }) === null) {
    console.error(`redline local: ${process.cwd()} is not in a git repository; run ${mode} inside the repository whose branch you want reviewed (cd there first)`);
    process.exit(2);
  }
}

/**
 * The change `pack` and `read` send, from the command line's flags, with what was found said on
 * stderr. Exits 2 on a flag or a file it cannot use.
 */
function changeFromArgs(args) {
  const cwd = process.cwd();
  needRepository(args._[0]);
  const pr = args.pr === undefined ? 0 : Number(args.pr);
  if (!Number.isInteger(pr) || pr < 0) { console.error('--pr must be a PR number'); process.exit(2); }
  let earlier;
  try { earlier = earlierRows(args.earlier ?? [], args.reads ?? null); } catch (e) {
    console.error(`redline local: ${e.message}`);
    process.exit(2);
  }
  const change = buildChange(cwd, {
    base: args.base, pr, repo: args.repo, title: args.title, fetchRepo: (r) => ghApi(`repos/${r}`),
    fetchTrust: (repo) => { const packed = packedTrust(repo); if (packed.note) console.error(`redline local: ${packed.note}`); return packed; },
    body: args['body-file'] === undefined ? undefined : readFileSync(args['body-file'], 'utf8'),
    earlier: earlier.rows,
  });
  console.error(`redline local: ${change.files.length} file(s), ${change.commits.length} commit(s), ${change.base.ref}@${change.base.sha.slice(0, 7)}..${change.head.sha.slice(0, 7)}${change.number ? `, as ${change.repo}#${change.number}` : ''}`);
  if (earlier.kept) console.error(`redline local: ${earlier.kept} read(s) kept in ${args.reads} are passed as earlier verdicts, oldest first`);
  // Said too when the directory holds none, so that a mistyped --reads does not look like a first read.
  else if (args.reads !== undefined) console.error(`redline local: no read is kept in ${args.reads}, so none is passed`);
  console.error(change.since ? `redline local: ${change.since.files.length} file(s) moved since ${change.since.head.slice(0, 7)} was reviewed; they are read first` : 'redline local: no delta (no earlier verdict at another head whose commit is in this repository, or none of the pull request\'s own files moved since it), so the whole change is read');
  return change;
}

async function main() {
  const { own, command } = splitCommand(process.argv.slice(2));
  let args;
  try { args = parseArgs(own); } catch (e) { console.error(e.message); process.exit(2); }
  const mode = args._[0];
  if (command !== null && mode !== 'read') { console.error('only read takes a command after --'); process.exit(2); }
  if (mode === 'pack') {
    if (process.stdout.isTTY) { console.error('pack writes a tar: pipe it to the host (| ssh <host> /opt/askalf/redline-local.sh)'); process.exit(2); }
    process.stdout.write(packChange(process.cwd(), changeFromArgs(args)));
    return;
  }
  if (mode === 'keep') {
    const file = args._[1];
    if (!file || !args.reads) { console.error('usage: local.mjs keep --reads <dir> <a verdict.json, or the saved output of a local review>'); process.exit(2); }
    needRepository('keep');
    try { console.error(keptLine(keepRead(process.cwd(), readFileSync(file), { dir: args.reads, name: file }))); } catch (e) {
      console.error(`redline local: ${e.message}`);
      process.exit(2);
    }
    return;
  }
  if (mode === 'read') {
    if (!command?.length || !args.reads) {
      console.error('usage: local.mjs read --reads <dir> [pack\'s other flags] -- <the command that takes the pack on stdin and prints the review>');
      process.exit(2);
    }
    const cwd = process.cwd();
    // Before the review is paid for: a file has to be makeable in the directory, as keeping will make one.
    try { probeReads(args.reads); } catch (e) {
      console.error(`redline local: a read cannot be kept in ${args.reads} (${e?.code ?? e?.message}), so the command is not run`);
      process.exit(2);
    }
    const change = changeFromArgs(args);
    const r = await runReview(command, packChange(cwd, change));
    if (r.status !== 0 && r.status !== 1) {
      console.error(`redline local: ${r.error ? `${command[0]} could not be run (${r.error})` : `the command ended with ${r.status === null ? 'a signal' : `status ${r.status}`}`}, so there is no review to keep`);
      process.exitCode = Number.isInteger(r.status) && r.status > 1 ? r.status : 2;
      return;
    }
    // Kept only as a review of the head that was packed, whose verdict is the one the status gives.
    try {
      console.error(keptLine(keepRead(cwd, r.out, { dir: args.reads, head: change.head.sha, state: r.status === 0 ? 'APPROVED' : 'CHANGES_REQUESTED', name: 'the command\'s output' })));
    } catch (e) {
      console.error(`redline local: the command ended with status ${r.status}, and its output was not kept: ${e.message}`);
      process.exitCode = 3;
      return;
    }
    process.exitCode = r.status;
    return;
  }
  if (mode === 'review') {
    const dir = args._[1];
    if (!dir) { console.error('usage: local.mjs review <dir with change.json and tree/>'); process.exit(2); }
    const env = process.env;
    // Set at all, the one repository this review is for: blank or no owner/name is an error, before
    // any host file is read. Only a setting that is not there leaves the review unrestricted.
    const expectRepo = env.REDLINE_LOCAL_REPO === undefined ? '' : String(env.REDLINE_LOCAL_REPO).trim();
    if (env.REDLINE_LOCAL_REPO !== undefined && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(expectRepo)) {
      console.error('redline local: REDLINE_LOCAL_REPO is set and is not an owner/name');
      process.exit(2);
    }
    let secrets;
    let system;
    try {
      if (!env.REDLINE_ENV_FILE) throw new Error('REDLINE_ENV_FILE is not set');
      const host = hostSettings(readFileSync(env.REDLINE_ENV_FILE, 'utf8'));
      if (host.error) throw new Error(host.error);
      secrets = host.secrets;
      for (const note of host.notes) console.log(note);
      system = readPrompt(env, 'REDLINE_PROMPT_FILE');
    } catch (e) { console.error(`redline local: ${e.message}`); process.exit(2); }
    const dario = darioAccess(secrets);
    if (dario.error) { console.error(`redline local: ${dario.error}`); process.exit(2); }
    // The lists a blocking finding's rule is held to, as the review in CI reads them.
    const grounds = groundsOf(Object.fromEntries(GROUNDS_KEYS.map((k) => [k, secrets[k] ?? env[k]])));
    if (grounds.error) { console.error(`redline local: ${grounds.error}`); process.exit(2); }
    const ctx = { ...modelContext(secrets, dario), system, context: '', log: (line) => console.log(line), expectRepo, grounds: grounds.grounds };
    console.log(`models: routine ${ctx.model || '-'}, deep ${ctx.deepModel || '-'}${secrets.REDLINE_MODELS_FILE ? ` (pins from ${secrets.REDLINE_MODELS_FILE})` : ''}`);
    let result;
    try { result = await reviewLocal(ctx, dir); } catch (e) {
      console.error(`redline local: the review did not finish: ${e.message}`);
      process.exit(2);
    }
    console.log(`Redline local review on ${result.model} (nothing posted): ${result.verdict}\n\n${result.body}`);
    // An approval goes on record where the host keeps them, so the review in CI can tell that this
    // commit was reviewed before its push. A record that cannot be written changes nothing here:
    // the review stands, and stderr says the record is missing.
    if (result.verdict === 'APPROVE') {
      try {
        // The setting as the review in CI reads it: the host's files, else the environment.
        const reads = localReadsDir(secrets[LOCAL_READS_KEY] ?? env[LOCAL_READS_KEY]);
        if (reads) console.error(`redline local: the approval of ${result.head.slice(0, 7)} is on record as ${recordLocalApprove(reads, { head: result.head, repo: result.repo, model: result.model })}`);
      } catch (e) {
        console.error(`redline local: the approval of ${result.head.slice(0, 7)} is not on record (${e.code ?? e.message})`);
      }
    }
    // Exit once stdout has drained: process.exit would drop what a pipe has not taken yet, the
    // head marker the verdict ends with included, and the saved review could not be read back.
    process.exitCode = result.verdict === 'REQUEST_CHANGES' ? 1 : 0;
    return;
  }
  console.error('usage: local.mjs pack [--base <ref>] [--pr <n>] [--title <t>] [--body-file <f>] [--reads <dir>] [--earlier <file>]... | local.mjs read --reads <dir> [pack\'s other flags] -- <command> | local.mjs keep --reads <dir> <file> | local.mjs review <dir>');
  process.exit(2);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => { console.error(`redline local: ${e.message}`); process.exit(2); });
}
