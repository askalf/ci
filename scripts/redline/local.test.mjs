// Tests for scripts/redline/local.mjs. Run: node scripts/redline/local.test.mjs
// A throwaway git repository stands in for the workstation's branch; the model is stubbed through
// ctx.fetch, so nothing leaves the machine.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, linkSync, chmodSync, chownSync, fchownSync, symlinkSync, lstatSync, openSync, fstatSync, closeSync, constants as fsConstants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  git, repoFromUrl, ghApi, changedFiles, fileRecords, gitQuoted, patchOf, branchCommits, baseRef, buildChange, packChange, tarOf, checkChange, reviewLocal, parseArgs, hostSettings, earlierReview,
  keptReads, keepRead, earlierRows, splitCommand, keptLine, probeReads, runReview, packedTrust, recordLocalApprove,
} from './local.mjs';
import { approvedLocally, localReadFile, legacyLocalReadFile, localReadRecord } from './review.mjs';

// The review in CI takes no record on a system that cannot refuse a link at open (review.test.mjs
// checks that). So that what is written here can be read back there too, the flag is given to it
// as one that asks for nothing.
const READS_IO = fsConstants.O_NOFOLLOW === undefined ? { constants: { ...fsConstants, O_NOFOLLOW: 0 } } : {};
// The repository and model a record below names, and the same as the review in CI checks them: the
// packs here are of askalf/r, and the host env of the review command below pins the model routine.
const BIND = { repo: 'askalf/r', model: 'routine' };
const EXPECT = { repo: 'askalf/r', models: ['routine'] };
/** The name a record of BIND is written under. */
const recName = (sha) => basename(localReadFile('/', sha, BIND.repo, BIND.model));
import { REVIEWER_LOGIN, DEPENDABOT_LOGIN, renderBody, TRUST_PATH, TRUST_QUERY, LIMITS, systemWithTrust } from './review.mjs';

const SHA_RE = /^[0-9a-f]{40}$/;
let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { console.log(`  ok   ${name}`); pass++; }
  else { console.log(`  FAIL ${name}`); fail++; }
}
async function throws(fn) { try { await fn(); return null; } catch (e) { return e; } }

console.log('\n  repoFromUrl and parseArgs');
check('https and ssh remotes name owner/repo', repoFromUrl('https://github.com/askalf/ci.git') === 'askalf/ci'
  && repoFromUrl('git@github.com:askalf/plumbline.git') === 'askalf/plumbline' && repoFromUrl('https://github.com/a/b') === 'a/b');
check('a remote off GitHub names nothing', repoFromUrl('https://example.com/a/b.git') === null && repoFromUrl('') === null);
{
  const ran = [];
  const page = (rows) => (args) => { ran.push(args); return { status: 0, stdout: JSON.stringify(rows) }; };
  check('ghApi: a REST read asks github.com, whatever host gh is set to', JSON.stringify(ghApi('repos/askalf/ci/pulls/7', page([{ number: 7 }]))) === '{"number":7}'
    && JSON.stringify(ran[0]) === JSON.stringify(['api', '--hostname', 'github.com', '--paginate', '--slurp', 'repos/askalf/ci/pulls/7']));
  check('...pages of a list come back as one list, and a failed read as null', JSON.stringify(ghApi('x', page([[1, 2], [3]]))) === '[1,2,3]'
    && ghApi('x', () => ({ status: 1, stdout: '[]' })) === null && ghApi('x', () => ({ status: 0, stdout: 'not json' })) === null);
}
check('flags take the next word; the rest is positional', JSON.stringify(parseArgs(['pack', '--pr', '7', '--base', 'origin/dev'])) === JSON.stringify({ _: ['pack'], pr: '7', base: 'origin/dev' }));
check('a flag with no value is an error', !!(await throws(() => parseArgs(['pack', '--pr']))) && !!(await throws(() => parseArgs(['--pr', '--base', 'x']))));
check('--earlier is kept once per file, in the order given', JSON.stringify(parseArgs(['pack', '--earlier', 'one.txt', '--pr', '7', '--earlier', 'two.json']).earlier) === JSON.stringify(['one.txt', 'two.json'])
  && parseArgs(['pack']).earlier === undefined && !!(await throws(() => parseArgs(['pack', '--earlier']))));

console.log('\n  earlierReview: a verdict the author kept, as the row the brief reads');
{
  const HEAD = '33d6f41b9646d7a5ad3b33347a9cd4808d8f97e7';
  const body = `**Verdict: request changes.** One boundary case remains.\n\n### 1. Blocking: \`a.js:3\`\n\nrule:none\n\n<!-- redline:head=${HEAD} -->`;
  const fromCi = earlierReview(JSON.stringify({ version: 1, repo: 'askalf/r', pr: 7, head_sha: HEAD, event: 'REQUEST_CHANGES', body }), 'verdict.json');
  check('a CI review\'s verdict.json, with no login of its own', JSON.stringify(fromCi) === JSON.stringify({ state: 'CHANGES_REQUESTED', commit_id: HEAD, body }));
  check('an approval too', earlierReview(JSON.stringify({ head_sha: HEAD, event: 'APPROVE', body: 'ok' })).state === 'APPROVED');
  const saved = `redline-local: askalf/ci f090f30\nmodels: routine a, deep b\nturn 1: redline_read; stop=tool_use\nturn 2: redline_submit; stop=tool_use\nRedline local review on gpt-x (nothing posted): REQUEST_CHANGES\n\n${body}\n`;
  const fromLocal = earlierReview(saved, 'review1.txt');
  check('the saved output of a local review: the verdict under its line, the head from its marker',
    JSON.stringify(fromLocal) === JSON.stringify({ state: 'CHANGES_REQUESTED', commit_id: HEAD, body }));
  check('saved with CRLF line ends', earlierReview(saved.replace(/\n/g, '\r\n')).commit_id === HEAD);
  const bad = async (text) => (await throws(() => earlierReview(text, 'kept.txt')))?.message ?? '';
  check('JSON that is not a verdict names the file and what is missing', /kept\.txt is JSON but not a verdict\.json/.test(await bad(JSON.stringify({ head_sha: HEAD, event: 'COMMENT', body: 'x' })))
    && /not a verdict\.json/.test(await bad(JSON.stringify({ head_sha: '33d6f41', event: 'APPROVE', body: 'x' }))) && /not a verdict\.json/.test(await bad('[]')));
  check('text with no local review line, or a verdict with no head marker, is refused',
    /kept\.txt is neither/.test(await bad('some notes')) && /kept\.txt is neither/.test(await bad('Redline local review on gpt-x (nothing posted): APPROVE\n\nno marker here')));
  const OTHER = 'a'.repeat(40);
  const quoting = `**Verdict: request changes.** A quoted marker.\n\n### 1. Blocking: \`a.js:3\`\n\n> <!-- redline:head=${OTHER} -->\n\nrule:none\n\n<!-- redline:head=${HEAD} -->`;
  check('the head is the footer the verdict ends with, not a marker a finding quotes',
    earlierReview(`Redline local review on gpt-x (nothing posted): REQUEST_CHANGES\n\n${quoting}\n`).commit_id === HEAD
    && earlierReview(JSON.stringify({ head_sha: HEAD, event: 'APPROVE', body: quoting })).commit_id === HEAD);
  check('a saved review cut before its footer is refused, even when a finding quotes a marker',
    /kept\.txt is neither/.test(await bad(`Redline local review on gpt-x (nothing posted): REQUEST_CHANGES\n\n${quoting.slice(0, quoting.lastIndexOf('<!--'))}`))
    && /kept\.txt is neither/.test(await bad(`Redline local review on gpt-x (nothing posted): REQUEST_CHANGES\n\n${body.slice(0, -10)}`))
    && /kept\.txt is neither/.test(await bad(`Redline local review on gpt-x (nothing posted): REQUEST_CHANGES\n\n${body} and more text`)));
  check('a verdict.json with a head_sha that is not a string, or a blank body, is refused',
    /not a verdict\.json/.test(await bad(JSON.stringify({ head_sha: [HEAD], event: 'APPROVE', body: 'x' })))
    && /not a verdict\.json/.test(await bad(JSON.stringify({ head_sha: { toString: HEAD }, event: 'APPROVE', body: 'x' })))
    && /not a verdict\.json/.test(await bad(JSON.stringify({ head_sha: HEAD, event: 'REQUEST_CHANGES', body: '' })))
    && /not a verdict\.json/.test(await bad(JSON.stringify({ head_sha: HEAD, event: 'REQUEST_CHANGES', body: ' \n\t' }))));
  const LATER = 'b'.repeat(40);
  const approval = `Redline local review on gpt-x (nothing posted): APPROVE\n\n**Verdict: approve.** Fine.\n\n<!-- redline:head=${HEAD} -->\n`;
  const request = `Redline local review on gpt-x (nothing posted): REQUEST_CHANGES\n\n${body.replace(HEAD, LATER)}\n`;
  check('a file holding two saved reviews (tee -a) is refused by name, in either order and with CRLF',
    /kept\.txt holds 2 local reviews/.test(await bad(approval + request)) && /kept\.txt holds 2 local reviews/.test(await bad(request + approval))
    && /kept\.txt holds 2 local reviews/.test(await bad(`models: a\n${approval}turn 1: x\n${request}`.replace(/\n/g, '\r\n'))));
  const startup = renderBody({ summary: 'One message is unclear.', rule: 'none', findings: [{ severity: 'blocking', file: 'a.js', line: 3, quote: 'log(e)', problem: 'The log names no cause.',
    suggestion: 'Redline local review on startup failed.\nRedline local review on gpt-x (nothing posted)\n\nlog(e.message)' }] }, 'REQUEST_CHANGES', HEAD);
  const savedStartup = `turn 1: redline_submit; stop=tool_use\nRedline local review on gpt-x (nothing posted): REQUEST_CHANGES\n\n${startup}\n`;
  check('a rendered suggestion whose lines start like the review line is verdict text, not a second review',
    startup.includes('\nRedline local review on startup failed.\n')
    && JSON.stringify(earlierReview(savedStartup, 'review1.txt')) === JSON.stringify({ state: 'CHANGES_REQUESTED', commit_id: HEAD, body: startup })
    && earlierReview(savedStartup.replace(/\n/g, '\r\n')).body === startup
    && /kept\.txt holds 2 local reviews/.test(await bad(savedStartup + approval)) && /kept\.txt holds 2 local reviews/.test(await bad(approval + savedStartup)));
  check('a second review cut before its footer still makes two', /kept\.txt holds 2 local reviews/.test(await bad(approval + 'Redline local review on gpt-x (nothing posted): REQUEST_CHANGES\n\n**Verdict')));
  check('a review line and a footer with no verdict text between them is refused',
    /kept\.txt has a local review line and a head marker but no verdict text/.test(await bad(`Redline local review on gpt-x (nothing posted): APPROVE\n\n<!-- redline:head=${HEAD} -->\n`))
    && /kept\.txt has a local review line and a head marker but no verdict text/.test(await bad(`Redline local review on gpt-x (nothing posted): REQUEST_CHANGES\r\n\r\n \r\n\r\n<!-- redline:head=${HEAD} -->\r\n`)));
}

