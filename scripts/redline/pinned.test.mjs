// Tests for scripts/redline/pinned.mjs. Run: node scripts/redline/pinned.test.mjs
// GitHub is stubbed; nothing leaves the machine.

import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isRepoName, isTestFile, pinMove, moveLine, pinnedParts, gather } from './pinned.mjs';
import { LIMITS, contextSection, contextFrom } from './review.mjs';

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { console.log(`  ok   ${name}`); pass++; }
  else { console.log(`  FAIL ${name}`); fail++; }
}

const REPO = 'owner/caller';
const PINNED = 'owner/pinned';
const FILE = 'deploy/PINNED_REF';
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const move = (from, to) => `@@ -1 +1 @@\n-${from}\n+${to}`;

console.log('\n  the pin on each side of a patch');
{
  const m = pinMove(move(OLD, NEW));
  check('one sha replaced by another: both are read', m.from === OLD && m.to === NEW);
  check('a file with no final newline reads the same', JSON.stringify(pinMove(`${move(OLD, NEW)}\n\\ No newline at end of file`)) === JSON.stringify(m));
  check('lines the patch keeps are not part of either side', pinMove(`@@ -1,2 +1,2 @@\n # the pin\n-${OLD}\n+${NEW}`).to === NEW);
  check('a new file has no old pin', pinMove(`@@ -0,0 +1 @@\n+${NEW}`).from === null && pinMove(`@@ -0,0 +1 @@\n+${NEW}`).to === NEW);
  check('a short sha, a branch name and two shas are not a pin',
    pinMove(move(OLD, NEW.slice(0, 12))).to === null && pinMove(move(OLD, 'main')).to === null && pinMove(`@@ -1 +1,2 @@\n-${OLD}\n+${NEW}\n+${OLD}`).to === null);
  check('a removed line that is not a sha makes the old side no pin', pinMove(`@@ -1,2 +1 @@\n---flag\n-${OLD}\n+${NEW}`).from === null);
  check('no patch: neither side', pinMove(undefined).from === null && pinMove(undefined).to === null);
}

console.log('\n  names');
{
  check('a test by its name or its directory', ['a/b.test.mjs', 'x_test.go', 'tests/run.sh', 'pkg/test/a.js'].every(isTestFile));
  check('other files are not', ['runners/install.sh', 'docs/testing.md', 'src/latest.js', 'contest/a.js'].every((n) => !isTestFile(n)));
  check('a repository is an owner and a name', ['owner/pinned', 'a-b/c.d_e'].every(isRepoName));
  check('a dot segment, a third segment, an empty one and other characters are not',
    ['owner/..', '../pinned', 'owner/.', './pinned', 'owner/pinned/x', 'owner', 'owner/', '/pinned', 'owner/pin ned', 'owner/pinned?x=1', 'owner/pin%2e'].every((v) => !isRepoName(v)));
}

console.log('\n  the move as a sentence');
{
  check('ahead', moveLine({ status: 'ahead', ahead_by: 3, behind_by: 0 }) === 'The new pin holds every commit of the old one and 3 more.');
  check('behind says the move takes commits out', /ancestor of the old one, 2 commits back/.test(moveLine({ status: 'behind', ahead_by: 0, behind_by: 2 })));
  check('diverged gives both counts', /has 1 commits the old one lacks and lacks 4 the old one has/.test(moveLine({ status: 'diverged', ahead_by: 1, behind_by: 4 })));
}

const commit = (sha, message) => ({ sha, commit: { message } });
const CMP = {
  status: 'ahead', ahead_by: 2, behind_by: 0, total_commits: 2,
  commits: [commit('1'.repeat(40), 'first change\n\nbody line'), commit('2'.repeat(40), 'second change')],
  files: [
    { filename: 'runners/a.test.mjs', patch: '@@ -1 +1 @@\n-t1\n+t2' },
    { filename: 'runners/a.mjs', patch: '@@ -1 +1 @@\n-one\n+two' },
    { filename: 'img/logo.png' },
    { filename: 'new/name.sh', previous_filename: 'old/name.sh', patch: '@@ -1 +1 @@\n-x\n+y' },
  ],
};
const ARGS = { file: FILE, repo: PINNED, from: OLD, to: NEW, cmp: CMP, branch: 'main', onDefault: true };

