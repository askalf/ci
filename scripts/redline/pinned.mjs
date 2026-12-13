#!/usr/bin/env node
// The change a moved pin brings in, gathered for the review as its context.
//
// A repository can pin a commit of another repository in a file: one full commit sha. When a pull
// request moves that pin, its diff shows two shas and nothing of what they stand for, and the
// reviewer's tools read the pull request's checkout, where the pinned repository is not. A caller
// that passes pin-file and pin-repo to redline-review.yml has this script run before the review.
// When the pull request moves the pin, it reads the pinned repository's change from the old sha
// to the new one and writes it to a file review.mjs takes as REDLINE_CONTEXT_FILE: a head
// (whether the new pin is on that repository's default branch, the commits) and one part per
// changed file, its patch, files that are not tests first. The file is JSON, context in parts:
// review.mjs knows how much room the pull request's own diff leaves, keeps the whole parts that
// fit and names the rest. Nothing is cut here.
//
// Env: REPO, PR and GH_READ_TOKEN as the review has them. PIN_FILE is the file's path in REPO and
// PIN_REPO the pinned repository (owner/name). PIN_READ_TOKEN reads PIN_REPO's contents; it is
// needed only when the pin moved. REDLINE_FORK=1 marks a fork's pull request, for which the pinned
// repository is not read (the workflow does not pass the token then): a fork picks the two shas,
// and what is read here reaches the review's findings. REDLINE_CONTEXT_OUT names the file to
// write; review.mjs reads context in parts from a .json name. When context is written and GITHUB_OUTPUT is set, `file=<that path>` goes
// there; a pull request that leaves the pin alone writes neither.

import { writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gh, ghAll } from './review.mjs';

const FULL_SHA = /^[0-9a-f]{40}$/;
const NAME_PART = /^[A-Za-z0-9_.-]+$/;

/**
 * Whether a setting is a repository as owner/name: two parts of letters, digits, `_`, `.` and
 * `-`, neither of them `.` or `..`, which a request path would fold into another path. Pure.
 */
export function isRepoName(value) {
  const parts = String(value).split('/');
  return parts.length === 2 && parts.every((p) => NAME_PART.test(p) && p !== '.' && p !== '..');
}

/** Whether a path is a test file by its name: under test/ or tests/, or named *.test.* or *_test.*. Pure. */
export const isTestFile = (name) => /(^|\/)tests?\//.test(String(name)) || /[._]test\.[^/]+$/.test(String(name));

/**
 * The pin on each side of a file's patch: the removed lines and the added lines, each joined and
 * with whitespace taken out, when that is one full commit sha, else null. Pure.
 */
export function pinMove(patch) {
  const side = (mark) => {
    const text = String(patch ?? '').split('\n').filter((l) => l.startsWith(mark))
      .map((l) => l.slice(1)).join('').replace(/\s+/g, '');
    return FULL_SHA.test(text) ? text : null;
  };
  return { from: side('-'), to: side('+') };
}

/** GitHub's compare status of the new pin against the old, as a sentence. Pure. */
export function moveLine(cmp) {
  const ahead = Number(cmp?.ahead_by) || 0;
  const behind = Number(cmp?.behind_by) || 0;
  if (cmp?.status === 'ahead') return `The new pin holds every commit of the old one and ${ahead} more.`;
  if (cmp?.status === 'behind') return `The new pin is an ancestor of the old one, ${behind} commits back: the move takes those commits out, and the patches below show what the new pin adds, which is nothing.`;
  if (cmp?.status === 'diverged') return `The two pins have diverged: the new one has ${ahead} commits the old one lacks and lacks ${behind} the old one has. The patches below show what the new pin adds since their common ancestor, not what the move takes out.`;
  return `GitHub compares the two pins as ${String(cmp?.status)}.`;
}

/**
 * The pinned change as context in parts: { head, parts }. cmp is GitHub's comparison of
 * from...to in the pinned repository (status, commits, files with a patch each); onDefault says
 * whether the new pin is on the default branch named. Each changed file is one part, named for
 * the file, and the files that are not tests come first. Pure.
 */