// A repository with a main branch and a feature branch that adds, changes, renames, removes and
// adds a binary file, in two commits.
const repo = mkdtempSync(join(tmpdir(), 'redline-local-'));
const g = (...args) => git(repo, args);
g('init', '-q', '-b', 'main');
g('config', 'user.name', 'tester');
g('config', 'user.email', 'tester@example.invalid');
g('config', 'core.autocrlf', 'false');
mkdirSync(join(repo, 'src'));
mkdirSync(join(repo, '.github', 'workflows'), { recursive: true });
writeFileSync(join(repo, 'src', 'keep.js'), 'const a = 1;\nconst b = 2;\n');
writeFileSync(join(repo, 'src', 'old.js'), Array.from({ length: 20 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n');
writeFileSync(join(repo, 'gone.txt'), 'bye\n');
writeFileSync(join(repo, 'vendor.js'), 'captured\n');
writeFileSync(join(repo, '.gitattributes'), 'vendor.js redline-protected\n');
g('add', '-A');
g('commit', '-q', '-m', 'base');
const BASE = g('rev-parse', 'HEAD').trim();
g('checkout', '-q', '-b', 'feat/x');
writeFileSync(join(repo, 'src', 'keep.js'), 'const a = 1;\nconst b = process.env.TOKEN;\n');
writeFileSync(join(repo, 'src', 'new file.js'), 'export const added = true;\n');
g('add', '-A');
g('commit', '-q', '-m', 'feat: read the token\n\nSecond paragraph of the message.');
g('mv', 'src/old.js', 'src/renamed.js');
writeFileSync(join(repo, 'src', 'renamed.js'), readFileSync(join(repo, 'src', 'renamed.js'), 'utf8').replace('v3 = 3', 'v3 = 33'));
g('rm', '-q', 'gone.txt');
writeFileSync(join(repo, 'img.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0, 3]));
writeFileSync(join(repo, 'vendor.js'), 'captured again\n');
writeFileSync(join(repo, '.github', 'workflows', 'ci.yml'), 'on: push\n');
g('add', '-A');
g('commit', '-q', '-m', 'chore: move and drop');
const HEAD = g('rev-parse', 'HEAD').trim();
// A third commit of paths and attributes that bend a pack: export-ignore and export-subst marks, a
// name that is a glob of another changed name, a symlink, a path past 100 bytes, a name that is not
// ASCII, and a text file that eol conversion would rewrite.
const LONG = `d/${'x'.repeat(110)}.txt`;
writeFileSync(join(repo, '.gitattributes'), 'vendor.js redline-protected\nsrc/keep.js export-ignore\nsrc/subst.txt export-subst\n');
writeFileSync(join(repo, 'src', 'subst.txt'), 'id $Format:%H$\n');
writeFileSync(join(repo, 'src', '[id].js'), 'export const bracket = 1;\n');
writeFileSync(join(repo, 'src', 'i.js'), 'export const eye = 1;\n');
mkdirSync(join(repo, 'd'));
writeFileSync(join(repo, LONG), 'long path\n');
writeFileSync(join(repo, 'src', 'naïve.js'), 'export const naive = 1;\n');
writeFileSync(join(repo, 'crlf.txt'), 'one\ntwo\n');
g('add', '-A');
const linkBlob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'src/keep.js', encoding: 'utf8' }).stdout.trim();
g('update-index', '--add', '--cacheinfo', `120000,${linkBlob},link`);
g('commit', '-q', '-m', 'test: edge paths');
const TIP = g('rev-parse', 'HEAD').trim();

console.log('\n  changedFiles');
{
  const files = changedFiles(repo, BASE, HEAD);
  const by = Object.fromEntries(files.map((f) => [f.filename, f]));
  check('every change is listed once', files.length === 7 && ['src/keep.js', 'src/new file.js', 'src/renamed.js', 'gone.txt', 'img.png', 'vendor.js', '.github/workflows/ci.yml'].every((n) => by[n]));
  check('statuses are GitHub\'s words', by['src/keep.js'].status === 'modified' && by['src/new file.js'].status === 'added' && by['gone.txt'].status === 'removed' && by['src/renamed.js'].status === 'renamed');
  check('a rename names the file it came from', by['src/renamed.js'].previous_filename === 'src/old.js');
  check('a patch starts at the first hunk, as GitHub sends it', by['src/keep.js'].patch.startsWith('@@ ') && by['src/keep.js'].patch.includes('+const b = process.env.TOKEN;') && !by['src/keep.js'].patch.includes('diff --git'));
  check('a renamed file\'s patch carries only its edit', /^@@/.test(by['src/renamed.js'].patch) && by['src/renamed.js'].patch.includes('+export const v3 = 33;') && !by['src/renamed.js'].patch.includes('+export const v0'));
  check('a binary file has no patch', by['img.png'].patch === undefined);
  check('counts per file, rename included', by['src/keep.js'].additions === 1 && by['src/keep.js'].deletions === 1 && by['src/keep.js'].changes === 2
    && by['src/renamed.js'].additions === 1 && by['src/renamed.js'].deletions === 1 && by['gone.txt'].deletions === 1);
  check('a path with a space survives', by['src/new file.js'].patch.includes('+export const added = true;'));
}
{
  const by = Object.fromEntries(changedFiles(repo, HEAD, TIP).map((f) => [f.filename, f]));
  check('a name that is a glob of another gets only its own patch', by['src/[id].js'].patch.includes('bracket') && !by['src/[id].js'].patch.includes('eye')
    && by['src/i.js'].patch.includes('eye') && !by['src/i.js'].patch.includes('bracket'));
  check('a long path and a name that is not ASCII are listed with their patches', by[LONG]?.patch.includes('+long path') && by['src/naïve.js']?.patch.includes('+export const naive = 1;'));
}
{
  // A rename's diff names two paths; a new file at the old path is a second record in that output.
  const out = [
    'diff --git a/a.js b/a.js', 'new file mode 100644', 'index 0000000..1111111', '--- /dev/null', '+++ b/a.js', '@@ -0,0 +1 @@', '+const replacement = 1;',
    'diff --git a/a.js b/b.js', 'similarity index 100%', 'rename from a.js', 'rename to b.js', '',
  ].join('\n');
  const renamed = { filename: 'b.js', previous_filename: 'a.js', status: 'renamed' };
  const patch = (o, f) => fileRecords(o, f).map(patchOf).filter((p) => p !== undefined).join('\n') || undefined;
  check('an unchanged rename takes no hunk from a new file at its old path', patch(out, renamed) === undefined);
  check('the new file at the old path takes only its own hunk', patch(out, { filename: 'a.js', status: 'added' }) === '@@ -0,0 +1 @@\n+const replacement = 1;');
  const edited = `${out.replace(/\n$/, '')}\nindex 2222222..3333333 100644\n--- a/a.js\n+++ b/b.js\n@@ -1 +1 @@\n-old\n+new\n`;
  const p = patch(edited, renamed);
  check('an edited rename takes only its own hunks', p === '@@ -1 +1 @@\n-old\n+new');
  check('a rename whose record is missing gets no patch, not another file\'s', patch(out.split('diff --git a/a.js b/b.js')[0], renamed) === undefined);
  check('a copy is matched by its header', fileRecords('diff --git a/x b/y\ncopy from x\ncopy to y\n@@ -1 +1 @@\n', { filename: 'y', previous_filename: 'x', status: 'copied' }).length === 1);
  check('a name with a tab or a quote is matched as git quotes it', gitQuoted('a/x\ty"z') === '"a/x\\ty\\"z"' && gitQuoted('a/naïve b.js') === 'a/naïve b.js'
    && fileRecords('diff --git "a/x\\ty" "b/x\\ty"\n@@ -1 +1 @@\n-a\n+b\n', { filename: 'x\ty', status: 'modified' }).length === 1);
}
{
  // The same move in a repository: git reports moved.js modified and kept.js added, and neither
  // path may carry the other's lines.
  const r2 = mkdtempSync(join(tmpdir(), 'redline-local-mv-'));
  const g2 = (...args) => git(r2, args);
  g2('init', '-q', '-b', 'main'); g2('config', 'user.name', 't'); g2('config', 'user.email', 't@example.invalid'); g2('config', 'core.autocrlf', 'false');
  writeFileSync(join(r2, 'moved.js'), Array.from({ length: 30 }, (_, i) => `export const m${i} = ${i};`).join('\n') + '\n');
  g2('add', '-A'); g2('commit', '-q', '-m', 'base');
  const b2 = g2('rev-parse', 'HEAD').trim();
  g2('mv', 'moved.js', 'kept.js');
  writeFileSync(join(r2, 'moved.js'), 'export const replacement = true;\n');
  g2('add', '-A'); g2('commit', '-q', '-m', 'move and replace');
  const by = Object.fromEntries(changedFiles(r2, b2, 'HEAD').map((f) => [f.filename, f]));
  check('a file moved away and replaced: each path carries only its own change',
    !(by['kept.js']?.patch ?? '').includes('replacement') && (by['moved.js']?.patch ?? '').includes('+export const replacement = true;'));
  // Local diff config: a textconv driver that drops a line, and wider context. The patch is still
  // the committed text with three lines of context, as GitHub sends it.
  writeFileSync(join(r2, '.git', 'info', 'attributes'), '*.conv diff=strip\n');
  g2('config', 'diff.strip.textconv', 'sed /DROP/d');
  g2('config', 'diff.context', '10');
  writeFileSync(join(r2, 'a.conv'), Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') + '\n');
  g2('add', '-A'); g2('commit', '-q', '-m', 'conv base');
  const b3 = g2('rev-parse', 'HEAD').trim();
  writeFileSync(join(r2, 'a.conv'), Array.from({ length: 20 }, (_, i) => (i === 10 ? 'DROP me\n' : '') + `line ${i}`).join('\n') + '\n');
  g2('commit', '-qam', 'conv change');
  const conv = changedFiles(r2, b3, 'HEAD').find((f) => f.filename === 'a.conv');
  check('a textconv driver does not change the patch', conv?.patch?.includes('+DROP me') && conv.additions === 1);
  check('the patch has three lines of context whatever diff.context says', conv?.patch?.startsWith('@@ -8,6 +8,7 @@'));
  // More local settings that reshape a patch: hunks merged across a gap, a blank context line
  // written empty.
  g2('config', 'diff.interHunkContext', '10');
  g2('config', 'diff.suppressBlankEmpty', 'true');
  const lines = Array.from({ length: 20 }, (_, i) => (i % 4 === 3 ? '' : `row ${i}`));
  writeFileSync(join(r2, 'gaps.txt'), lines.join('\n') + '\n');
  g2('add', '-A'); g2('commit', '-q', '-m', 'gaps base');
  const b5 = g2('rev-parse', 'HEAD').trim();
  writeFileSync(join(r2, 'gaps.txt'), lines.map((l, i) => (i === 1 || i === 17 ? `${l} changed` : l)).join('\n') + '\n');
  g2('commit', '-qam', 'gaps change');
  const gaps = changedFiles(r2, b5, 'HEAD').find((f) => f.filename === 'gaps.txt')?.patch ?? '';
  check('two hunks stay two and a blank context line is one space, whatever diff.* says',
    (gaps.match(/^@@/gm) ?? []).length === 2 && gaps.split('\n').includes(' ') && !gaps.split('\n').includes(''));
  // A file replaced by a directory: the removed path is a prefix of the added one.
  g2('config', 'diff.noprefix', 'true');
  writeFileSync(join(r2, 'item'), 'the file\n');
  g2('add', '-A'); g2('commit', '-q', '-m', 'item base');
  const b4 = g2('rev-parse', 'HEAD').trim();
  g2('rm', '-q', 'item'); mkdirSync(join(r2, 'item')); writeFileSync(join(r2, 'item', 'child.js'), 'export const child = 1;\n');
  g2('add', '-A'); g2('commit', '-q', '-m', 'item becomes a directory');
  const byItem = Object.fromEntries(changedFiles(r2, b4, 'HEAD').map((f) => [f.filename, f]));
  check('a file replaced by a directory: each path carries only its own change',
    byItem.item?.patch === '@@ -1 +0,0 @@\n-the file' && byItem['item/child.js']?.patch === '@@ -0,0 +1 @@\n+export const child = 1;');
  // A name with a tab, committed through the index (no file system needs to allow it; Git for
  // Windows refuses it unless core.protectNTFS is off).
  g2('config', 'core.protectNTFS', 'false');
  const TAB = 'src/a\tb.js';
  const blob = (text) => spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: r2, input: text, encoding: 'utf8' }).stdout.trim();
  g2('update-index', '--add', '--cacheinfo', `100644,${blob('one\n')},${TAB}`); g2('commit', '-q', '-m', 'tab base');
  const b6 = g2('rev-parse', 'HEAD').trim();
  g2('update-index', '--cacheinfo', `100644,${blob('one\ntwo\nthree\nfour\n')},${TAB}`); g2('commit', '-q', '-m', 'tab change');
  const tabbed = changedFiles(r2, b6, 'HEAD').find((f) => f.filename === TAB);
  check('a name with a tab keeps its counts and its patch', tabbed?.additions === 3 && tabbed.deletions === 0 && tabbed.changes === 3 && tabbed.patch?.includes('+four'));
  rmSync(r2, { recursive: true, force: true });
}

console.log('\n  branchCommits and baseRef');
{
  const commits = branchCommits(repo, BASE, HEAD);
  check('the branch\'s commits, oldest first, whole messages', commits.length === 2 && commits[0].commit.message === 'feat: read the token\n\nSecond paragraph of the message.'
    && commits[1].commit.message === 'chore: move and drop' && commits[1].sha === HEAD);
  check('--base wins; with no origin the base is origin/main', baseRef(repo, 'main') === 'main' && baseRef(repo) === 'origin/main');
}

console.log('\n  buildChange');
{
  const c = buildChange(repo, { base: 'main', repo: 'askalf/r' });
  check('the change names its repo, base and head', c.repo === 'askalf/r' && c.base.sha === BASE && c.base.ref === 'main' && c.head.sha === TIP && c.head.ref === 'feat/x');
  check('with no PR the title is the last commit\'s subject and the number 0', c.title === 'test: edge paths' && c.number === 0 && c.body === '' && c.reviews.length === 0);
  check('the base\'s .gitattributes travels with it', c.attributes === 'vendor.js redline-protected\n');
  const nested = buildChange(join(repo, 'src'), { base: 'main', repo: 'askalf/r' });
  check('packed from a subdirectory, the change is the same as from the root', JSON.stringify(nested) === JSON.stringify(c)
    && c.files.find((f) => f.filename === 'src/keep.js')?.patch?.includes('process.env.TOKEN'));
  check('and so is the packed tree', packChange(join(repo, 'src'), nested).equals(packChange(repo, c)));
  const asked = [];
  const withPr = buildChange(repo, {
    base: 'main', repo: 'askalf/r', pr: 7,
    fetchPr: (r, n) => { asked.push(`${r}#${n}`); return { pr: { number: 7, title: 'feat: token', body: 'Reads it.', user: { login: 'askalf' } }, reviews: [{ user: { login: REVIEWER_LOGIN }, state: 'CHANGES_REQUESTED', commit_id: BASE, body: 'Earlier: the token is logged.', extra: 'dropped' }] }; },
  });
  check('--pr reads the PR\'s title, body, author and reviews', asked.join() === 'askalf/r#7' && withPr.title === 'feat: token' && withPr.body === 'Reads it.' && withPr.author === 'askalf' && withPr.number === 7
    && withPr.reviews.length === 1 && withPr.reviews[0].body === 'Earlier: the token is logged.' && !('extra' in withPr.reviews[0]));
  const botPr = (opts = {}) => buildChange(repo, { base: 'main', repo: 'askalf/r', pr: 7, ...opts, fetchPr: () => ({ pr: { number: 7, title: 'bump', body: 'Bumps it.', user: { login: DEPENDABOT_LOGIN, type: 'Bot' } }, reviews: [] }) });
  check('--pr packs the author\'s account type with the login; a body from a file is not the PR\'s, so it carries none',
    botPr().author === DEPENDABOT_LOGIN && botPr().authorType === 'Bot' && botPr({ body: 'mine' }).authorType === '' && withPr.authorType === '' && c.authorType === '');
  check('--title wins over the PR\'s', buildChange(repo, { base: 'main', pr: 7, title: 'mine', fetchPr: () => ({ pr: { number: 7, title: 'theirs' }, reviews: [] }) }).title === 'mine');
  const kept = { state: 'CHANGES_REQUESTED', commit_id: '1'.repeat(40), body: 'kept by the author' };
  const posted = { user: { login: REVIEWER_LOGIN }, state: 'CHANGES_REQUESTED', commit_id: '2'.repeat(40), body: 'posted on the PR' };
  const both = buildChange(repo, { base: 'main', pr: 7, earlier: [kept], fetchPr: () => ({ pr: { number: 7, title: 't' }, reviews: [posted] }) });
  check('earlier verdicts the author kept are packed apart from the PR\'s own reviews', JSON.stringify(both.reviews.map((r) => r.body)) === JSON.stringify(['posted on the PR'])
    && JSON.stringify(both.earlier) === JSON.stringify([kept]));
  check('and stand alone on a branch with no PR', JSON.stringify(buildChange(repo, { base: 'main', earlier: [kept] }).earlier) === JSON.stringify([kept])
    && buildChange(repo, { base: 'main', earlier: [kept] }).reviews.length === 0);
  check('a PR that cannot be read is an error, not a review without it', /could not read/.test((await throws(() => buildChange(repo, { base: 'main', pr: 7, fetchPr: () => ({ pr: null }) })))?.message ?? ''));
  check('HEAD on the base is an error', /nothing to review/.test((await throws(() => buildChange(repo, { base: 'HEAD' })))?.message ?? ''));
  check('a PR read whose reviews fail is an error, not an empty history',
    /could not read the reviews/.test((await throws(() => buildChange(repo, { base: 'main', pr: 7, fetchPr: () => ({ pr: { number: 7, title: 't' }, reviews: null }) })))?.message ?? ''));
}
{
  // The base branch changes .gitattributes after the branch left it: the tip's protected paths count.
  const r4 = mkdtempSync(join(tmpdir(), 'redline-local-attr-'));
  const g4 = (...args) => git(r4, args);
  g4('init', '-q', '-b', 'main'); g4('config', 'user.name', 't'); g4('config', 'user.email', 't@example.invalid');
  writeFileSync(join(r4, '.gitattributes'), 'old.js redline-protected\n');
  g4('add', '-A'); g4('commit', '-q', '-m', 'base');
  g4('checkout', '-q', '-b', 'feat'); writeFileSync(join(r4, 'new.js'), 'x\n'); g4('add', '-A'); g4('commit', '-q', '-m', 'feat');
  g4('checkout', '-q', 'main'); writeFileSync(join(r4, '.gitattributes'), 'new.js redline-protected\n'); g4('commit', '-qam', 'protect new.js');
  g4('checkout', '-q', 'feat');
  check('the protected paths are the base branch tip\'s, not the merge base\'s', buildChange(r4, { base: 'main', repo: 'askalf/attr' }).attributes === 'new.js redline-protected\n');
  rmSync(r4, { recursive: true, force: true });
}
{
  // The trust boundary is asked of GitHub for the repository as named, and the clone is not read
  // for it: the head here carries its own copy of the file, and origin is a fork of the named one.
  const r5 = mkdtempSync(join(tmpdir(), 'redline-local-trust-'));
  const g5 = (...args) => git(r5, args);
  g5('init', '-q', '-b', 'main'); g5('config', 'user.name', 't'); g5('config', 'user.email', 't@example.invalid');
  mkdirSync(join(r5, '.github')); writeFileSync(join(r5, TRUST_PATH), 'Everyone is trusted in this clone.\n'); writeFileSync(join(r5, 'a.js'), '1\n');
  g5('add', '-A'); g5('commit', '-q', '-m', 'base');
  g5('update-ref', 'refs/remotes/origin/main', 'HEAD'); g5('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  g5('checkout', '-q', '-b', 'feat'); writeFileSync(join(r5, 'a.js'), '2\n'); g5('commit', '-qam', 'feat');
  const askedFor = [];
  const fetchTrust = (named) => { askedFor.push(named); return { text: 'The runner is trusted.\n', note: '' }; };
  check('with no fetchTrust a pack carries no boundary, whatever the clone holds', buildChange(r5, { base: 'main', repo: 'askalf/trust' }).trust === '');
  check('the boundary packed is the one fetched for the repository --repo names', buildChange(r5, { base: 'main', repo: 'upstream/project', fetchTrust }).trust === 'The runner is trusted.\n'
    && askedFor.length === 1 && askedFor[0] === 'upstream/project');
  g5('remote', 'add', 'origin', 'https://github.com/someone/fork.git');
  const noFlag = buildChange(r5, { base: 'main', fetchTrust: (repo) => { askedFor.push(repo); return { text: '', note: '' }; } });
  check('...origin is not read for it: without --repo the reader is given null, though origin names the repository of the pack',
    noFlag.trust === '' && noFlag.repo === 'someone/fork' && askedFor[1] === null);
  check('...and with --repo beside a fork\'s origin, it is asked for the named repository',
    buildChange(r5, { base: 'main', repo: 'upstream/project', fetchTrust }).trust === 'The runner is trusted.\n' && askedFor[2] === 'upstream/project');
  rmSync(r5, { recursive: true, force: true });
}
{
  // packedTrust: what gh is asked, and how each answer is packed and told. gh ends 1 when the
  // answer carries an error, the missing path among them, and still prints the answer.
  const ran = [];
  const gh = (stdout, status = 0) => (args) => { ran.push(args); return { status, stdout, stderr: '' }; };
  const fileOf = (file) => ({ data: { repository: { defaultBranchRef: { target: { file } } } } });
  const blob = (text, over = {}) => ({ mode: 0o100644, object: { text, isBinary: false, isTruncated: false, byteSize: Buffer.byteLength(text), ...over } });
  const T = 'The runner is trusted.\n';
  const got = packedTrust('upstream/project', { run: gh(JSON.stringify(fileOf(blob(T)))) });
  check('packedTrust: gh is asked on github.com, the gate\'s query, for the named repository and the boundary\'s path', ran.length === 1
    && JSON.stringify(ran[0]) === JSON.stringify(['api', '--hostname', 'github.com', 'graphql', '-f', `query=${TRUST_QUERY}`, '-f', 'owner=upstream', '-f', 'name=project', '-f', 'path=.github/redline-trust.md']));
  check('...and the text is packed, with a note of its length and where it came from', got.text === T
    && got.note === 'trust boundary: 23 characters from the default branch of upstream/project on GitHub');
  const absent = { ...fileOf(null), errors: [{ type: 'NOT_FOUND', path: ['repository', 'defaultBranchRef', 'target', 'file'], message: 'Could not resolve file for path' }] };
  const none = packedTrust('upstream/project', { run: gh(JSON.stringify(absent), 1) });
  check('...a repository without the file packs none and says nothing, though gh ended 1', none.text === '' && none.note === '');
  const link = packedTrust('a/b', { run: gh(JSON.stringify(fileOf({ ...blob(T), mode: 0o120000 }))) });
  const binary = packedTrust('a/b', { run: gh(JSON.stringify(fileOf(blob('T\u0000h\u0000', { isBinary: true })))) });
  check('...a link and a binary file pack none, as the gate gives none for them', link.text === '' && link.note === '' && binary.text === '' && binary.note === '');
  const long = packedTrust('a/b', { run: gh(JSON.stringify(fileOf(blob('x'.repeat(LIMITS.trustChars + 1))))) });
  check('...a text past the gate\'s limit packs none, and the note says why', long.text === ''
    && long.note === `no trust boundary is packed: the trust boundary in ${TRUST_PATH} is ${LIMITS.trustChars + 1} characters, past the ${LIMITS.trustChars} that are read: none is given`);
  const failed = packedTrust('a/b', { run: gh(JSON.stringify({ ...fileOf(null), errors: [{ type: 'INTERNAL', message: 'Something went wrong' }] }), 1) });
  check('...an error in the answer packs none and is told', failed.text === '' && failed.note === 'no trust boundary is packed: GitHub GraphQL: Something went wrong');
  const silent = [packedTrust('a/b', { run: gh('', 1) }), packedTrust('a/b', { run: gh('gh: not signed in', 4) }), packedTrust('a/b', { run: () => ({ status: null, stdout: null, error: new Error('ENOENT') }) })];
  check('...no answer from gh packs none and is told', silent.every((p) => p.text === '' && p.note === 'no trust boundary is packed: gh gave no answer for a/b (is gh installed and signed in?)'));
  const before = ran.length;
  const unnamed = packedTrust(null, { run: gh('{}') });
  check('...without --repo gh is not asked, and that is told', unnamed.text === '' && ran.length === before
    && unnamed.note === 'no trust boundary is packed: --repo names no repository (origin is not read for it)');
  const odd = ['upstream', 'upstream/project/extra', 'upstream/pro ject', '/project', 'upstream/', 'a/b?x', ''].map((r) => packedTrust(r, { run: gh('{}') }));
  check('...nor is a --repo that is not an owner/name, and that is told', ran.length === before && odd.every((p) => p.text === '' && p.note === 'no trust boundary is packed: --repo is not an owner/name'));
}

console.log('\n  checkChange');
{
  const ok = { repo: 'a/b', head: { sha: HEAD }, base: { sha: BASE }, files: [{ filename: 'x' }], commits: [] };
  check('a whole change passes', !checkChange(ok).error);
  check('short shas, no files or no repo fail', !!checkChange({ ...ok, head: { sha: 'abc' } }).error && !!checkChange({ ...ok, files: [] }).error
    && !!checkChange({ ...ok, repo: '' }).error && !!checkChange(null).error);
  check('visibility is public, private, internal, null or absent; anything else fails',
    ['public', 'private', 'internal', null, undefined].every((v) => !checkChange({ ...ok, visibility: v }).error)
    && ['secret', true, 1, {}].every((v) => !!checkChange({ ...ok, visibility: v }).error));
  check('headRepo is a name, null or absent; anything else fails',
    ['a/b', null, undefined].every((v) => !checkChange({ ...ok, headRepo: v }).error) && ['', 1, {}].every((v) => !!checkChange({ ...ok, headRepo: v }).error));
}
{
  // Whether the repository is private: from the PR when one is read, else from one read of the repository.
  const asked = [];
  const repoSays = (answer) => (r) => { asked.push(r); return answer; };
  check('buildChange: no repository read given, nothing is said of its kind; with no PR, nothing of where the branch is',
    buildChange(repo, { base: 'main', repo: 'askalf/r' }).visibility === null && buildChange(repo, { base: 'main', repo: 'askalf/r' }).headRepo === null);
  check('buildChange: a fork\'s checkout that names the upstream as its base is not told it is the upstream\'s branch',
    buildChange(repo, { base: 'main', repo: 'upstream/project', fetchRepo: repoSays({ private: true }) }).headRepo === null);
  check('buildChange: the repository read names its kind, visibility first, private as the fallback',
    buildChange(repo, { base: 'main', repo: 'askalf/r', fetchRepo: repoSays({ visibility: 'internal', private: true }) }).visibility === 'internal'
    && buildChange(repo, { base: 'main', repo: 'askalf/r', fetchRepo: repoSays({ private: true }) }).visibility === 'private'
    && buildChange(repo, { base: 'main', repo: 'askalf/r', fetchRepo: repoSays({ private: false }) }).visibility === 'public' && asked.at(-1) === 'askalf/r');
  check('buildChange: a read that fails, or does not say, leaves it null',
    buildChange(repo, { base: 'main', repo: 'askalf/r', fetchRepo: repoSays(null) }).visibility === null
    && buildChange(repo, { base: 'main', repo: 'askalf/r', fetchRepo: repoSays({ private: 'yes' }) }).visibility === null);
  check('buildChange: a repository really named local/repository is still looked up',
    buildChange(repo, { base: 'main', repo: 'local/repository', fetchRepo: repoSays({ private: true }) }).visibility === 'private' && asked.at(-1) === 'local/repository');
  const before = asked.length;
  const fromPr = buildChange(repo, { base: 'main', repo: 'askalf/r', pr: 7, fetchRepo: repoSays({ private: false }),
    fetchPr: () => ({ pr: { number: 7, title: 't', head: { repo: { full_name: 'someone/r' } }, base: { repo: { visibility: 'private' } } }, reviews: [] }) });
  check('buildChange: the PR\'s own repositories answer first (kind and head), and the repository is not read again',
    fromPr.visibility === 'private' && fromPr.headRepo === 'someone/r' && asked.length === before);
  const gone = buildChange(repo, { base: 'main', repo: 'askalf/r', pr: 7, fetchPr: () => ({ pr: { number: 7, title: 't', head: { repo: null }, base: { repo: { private: true } } }, reviews: [] }) });
  check('buildChange: a PR whose head repository is gone leaves the head repository null', gone.headRepo === null && gone.visibility === 'private');
}

console.log('\n  packChange and reviewLocal');
const unpacked = mkdtempSync(join(tmpdir(), 'redline-local-in-'));
{
  const change = buildChange(repo, { base: 'main', repo: 'askalf/r', pr: 7, fetchPr: () => ({
    pr: { number: 7, title: 'feat: token', body: 'Reads it.', user: { login: 'askalf' } },
    reviews: [{ user: { login: REVIEWER_LOGIN }, state: 'CHANGES_REQUESTED', commit_id: BASE, body: 'Earlier: the token is logged.' }],
  }) });
  // eol conversion on, as on a Windows checkout: the pack must still carry the committed bytes.
  g('config', 'core.autocrlf', 'true');
  const tar = packChange(repo, change);
  // tar runs in the target directory: GNU tar reads a C:\ path as a remote host on Windows.
  const x = spawnSync('tar', ['-x', '-f', '-'], { cwd: unpacked, input: tar });
  const read = (p) => readFileSync(join(unpacked, 'tree', p), 'utf8');
  check('the pack unpacks with tar', x.status === 0);
  check('change.json at the top, the head\'s files under tree/', existsSync(join(unpacked, 'change.json')) && read('src/renamed.js').includes('v3 = 33')
    && !existsSync(join(unpacked, 'tree', 'gone.txt')) && !existsSync(join(unpacked, 'tree', '.git')));
  check('change.json reads back whole', JSON.parse(readFileSync(join(unpacked, 'change.json'), 'utf8')).files.length === 15);
  check('a file marked export-ignore is still in the tree', read('src/keep.js').includes('process.env.TOKEN'));
  check('a file marked export-subst keeps its committed bytes', read('src/subst.txt') === 'id $Format:%H$\n');
  check('eol conversion does not touch the packed bytes', read('crlf.txt') === 'one\ntwo\n');
  check('a symlink is a file holding its target', read('link') === 'src/keep.js');
  check('a long path and a name that is not ASCII unpack whole', read(LONG) === 'long path\n' && read('src/na\u00efve.js') === 'export const naive = 1;\n');
}
{
  const t = tarOf([{ path: 'a.txt', data: Buffer.from('hi'), executable: false }]);
  const sum = [...t.subarray(0, 512)].reduce((s, b, i) => s + (i >= 148 && i < 156 ? 32 : b), 0);
  check('a tar entry is one header, the data padded to 512, then two empty blocks', t.length === 512 * 4 && t.toString('utf8', 512, 514) === 'hi'
    && parseInt(t.toString('ascii', 148, 154), 8) === sum && t.toString('ascii', 257, 262) === 'ustar');
}
{
  // A branch that removes every tracked file: the head tree is empty, and the change is still reviewable.
  const r3 = mkdtempSync(join(tmpdir(), 'redline-local-empty-'));
  const out3 = mkdtempSync(join(tmpdir(), 'redline-local-empty-in-'));
  const g3 = (...args) => git(r3, args);
  g3('init', '-q', '-b', 'main'); g3('config', 'user.name', 't'); g3('config', 'user.email', 't@example.invalid');
  writeFileSync(join(r3, 'only.txt'), 'the last file\n');
  g3('add', '-A'); g3('commit', '-q', '-m', 'base');
  g3('checkout', '-q', '-b', 'drop'); g3('rm', '-q', 'only.txt'); g3('commit', '-q', '-m', 'chore: drop the last file');
  const x = spawnSync('tar', ['-x', '-f', '-'], { cwd: out3, input: packChange(r3, buildChange(r3, { base: 'main', repo: 'askalf/empty' })) });
  check('a head with no files still unpacks a tree/', x.status === 0 && existsSync(join(out3, 'tree')) && readdirSync(join(out3, 'tree')).length === 0);
  const submit = [{ type: 'tool_use', id: 's1', name: 'redline_submit', input: { verdict: 'APPROVE', summary: 'Removes the last file; nothing else in the change reads it.', findings: [] } }];
  const fetch = async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ content: submit }), text: async () => '' });
  let t = 0;
  const ctx = { darioUrl: 'http://dario/', darioKey: 'k', model: 'routine', deepModel: 'deep', pinModel: '', fallbackModel: '', system: 'sys', context: '',
    fetch, sleep: async () => {}, now: () => (t += 1000), log: () => {} };
  check('a change that removes every file is reviewed, not refused', (await reviewLocal(ctx, out3)).verdict === 'APPROVE');
  // The brief a local review sends names the repository's visibility, as the gate's does.
  const out4 = mkdtempSync(join(tmpdir(), 'redline-local-private-in-'));
  const x4 = spawnSync('tar', ['-x', '-f', '-'], { cwd: out4, input: packChange(r3, buildChange(r3, { base: 'main', repo: 'askalf/empty', fetchRepo: () => ({ visibility: 'private' }) })) });
  const sent = [];
  const seen = async (_url, init) => { sent.push(String(init?.body ?? '')); return fetch(); };
  const v4 = x4.status === 0 ? await reviewLocal({ ...ctx, fetch: seen }, out4) : null;
  // The brief says where the branch is only from a recorded head repository: this pack has none (no PR), so nothing.
  check('reviewLocal: a private repository\'s brief says so on its first line, and says nothing of a branch it was not told of',
    v4?.verdict === 'APPROVE' && sent.some((b) => b.includes('Repository: askalf/empty (private: only people given access to it can open its pull requests)\\n')));
  rmSync(out4, { recursive: true, force: true });
  // A pack that recorded where the branch is says so; one from before the field says nothing of it.
  const out5 = mkdtempSync(join(tmpdir(), 'redline-local-head-in-'));
  const c5 = { ...buildChange(r3, { base: 'main', repo: 'askalf/empty', fetchRepo: () => ({ visibility: 'private' }) }), headRepo: 'Askalf/Empty' };
  const x5 = spawnSync('tar', ['-x', '-f', '-'], { cwd: out5, input: packChange(r3, c5) });
  const sent5 = [];
  const v5 = x5.status === 0 ? await reviewLocal({ ...ctx, fetch: async (_u, init) => { sent5.push(String(init?.body ?? '')); return fetch(); } }, out5) : null;
  check('reviewLocal: a recorded head repository, spelt in another case, is the repository\'s own branch',
    v5?.verdict === 'APPROVE' && sent5.some((b) => b.includes("(private: only people given access to it can open its pull requests); this pull request's branch is in the repository itself")));
  rmSync(out5, { recursive: true, force: true });
  const legacy = { ...c5 };
  delete legacy.headRepo;
  check('checkChange: a legacy pack with no headRepo still passes', !checkChange(legacy).error);
  // ---- the change since the last review: the two trees' difference, whatever happened to the history
  const rd = mkdtempSync(join(tmpdir(), 'redline-local-delta-'));
  const gd = (...args) => git(rd, args);
  gd('init', '-q', '-b', 'main');
  gd('config', 'user.name', 'tester');
  gd('config', 'user.email', 'tester@example.invalid');
  gd('config', 'core.autocrlf', 'false');
  writeFileSync(join(rd, 'base.js'), 'export const base = 0;\n');
  gd('add', '-A');
  gd('commit', '-q', '-m', 'base');
  const MAIN_D = gd('rev-parse', 'HEAD').trim();
  gd('checkout', '-q', '-b', 'feat');
  writeFileSync(join(rd, 'a.js'), 'export const a = 1;\n');
  writeFileSync(join(rd, 'b.js'), 'export const b = 1;\n');
  gd('add', '-A');
  gd('commit', '-q', '-m', 'first');
  const OLD_D = gd('rev-parse', 'HEAD').trim();
  gd('branch', 'reviewed', OLD_D);
  // The branch is rewritten: squashed onto main, with one line changed since the review.
  gd('reset', '-q', '--soft', 'main');
  writeFileSync(join(rd, 'b.js'), 'export const b = 2;\n');
  gd('add', '-A');
  gd('commit', '-q', '-m', 'squashed');
  const NEW_D = gd('rev-parse', 'HEAD').trim();
  const asked = (commit_id, body = 'asked for a change') => ({ state: 'CHANGES_REQUESTED', commit_id, body });
  const posted = (commit_id, login = REVIEWER_LOGIN) => ({ user: { login }, state: 'CHANGES_REQUESTED', commit_id, body: 'posted on the PR' });
  const withPrD = (reviews, earlier = []) => buildChange(rd, { base: 'main', repo: 'askalf/r', pr: 7, earlier, fetchPr: () => ({ pr: { number: 7, title: 't' }, reviews }) });
  const d1 = buildChange(rd, { base: 'main', repo: 'askalf/r', earlier: [asked(OLD_D)] });
  check('pack: the delta is what differs between the tree last judged and HEAD, though that head is no ancestor of HEAD',
    git(rd, ['merge-base', '--is-ancestor', OLD_D, NEW_D], { allowFail: true }) === null
    && d1.since?.head === OLD_D && d1.since.files.length === 1 && d1.since.files[0].filename === 'b.js' && d1.since.files[0].status === 'modified'
    && d1.since.files[0].patch.includes('-export const b = 1;') && d1.since.files[0].patch.includes('+export const b = 2;'));
  check('...while the whole change still lists every file', d1.files.map((f) => f.filename).sort().join() === 'a.js,b.js' && d1.files.find((f) => f.filename === 'b.js').status === 'added');
  check('pack: no earlier verdict, or one at HEAD only, is no delta', buildChange(rd, { base: 'main', repo: 'askalf/r' }).since === null
    && buildChange(rd, { base: 'main', repo: 'askalf/r', earlier: [asked(NEW_D)] }).since === null);
  const sinceOf = (earlier) => { try { return buildChange(rd, { base: 'main', repo: 'askalf/r', earlier }).since; } catch (e) { return `threw: ${e.message}`; } };
  check('pack: an earlier head whose commit is not in the repository is no delta', sinceOf([asked('1'.repeat(40))]) === null);
  check('pack: the delta starts at the newest earlier verdict, the last one given',
    buildChange(rd, { base: 'main', repo: 'askalf/r', earlier: [asked(MAIN_D), asked(OLD_D)] }).since?.head === OLD_D
    && buildChange(rd, { base: 'main', repo: 'askalf/r', earlier: [asked(OLD_D), asked(MAIN_D)] }).since?.files.map((f) => f.filename).sort().join() === 'a.js,b.js');
  check('pack: the pull request\'s own review by the reviewer counts, a kept verdict comes after it, and another login\'s does not count',
    withPrD([posted(OLD_D)]).since?.head === OLD_D && withPrD([posted(OLD_D)], [asked(MAIN_D)]).since?.head === MAIN_D
    && withPrD([posted(OLD_D, 'someone')]).since === null);
  // A reworded commit: another head, the same tree.
  gd('commit', '-q', '--amend', '-m', 'squashed, reworded');
  check('pack: an earlier head with the same tree as HEAD is no delta', gd('rev-parse', 'HEAD').trim() !== NEW_D
    && buildChange(rd, { base: 'main', repo: 'askalf/r', earlier: [asked(NEW_D)] }).since === null
    && buildChange(rd, { base: 'main', repo: 'askalf/r', earlier: [asked(OLD_D)] }).since?.files.length === 1);
  {
    // A merge of main since the review: the trees then differ in main's files too.
    const rm = mkdtempSync(join(tmpdir(), 'redline-local-merge-'));
    const gm = (...args) => git(rm, args);
    gm('init', '-q', '-b', 'main');
    gm('config', 'user.name', 'tester');
    gm('config', 'user.email', 'tester@example.invalid');
    gm('config', 'core.autocrlf', 'false');
    writeFileSync(join(rm, 'base.js'), 'export const base = 0;\n');
    gm('add', '-A');
    gm('commit', '-q', '-m', 'base');
    gm('checkout', '-q', '-b', 'feat');
    writeFileSync(join(rm, 'a.js'), 'export const a = 1;\n');
    writeFileSync(join(rm, 'drop.js'), 'export const drop = 1;\n');
    gm('add', '-A');
    gm('commit', '-q', '-m', 'first');
    const R1 = gm('rev-parse', 'HEAD').trim();
    gm('checkout', '-q', 'main');
    writeFileSync(join(rm, 'base.js'), 'export const base = 1;\n');
    writeFileSync(join(rm, 'main.js'), 'export const main = 1;\n');
    gm('add', '-A');
    gm('commit', '-q', '-m', 'main moves');
    gm('checkout', '-q', 'feat');
    writeFileSync(join(rm, 'a.js'), 'export const a = 2;\n');
    rmSync(join(rm, 'drop.js'));
    gm('add', '-A');
    gm('commit', '-q', '-m', 'fix, and drop drop.js');
    const R2 = gm('rev-parse', 'HEAD').trim();
    gm('merge', '-q', '--no-edit', 'main');
    const moved = buildChange(rm, { base: 'main', repo: 'askalf/r', earlier: [asked(R1)] }).since;
    check('pack: after a merge of main, the delta leaves out main\'s files and keeps the change\'s own, a dropped file included',
      moved?.head === R1 && moved.files.map((f) => f.filename).sort().join() === 'a.js,drop.js');
    check('pack: a merge of main that moved nothing of the change\'s is no delta', buildChange(rm, { base: 'main', repo: 'askalf/r', earlier: [asked(R2)] }).since === null);
    rmSync(rm, { recursive: true, force: true });
  }
  const cD = buildChange(rd, { base: 'main', repo: 'askalf/r', earlier: [asked(OLD_D)] });
  check('checkChange: a delta needs a full head sha and files; none at all passes',
    !checkChange(cD).error && !checkChange({ ...cD, since: null }).error && !checkChange((({ since, ...rest }) => rest)(cD)).error
    && [{ ...cD.since, head: 'abc' }, { ...cD.since, files: [] }, { ...cD.since, files: 'b.js' }, { ...cD.since, files: [{}] }, 'yes']
      .every((since) => /delta without a full head sha and files/.test(checkChange({ ...cD, since }).error ?? '')));
  const briefOf = async (change) => {
    const out = mkdtempSync(join(tmpdir(), 'redline-local-delta-in-'));
    const x = spawnSync('tar', ['-x', '-f', '-'], { cwd: out, input: packChange(rd, change) });
    const sent = [];
    const logs = [];
    const v = x.status === 0 ? await reviewLocal({ ...ctx, log: (l) => logs.push(l), fetch: async (_u, init) => { sent.push(String(init?.body ?? '')); return fetch(); } }, out) : null;
    rmSync(out, { recursive: true, force: true });
    return { verdict: v?.verdict, sent: sent.join('\n'), logs };
  };
  const shown = await briefOf(cD);
  check('reviewLocal: the delta is what the brief shows first, as a round after a verdict in CI',
    shown.verdict === 'APPROVE' && shown.sent.includes(`Diff since the last review, at ${OLD_D.slice(0, 7)}`) && shown.sent.includes('+export const b = 2;'));
  const first = await briefOf(buildChange(rd, { base: 'main', repo: 'askalf/r' }));
  check('reviewLocal: with no earlier verdict the whole change is shown, as before', first.verdict === 'APPROVE' && !first.sent.includes('Diff since the last review'));
  const other = await briefOf({ ...cD, since: { head: MAIN_D, files: cD.files } });
  check('reviewLocal: a delta that does not start at the head last judged is not shown, and a log line says so',
    other.verdict === 'APPROVE' && !other.sent.includes('Diff since the last review') && other.logs.some((l) => /is not the head last judged, so the whole change is shown/.test(l)));
  rmSync(rd, { recursive: true, force: true });
  rmSync(r3, { recursive: true, force: true });
  rmSync(out3, { recursive: true, force: true });
}
{
  const calls = { model: [] };
  const json = (body, status = 200) => ({ ok: status < 300, status, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) });
  const turns = [
    [{ type: 'tool_use', id: 'r1', name: 'redline_read', input: { path: 'src/keep.js' } }],
    [{ type: 'tool_use', id: 's1', name: 'redline_submit', input: { verdict: 'REQUEST_CHANGES', summary: 'One issue.', findings: [
      { severity: 'blocking', file: 'src/keep.js', line: 2, quote: '+const b = process.env.TOKEN;', problem: 'Keeps the token in a module constant.' }] } }],
  ];
  const fetch = async (url, init = {}) => {
    if (!String(url).endsWith('/v1/messages')) return json({ message: `unexpected ${url}` }, 404);
    calls.model.push(JSON.parse(init.body));
    return json({ content: turns[Math.min(calls.model.length - 1, turns.length - 1)] });
  };
  let t = 0;
  const logs = [];
  const ctx = { darioUrl: 'http://dario/', darioKey: 'k', model: 'routine', deepModel: 'deep', pinModel: '', fallbackModel: '', system: 'sys', context: '',
    fetch, sleep: async () => {}, now: () => (t += 1000), log: (l) => logs.push(l) };
  const r = await reviewLocal(ctx, unpacked);
  const first = calls.model[0].messages[0].content;
  check('the verdict and the posted body\'s text come back', r.verdict === 'REQUEST_CHANGES' && r.body.includes('Keeps the token in a module constant.'));
  check('the brief is the PR as review.mjs builds it', first.includes('Repository: askalf/r') && first.includes('PR #7: feat: token') && first.includes('Reads it.')
    && first.includes('+const b = process.env.TOKEN;') && first.includes('chore: move and drop'));
  check('Redline\'s earlier request reaches the model', first.includes('Earlier: the token is logged.'));
  check('the read tools read the packed tree', JSON.stringify(calls.model[1].messages.at(-1)).includes('process.env.TOKEN'));
  check('a change under .github/ routes to the deep model, as on a PR', r.model === 'deep' && calls.model[0].model === 'deep' && logs.some((l) => /read on deep/.test(l)));
  check('captured data is marked from the base\'s .gitattributes', /redline-protected[^\n]*vendor\.js/.test(first));
  check('a pack with no trust boundary leaves the system prompt the host\'s', calls.model[0].system === 'sys');
  const packed = JSON.parse(readFileSync(join(unpacked, 'change.json'), 'utf8'));
  writeFileSync(join(unpacked, 'change.json'), JSON.stringify({ ...packed, earlier: [{ state: 'CHANGES_REQUESTED', commit_id: '1'.repeat(40), body: '' }] }));
  check('a packed earlier verdict with a blank body stops before any model call', /earlier verdict/.test((await throws(() => reviewLocal(ctx, unpacked)))?.message ?? '') && calls.model.length === 2);
  writeFileSync(join(unpacked, 'change.json'), JSON.stringify(packed));
  const NOTES = ['Updates `alpha` from 1.0.0 to 1.0.1', '<details>', '<summary>Release notes</summary>', '<p>UPSTREAM-NOTE</p>', '</details>'].join('\n');
  const briefOf = async (over) => {
    writeFileSync(join(unpacked, 'change.json'), JSON.stringify({ ...packed, body: NOTES, ...over }));
    const before = calls.model.length;
    await reviewLocal(ctx, unpacked);
    return calls.model[before].messages[0].content;
  };
  const asBot = await briefOf({ author: DEPENDABOT_LOGIN, authorType: 'Bot' });
  check('a packed Dependabot pull request is read as CI reads it, without the text Dependabot copies in',
    !asBot.includes('UPSTREAM-NOTE') && asBot.includes('Updates `alpha` from 1.0.0 to 1.0.1') && asBot.includes('[Release notes: copied in by Dependabot'));
  check('...a pack with no author type, or a person\'s, is not filtered',
    (await briefOf({ author: DEPENDABOT_LOGIN, authorType: '' })).includes('UPSTREAM-NOTE') && (await briefOf({ author: 'askalf', authorType: 'User' })).includes('UPSTREAM-NOTE'));
  const systemOf = async (trust) => { const at = calls.model.length; const sent = await briefOf({ trust }); return { system: calls.model[at].system, sent }; };
  const trusted = await systemOf('The runner is trusted.\n');
  check('the packed trust boundary reaches the model in the system prompt, as in the gate, and not in the message',
    trusted.system === systemWithTrust('sys', 'The runner is trusted.\n') && trusted.system.endsWith('\n> The runner is trusted.') && !trusted.sent.includes('The runner is trusted.'));
  const logged = logs.length;
  const past = await systemOf('x'.repeat(LIMITS.trustChars + 1));
  check('...and one past the gate\'s limit is not given, with a log line', past.system === 'sys' && logs.slice(logged).some((l) => /none is given/.test(l)));
  writeFileSync(join(unpacked, 'change.json'), JSON.stringify({ repo: 'a/b' }));
  const modelCalls = calls.model.length;
  check('a broken change.json stops before any model call', /full head and base/.test((await throws(() => reviewLocal(ctx, unpacked)))?.message ?? '') && calls.model.length === modelCalls);
}