console.log('\n  the pinned change in parts');
{
  const { head, parts } = pinnedParts(ARGS);
  check('the head names the file, both shas and the repository', head.startsWith(`The pull request moves the pin in ${FILE} from ${OLD} to ${NEW}, two commits of ${PINNED}.`));
  check('it says the new pin is on the default branch', head.includes('The new pin is on that repository\'s default branch (main).'));
  check('and says so when it is not', pinnedParts({ ...ARGS, onDefault: false }).head.includes('The new pin is NOT on that repository\'s default branch (main).'));
  check('commits are listed by short sha and subject, without their bodies',
    head.includes('(2), oldest first:\n- 1111111 first change\n- 2222222 second change\n') && !head.includes('body line'));
  check('a list shorter than the total gives both counts and does not say which commits it holds',
    pinnedParts({ ...ARGS, cmp: { ...CMP, total_commits: 300 } }).head.includes('(300, 2 of them listed), oldest first:'));
  check('the head ends where the files begin', head.endsWith('Files changed (4), tests last:\n'));
  check('one part per file, named for it, tests after every other file', parts.map((p) => p.name).join() === 'runners/a.mjs,img/logo.png,new/name.sh,runners/a.test.mjs');
  check('a part is the file\'s patch under its diff line; a rename names both paths, and a file with no patch says so',
    parts[2].text === 'diff --git a/old/name.sh b/new/name.sh\n@@ -1 +1 @@\n-x\n+y\n' && parts[1].text === 'diff --git a/img/logo.png b/img/logo.png\n(no patch: binary, too large, or a rename without changes)\n');
  const many = { ...CMP, files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}.txt` })) };
  check('a list of 300 files says GitHub lists no more', pinnedParts({ ...ARGS, cmp: many }).head.includes('Files changed (300, and GitHub lists no more than 300), tests last:'));
  check('nothing is cut here: a patch far past the brief\'s room is one whole part',
    pinnedParts({ ...ARGS, cmp: { ...CMP, files: [{ filename: 'big.mjs', patch: 'x'.repeat(LIMITS.diffChars + LIMITS.contextChars) }] } }).parts[0].text.length > LIMITS.diffChars + LIMITS.contextChars);
}

console.log('\n  what is gathered');
{
  const world = ({ files = [{ filename: FILE, patch: move(OLD, NEW) }], onto = 'ahead', token = true } = {}) => {
    const calls = { list: [], pinned: [] };
    const io = {
      list: async (path) => { calls.list.push(path); return files; },
      readPinned: token ? async (path) => {
        calls.pinned.push(path);
        if (path === `/repos/${PINNED}`) return { default_branch: 'main' };
        if (path === `/repos/${PINNED}/compare/${OLD}...${NEW}`) return CMP;
        if (path === `/repos/${PINNED}/compare/${NEW}...main`) return { status: onto };
        throw new Error(`unexpected read ${path}`);
      } : null,
    };
    return { io, calls };
  };
  const ask = { repo: REPO, pr: 7, file: FILE, pinRepo: PINNED, fork: false };

  const moved = world();
  const got = await gather(ask, moved.io);
  check('a moved pin: the pull request\'s files are listed, then the pinned repository is read three times',
    moved.calls.list.join() === `/repos/${REPO}/pulls/7/files`
    && moved.calls.pinned.join() === [`/repos/${PINNED}/compare/${OLD}...${NEW}`, `/repos/${PINNED}`, `/repos/${PINNED}/compare/${NEW}...main`].join());
  check('the context is the pinned change, on the default branch', JSON.stringify(got.context) === JSON.stringify(pinnedParts(ARGS)));
  const size = got.context.head.length + got.context.parts.reduce((n, p) => n + p.text.length, 0);
  check('the log line gives the move and its size', got.why === `aaaaaaa to bbbbbbb: 2 commits, 4 files, ${size} characters`);
  check('a default branch equal to the pin counts as on it', (await gather(ask, world({ onto: 'identical' }).io)).context.head.includes('The new pin is on that'));
  check('a default branch that lacks the pin does not',
    (await gather(ask, world({ onto: 'behind' }).io)).context.head.includes('The new pin is NOT on that')
    && (await gather(ask, world({ onto: 'diverged' }).io)).context.head.includes('The new pin is NOT on that'));

  const alone = world({ files: [{ filename: 'src/a.js', patch: '@@' }, { filename: `${FILE}.bak`, patch: move(OLD, NEW) }] });
  const none = await gather(ask, alone.io);
  check('a pull request that leaves the pin alone: no context, and the pinned repository is not read', none.context === null && alone.calls.pinned.length === 0);

  const notSha = world({ files: [{ filename: FILE, patch: move(OLD, 'main') }] });
  const a = await gather(ask, notSha.io);
  check('what it adds is not a sha: one sentence says so, with no parts, and the pinned repository is not read',
    a.context.head === `The pull request changes ${FILE}, which pins a commit of ${PINNED}. What it adds there is not one full commit sha, so the pinned change is not shown.`
    && a.context.parts.length === 0 && notSha.calls.pinned.length === 0);
  const fresh = world({ files: [{ filename: FILE, patch: `@@ -0,0 +1 @@\n+${NEW}` }] });
  const b = await gather(ask, fresh.io);
  check('a pin with nothing to compare from: one sentence names the new pin, and the pinned repository is not read',
    b.context.head.includes(`It sets the pin to ${NEW}`) && b.context.head.endsWith('the pinned change is not shown.') && b.context.parts.length === 0 && fresh.calls.pinned.length === 0);
  const forked = world();
  const c = await gather({ ...ask, fork: true }, forked.io);
  check('a fork\'s pull request: the two shas are named and the pinned repository is not read',
    c.context.head.includes(`It moves the pin from ${OLD} to ${NEW}. This is a fork's pull request`) && c.context.parts.length === 0 && forked.calls.pinned.length === 0);
  check('a fork\'s pull request needs no pin token', (await gather({ ...ask, fork: true }, world({ token: false }).io)).context.head === c.context.head);

  let refused = '';
  try { await gather(ask, world({ token: false }).io); } catch (e) { refused = e.message; }
  check('a moved pin with no pin token is an error that names the variable, the file and the repository',
    refused === `PIN_READ_TOKEN is not set: the pull request moves the pin in ${FILE}, and ${PINNED} cannot be read without it`);
  check('a pull request that leaves the pin alone needs no pin token', (await gather(ask, { ...world({ token: false }).io, list: async () => [] })).context === null);
}