export function pinnedParts({ file, repo, from, to, cmp, branch, onDefault }) {
  const commits = cmp.commits ?? [];
  const total = Number(cmp.total_commits) || commits.length;
  const files = cmp.files ?? [];
  const head = [
    `The pull request moves the pin in ${file} from ${from} to ${to}, two commits of ${repo}. What follows was read from that repository.`,
    moveLine(cmp),
    `The new pin is ${onDefault ? '' : 'NOT '}on that repository's default branch (${branch}).`,
    '',
    `Commits from the old pin to the new (${total}${commits.length < total ? `, ${commits.length} of them listed` : ''}), oldest first:`,
    ...commits.map((c) => `- ${String(c.sha).slice(0, 7)} ${String(c.commit?.message ?? '').split('\n')[0].slice(0, 200)}`),
    '',
    // GitHub lists no more than 300 files of a comparison.
    `Files changed (${files.length}${files.length >= 300 ? ', and GitHub lists no more than 300' : ''}), tests last:`,
    '',
  ].join('\n');
  const parts = [...files.filter((x) => !isTestFile(x.filename)), ...files.filter((x) => isTestFile(x.filename))].map((f) => {
    const name = `diff --git a/${f.previous_filename ?? f.filename} b/${f.filename}\n`;
    return { name: f.filename, text: f.patch ? `${name}${f.patch}\n` : `${name}(no patch: binary, too large, or a rename without changes)\n` };
  });
  return { head, parts };
}

/**
 * What the review is told about the pin: { context, why }. context is null when the pull request
 * leaves the pin file alone, else context in parts. io.list(path) lists from REPO with the
 * review's own token, and io.readPinned(path) reads the pinned repository with the pin token;
 * readPinned is null when no such token was given.
 */
export async function gather({ repo, pr, file, pinRepo, fork }, io) {
  const changed = (await io.list(`/repos/${repo}/pulls/${pr}/files`)).find((f) => f.filename === file);
  if (!changed) return { context: null, why: `the pull request does not change ${file}` };
  const { from, to } = pinMove(changed.patch);
  const start = `The pull request changes ${file}, which pins a commit of ${pinRepo}.`;
  const only = (sentence, why) => ({ context: { head: `${start} ${sentence}`, parts: [] }, why });
  if (!to) return only('What it adds there is not one full commit sha, so the pinned change is not shown.', 'what the pull request adds is not one full sha');
  if (!from) return only(`It sets the pin to ${to}, and what it replaces is not one full commit sha, so there is no commit to compare from and the pinned change is not shown.`, 'what the pull request replaces is not one full sha');
  if (fork) return only(`It moves the pin from ${from} to ${to}. This is a fork's pull request, and the pinned repository is not read for one, so the pinned change is not shown.`, 'a fork\'s pull request');
  if (!io.readPinned) throw new Error(`PIN_READ_TOKEN is not set: the pull request moves the pin in ${file}, and ${pinRepo} cannot be read without it`);
  const cmp = await io.readPinned(`/repos/${pinRepo}/compare/${from}...${to}`);
  const branch = (await io.readPinned(`/repos/${pinRepo}`)).default_branch;
  // The branch compared against the pin: identical or ahead means the pin is one of its commits.
  const onto = await io.readPinned(`/repos/${pinRepo}/compare/${to}...${encodeURIComponent(branch)}`);
  const onDefault = onto.status === 'identical' || onto.status === 'ahead';
  const context = pinnedParts({ file, repo: pinRepo, from, to, cmp, branch, onDefault });
  const size = context.head.length + context.parts.reduce((n, p) => n + p.text.length, 0);
  return { context, why: `${from.slice(0, 7)} to ${to.slice(0, 7)}: ${(cmp.commits ?? []).length} commits, ${context.parts.length} files, ${size} characters` };
}

async function main() {
  const env = process.env;
  const need = (k) => { if (!env[k]) throw new Error(`${k} is not set`); return env[k]; };
  const repo = need('REPO');
  const pr = Number(need('PR'));
  const file = need('PIN_FILE');
  const pinRepo = need('PIN_REPO');
  const out = need('REDLINE_CONTEXT_OUT');
  if (!isRepoName(pinRepo)) throw new Error('PIN_REPO is not an owner/name');
  const ctx = { fetch: globalThis.fetch, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), readToken: need('GH_READ_TOKEN') };
  const pinToken = env.PIN_READ_TOKEN;
  const got = await gather({ repo, pr, file, pinRepo, fork: env.REDLINE_FORK === '1' }, {
    list: (path) => ghAll(ctx, path),
    readPinned: pinToken ? (path) => gh(ctx, path, { token: pinToken }) : null,
  });
  if (!got.context) { console.log(`no context: ${got.why}`); return; }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(got.context)}\n`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `file=${out}\n`);
  console.log(`context written: ${got.why}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => { console.error(`::error::the pinned change could not be gathered: ${e.message}`); process.exit(2); });
}