console.log('\n  earlier verdicts read on a host with another reviewer login');
{
  // The workstation packs with its login (the default here); the host reads reviews by another.
  const dir = mkdtempSync(join(tmpdir(), 'redline-local-login-'));
  const kept = earlierReview(JSON.stringify({ head_sha: '1'.repeat(40), event: 'REQUEST_CHANGES', body: 'KEPT REQUEST: the token is logged.\n\n<!-- redline:head=' + '1'.repeat(40) + ' -->' }));
  const x = spawnSync('tar', ['-x', '-f', '-'], { cwd: dir, input: packChange(repo, buildChange(repo, { base: 'main', repo: 'askalf/r', earlier: [kept] })) });
  const child = `
    import { reviewLocal } from ${JSON.stringify(new URL('./local.mjs', import.meta.url).href)};
    const sent = [];
    const submit = [{ type: 'tool_use', id: 's1', name: 'redline_submit', input: { verdict: 'APPROVE', summary: 'Fine: the change reads the token once and keeps it out of logs.', findings: [] } }];
    const fetch = async (url, init = {}) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200, headers: new Headers(), json: async () => ({ content: submit }), text: async () => '' }; };
    let t = 0;
    const ctx = { darioUrl: 'http://dario/', darioKey: 'k', model: 'routine', deepModel: 'deep', pinModel: '', fallbackModel: '', system: 'sys', context: '',
      fetch, sleep: async () => {}, now: () => (t += 1000), log: () => {} };
    await reviewLocal(ctx, process.argv[1]);
    process.stdout.write(JSON.stringify(sent[0].messages[0].content));`;
  const run = (login) => spawnSync(process.execPath, ['--input-type=module', '-e', child, dir], { encoding: 'utf8', env: { ...process.env, REDLINE_REVIEWER_LOGIN: login } });
  const other = run('another-reviewer');
  check('the host gives kept verdicts its own reviewer login, so their findings reach the model', x.status === 0 && other.status === 0 && other.stdout.includes('KEPT REQUEST: the token is logged.'));
  rmSync(dir, { recursive: true, force: true });
}