console.log('\n  as the review shows it');
{
  const context = pinnedParts(ARGS);
  const whole = contextSection(context);
  check('a pinned change that fits is whole, head then parts in order, with no closing line',
    whole.endsWith(`${context.head}${context.parts.map((p) => p.text).join('')}`.trim()) && !whole.includes('not shown'));
  const big = pinnedParts({ ...ARGS, cmp: { ...CMP, files: [{ filename: 'big.mjs', patch: 'x'.repeat(LIMITS.contextChars + 5_000) }, ...CMP.files] } });
  const tight = contextSection(big);
  check('under the context\'s own limit a patch that does not fit is named, not cut, and the smaller ones after it are kept',
    tight.endsWith('\n(not shown, over the size limit: big.mjs)') && !tight.includes('xxxx') && tight.includes('b/runners/a.mjs') && tight.includes('b/runners/a.test.mjs'));
  check('and is whole when the review hands it the room a short diff leaves',
    contextSection(big, LIMITS.contextChars + LIMITS.diffChars - 200).includes('x'.repeat(LIMITS.contextChars + 5_000)));
}

console.log('\n  the command');
{
  const script = fileURLToPath(new URL('./pinned.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'pinned-'));
  try {
    const out = join(dir, 'context', 'context.json');
    const output = join(dir, 'output');
    // A fetch that answers from a table, loaded before the script: no request leaves the machine.
    const stub = join(dir, 'stub.mjs');
    writeFileSync(stub, `
      const table = JSON.parse(process.env.STUB_TABLE);
      const seen = [];
      globalThis.fetch = async (url, init) => {
        const path = String(url).replace('https://api.github.com', '').split('?')[0];
        seen.push(path + ' ' + init.headers.authorization);
        const hit = table[path];
        return hit === undefined ? new Response('not found', { status: 404 }) : new Response(JSON.stringify(hit), { status: 200 });
      };
      process.on('exit', () => console.log('SEEN ' + JSON.stringify(seen)));
    `);
    const run = (table, env = {}) => {
      writeFileSync(output, '');
      rmSync(join(dir, 'context'), { recursive: true, force: true });
      const r = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, script], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot ?? '', REPO, PR: '7', GH_READ_TOKEN: 'caller-token', PIN_FILE: FILE, PIN_REPO: PINNED, PIN_READ_TOKEN: 'pin-token',
          REDLINE_CONTEXT_OUT: out, GITHUB_OUTPUT: output, STUB_TABLE: JSON.stringify(table), ...env },
      });
      const seen = JSON.parse(/^SEEN (.*)$/m.exec(r.stdout)?.[1] ?? '[]');
      return { ...r, seen, output: readFileSync(output, 'utf8') };
    };
    const table = {
      [`/repos/${REPO}/pulls/7/files`]: [{ filename: FILE, patch: move(OLD, NEW) }],
      [`/repos/${PINNED}/compare/${OLD}...${NEW}`]: CMP,
      [`/repos/${PINNED}`]: { default_branch: 'main' },
      [`/repos/${PINNED}/compare/${NEW}...main`]: { status: 'ahead' },
    };
    const moved = run(table);
    check('a moved pin: exit 0, the file is written and the step output names it', moved.status === 0 && existsSync(out) && moved.output === `file=${out}\n`);
    check('the file is what the review reads as context in parts',
      moved.status === 0 && JSON.stringify(contextFrom(out, readFileSync(out, 'utf8'))) === JSON.stringify(pinnedParts(ARGS)));
    check('the caller\'s side is read with the caller\'s token and the pinned repository with the pin token',
      moved.seen.length === 4 && moved.seen[0] === `/repos/${REPO}/pulls/7/files Bearer caller-token` && moved.seen.slice(1).every((s) => s.startsWith(`/repos/${PINNED}`) && s.endsWith(' Bearer pin-token')));
    check('neither token is printed', !`${moved.stdout.replace(/^SEEN .*$/m, '')}${moved.stderr}`.includes('-token'));
    const alone = run({ ...table, [`/repos/${REPO}/pulls/7/files`]: [{ filename: 'src/a.js', patch: '@@' }] });
    check('a pull request that leaves the pin alone: exit 0, no file, no step output, and it says why',
      alone.status === 0 && !existsSync(out) && alone.output === '' && alone.stdout.includes(`no context: the pull request does not change ${FILE}`));
    const noToken = run(table, { PIN_READ_TOKEN: '' });
    check('a moved pin with no pin token: exit 2, the error names the variable, nothing is written',
      noToken.status === 2 && /::error::the pinned change could not be gathered: PIN_READ_TOKEN is not set/.test(noToken.stderr) && !existsSync(out) && noToken.output === '');
    check('a pin-repo that is not an owner/name: exit 2 before any request',
      ['owner/pinned/../../user', 'owner/..'].every((v) => { const r = run(table, { PIN_REPO: v }); return r.status === 2 && /PIN_REPO is not an owner\/name/.test(r.stderr) && r.seen.length === 0; }));
    const unset = run(table, { PIN_FILE: '' });
    check('an unset variable: exit 2, named', unset.status === 2 && /PIN_FILE is not set/.test(unset.stderr));
    const gone = run({ [`/repos/${REPO}/pulls/7/files`]: table[`/repos/${REPO}/pulls/7/files`] });
    check('a pinned repository the token cannot read: exit 2, nothing written',
      gone.status === 2 && /could not be gathered: GitHub GET \/repos\/owner\/pinned\/compare\/.*HTTP 404/.test(gone.stderr) && !existsSync(out) && gone.output === '');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