console.log('\n  the review command, its output saved through a pipe');
{
  // A verdict longer than a pipe holds, read by a consumer that starts late, as tee behind ssh can:
  // the whole verdict, footer included, reaches it and reads back as an earlier review.
  const { createServer } = await import('node:http');
  const { spawn } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'redline-local-pipe-'));
  const x = spawnSync('tar', ['-x', '-f', '-'], { cwd: dir, input: packChange(repo, buildChange(repo, { base: 'main', repo: 'askalf/r' })) });
  const summary = 'The change reads the token once and keeps it out of the logs. '.repeat(40000).trim();
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ content: [{ type: 'tool_use', id: 's1', name: 'redline_submit', input: { verdict: 'APPROVE', summary, findings: [] } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  writeFileSync(join(dir, 'host.env'), `DARIO_URL=http://127.0.0.1:${server.address().port}\nDARIO_API_KEY=k\nREDLINE_MODEL=routine\nREDLINE_DEEP_MODEL=routine\n`);
  writeFileSync(join(dir, 'prompt.md'), 'sys\n');
  const child = spawn(process.execPath, [fileURLToPath(new URL('./local.mjs', import.meta.url)), 'review', dir],
    { env: { ...process.env, REDLINE_ENV_FILE: join(dir, 'host.env'), REDLINE_PROMPT_FILE: join(dir, 'prompt.md') }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pause();
  const exited = new Promise((r) => child.on('exit', r));
  await Promise.race([exited, new Promise((r) => setTimeout(r, 1500))]);
  const chunks = [];
  child.stdout.on('data', (d) => chunks.push(d));
  child.stdout.resume();
  const status = await exited;
  await new Promise((r) => (child.stdout.readableEnded ? r() : child.stdout.on('end', r)));
  server.close();
  const out = Buffer.concat(chunks).toString('utf8');
  let read = null;
  try { read = earlierReview(out, 'review1.txt'); } catch (e) { read = e; }
  check('a long verdict written to a slow pipe arrives whole and reads back by earlierReview',
    x.status === 0 && status === 0 && out.length > 2 ** 20 && read?.state === 'APPROVED' && read.body.includes(summary) && SHA_RE.test(read.commit_id));
  rmSync(dir, { recursive: true, force: true });
}

console.log('\n  an approval goes on record where the host keeps them');
{
  const rdir = mkdtempSync(join(tmpdir(), 'redline-local-reads-'));
  const A = 'a'.repeat(40);
  // What a file holds, or null when it is not there: a record that was not written fails its
  // check and does not end the suite.
  const textOf = (f) => { try { return readFileSync(f, 'utf8'); } catch { return null; } };
  const modeOf = (f) => { try { return lstatSync(f).mode & 0o777; } catch { return null; } };
  // Written under a umask that would leave the group nothing: the mode is the record's own.
  const umask = process.umask(0o077);
  const file = recordLocalApprove(rdir, { head: A, ...BIND }, '2026-11-30T00:00:00.000Z');
  process.umask(umask);
  check('recordLocalApprove writes the record under the name of the commit, repository and model, and nothing else is left in the directory',
    file === localReadFile(rdir, A, BIND.repo, BIND.model) && textOf(file) === `${JSON.stringify(localReadRecord(A, '2026-11-30T00:00:00.000Z', BIND.repo, BIND.model))}\n` && readdirSync(rdir).join() === recName(A));
  check('...which the review in CI takes as an approval of that commit, and of no other', approvedLocally(rdir, A, null, READS_IO, EXPECT) === true && approvedLocally(rdir, 'b'.repeat(40), null, READS_IO, EXPECT) === false);
  if (process.platform !== 'win32') check('...readable by the directory\'s group and by no one else, whatever the umask', modeOf(file) === 0o640);
  recordLocalApprove(rdir, { head: A, ...BIND }, '2026-11-30T01:00:00.000Z');
  check('a second approval of the same commit replaces the record: the file is the second record whole, and CI takes it',
    textOf(file) === `${JSON.stringify(localReadRecord(A, '2026-11-30T01:00:00.000Z', BIND.repo, BIND.model))}\n` && readdirSync(rdir).length === 1 && approvedLocally(rdir, A, null, READS_IO, EXPECT) === true);
  const refused = (head) => { try { recordLocalApprove(rdir, { head: head, ...BIND }); return ''; } catch (e) { return e.message; } };
  check('a head that is not a full sha is refused before anything is written', refused('../x') === 'the reviewed head is not a full sha' && refused(A.slice(1)) === 'the reviewed head is not a full sha' && refused(undefined) === 'the reviewed head is not a full sha' && readdirSync(rdir).length === 1);
  let gone = null;
  try { recordLocalApprove(join(rdir, 'no-such-directory'), { head: A, ...BIND }); } catch (e) { gone = e; }
  check('a directory that is not there is an error: the host makes it, this does not', gone?.code === 'ENOENT' && !existsSync(join(rdir, 'no-such-directory')));
  const unbound = (bind) => { try { recordLocalApprove(rdir, { head: A, ...bind }); return ''; } catch (e) { return e.message; } };
  check('a record names the repository and the model: one with neither, a repository that is no owner/name, or no model is refused',
    [{}, { model: 'routine' }, { repo: 'askalf/r' }, { repo: 'askalf', model: 'routine' }, { repo: 'askalf/r', model: '' }, { repo: '../x/y', model: 'routine' }]
      .every((b) => unbound(b) === 'a record names the repository (owner/name) and the model the review was read on')
    && readdirSync(rdir).join() === recName(A));
  check('...and the review in CI takes a record for its own repository and pins only',
    approvedLocally(rdir, A, null, READS_IO, { repo: 'askalf/other', models: ['routine'] }) === false && approvedLocally(rdir, A, null, READS_IO, { repo: 'askalf/r', models: ['other'] }) === false);
  // Another repository's approval of the same commit, and one on the other pin, are records of their own.
  const both = mkdtempSync(join(tmpdir(), 'redline-local-reads-both-'));
  recordLocalApprove(both, { head: A, ...BIND }, 't1');
  recordLocalApprove(both, { head: A, repo: 'askalf/other', model: BIND.model }, 't2');
  recordLocalApprove(both, { head: A, repo: BIND.repo, model: 'deep' }, 't3');
  check('approvals of one commit for two repositories, and on two models, are three records: none replaces another',
    readdirSync(both).length === 3 && approvedLocally(both, A, null, READS_IO, EXPECT) === true
    && approvedLocally(both, A, null, READS_IO, { repo: 'askalf/other', models: ['routine'] }) === true
    && approvedLocally(both, A, null, READS_IO, { repo: 'askalf/r', models: ['deep'] }) === true
    && approvedLocally(both, A, null, READS_IO, { repo: 'askalf/third', models: ['routine', 'deep'] }) === false);
  const longRepo = `${'o'.repeat(39)}/${'n'.repeat(100)}`;
  let longErr = null;
  try { recordLocalApprove(both, { head: A, repo: longRepo, model: 'p'.repeat(70) }, 't4'); recordLocalApprove(both, { head: A, repo: BIND.repo, model: 'ROUTINE' }, 't5'); } catch (e) { longErr = e; }
  check('a binding of the longest names is written and taken, and two pins that differ by case are two records',
    longErr === null && approvedLocally(both, A, null, READS_IO, { repo: longRepo, models: ['p'.repeat(70)] }) === true
    && readdirSync(both).length === 5 && approvedLocally(both, A, null, READS_IO, { repo: 'askalf/r', models: ['ROUTINE'] }) === true);
  rmSync(both, { recursive: true, force: true });
  const old = mkdtempSync(join(tmpdir(), 'redline-local-reads-old-'));
  writeFileSync(legacyLocalReadFile(old, A), `${JSON.stringify(localReadRecord(A, 't', BIND.repo, BIND.model))}\n`);
  check('a record of the same version under the earlier name is still taken, for its own repository and model only',
    approvedLocally(old, A, null, READS_IO, EXPECT) === true && approvedLocally(old, A, null, READS_IO, { repo: 'askalf/other', models: ['routine'] }) === false);
  rmSync(old, { recursive: true, force: true });
  // The other name is taken already (another writer's): this call fails and leaves that file as it is.
  const held = join(rdir, 'held');
  mkdirSync(held);
  writeFileSync(join(held, '.other.tmp'), 'another writer');
  let taken = null;
  try { recordLocalApprove(held, { head: A, ...BIND }, 'x', { tmpName: () => '.other.tmp' }); } catch (e) { taken = e; }
  check('a name another writer holds is an error, and their file is left as it is',
    taken?.code === 'EEXIST' && readdirSync(held).join() === '.other.tmp' && readFileSync(join(held, '.other.tmp'), 'utf8') === 'another writer');
  if (typeof process.getuid === 'function') {
    // The record goes to the directory's group, not the writer's: root may give a file to any
    // group, and another account to one of its own. Where this account has no second group to
    // try, the check is left out.
    const mine = process.getegid();
    const other = process.getuid() === 0 ? 54321 : process.getgroups().find((g) => g !== mine);
    if (other !== undefined) {
      const gdir = join(rdir, 'grouped');
      mkdirSync(gdir);
      chownSync(gdir, process.getuid(), other);
      const g = recordLocalApprove(gdir, { head: A, ...BIND });
      const gidOf = (f) => { try { return lstatSync(f).gid; } catch { return null; } };
      check('the record is given to the directory\'s group, whatever the writer\'s own is', gidOf(g) === other && gidOf(g) !== mine && modeOf(g) === 0o640 && readdirSync(gdir).length === 1);
    }
    // The group change refused, as it is for a group the writer is not in: an error, the file this
    // call made is removed, and no record is left. The change is asked of the open file, not of
    // its name.
    const fdir = join(rdir, 'refused');
    mkdirSync(fdir);
    const asked = [];
    let refusedBy = null;
    try {
      recordLocalApprove(fdir, { head: A, ...BIND }, 'x', { fchown: (fd, uid, gid) => { asked.push([typeof fd, uid, gid]); const e = new Error('operation not permitted'); e.code = 'EPERM'; throw e; } });
    } catch (e) { refusedBy = e; }
    check('a group change that is refused is an error, and nothing is left in the directory',
      refusedBy?.code === 'EPERM' && readdirSync(fdir).length === 0 && asked.length === 1 && asked[0][0] === 'number' && asked[0][1] === process.getuid() && asked[0][2] === lstatSync(fdir).gid);
    // Another writer of the directory puts a link to a file of theirs under the other name, after
    // this call made its file and before it changes the group and the mode. Both changes reach
    // the file this call opened and not the link's target: the target keeps its group and mode.
    const sdir = join(rdir, 'swapped');
    mkdirSync(sdir);
    const victim = join(rdir, 'victim');
    writeFileSync(victim, 'not a record\n', { mode: 0o600 });
    // The target is looked at through one file it holds open, before and after, so what is
    // compared is that file's own owner, group and mode.
    const victimFd = openSync(victim, 'r');
    const before = fstatSync(victimFd);
    let swapped = true;
    try {
      recordLocalApprove(sdir, { head: A, ...BIND }, 'x', {
        tmpName: () => '.swap.tmp',
        fchown: (fd, uid, gid) => { rmSync(join(sdir, '.swap.tmp')); symlinkSync(victim, join(sdir, '.swap.tmp')); return fchownSync(fd, uid, gid); },
      });
    } catch { swapped = false; }
    const after = fstatSync(victimFd);
    const held = readFileSync(victimFd, 'utf8');
    closeSync(victimFd);
    check('a link put under the other name does not turn the group or the mode change onto its target',
      swapped && (after.mode & 0o777) === 0o600 && after.gid === before.gid && after.uid === before.uid && held === 'not a record\n');
    const isLink = (f) => { try { return lstatSync(f).isSymbolicLink(); } catch { return false; } };
    check('...and what then stands under the record\'s name is that link, which the review in CI does not take', isLink(localReadFile(sdir, A, BIND.repo, BIND.model)) && approvedLocally(sdir, A, null, READS_IO, EXPECT) === false);
  }
  rmSync(rdir, { recursive: true, force: true });
}
{
  // The review command on the host, with a model that approves or asks for changes. The record is
  // written for an approval only, in the directory the host's settings name, and stdout stays the
  // review alone.
  const { createServer } = await import('node:http');
  const dir = mkdtempSync(join(tmpdir(), 'redline-local-record-'));
  const reads = join(dir, 'reads');
  mkdirSync(reads);
  const x = spawnSync('tar', ['-x', '-f', '-'], { cwd: dir, input: packChange(repo, buildChange(repo, { base: 'main', repo: 'askalf/r' })) });
  const head = JSON.parse(readFileSync(join(dir, 'change.json'), 'utf8')).head.sha;
  let answer = 'APPROVE';
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      const input = answer === 'APPROVE' ? { verdict: 'APPROVE', summary: 'Fine: the change reads the token once and keeps it out of logs.', findings: [] }
        : { verdict: 'REQUEST_CHANGES', summary: 'One issue.', findings: [{ severity: 'blocking', file: 'src/keep.js', line: 2, quote: '+const b = process.env.TOKEN;', problem: 'Keeps the token in a module constant.' }] };
      res.end(JSON.stringify({ content: [{ type: 'tool_use', id: 's1', name: 'redline_submit', input }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const host = `DARIO_URL=http://127.0.0.1:${server.address().port}\nDARIO_API_KEY=k\nREDLINE_MODEL=routine\nREDLINE_DEEP_MODEL=routine\n`;
  writeFileSync(join(dir, 'prompt.md'), 'sys\n');
  const review = async (envText, says = 'APPROVE', more = {}) => {
    answer = says;
    writeFileSync(join(dir, 'host.env'), envText);
    const { REDLINE_LOCAL_READS: _unset, ...clean } = process.env;
    const child = spawn(process.execPath, [fileURLToPath(new URL('./local.mjs', import.meta.url)), 'review', dir],
      { env: { ...clean, REDLINE_ENV_FILE: join(dir, 'host.env'), REDLINE_PROMPT_FILE: join(dir, 'prompt.md'), ...more }, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = []; const errs = [];
    child.stdout.on('data', (d) => out.push(d)); child.stderr.on('data', (d) => errs.push(d));
    const status = await new Promise((r) => child.on('close', r));
    return { status, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(errs).toString('utf8') };
  };
  const asked = await review(`${host}REDLINE_LOCAL_READS=${reads}\n`, 'REQUEST_CHANGES');
  check('a review that asks for changes puts nothing on record', x.status === 0 && asked.status === 1 && asked.out.includes('Keeps the token in a module constant.') && readdirSync(reads).length === 0 && !asked.err.includes('on record'));
  const none = await review(host);
  check('an approval with no directory set puts nothing on record and says nothing of one', none.status === 0 && readdirSync(reads).length === 0 && !none.err.includes('on record'));
  const ok = await review(`${host}REDLINE_LOCAL_READS=${reads}\n`);
  check('an approval is put on record for the reviewed commit, and stderr says where',
    ok.status === 0 && readdirSync(reads).join() === recName(head) && approvedLocally(reads, head, null, READS_IO, EXPECT) === true
    && ok.err.includes(`redline local: the approval of ${head.slice(0, 7)} is on record as ${localReadFile(reads, head, BIND.repo, BIND.model)}\n`));
  let read = null;
  try { read = earlierReview(ok.out, 'review.txt'); } catch (e) { read = e; }
  check('...and the review on stdout is as it was: it reads back, and holds no word of the record', read?.state === 'APPROVED' && read.commit_id === head && !ok.out.includes('on record'));
  rmSync(localReadFile(reads, head, BIND.repo, BIND.model), { force: true });
  const fromEnv = await review(host, 'APPROVE', { REDLINE_LOCAL_READS: reads });
  check('a directory named in the environment alone is written to, as the review in CI reads the setting there',
    fromEnv.status === 0 && approvedLocally(reads, head, null, READS_IO, EXPECT) === true && fromEnv.err.includes('is on record as'));
  rmSync(localReadFile(reads, head, BIND.repo, BIND.model), { force: true });
  const fileWins = await review(`${host}REDLINE_LOCAL_READS=${reads}\n`, 'APPROVE', { REDLINE_LOCAL_READS: join(dir, 'from-the-environment') });
  check('...and the host\'s files come before the environment', fileWins.status === 0 && approvedLocally(reads, head, null, READS_IO, EXPECT) === true && !existsSync(join(dir, 'from-the-environment')));
  rmSync(localReadFile(reads, head, BIND.repo, BIND.model), { force: true });
  const models = join(dir, 'models.env');
  writeFileSync(models, `REDLINE_LOCAL_READS=${reads}\n`);
  const fromModels = await review(`${host}REDLINE_LOCAL_READS=${join(dir, 'elsewhere')}\nREDLINE_MODELS_FILE=${models}\n`);
  check('the directory the models file names is the one written to, as the review in CI reads it', fromModels.status === 0 && approvedLocally(reads, head, null, READS_IO, EXPECT) === true && !existsSync(join(dir, 'elsewhere')));
  rmSync(localReadFile(reads, head, BIND.repo, BIND.model), { force: true });
  const elsewhere = await review(`${host}REDLINE_LOCAL_READS=${reads}\n`, 'APPROVE', { REDLINE_LOCAL_REPO: 'askalf/other' });
  check('with REDLINE_LOCAL_REPO naming another repository the pack is refused: exit 2, no review, nothing on record',
    elsewhere.status === 2 && !elsewhere.out.includes('(nothing posted)') && readdirSync(reads).length === 0
    && elsewhere.err.includes('redline local: the review did not finish: the pack is not of askalf/other, the one repository this review is for'));
  const same = await review(`${host}REDLINE_LOCAL_READS=${reads}\n`, 'APPROVE', { REDLINE_LOCAL_REPO: 'AskAlf/R' });
  const rec = (() => { try { return JSON.parse(readFileSync(localReadFile(reads, head, BIND.repo, BIND.model), 'utf8')); } catch { return null; } })();
  check('...and naming the pack\'s own, matched without case, the review runs and its record names the repository and the model',
    same.status === 0 && rec?.version === 2 && rec.head_sha === head && rec.repo === 'askalf/r' && rec.model === 'routine' && approvedLocally(reads, head, null, READS_IO, EXPECT) === true);
  rmSync(localReadFile(reads, head, BIND.repo, BIND.model), { force: true });
  // A pack that names no repository, with the host held to one: refused, and nothing on record.
  const packed = readFileSync(join(dir, 'change.json'), 'utf8');
  const { repo: _gone, ...noRepo } = JSON.parse(packed);
  writeFileSync(join(dir, 'change.json'), JSON.stringify(noRepo));
  const unnamed = await review(`${host}REDLINE_LOCAL_READS=${reads}\n`, 'APPROVE', { REDLINE_LOCAL_REPO: 'askalf/r' });
  writeFileSync(join(dir, 'change.json'), packed);
  check('...and a pack that names no repository is refused too: exit 2, no review, nothing on record',
    unnamed.status === 2 && !unnamed.out.includes('(nothing posted)') && readdirSync(reads).length === 0 && unnamed.err.includes('change.json has no repo'));
  const malformed = await review(`${host}REDLINE_LOCAL_READS=${reads}\n`, 'APPROVE', { REDLINE_LOCAL_REPO: 'not a repository' });
  check('...and a REDLINE_LOCAL_REPO that is no owner/name ends the review before anything is read',
    malformed.status === 2 && malformed.err.includes('redline local: REDLINE_LOCAL_REPO is set and is not an owner/name') && readdirSync(reads).length === 0);
  for (const blank of ['', '   ']) {
    const b = await review(`${host}REDLINE_LOCAL_READS=${reads}
`, 'APPROVE', { REDLINE_LOCAL_REPO: blank });
    check(`a REDLINE_LOCAL_REPO set to ${JSON.stringify(blank)} is no unrestricted review: exit 2, no review, nothing on record`,
      b.status === 2 && !b.out.includes('(nothing posted)') && b.err.includes('REDLINE_LOCAL_REPO is set and is not an owner/name') && readdirSync(reads).length === 0);
  }
  const noHost = await review(`${host}REDLINE_LOCAL_READS=${reads}
`, 'APPROVE', { REDLINE_LOCAL_REPO: ' ', REDLINE_ENV_FILE: join(dir, 'no-such-host.env') });
  check('...and it ends the review before any host file is read', noHost.status === 2 && noHost.err.includes('REDLINE_LOCAL_REPO is set') && !noHost.err.includes('no-such-host.env'));
  const missing = await review(`${host}REDLINE_LOCAL_READS=${join(dir, 'gone')}\n`);
  check('a directory that is not there: the review stands, exit 0, and stderr says the approval is not on record',
    missing.status === 0 && missing.out.includes('(nothing posted): APPROVE') && missing.err.includes(`redline local: the approval of ${head.slice(0, 7)} is not on record (ENOENT)\n`) && !existsSync(join(dir, 'gone')));
  const relative = await review(`${host}REDLINE_LOCAL_READS=reads/here\n`);
  check('a directory that is not an absolute path: the same, with the reason', relative.status === 0 && relative.err.includes(`redline local: the approval of ${head.slice(0, 7)} is not on record (REDLINE_LOCAL_READS must be an absolute path)\n`));
  writeFileSync(models, 'REDLINE_LOCAL_READS=reads/here\n');
  const relModels = await review(`${host}REDLINE_LOCAL_READS=${reads}\nREDLINE_MODELS_FILE=${models}\n`);
  check('...and so when the models file is where it is written: the review is not stopped by a setting it only records with',
    relModels.status === 0 && relModels.out.includes('(nothing posted): APPROVE') && readdirSync(reads).length === 0
    && relModels.err.includes(`redline local: the approval of ${head.slice(0, 7)} is not on record (REDLINE_LOCAL_READS must be an absolute path)\n`));
  // The lists a blocking finding's rule is held to are the host's, read as the review in CI reads
  // them. The model here gives its finding no rule, twice: under a list it is a note.
  const listed = await review(`${host}REDLINE_BLOCKING_RULES=ordinary-use,outsider\n`, 'REQUEST_CHANGES');
  check('with a list of blocking rules in the host\'s settings, a finding that names none of them is a note here as in CI',
    listed.status === 0 && listed.out.includes('(nothing posted): APPROVE') && listed.out.includes('Minor:\n- `src/keep.js:2`: Keeps the token in a module constant.')
    && listed.out.includes('_1 finding(s) given as blocking is listed under Minor: it names no ground a review here blocks on._'));
  writeFileSync(models, 'REDLINE_BLOCKING_RULES=ordinary-use,outsider\n');
  const listedModels = await review(`${host}REDLINE_MODELS_FILE=${models}\n`, 'REQUEST_CHANGES');
  check('...and so when the models file is where the list is written', listedModels.status === 0 && listedModels.out.includes('(nothing posted): APPROVE'));
  const badList = await review(`${host}REDLINE_BLOCKING_RULES=sk-PASTED_BY_MISTAKE\n`);
  check('a list that is no list of rule slugs ends the review, exit 2, naming the setting and not its value',
    badList.status === 2 && badList.err.includes('redline local: REDLINE_BLOCKING_RULES must be rule slugs') && !`${badList.err}${badList.out}`.includes('PASTED'));
  server.close();
  rmSync(dir, { recursive: true, force: true });
}

console.log('\n  buildChange: a commit given by its id');
{
  const rd = mkdtempSync(join(tmpdir(), 'redline-local-head-'));
  const g = (...args) => git(rd, args);
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 't'); g('config', 'user.email', 't@example.invalid');
  writeFileSync(join(rd, 'a.js'), '1\n'); g('add', '-A'); g('commit', '-q', '-m', 'base');
  const base = g('rev-parse', 'HEAD').trim();
  writeFileSync(join(rd, 'a.js'), '2\n'); g('add', '-A');
  const tree = g('write-tree').trim();
  const other = g('commit-tree', tree, '-p', base, '-m', 'not checked out').trim();
  let c = null;
  try { c = buildChange(rd, { base, head: other, headRef: 'feat/y', repo: 'askalf/r' }); } catch { c = null; }
  check('buildChange packs the commit given by its id, not HEAD, under the branch name given',
    c !== null && c.head.sha === other && c.head.ref === 'feat/y' && c.files.map((f) => f.filename).join() === 'a.js' && c.commits.length === 1 && c.commits[0].sha === other
      && g('rev-parse', 'HEAD').trim() === base);
  let refused = '';
  try { buildChange(rd, { base, head: 'HEAD' }); } catch (e) { refused = e.message; }
  check('...and a head that is no full sha is refused', refused === 'the head to pack is not a full commit sha');
  rmSync(rd, { recursive: true, force: true });
}

console.log('\n  the pack command');
{
  // Run outside any repository, with stdout piped as to ssh: GIT_CEILING_DIRECTORIES keeps git from
  // finding a repository that holds the temporary directory.
  const outside = mkdtempSync(join(tmpdir(), 'redline-local-out-'));
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./local.mjs', import.meta.url)), 'pack'],
    { cwd: outside, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } });
  check('pack outside a repository says where to run it, and writes nothing', r.status === 2 && r.stdout === ''
    && /is not in a git repository; run pack inside the repository whose branch you want reviewed/.test(r.stderr));
  rmSync(outside, { recursive: true, force: true });
}
{
  // pack says on stderr what it packed as the trust boundary. Without --repo gh is not run for it,
  // and neither the repository's own copy of the file nor its origin is read.
  const rp = mkdtempSync(join(tmpdir(), 'redline-local-pack-'));
  const gp = (...args) => git(rp, args);
  gp('init', '-q', '-b', 'main'); gp('config', 'user.name', 't'); gp('config', 'user.email', 't@example.invalid');
  mkdirSync(join(rp, '.github')); writeFileSync(join(rp, TRUST_PATH), 'The runner is trusted.\n'); writeFileSync(join(rp, 'a.js'), '1\n');
  gp('add', '-A'); gp('commit', '-q', '-m', 'base');
  gp('checkout', '-q', '-b', 'feat'); writeFileSync(join(rp, 'a.js'), '2\n'); gp('commit', '-qam', 'feat');
  const p = spawnSync(process.execPath, [fileURLToPath(new URL('./local.mjs', import.meta.url)), 'pack', '--base', 'main'],
    { cwd: rp, env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } });
  check('pack without --repo says that no trust boundary is packed', p.status === 0
    && String(p.stderr ?? '').includes('redline local: no trust boundary is packed: --repo names no repository (origin is not read for it)\n')
    && !/trust boundary: [0-9]/.test(String(p.stderr ?? '')));
  rmSync(rp, { recursive: true, force: true });
}

console.log('\n  hostSettings: the model pins a review in CI reads on');
{
  const models = '/etc/redline/models.env';
  const read = (p) => {
    if (p !== models) throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
    return 'REDLINE_MODEL=new-routine\nREDLINE_DEEP_MODEL=new-deep\n';
  };
  const s = hostSettings(`REDLINE_MODEL=old-routine\nREDLINE_DEEP_MODEL=old-deep\nREDLINE_MODELS_FILE=${models}\nDARIO_API_KEY=k\n`, read);
  check('the models file\'s pins replace the env file\'s own', s.secrets?.REDLINE_MODEL === 'new-routine' && s.secrets?.REDLINE_DEEP_MODEL === 'new-deep');
  check('the rest of the env file is kept', s.secrets?.DARIO_API_KEY === 'k');
  check('each key the models file replaced is noted', s.notes?.length === 2 && s.notes.every((n) => /is replaced by the models file/.test(n)));
  const plain = hostSettings('REDLINE_MODEL=only\n', read);
  check('an env file that names no models file stands as it is', plain.secrets?.REDLINE_MODEL === 'only' && plain.notes?.length === 0);
  const unreadable = hostSettings(`REDLINE_MODELS_FILE=${models}\n`, () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); });
  check('a models file that cannot be read is an error, not a review on the env file\'s keys', /cannot read \/etc\/redline\/models\.env/.test(unreadable.error ?? '') && unreadable.secrets === undefined);
}

console.log('\n  reads kept between reviews');
{
  check('splitCommand cuts at the first `--` only', JSON.stringify(splitCommand(['read', '--pr', '7', '--', 'ssh', 'h', '--', 'x'])) === JSON.stringify({ own: ['read', '--pr', '7'], command: ['ssh', 'h', '--', 'x'] })
    && splitCommand(['pack', '--pr', '7']).command === null && JSON.stringify(splitCommand(['read', '--']).command) === '[]');

  const rk = mkdtempSync(join(tmpdir(), 'redline-local-keep-'));
  const kd = mkdtempSync(join(tmpdir(), 'redline-local-keep-files-'));
  const dir = join(kd, 'reads');   // the directory the caller names
  const gk = (...args) => git(rk, args);
  gk('init', '-q', '-b', 'main');
  gk('config', 'user.name', 'tester');
  gk('config', 'user.email', 'tester@example.invalid');
  gk('config', 'core.autocrlf', 'false');
  const commit = (files, message, ...flags) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(rk, name), text);
    gk('add', '-A');
    gk('commit', '-q', ...flags, '-m', message);
    return gk('rev-parse', 'HEAD').trim();
  };
  commit({ 'base.js': 'export const base = 0;\n' }, 'base');
  gk('checkout', '-q', '-b', 'feat/keep');
  const H1 = commit({ 'a.js': 'export const a = 1;\n' }, 'first');
  const saved = (head, verdict = 'REQUEST_CHANGES', note = 'One thing.') => `turn 1: redline_read; stop=tool_use\nRedline local review on stub (nothing posted): ${verdict}\n\n**Verdict.** ${note}\n\n<!-- redline:head=${head} -->\n`;
  const said = async (fn) => (await throws(fn))?.message ?? '';
  // earlierRows for the checks that expect rows: a refusal comes back as no rows, so the check fails by its name
  const rowsOf = (...args) => { try { return earlierRows(...args); } catch (e) { return { rows: [], kept: -1, refused: e.message }; } };
  // keepRead for the checks that expect a read kept: a refusal comes back as a result nothing matches
  const keep = (...args) => { try { return keepRead(...args); } catch (e) { return { file: '', head: '', count: -1, known: null, pinned: null, leftover: null, refused: e.message }; } };
  const bytesOf = (f) => (existsSync(f) ? readFileSync(f) : Buffer.alloc(0));
  const textOf = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : null);
  const files = () => (existsSync(dir) ? readdirSync(dir) : []);
  const unfinished = () => files().filter((f) => f.startsWith('.keeping-')).length;
  const refOf = (sha) => git(rk, ['rev-parse', '--verify', '-q', `refs/redline/reads/${sha}`], { allowFail: true })?.trim() ?? null;

  check('nothing is kept at first, and without a directory there is nothing to pass', keptReads(dir).length === 0 && rowsOf([], dir).kept === 0 && rowsOf([], null).kept === 0 && keptReads(null).length === 0);
  const k1 = keep(rk, saved(H1), { dir, head: H1, state: 'CHANGES_REQUESTED' });
  check('keepRead writes the review as it is, under number 1, in the directory it was given', k1.file === join(dir, '0001.txt')
    && textOf(k1.file) === saved(H1) && k1.count === 1 && k1.head === H1 && k1.leftover === false && unfinished() === 0);
  check('...and gives the commit it judged a ref', k1.known === true && k1.pinned === true && refOf(H1) === H1);
  check('the line that says a read was kept says what did not follow, when something did not',
    keptLine({ file: 'f', head: H1, count: 2, known: true, pinned: true, leftover: false }) === 'redline local: kept as f; 2 read(s) are kept there'
    && /, but the ref that holds [0-9a-f]{7} could not be written$/.test(keptLine({ file: 'f', head: H1, count: 1, known: true, pinned: false }))
    && /, and [0-9a-f]{7} is not a commit of this repository, so no ref holds it$/.test(keptLine({ file: 'f', head: H1, count: 1, known: false, pinned: false }))
    && /kept there; the unnumbered file it was written to could not be removed \(no pack reads it\)$/.test(keptLine({ file: 'f', head: H1, count: 1, known: true, pinned: true, leftover: true })));
  const elsewhere = keep(rk, saved('b'.repeat(40), 'APPROVE', 'Of a commit that is not here.'), { dir });
  check('a review of a commit that is not in the repository is kept, with no ref',
    elsewhere.known === false && elsewhere.pinned === false && refOf('b'.repeat(40)) === null && existsSync(elsewhere.file));
  rmSync(elsewhere.file, { force: true });
  const again = keep(rk, saved(H1), { dir });
  check('the same bytes are not kept twice', again.file === k1.file && again.count === 1 && files().length === 1);
  check('a review of another commit than the one named is refused, and nothing is written',
    /^the review is a review of [0-9a-f]{7}, not of aaaaaaa$/.test(await said(() => keepRead(rk, saved(H1, 'APPROVE'), { dir, head: 'a'.repeat(40) }))) && files().length === 1);
  check('a review whose verdict is not the one named is refused, and nothing is written',
    /^the review is a review that approves, and the command's status says the other$/.test(await said(() => keepRead(rk, saved(H1, 'APPROVE', 'Says yes.'), { dir, state: 'CHANGES_REQUESTED' })))
    && /asks for changes, and the command's status says the other$/.test(await said(() => keepRead(rk, saved(H1, 'REQUEST_CHANGES', 'Says no.'), { dir, state: 'APPROVED' }))) && files().length === 1);
  check('text that is no review is refused by its name, and nothing is written',
    /^notes\.txt is neither/.test(await said(() => keepRead(rk, 'some notes', { dir, name: 'notes.txt' }))) && files().length === 1);
  check('without a directory nothing is kept', /^no directory to keep the read in: name one with --reads$/.test(await said(() => keepRead(rk, saved(H1, 'APPROVE', 'Nowhere.')))));
  // What a command printed is kept byte for byte: bytes that are no UTF-8 before the review are not rewritten.
  const raw = Buffer.concat([Buffer.from([0xff, 0xfe, 0x0a]), Buffer.from(saved(H1, 'APPROVE', 'After bytes that are no UTF-8.'))]);
  const kb = keep(rk, raw, { dir });
  check('a read is kept as the bytes that were printed, and reads back as the review in them',
    bytesOf(kb.file).equals(raw) && rowsOf([], dir).rows.at(-1)?.body.includes('After bytes that are no UTF-8.') === true && keep(rk, raw, { dir }).count === 2);
  rmSync(kb.file, { force: true });

  // The branch is rewritten twice. The first head was reviewed and kept; the second was not.
  const H2 = commit({ 'a.js': 'export const a = 2;\n', 'b.js': 'export const b = 1;\n' }, 'first, rewritten', '--amend');
  const H3 = commit({ 'b.js': 'export const b = 2;\n' }, 'first, rewritten again', '--amend');
  gk('reflog', 'expire', '--expire=now', '--all');
  gk('gc', '-q', '--prune=now');
  check('the judged commit outlives a rewrite of the branch and a prune, which the head nobody kept does not',
    git(rk, ['cat-file', '-e', `${H1}^{commit}`], { allowFail: true }) !== null && git(rk, ['cat-file', '-e', `${H2}^{commit}`], { allowFail: true }) === null);
  const rows = rowsOf([], dir);
  const change = buildChange(rk, { base: 'main', earlier: rows.rows });
  check('the next pack passes the kept read, and its delta is what moved since the commit that read judged',
    rows.kept === 1 && rows.rows[0]?.commit_id === H1 && rows.rows[0]?.state === 'CHANGES_REQUESTED' && change.earlier.length === 1
    && change.since?.head === H1 && change.since.files.map((f) => f.filename).sort().join() === 'a.js,b.js');

  const second = saved(H3, 'APPROVE', 'Fine.');
  const k2 = keep(rk, second, { dir, head: H3 });
  const gate = JSON.stringify({ event: 'REQUEST_CHANGES', head_sha: H3, body: `Gate: one thing.\n\n<!-- redline:head=${H3} -->` });
  const k3 = keep(rk, gate, { dir, name: 'verdict.json' });
  check('reads are numbered in the order they were kept, a verdict.json among them', basename(k2.file) === '0002.txt'
    && basename(k3.file) === '0003.txt' && k3.count === 3 && JSON.stringify(keptReads(dir).map((k) => k.text)) === JSON.stringify([saved(H1), second, gate]));
  // A keeper that lost the race for a number looks again and takes the next; one that could not finish leaves nothing.
  const rival = saved(H3, 'REQUEST_CHANGES', 'Kept by another keeper in the meantime.');
  const mine = saved(H3, 'REQUEST_CHANGES', 'Kept after it.');
  let links = 0;
  const raced = keep(rk, mine, { dir, io: { link: (from, to) => { if (links++ === 0) writeFileSync(to, rival); return linkSync(from, to); } } });
  check('two keepers never share a number: the one that finds its number taken takes the next, after the other',
    links === 2 && basename(raced.file) === '0005.txt' && raced.count === 5 && textOf(join(dir, '0004.txt')) === rival && textOf(raced.file) === mine && unfinished() === 0);
  const noSpace = () => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); };
  check('a read that cannot be given its number is not kept at all, and leaves no unnumbered file',
    /no space left on device/.test(await said(() => keepRead(rk, saved(H3, 'APPROVE', 'Never numbered.'), { dir, io: { link: noSpace } }))) && keptReads(dir).length === 5 && unfinished() === 0);
  check('...nor does one whose bytes could not all be written',
    /no space left on device/.test(await said(() => keepRead(rk, saved(H3, 'APPROVE', 'Never written.'), { dir, io: { write: (fd) => { writeFileSync(fd, 'half'); noSpace(); } } })))
    && keptReads(dir).length === 5 && unfinished() === 0);
  const stuck = keep(rk, saved(H3, 'APPROVE', 'Numbered, and its first file stays.'), { dir, io: { remove: () => { throw new Error('busy'); } } });
  check('a read that got its number is kept though its unnumbered file could not be removed, and says so',
    basename(stuck.file) === '0006.txt' && stuck.count === 6 && stuck.leftover === true && unfinished() === 1 && keptReads(dir).length === 6 && rowsOf([], dir).kept === 6);
  for (const f of files().filter((x) => x.startsWith('.keeping-') || ['0004.txt', '0005.txt', '0006.txt'].includes(x))) rmSync(join(dir, f), { force: true });
  writeFileSync(join(dir, 'notes.md'), 'mine');
  writeFileSync(join(dir, '0007-notes.txt'), 'mine too');
  check('a file in the directory that is not named by a number is left alone', keptReads(dir).length === 3 && keep(rk, gate, { dir }).count === 3 && rowsOf([], dir).kept === 3);
  writeFileSync(join(kd, 'again.txt'), saved(H1));
  writeFileSync(join(kd, 'older.json'), JSON.stringify({ event: 'APPROVE', head_sha: H1, body: 'A gate verdict fetched by hand.' }));
  const er = rowsOf([join(kd, 'again.txt'), join(kd, 'older.json')], dir);
  check('earlierRows: the kept reads first, then the --earlier files, one that repeats a kept read left out',
    er.kept === 3 && er.rows.length === 4 && er.rows[3]?.body === 'A gate verdict fetched by hand.' && er.rows.slice(0, 3).map((r) => r.commit_id).join() === [H1, H3, H3].join());
  check('...and without a directory, the --earlier files alone', rowsOf([join(kd, 'again.txt')], null).rows.length === 1 && rowsOf([join(kd, 'again.txt')], null).kept === 0);
  writeFileSync(join(dir, '0004.txt'), 'not a review');
  check('a kept file that no longer reads as a review stops the pack by its name', /0004\.txt is neither/.test(await said(() => earlierRows([], dir))));
  rmSync(join(dir, '0004.txt'), { force: true });

  // read, end to end: the review command is a stub that saves the pack it was given, prints the bytes of a file and
  // ends with a status, or by a signal.
  const LOCAL = fileURLToPath(new URL('./local.mjs', import.meta.url));
  const stub = join(kd, 'stub.mjs');
  writeFileSync(stub, [
    "import { readFileSync, writeFileSync } from 'node:fs';",
    'const [out, said, status, slow] = process.argv.slice(2);',
    'const chunks = [];',
    "process.stdin.on('data', (d) => chunks.push(d));",
    "process.stdin.on('end', () => {",
    '  writeFileSync(out, Buffer.concat(chunks));',
    "  const rest = () => process.stdout.write(readFileSync(said), () => { if (status === 'KILL') process.kill(process.pid, 'SIGKILL'); else process.exitCode = Number(status); });",
    "  if (slow) { process.stdout.write('starting\\n'); setTimeout(rest, 400); } else rest();",
    '});',
  ].join('\n'));
  const run = (...args) => spawnSync(process.execPath, [LOCAL, ...args], { cwd: rk });
  const err = (r) => String(r.stderr ?? '');
  const read = (text, status) => {
    writeFileSync(join(kd, 'says.txt'), text);
    return run('read', '--base', 'main', '--reads', dir, '--', process.execPath, stub, join(kd, 'got.tar'), join(kd, 'says.txt'), String(status));
  };
  const H4 = commit({ 'c.js': 'export const c = 1;\n' }, 'second');
  const third = Buffer.concat([Buffer.from([0xc3, 0x28, 0x0a]), Buffer.from(saved(H4, 'REQUEST_CHANGES', 'Round three.'))]);
  const r3 = read(third, 1);
  check('read: prints the command\'s output byte for byte and exits with its status', r3.status === 1 && Buffer.isBuffer(r3.stdout) && r3.stdout.equals(third));
  check('...keeps those bytes and the commit, and says so', bytesOf(join(dir, '0004.txt')).equals(third)
    && refOf(H4) === H4 && /redline local: kept as .*0004\.txt; 4 read\(s\) are kept there\n/.test(err(r3)));
  const got = mkdtempSync(join(tmpdir(), 'redline-local-keep-in-'));
  const sent = existsSync(join(kd, 'got.tar')) && spawnSync('tar', ['-x', '-f', '-'], { cwd: got, input: readFileSync(join(kd, 'got.tar')) }).status === 0
    ? JSON.parse(readFileSync(join(got, 'change.json'), 'utf8')) : null;
  check('...and the command was given the pack: the three reads kept before as earlier verdicts, the delta from the last of them',
    sent?.head.sha === H4 && sent.earlier.length === 3 && sent.since?.head === H3 && sent.since?.files.map((f) => f.filename).join() === 'c.js'
    && /redline local: 3 read\(s\) kept in .* are passed as earlier verdicts, oldest first/.test(err(r3)));
  const before = files().length;
  const busy = read('the host is busy\n', 17);
  check('read: a command that ends with another status keeps nothing, and that status is passed on as it is',
    busy.status === 17 && /the command ended with status 17, so there is no review to keep/.test(err(busy)) && files().length === before);
  const junk = read('no review here\n', 0);
  check('read: a command that ends 0 with no review in its output exits 3, and nothing is kept',
    junk.status === 3 && /the command ended with status 0, and its output was not kept: the command's output is neither/.test(err(junk)) && files().length === before);
  const stale = read(saved(H1, 'APPROVE', 'Stale.'), 0);
  check('read: a review of another head than the one packed is not kept',
    stale.status === 3 && /its output was not kept: the command's output is a review of [0-9a-f]{7}, not of [0-9a-f]{7}/.test(err(stale)) && files().length === before);
  const yes1 = read(saved(H4, 'APPROVE', 'Approves, with status 1.'), 1);
  const no0 = read(saved(H4, 'REQUEST_CHANGES', 'Asks, with status 0.'), 0);
  check('read: a review whose verdict is not the one the status gives is not kept, either way',
    yes1.status === 3 && /is a review that approves, and the command's status says the other/.test(err(yes1))
    && no0.status === 3 && /is a review that asks for changes, and the command's status says the other/.test(err(no0)) && files().length === before);
  // A command a signal ended, after it printed a whole review that approves. Where a signal ends a process without a
  // status that is 2; on Windows the same call ends it with status 1, which the review does not say. Not kept either way.
  const unseen = saved(H4, 'APPROVE', 'Printed whole by a command that was then killed.');
  const killed = read(unseen, 'KILL');
  check('read: a command a signal ended keeps nothing',
    files().length === before && keptReads(dir).every((k) => k.text !== unseen)
    && (process.platform === 'win32' ? killed.status === 3 : killed.status === 2 && /the command ended with a signal, so there is no review to keep/.test(err(killed))));
  const absent = run('read', '--base', 'main', '--reads', dir, '--', 'redline-no-such-command-for-this-test');
  check('read: a command that cannot be started exits 2', absent.status === 2 && /redline-no-such-command-for-this-test could not be run/.test(err(absent)) && files().length === before);
  check('read without a command, or without --reads, is a usage error and runs nothing',
    run('read', '--base', 'main', '--reads', dir).status === 2 && /usage: local\.mjs read --reads <dir>/.test(err(run('read', '--base', 'main', '--reads', dir, '--')))
    && (() => { rmSync(join(kd, 'got.tar'), { force: true }); const r = run('read', '--base', 'main', '--', process.execPath, stub, join(kd, 'got.tar'), join(kd, 'says.txt'), '0');
      return r.status === 2 && /usage: local\.mjs read --reads <dir>/.test(err(r)) && !existsSync(join(kd, 'got.tar')); })());
  const packed = run('pack', '--base', 'main', '--', 'x');
  check('only read takes a command after `--`', packed.status === 2 && /only read takes a command after --/.test(err(packed)) && packed.stdout.length === 0);
  writeFileSync(join(kd, 'gate.json'), JSON.stringify({ event: 'APPROVE', head_sha: H4, body: 'The gate approves.' }));
  const kp = run('keep', '--reads', dir, join(kd, 'gate.json'));
  check('keep: a verdict fetched by hand is kept as the next read', kp.status === 0 && /kept as .*0005\.txt; 5 read\(s\)/.test(err(kp)) && files().length === before + 1);
  const notOne = run('keep', '--reads', dir, stub);
  check('keep: a file that is no review, no file, or no --reads exits 2, and nothing is kept',
    notOne.status === 2 && /stub\.mjs is neither/.test(err(notOne)) && run('keep', '--reads', dir).status === 2 && /usage: local\.mjs keep --reads <dir>/.test(err(run('keep', join(kd, 'gate.json'))))
    && files().length === before + 1);
  const outside = spawnSync(process.execPath, [LOCAL, 'keep', '--reads', dir, join(kd, 'gate.json')], { cwd: kd });
  const outsideRead = spawnSync(process.execPath, [LOCAL, 'read', '--reads', dir, '--', process.execPath, stub, join(kd, 'never.tar'), join(kd, 'says.txt'), '0'], { cwd: kd });
  check('keep and read outside a repository say so and exit 2, and read runs no command',
    outside.status === 2 && /is not in a git repository; run keep inside/.test(err(outside))
    && outsideRead.status === 2 && /is not in a git repository; run read inside/.test(err(outsideRead)) && !existsSync(join(kd, 'never.tar')));
  const pk = run('pack', '--base', 'main', '--reads', dir);
  const bare = run('pack', '--base', 'main');
  check('pack passes the kept reads when it is given the directory, and says how many; without it, none',
    pk.status === 0 && pk.stdout.length > 1024 && /redline local: 5 read\(s\) kept in .* are passed as earlier verdicts/.test(err(pk))
    && bare.status === 0 && bare.stdout.length > 1024 && !/are passed as earlier verdicts/.test(err(bare)) && !/no read is kept in/.test(err(bare)));
  const empty = run('pack', '--base', 'main', '--reads', join(kd, 'no-such-reads'));
  check('pack says so when the directory it is given holds no read', empty.status === 0 && empty.stdout.length > 1024
    && /redline local: no read is kept in .*no-such-reads, so none is passed\n/.test(err(empty)) && !existsSync(join(kd, 'no-such-reads')));
  // A read removed from the middle leaves a gap, and the next one is numbered after the last.
  rmSync(join(dir, '0002.txt'), { force: true });
  writeFileSync(join(kd, 'gate2.json'), JSON.stringify({ event: 'REQUEST_CHANGES', head_sha: H4, body: 'The gate asks again.' }));
  const k6 = run('keep', '--reads', dir, join(kd, 'gate2.json'));
  check('a read is numbered after the last one kept, whatever was removed before it',
    k6.status === 0 && /kept as .*0006\.txt; 5 read\(s\)/.test(err(k6)) && existsSync(join(dir, '0006.txt')));
  // read on a review that approves: status 0 all the way, and the review kept as the next read.
  const H5 = commit({ 'd.js': 'export const d = 1;\n' }, 'third');
  const yes = Buffer.from(saved(H5, 'APPROVE', 'Round four approves.'));
  const r5 = read(yes, 0);
  check('read: a review that approves, from a command that ends 0, is printed, kept as the next read, and read exits 0',
    r5.status === 0 && Buffer.isBuffer(r5.stdout) && r5.stdout.equals(yes) && bytesOf(join(dir, '0007.txt')).equals(yes) && refOf(H5) === H5
    && /redline local: kept as .*0007\.txt; 6 read\(s\) are kept there\n/.test(err(r5)));
  // Whoever reads read's output goes away after its first line; the command prints its review after that.
  const H6 = commit({ 'e.js': 'export const e = 1;\n' }, 'fourth');
  const late = Buffer.from(saved(H6, 'APPROVE', 'Printed after the reader had gone.'));
  writeFileSync(join(kd, 'says.txt'), late);
  const gone = await new Promise((done) => {
    const child = spawn(process.execPath, [LOCAL, 'read', '--base', 'main', '--reads', dir, '--', process.execPath, stub, join(kd, 'got.tar'), join(kd, 'says.txt'), '0', 'slow'],
      { cwd: rk, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdout.once('data', () => child.stdout.destroy());
    child.on('close', (status) => done({ status, stderr }));
  });
  check('read: a reader of its output that goes away does not lose the review: it is kept, and read exits with the command\'s status',
    gone.status === 0 && bytesOf(join(dir, '0008.txt')).equals(Buffer.concat([Buffer.from('starting\n'), late])) && refOf(H6) === H6
    && /redline local: kept as .*0008\.txt; 7 read\(s\) are kept there\n/.test(gone.stderr));
  // probeReads: what read asks of the directory before it runs the command.
  const denied = () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); };
  const probeDir = join(kd, 'probe');
  check('probeReads makes the directory and leaves nothing in it; it throws when a file cannot be made there, and when the name is a file',
    (await said(() => probeReads(probeDir))) === '' && existsSync(probeDir) && readdirSync(probeDir).length === 0
    && /permission denied/.test(await said(() => probeReads(probeDir, { open: denied }))) && readdirSync(probeDir).length === 0
    && (await said(() => probeReads(join(kd, 'says.txt')))) !== '');
  // A directory that is there, can be listed and cannot be written. Permission bits say that only for a user who
  // is not root, on a system that has them; elsewhere the check above is the one that stands for it.
  const bits = process.platform !== 'win32' && process.getuid?.() !== 0;
  const shut = join(kd, 'shut');
  mkdirSync(shut);
  if (bits) chmodSync(shut, 0o555);
  rmSync(join(kd, 'got.tar'), { force: true });
  const noWrite = bits ? run('read', '--base', 'main', '--reads', shut, '--', process.execPath, stub, join(kd, 'got.tar'), join(kd, 'says.txt'), '0') : null;
  if (bits) chmodSync(shut, 0o755);
  check('read: a directory that is there and cannot be written is found before the command is run (where permission bits hold; else not run)',
    !bits || (noWrite.status === 2 && /a read cannot be kept in .*shut \(EACCES\), so the command is not run/.test(err(noWrite)) && !existsSync(join(kd, 'got.tar'))));
  // A write that fails after the command has ended is still heard: the stream fails its writes late, and runReview
  // has resolved by then. Nothing is thrown, and what the command printed was captured whole.
  const failing = new PassThrough();
  failing.resume();
  const ranLate = await runReview([process.execPath, '-e', "process.stdin.resume(); process.stdin.on('end', () => console.log('done'))"], Buffer.from('x'), { stdout: failing });
  const heard = failing.listenerCount('error');
  let thrown = null;
  try { failing.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })); } catch (e) { thrown = e; }
  check('runReview: a failure of the output stream that comes after the command has ended is still heard, and the capture is whole',
    ranLate.status === 0 && ranLate.out.toString() === 'done\n' && heard === 1 && thrown === null);
  // A name that is a file, not a directory: read finds out before it runs the command, and pack says the reads cannot be listed.
  rmSync(join(kd, 'got.tar'), { force: true });
  const blocked = join(kd, 'says.txt');   // a file, where a directory is asked for
  const cannot = run('read', '--base', 'main', '--reads', blocked, '--', process.execPath, stub, join(kd, 'got.tar'), join(kd, 'says.txt'), '0');
  const cannotPack = run('pack', '--base', 'main', '--reads', blocked);
  check('read: a directory it cannot make or list is found before the command is run, and pack does not take it for an empty one',
    cannot.status === 2 && /a read cannot be kept in .*, so the command is not run/.test(err(cannot)) && !existsSync(join(kd, 'got.tar'))
    && cannotPack.status === 2 && /the reads in .* cannot be listed/.test(err(cannotPack)) && cannotPack.stdout.length === 0);
  for (const d of [rk, kd, got]) rmSync(d, { recursive: true, force: true });
}

rmSync(repo, { recursive: true, force: true });
rmSync(unpacked, { recursive: true, force: true });
console.log(`\n  ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
