// Tests for the bump step of .github/workflows/redline-pin-bump.yml, run as the workflow runs it.
// Run: node scripts/redline/pin-bump.test.mjs
// gh is a fake on PATH that records every call and fails any path it does not serve; nothing
// leaves the machine. pin.mjs is the real one, copied into a scratch checkout.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHmac } from 'node:crypto';
import { actionPins, bumpActionPins, bumpCaller, CHECKOUT_RETRY_ACTION, countActionPins, DRIFT_REPORT_ACTION, FLEET_STATUS_ACTION, FLEET_STATUS_CHECK_ACTION, maskPins, missingGrants, permissionsOf, REVIEW_WORKFLOW } from './pin.mjs';

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) { console.log(`  ok   ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail ? `\n${detail}` : ''}`); fail++; }
}

const bump = readFileSync(fileURLToPath(new URL('../../.github/workflows/redline-pin-bump.yml', import.meta.url)), 'utf8');
const lines = bump.split('\n');
const at = lines.findIndex((l) => l.includes('- name: Open or update a bump PR in each caller'));
const runAt = lines.findIndex((l, i) => i > at && l.trim() === 'run: |');
const script = [];
for (const l of lines.slice(runAt + 1)) { if (l.trim() && !l.startsWith('          ')) break; script.push(l.slice(10)); }

const NEWSHA = 'b'.repeat(40), OLDSHA = 'a'.repeat(40);
const b64 = (x) => Buffer.from(x).toString('base64');
const caller = `jobs:\n  review:\n    uses: askalf/ci/.github/workflows/redline-review.yml@${NEWSHA} # main\n    with:\n      redline-ref: ${NEWSHA}\n`;
const watcher = `jobs:\n  w:\n    steps:\n      - uses: ${DRIFT_REPORT_ACTION}@${OLDSHA} # main\n`;

// The bump step reads the called workflows from its checkout, as the sparse checkout leaves them.
function calledWorkflows(work) {
  mkdirSync(join(work, '.github', 'workflows'), { recursive: true });
  for (const f of ['redline-review.yml', 'redline-fix-run.yml', 'public-text.yml', 'redline-post-verdict.yml']) {
    writeFileSync(join(work, '.github', 'workflows', f), readFileSync(fileURLToPath(new URL(`../../.github/workflows/${f}`, import.meta.url))));
  }
}

console.log('\n  --action moves every askalf/ci action pin, each on its own path');
{
  const both = `jobs:\n  w:\n    steps:\n      - uses: ${CHECKOUT_RETRY_ACTION}@${OLDSHA} # main 2026-10-01\n        with:\n          persist-credentials: false\n      - uses: actions/setup-node@${OLDSHA} # v7\n      - name: report\n        uses: ${DRIFT_REPORT_ACTION}@${OLDSHA}\n`;
  const moved = bumpActionPins(both, NEWSHA, 'main 2026-10-20');
  check('a checkout-with-retry pin and a drift-report pin are both pins, in file order; another action at a sha is not',
    actionPins(both).join() === `${OLDSHA},${OLDSHA}` && countActionPins(both) === 2);
  check('each pin moves to the commit on its own path, with the note',
    moved.includes(`      - uses: ${CHECKOUT_RETRY_ACTION}@${NEWSHA} # main 2026-10-20\n`) && moved.includes(`        uses: ${DRIFT_REPORT_ACTION}@${NEWSHA} # main 2026-10-20\n`), moved);
  check('the other action and every other line are unchanged',
    moved.includes(`actions/setup-node@${OLDSHA} # v7\n`) && moved.replace(new RegExp(NEWSHA, 'g'), OLDSHA).replace(/ # main 2026-10-20/g, '') === both.replace(/ # main 2026-10-01/g, ''), moved);
  check('a workflow with a plain actions/checkout and no askalf/ci action is not a caller and comes back unchanged',
    countActionPins(`steps:\n  - uses: actions/checkout@${OLDSHA}\n`) === 0 && bumpActionPins(`steps:\n  - uses: actions/checkout@${OLDSHA}\n`, NEWSHA) === `steps:\n  - uses: actions/checkout@${OLDSHA}\n`);
  // fleet-status is a prefix of fleet-status-check: each pin must keep its own path.
  const fleet = `jobs:\n  s:\n    steps:\n      - uses: ${FLEET_STATUS_ACTION}@${OLDSHA} # main\n        with:\n          pr: 7\n  t:\n    steps:\n      - uses: ${FLEET_STATUS_CHECK_ACTION}@${OLDSHA}\n`;
  const fleetMoved = bumpActionPins(fleet, NEWSHA, 'main 2026-10-20');
  check('a fleet-status pin and a fleet-status-check pin are both pins',
    countActionPins(fleet) === 2 && countActionPins(`      - uses: ${FLEET_STATUS_ACTION}x@${OLDSHA}\n`) === 0);
  check('each moves on its own path',
    fleetMoved.includes(`      - uses: ${FLEET_STATUS_ACTION}@${NEWSHA} # main 2026-10-20\n`) && fleetMoved.includes(`      - uses: ${FLEET_STATUS_CHECK_ACTION}@${NEWSHA} # main 2026-10-20\n`), fleetMoved);
}

console.log('\n  --mask hides only the revision of the pins pin.mjs rewrites');
{
  const THEIRS = 'c'.repeat(40);
  const pinned = (sha, note) => `jobs:\n  review:\n    uses: ${REVIEW_WORKFLOW}@${sha} # ${note}\n    with:\n      redline-ref: ${sha}\n  w:\n    steps:\n      - uses: ${CHECKOUT_RETRY_ACTION}@${sha} # ${note}\n      - uses: actions/setup-node@${THEIRS} # v7\n      - uses: notaskalf/ci/actions/checkout-with-retry@${THEIRS}\n`;
  const a = pinned(OLDSHA, 'main 2026-10-01'), b = pinned(NEWSHA, 'main 2026-10-22, askalf/ci#9');
  check('two versions that differ only in those revisions and notes mask the same', maskPins(a) === maskPins(b), maskPins(a) + '\n' + maskPins(b));
  check('the call, the redline-ref and the action keep their key, indentation and path',
    maskPins(a).includes(`    uses: ${REVIEW_WORKFLOW}@PIN\n`) && maskPins(a).includes('      redline-ref: PIN\n') && maskPins(a).includes(`      - uses: ${CHECKOUT_RETRY_ACTION}@PIN\n`), maskPins(a));
  check('a pin to another repository, an owner that only ends the same included, is left as it is',
    maskPins(a).includes(`actions/setup-node@${THEIRS} # v7\n`) && maskPins(a).includes(`notaskalf/ci/actions/checkout-with-retry@${THEIRS}\n`)
      && maskPins(a) !== maskPins(a.replace(`notaskalf/ci/actions/checkout-with-retry@${THEIRS}`, `notaskalf/ci/actions/checkout-with-retry@${OLDSHA}`)), maskPins(a));
  check('another action of this repository on a pinned line still reads differently',
    maskPins(a) !== maskPins(a.replace(`${CHECKOUT_RETRY_ACTION}@`, `${DRIFT_REPORT_ACTION}@`)));
  check('a CRLF line keeps its carriage return', maskPins(`      - uses: ${CHECKOUT_RETRY_ACTION}@${OLDSHA} # n\r\n`) === `      - uses: ${CHECKOUT_RETRY_ACTION}@PIN\r\n`);
}

console.log('\n  a caller must grant what the called workflow asks for');
{
  const called = 'on:\n  workflow_call:\npermissions:\n  actions: read # the gate check\n  contents: read\njobs:\n  r:\n    runs-on: x\n    permissions:\n      pull-requests: write\n    steps:\n      - run: true\n';
  const at = (perms) => `${perms}jobs:\n  review:\n    uses: askalf/ci/.github/workflows/redline-review.yml@${NEWSHA} # main\n    with:\n      redline-ref: ${NEWSHA}\n`;
  check('the called workflow\'s asks are its top-level block and every job\'s',
    JSON.stringify(permissionsOf(called)) === JSON.stringify({ top: { actions: 'read', contents: 'read' }, jobs: { r: { 'pull-requests': 'write' } }, uses: {} }), JSON.stringify(permissionsOf(called)));
  check('a caller granting less is told each scope it lacks, at the level asked',
    missingGrants(at('permissions:\n  contents: read\n  pull-requests: read\n'), called).join() === 'actions: read,pull-requests: write');
  check('a caller granting all of it, or more, lacks nothing',
    missingGrants(at('permissions:\n  actions: write\n  contents: read\n  pull-requests: write\n'), called).length === 0);
  check('the calling job\'s own block is the grant when it has one',
    missingGrants(`permissions: {}\njobs:\n  review:\n    permissions:\n      actions: read\n      contents: read\n      pull-requests: write\n    uses: askalf/ci/.github/workflows/redline-review.yml@${NEWSHA}\n`, called).length === 0);
  check('read-all grants every read and no write, {} grants nothing',
    missingGrants(at('permissions: read-all\n'), called).join() === 'pull-requests: write'
      && missingGrants(at('permissions: {}\n'), called).length === 3);
  check('an inline map grants its entries: a sufficient one lacks nothing, a short one is told what it lacks',
    missingGrants(at('permissions: {actions: read, contents: read, pull-requests: write}\n'), called).length === 0
      && missingGrants(at('permissions: {contents: read}\n'), called).join() === 'actions: read,pull-requests: write');
  const inlineCalled = 'on:\n  workflow_call:\npermissions: {actions: read}\njobs:\n  r:\n    runs-on: x\n    steps:\n      - run: true\n';
  check('an inline map in the called workflow is an ask: a caller granting nothing is told it lacks it',
    missingGrants(at('permissions: {}\n'), inlineCalled).join() === 'actions: read');
  const throws = (f) => { try { f(); return false; } catch { return true; } };
  const quotedCalled = 'on:\n  workflow_call:\npermissions:\n  actions: "read"\n  contents: \'read\'\njobs:\n  r:\n    runs-on: x\n    steps:\n      - run: true\n';
  check('quoted levels are read: an empty caller is told it lacks both, quoted grants cover them',
    missingGrants(at('permissions: {}\n'), quotedCalled).join() === 'actions: read,contents: read'
      && missingGrants(at('permissions:\n  actions: \'read\'\n  contents: "read"\n'), quotedCalled).length === 0
      && missingGrants(at('permissions: {actions: "read", contents: \'read\'}\n'), quotedCalled).length === 0);
  const fullTop = 'permissions: {actions: read, contents: read, pull-requests: write}\n';
  check('a quoted or escaped key anywhere throws instead of being read as some other key',
    throws(() => missingGrants(`${fullTop}jobs:\n  "review":\n    "permissions": {}\n    uses: askalf/ci/.github/workflows/redline-review.yml@${NEWSHA}\n`, called))
      && throws(() => missingGrants(at('"permissions": {}\n'), called))
      && throws(() => missingGrants(at('\'permissions\':\n  contents: read\n'), called))
      && throws(() => missingGrants(at('"permiss\\u0069ons": {}\n'), called))
      && throws(() => missingGrants(at('permissions: {}\n'), 'on:\n  workflow_call:\n"permiss\\u0069ons": {actions: read}\njobs:\n  r:\n    runs-on: x\n')));
  check('a quoted uses value still finds the calling job and its override',
    missingGrants(`${fullTop}jobs:\n  review:\n    permissions: {}\n    uses: "askalf/ci/.github/workflows/redline-review.yml@${NEWSHA}"\n`, called).length === 3);
  check('a call spelled out in block scalar text never stands in for the calling job',
    missingGrants(`${fullTop}env:\n  NOTE: |\n    uses: "askalf/ci/.github/workflows/redline-review.yml@${NEWSHA}"\njobs:\n  review:\n    permissions: {}\n    uses: askalf/ci/.github/workflows/redline-review.yml@${NEWSHA}\n`, called).length === 3
      && missingGrants(`${fullTop}jobs:\n  notes:\n    runs-on: x\n    steps:\n      - run: |\n          uses: askalf/ci/.github/workflows/redline-review.yml@${NEWSHA}\n  review:\n    permissions: {}\n    uses: askalf/ci/.github/workflows/redline-review.yml@${NEWSHA}\n`, called).length === 3);
  check('two jobs calling it, or none, throws instead of picking one',
    throws(() => missingGrants(`${fullTop}jobs:\n  a:\n    uses: askalf/ci/.github/workflows/redline-review.yml@${NEWSHA}\n  b:\n    permissions: {}\n    uses: askalf/ci/.github/workflows/redline-review.yml@${NEWSHA}\n`, called))
      && throws(() => missingGrants(`${fullTop}jobs:\n  a:\n    runs-on: x\n`, called)));
  check('a caller whose calling job cannot be found throws instead of falling back to the top level',
    throws(() => missingGrants(`${fullTop}jobs:\n  review: {permissions: {}, uses: askalf/ci/.github/workflows/redline-review.yml@${NEWSHA}}\n`, called)));
  // A job name is text from the file: one spelled like a property every object has must be read as a
  // job, not as that property (an inherited value standing in for the job's own grant, or a
  // __proto__ key replacing the map's prototype).
  const named = (job, perms = '') => `${fullTop}jobs:\n  ${job}:\n${perms}    uses: askalf/ci/.github/workflows/redline-review.yml@${NEWSHA}\n`;
  const PROPS = ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf'];
  check('a calling job named like a built-in property is granted the top level, as any other job is',
    PROPS.every((job) => missingGrants(named(job), called).length === 0), PROPS.map((job) => `${job}: ${missingGrants(named(job), called).join()}`).join(' | '));
  check('and its own block, when it has one, is the grant',
    PROPS.every((job) => missingGrants(named(job, '    permissions: {}\n'), called).length === 3));
  check('the maps permissionsOf returns hold the file\'s jobs as own keys, whatever they are called',
    PROPS.every((job) => {
      const p = permissionsOf(named(job, '    permissions: {contents: read}\n'));
      return Object.keys(p.jobs).join() === job && Object.keys(p.uses).join() === job && Object.getPrototypeOf(p.jobs) === Object.prototype;
    }));
  check('a called workflow whose job is written inline throws instead of asking for nothing',
    throws(() => missingGrants(at('permissions: {}\n'), 'on:\n  workflow_call:\njobs:\n  r: {runs-on: ubuntu-latest, permissions: {actions: read}, steps: [{run: echo ok}]}\n'))
      && throws(() => missingGrants(at('permissions: {}\n'), 'on:\n  workflow_call:\njobs: {r: {permissions: {actions: read}}}\n'))
      && throws(() => missingGrants(at('permissions: {}\n'), 'on:\n  workflow_call:\njobs:\n  r: *shared\n')));
  check('a merge key at the top, job or job-key level throws instead of hiding a block',
    throws(() => missingGrants(at('permissions: {}\n'), '<<: *base\njobs:\n  r:\n    runs-on: x\n'))
      && throws(() => missingGrants(at('permissions: {}\n'), 'jobs:\n  <<: *jobs\n  r:\n    runs-on: x\n'))
      && throws(() => missingGrants(at('permissions: {}\n'), 'jobs:\n  r:\n    <<: *job\n    runs-on: x\n')));
  check('an indented root, a document marker, a tag, an anchor or a complex key throws',
    throws(() => missingGrants(at('permissions: {}\n'), '  on:\n    workflow_call:\n  permissions: {actions: read}\n  jobs:\n    r:\n      runs-on: x\n'))
      && throws(() => missingGrants(at('permissions: {}\n'), '---\npermissions: {actions: read}\n'))
      && throws(() => missingGrants(at('permissions: {}\n'), 'permissions: !!map {actions: read}\n'))
      && throws(() => missingGrants(at('permissions: {}\n'), 'permissions: &p {actions: read}\n'))
      && throws(() => missingGrants(at('permissions: {}\n'), '? permissions\n: {actions: read}\n')));
  check('a value that runs onto the next line throws instead of hiding what follows',
    throws(() => missingGrants(at('permissions: {}\n'), 'permissions: {actions: read,\n  contents: read}\n'))
      && throws(() => missingGrants(at('permissions: {}\n'), 'name: "two\n  lines"\npermissions: {actions: read}\n'))
      && throws(() => missingGrants(at('permissions: {}\n'), 'name: plain\n  continued\npermissions: {actions: read}\n')));
  check('block scalar text is skipped, whatever it holds',
    missingGrants(at('permissions: {}\n'), 'jobs:\n  r:\n    runs-on: x\n    steps:\n      - run: |\n          "permissions": {}\n          ---\n        shell: bash\n    permissions:\n      actions: read\n').join() === 'actions: read');
  check('a block entry it cannot read throws instead of counting as nothing',
    (() => { try { missingGrants(at('permissions:\n  actions: maybe\n'), called); return false; } catch { return true; } })()
      && (() => { try { missingGrants(at('permissions: {}\n'), 'permissions:\n  actions: ${{ x }}\njobs:\n  r:\n    runs-on: x\n'); return false; } catch { return true; } })());
  check('a permissions form it cannot read throws instead of passing for an empty grant',
    (() => { try { missingGrants(at('permissions: ${{ fromJSON(x) }}\n'), called); return false; } catch { return true; } })()
      && (() => { try { missingGrants(at('permissions: {actions: maybe}\n'), called); return false; } catch { return true; } })());
  check('a caller with no permissions block runs on the repository default, which a file cannot show: nothing is reported',
    missingGrants(at(''), called).length === 0);
  const real = (f) => readFileSync(fileURLToPath(new URL(`../../.github/workflows/${f}`, import.meta.url)), 'utf8');
  check('this repository\'s own callers grant what its called workflows ask for',
    missingGrants(real('redline.yml'), real('redline-review.yml')).length === 0
      && (!existsSync(fileURLToPath(new URL('../../.github/workflows/redline-fix.yml', import.meta.url))) || missingGrants(real('redline-fix.yml'), real('redline-fix-run.yml')).length === 0));
}

console.log('\n  a public-text caller moves like the other two');
{
  const textCaller = (sha) => `on:\n  pull_request:\npermissions:\n  contents: read\n  pull-requests: read\njobs:\n  dashes:\n    uses: askalf/ci/.github/workflows/public-text.yml@${sha} # main\n    with:\n      redline-ref: ${sha}\n`;
  check('bumpCaller moves its pin and its redline-ref together',
    bumpCaller(textCaller(OLDSHA), NEWSHA, 'main') === textCaller(NEWSHA));
  const real = (f) => readFileSync(fileURLToPath(new URL(`../../.github/workflows/${f}`, import.meta.url)), 'utf8');
  check('the caller shape grants what public-text.yml asks for', missingGrants(textCaller(NEWSHA), real('public-text.yml')).length === 0);
}

console.log('\n  a post caller moves like the others');
{
  const real = (f) => readFileSync(fileURLToPath(new URL(`../../.github/workflows/${f}`, import.meta.url)), 'utf8');
  const own = real('redline-post.yml').replace(/\r\n/g, '\n');
  const old = /uses: askalf\/ci\/\.github\/workflows\/redline-post-verdict\.yml@([0-9a-f]{40})/.exec(own)?.[1];
  const b = bumpCaller(own, NEWSHA, 'main');
  check('this repository\'s redline-post.yml pins the post at one sha in both lines', !!old && own.includes(`redline-ref: ${old}\n`));
  check('bumpCaller moves its pin and its redline-ref together, and nothing else',
    b === own.replace(/@[0-9a-f]{40}( # [^\n]*)?\n/, `@${NEWSHA} # main\n`).replace(`redline-ref: ${old}`, `redline-ref: ${NEWSHA}`), b);
  check('the caller grants what redline-post-verdict.yml asks for', missingGrants(own, real('redline-post-verdict.yml')).length === 0);
}

console.log('\n  a watcher whose file name has a space');
if (spawnSync('bash', ['-c', 'true']).status !== 0 || process.platform === 'win32') {
  console.log('  skip the bump step run: no POSIX bash here');
} else {
  const d = mkdtempSync(join(tmpdir(), 'pin-bump-'));
  // The listing names the caller and one watcher, "npm drift.yml". The watcher is served only at
  // its whole, encoded path: a split name asks for a path this gh does not have, and fails.
  writeFileSync(join(d, 'gh'), `#!/usr/bin/env bash
echo "$*" >> "${d}/calls"
case "$*" in
  *"commits/${NEWSHA}/pulls"*) ;;
  "api repos/askalf/x --jq .default_branch") echo main ;;
  *"git/ref/heads/main --jq .object.sha") echo tip0000 ;;
  *"contents/.github/workflows/redline.yml?ref=tip0000 --jq .content") echo "${b64(caller)}" ;;
  *"contents/.github/workflows?ref=tip0000 --jq"*) printf '%s\\n' redline.yml 'npm drift.yml' ;;
  *"contents/.github/workflows/npm%20drift.yml?ref=tip0000 --jq .content") echo "${b64(watcher)}" ;;
  *"contents/.github/workflows/npm%20drift.yml?ref=bot/redline-pin --jq .content") echo "${b64(watcher)}" ;;
  *"contents/.github/workflows/npm%20drift.yml?ref=bot/redline-pin --jq .sha") echo blob1 ;;
  "api -X POST repos/askalf/x/git/refs"*) ;;
  "api -X PUT repos/askalf/x/contents/.github/workflows/npm%20drift.yml "*) ;;
  "pr list"*) ;;
  "pr create"*) echo https://github.com/askalf/x/pull/1 ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(d, 'gh'), 0o755);
  // The step runs pin.mjs from the checkout and writes caller.yml in its working directory.
  mkdirSync(join(d, 'work', 'scripts', 'redline'), { recursive: true });
  writeFileSync(join(d, 'work', 'scripts', 'redline', 'pin.mjs'), readFileSync(fileURLToPath(new URL('./pin.mjs', import.meta.url))));
  calledWorkflows(join(d, 'work'));
  const r = spawnSync('bash', ['-c', script.join('\n')], { encoding: 'utf8', cwd: join(d, 'work'),
    env: { ...process.env, PATH: `${d}:${process.env.PATH}`, GH_TOKEN: 't', SHA: NEWSHA, SOURCE: 'askalf/ci', CALLER_LIMIT: '30', CALLERS: 'askalf/x',
      BRANCH: 'bot/redline-pin', CALLER_PATHS: '.github/workflows/redline.yml' } });
  const calls = existsSync(join(d, 'calls')) ? readFileSync(join(d, 'calls'), 'utf8') : '';
  rmSync(d, { recursive: true, force: true });
  const out = r.stdout + r.stderr;
  const put = calls.split('\n').find((l) => l.startsWith('api -X PUT ')) ?? '';
  const written = Buffer.from(/ content=(\S+)/.exec(put)?.[1] ?? '', 'base64').toString();
  check('the bump completes and opens a PR', r.status === 0 && calls.includes('pr create'), out + calls);
  check('the watcher is read at its whole path, encoded for the Contents API',
    calls.includes('contents/.github/workflows/npm%20drift.yml?ref=tip0000 --jq .content'), calls);
  check('no read asks for a piece of the split name',
    !/contents\/\.github\/workflows\/(npm|drift\.yml)\?/.test(calls) && !calls.includes('workflows/npm drift'), calls);
  check('the watcher is written at its whole path, with the commit named after the whole file',
    put.startsWith('api -X PUT repos/askalf/x/contents/.github/workflows/npm%20drift.yml ') && put.includes('message=ci: bump action pins to askalf/ci@bbbbbbb in npm drift.yml'), put);
  check('what is written moves the watcher\'s pin to the commit', actionPins(written).join() === NEWSHA, written);
  // Read once as the caller; the listing's redline.yml is the caller path, so it is not read again as a watcher.
  const callerReads = calls.split('\n').filter((l) => l.includes('contents/.github/workflows/redline.yml?ref=tip0000')).length;
  check('the caller already at the commit is read once and not rewritten',
    callerReads === 1 && !/-X PUT [^\n]*redline\.yml/.test(calls) && out.includes('.github/workflows/redline.yml already at bbbbbbb'), out + calls);
}

console.log('\n  a watcher-only caller: no redline.yml, one drift-report pin');
if (spawnSync('bash', ['-c', 'true']).status !== 0 || process.platform === 'win32') {
  console.log('  skip the bump step run: no POSIX bash here');
} else {
  // askalf/w has no redline.yml and one watcher at the old commit: bumped for the watcher alone.
  // askalf/n has no redline.yml and no pin anywhere: reported, not bumped.
  // askalf/f lists a redline.yml that cannot be read (the fake gh fails the read) beside a readable
  // watcher at the old commit: that is a failed read, not an absent caller, so nothing is bumped there.
  const d = mkdtempSync(join(tmpdir(), 'pin-bump-watcher-only-'));
  writeFileSync(join(d, 'gh'), `#!/usr/bin/env bash
echo "$*" >> "${d}/calls"
case "$*" in
  *"commits/${NEWSHA}/pulls"*) ;;
  "api repos/askalf/"*" --jq .default_branch") echo main ;;
  *"git/ref/heads/main --jq .object.sha") echo tip0000 ;;
  "api repos/askalf/w/contents/.github/workflows?ref=tip0000 --jq"*) printf '%s\\n' drift.yml ;;
  "api repos/askalf/n/contents/.github/workflows?ref=tip0000 --jq"*) printf '%s\\n' build.yml ;;
  "api repos/askalf/f/contents/.github/workflows?ref=tip0000 --jq"*) printf '%s\\n' redline.yml drift.yml ;;
  *"repos/askalf/f/contents/.github/workflows/drift.yml?ref=tip0000 --jq .content") echo "${b64(watcher)}" ;;
  *"repos/askalf/n/contents/.github/workflows/build.yml?ref=tip0000 --jq .content") echo "${b64('jobs:\n  b:\n    steps:\n      - run: true\n')}" ;;
  *"repos/askalf/w/contents/.github/workflows/drift.yml?ref=tip0000 --jq .content") echo "${b64(watcher)}" ;;
  *"repos/askalf/w/contents/.github/workflows/drift.yml?ref=bot/redline-pin --jq .content") echo "${b64(watcher)}" ;;
  *"repos/askalf/w/contents/.github/workflows/drift.yml?ref=bot/redline-pin --jq .sha") echo blob1 ;;
  "api -X POST repos/askalf/w/git/refs"*) ;;
  "api -X PUT repos/askalf/w/contents/.github/workflows/drift.yml "*) ;;
  "pr list"*) ;;
  "pr create"*) echo https://github.com/askalf/w/pull/1 ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(d, 'gh'), 0o755);
  mkdirSync(join(d, 'work', 'scripts', 'redline'), { recursive: true });
  writeFileSync(join(d, 'work', 'scripts', 'redline', 'pin.mjs'), readFileSync(fileURLToPath(new URL('./pin.mjs', import.meta.url))));
  calledWorkflows(join(d, 'work'));
  const r = spawnSync('bash', ['-c', script.join('\n')], { encoding: 'utf8', cwd: join(d, 'work'),
    env: { ...process.env, PATH: `${d}:${process.env.PATH}`, GH_TOKEN: 't', SHA: NEWSHA, SOURCE: 'askalf/ci', CALLER_LIMIT: '30', CALLERS: 'askalf/w askalf/n askalf/f',
      BRANCH: 'bot/redline-pin', CALLER_PATHS: '.github/workflows/redline.yml .github/workflows/redline-fix.yml' } });
  const calls = existsSync(join(d, 'calls')) ? readFileSync(join(d, 'calls'), 'utf8') : '';
  rmSync(d, { recursive: true, force: true });
  const out = r.stdout + r.stderr;
  const put = calls.split('\n').find((l) => l.startsWith('api -X PUT ')) ?? '';
  const written = Buffer.from(/ content=(\S+)/.exec(put)?.[1] ?? '', 'base64').toString();
  check('the watcher-only caller is bumped: its missing redline.yml is noted, not an error, and a PR opens',
    calls.includes('pr create --repo askalf/w') && out.includes('no .github/workflows/redline.yml') && !out.includes('::error::askalf/w'), out + calls);
  check('what is written moves the watcher\'s pin to the commit',
    put.startsWith('api -X PUT repos/askalf/w/contents/.github/workflows/drift.yml ') && actionPins(written).join() === NEWSHA, put);
  check('a repository with no redline.yml and no action pin is reported, opens nothing, and fails the run',
    r.status !== 0 && out.includes('::error::askalf/n: no .github/workflows/redline.yml and no action pin') && !calls.includes('pr create --repo askalf/n'), out + calls);
  check('a redline.yml that is listed but could not be read is a failed read, not an absent caller: nothing is bumped there',
    out.includes('::error::askalf/f: could not read .github/workflows/redline.yml at tip0000') && out.includes('::error::askalf/f: not every workflow could be read')
      && !out.includes('askalf/f: no .github/workflows/redline.yml') && !calls.includes('pr create --repo askalf/f') && !calls.includes('repos/askalf/f/git/refs'), out + calls);
}

console.log('\n  a caller whose workflows are unchanged since it was found at the commit');
if (spawnSync('bash', ['-c', 'true']).status !== 0 || process.platform === 'win32') {
  console.log('  skip the bump step run: no POSIX bash here');
} else {
  // askalf/s: its workflows tree is the one on file, so one read of it is all. askalf/m: its tree
  // moved since (tree2 against tree1 on file) but every pin is still at the commit, so it is read
  // in full and its new tree replaces the old line. askalf/o: a tree not on file and a caller at
  // the old commit, so it is bumped and not noted.
  const d = mkdtempSync(join(tmpdir(), 'pin-bump-converged-'));
  const old = caller.replaceAll(NEWSHA, OLDSHA);
  writeFileSync(join(d, 'gh'), `#!/usr/bin/env bash
echo "$*" >> "${d}/calls"
case "$*" in
  *"commits/${NEWSHA}/pulls"*) ;;
  "api repos/askalf/s/contents/.github --jq"*|"api repos/askalf/s/contents/.github?ref=tip0000 --jq"*) echo tree1 ;;
  "api repos/askalf/m/contents/.github --jq"*|"api repos/askalf/m/contents/.github?ref=tip0000 --jq"*) echo tree2 ;;
  "api repos/askalf/o/contents/.github --jq"*) echo tree3 ;;
  "api repos/askalf/"*" --jq .default_branch") echo main ;;
  *"git/ref/heads/main --jq .object.sha") echo tip0000 ;;
  *"git/ref/heads/bot/redline-pin") exit 1 ;;
  "api repos/askalf/o/contents/.github/workflows/redline.yml?ref="*" --jq .content") echo "${b64(old)}" ;;
  *"contents/.github/workflows/redline.yml?ref=tip0000 --jq .content") echo "${b64(caller)}" ;;
  *"contents/.github/workflows/redline.yml?ref=bot/redline-pin --jq .sha") echo blob1 ;;
  *"contents/.github/workflows?ref=tip0000 --jq"*) printf '%s\\n' redline.yml ;;
  "api -X POST repos/askalf/o/git/refs"*) ;;
  "api -X PUT repos/askalf/o/"*) ;;
  "pr list"*) ;;
  "pr create --repo "*) echo "https://github.com/$4/pull/1" ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(d, 'gh'), 0o755);
  mkdirSync(join(d, 'work', 'scripts', 'redline'), { recursive: true });
  writeFileSync(join(d, 'work', 'scripts', 'redline', 'pin.mjs'), readFileSync(fileURLToPath(new URL('./pin.mjs', import.meta.url))));
  calledWorkflows(join(d, 'work'));
  const state = join(d, 'work', '.redline-pin-bump', 'converged.tsv');
  // list: the text on file before the run, or null to keep what the last run left.
  const run = (list) => {
    rmSync(join(d, 'calls'), { force: true });
    mkdirSync(join(d, 'work', '.redline-pin-bump'), { recursive: true });
    if (list !== null) writeFileSync(state, list);
    writeFileSync(join(d, 'output'), '');
    const r = spawnSync('bash', ['-c', script.join('\n')], { encoding: 'utf8', cwd: join(d, 'work'),
      env: { ...process.env, PATH: `${d}:${process.env.PATH}`, GH_TOKEN: 't', SHA: NEWSHA, SOURCE: 'askalf/ci', CALLER_LIMIT: '30', CALLERS: 'askalf/s askalf/m askalf/o',
        BRANCH: 'bot/redline-pin', CALLER_PATHS: '.github/workflows/redline.yml', CONVERGED: '.redline-pin-bump/converged.tsv', GITHUB_OUTPUT: join(d, 'output') } });
    const calls = existsSync(join(d, 'calls')) ? readFileSync(join(d, 'calls'), 'utf8') : '';
    const reads = (repo) => calls.split('\n').filter((l) => l.includes(`repos/${repo}/`) || l.includes(`repos/${repo} `)).length;
    return { r, calls, reads, out: r.stdout + r.stderr, list: readFileSync(state, 'utf8'), output: readFileSync(join(d, 'output'), 'utf8') };
  };
  // The list holds a caller as an HMAC of its name keyed with the whole CALLERS list, never by name.
  const key = (repo) => createHmac('sha256', 'askalf/s askalf/m askalf/o').update(repo).digest('hex');
  const first = run(`keyed commit ${NEWSHA}\n${key('askalf/s')}\ttree1\n${key('askalf/m')}\ttree1\n`);
  check('the caller whose tree is on file is read once, for that tree, and skipped',
    first.r.status === 0 && first.reads('askalf/s') === 1 && first.out.includes('workflows unchanged since every pin here was found at bbbbbbb'), first.out + first.calls);
  check('a caller whose tree moved is read in full, opens nothing, and its new tree replaces the old line',
    first.calls.includes('repos/askalf/m/contents/.github/workflows/redline.yml?ref=tip0000') && !first.calls.includes('pr create --repo askalf/m')
      && first.list === `keyed commit ${NEWSHA}\n${key('askalf/s')}\ttree1\n${key('askalf/m')}\ttree2\n`, first.list + first.calls);
  check('a caller that needed a bump opens its PR and is not noted',
    first.calls.includes('pr create --repo askalf/o') && !first.list.includes(key('askalf/o')) && first.list.split('\n').length === 4, first.list + first.calls);
  check('a list that changed is saved', first.output.includes('save=true'), first.output);
  const second = run(null);
  check('on the next run both noted callers take one read each, and the one still behind is read in full',
    second.r.status === 0 && second.reads('askalf/s') === 1 && second.reads('askalf/m') === 1 && second.calls.includes('pr create --repo askalf/o'), second.out + second.calls);
  check('a list that did not change is not saved again', !second.output.includes('save=true'), second.output);
  const stale = run(`keyed commit ${OLDSHA}\n${key('askalf/s')}\ttree1\n`);
  check('a list for another commit is not trusted: every caller is read and the list starts over for this one',
    stale.calls.includes('repos/askalf/s/contents/.github/workflows/redline.yml?ref=tip0000')
      && stale.list === `keyed commit ${NEWSHA}\n${key('askalf/s')}\ttree1\n${key('askalf/m')}\ttree2\n` && stale.output.includes('save=true'), stale.list + stale.calls);
  const named = run(`commit ${NEWSHA}\naskalf/s\ttree1\naskalf/m\ttree2\n`);
  check('a list written when it held callers by name is dropped: every caller is read, and the list saved names none',
    named.calls.includes('repos/askalf/s/contents/.github/workflows/redline.yml?ref=tip0000')
      && named.list === `keyed commit ${NEWSHA}\n${key('askalf/s')}\ttree1\n${key('askalf/m')}\ttree2\n` && !named.list.includes('askalf/') && named.output.includes('save=true'), named.list + named.calls);
  rmSync(d, { recursive: true, force: true });
}

console.log('\n  under pipefail, grep never reads a pipe');
{
  // grep -q exits on its first match; a writer still writing then fails on the closed pipe, and
  // pipefail reports that failure, so a match reads as no match.
  const piped = script.filter((l) => /\|\s*grep\b/.test(l) && !l.trim().startsWith('#'));
  check('the bump step pipes nothing into grep', piped.length === 0, piped.join('\n'));
  check('the bump step still runs under pipefail', script.some((l) => l.trim() === 'set -euo pipefail'));
}

console.log('\n  this repository as a caller: its public-text.yml is the called workflow');
if (spawnSync('bash', ['-c', 'true']).status !== 0 || process.platform === 'win32') {
  console.log('  skip the bump step run: no POSIX bash here');
} else {
  // askalf/ci is SOURCE and a caller too. Its redline.yml is a caller already at the commit; its
  // public-text.yml is the reusable workflow: it calls nothing, but pins checkout-with-retry.
  const d = mkdtempSync(join(tmpdir(), 'pin-bump-self-'));
  const own = readFileSync(fileURLToPath(new URL('../../.github/workflows/public-text.yml', import.meta.url)), 'utf8');
  const stale = own.replace(/(askalf\/ci\/actions\/[a-z-]+@)[0-9a-f]{40}/g, `$1${OLDSHA}`);
  writeFileSync(join(d, 'gh'), `#!/usr/bin/env bash
echo "$*" >> "${d}/calls"
case "$*" in
  *"commits/${NEWSHA}/pulls"*) ;;
  "api repos/askalf/ci --jq .default_branch") echo main ;;
  *"git/ref/heads/main --jq .object.sha") echo tip0000 ;;
  *"contents/.github/workflows/redline.yml?ref=tip0000 --jq .content") echo "${b64(caller)}" ;;
  *"contents/.github/workflows/public-text.yml?ref=tip0000 --jq .content") echo "${b64(stale)}" ;;
  *"contents/.github/workflows/public-text.yml?ref=bot/redline-pin --jq .content") echo "${b64(stale)}" ;;
  *"contents/.github/workflows/public-text.yml?ref=bot/redline-pin --jq .sha") echo blob1 ;;
  *"contents/.github/workflows?ref=tip0000 --jq"*) printf '%s\\n' redline.yml public-text.yml ;;
  "api -X POST repos/askalf/ci/git/refs"*) ;;
  "api -X PUT repos/askalf/ci/contents/.github/workflows/public-text.yml "*) ;;
  "pr list"*) ;;
  "pr create"*) echo https://github.com/askalf/ci/pull/1 ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(d, 'gh'), 0o755);
  mkdirSync(join(d, 'work', 'scripts', 'redline'), { recursive: true });
  writeFileSync(join(d, 'work', 'scripts', 'redline', 'pin.mjs'), readFileSync(fileURLToPath(new URL('./pin.mjs', import.meta.url))));
  calledWorkflows(join(d, 'work'));
  const r = spawnSync('bash', ['-c', script.join('\n')], { encoding: 'utf8', cwd: join(d, 'work'),
    env: { ...process.env, PATH: `${d}:${process.env.PATH}`, GH_TOKEN: 't', SHA: NEWSHA, SOURCE: 'askalf/ci', CALLER_LIMIT: '30', CALLERS: 'askalf/ci',
      BRANCH: 'bot/redline-pin', CALLER_PATHS: '.github/workflows/redline.yml .github/workflows/public-text.yml' } });
  const calls = existsSync(join(d, 'calls')) ? readFileSync(join(d, 'calls'), 'utf8') : '';
  rmSync(d, { recursive: true, force: true });
  const out = r.stdout + r.stderr;
  const puts = calls.split('\n').filter((l) => l.startsWith('api -X PUT '));
  const written = Buffer.from(/ content=(\S+)/.exec(puts[0] ?? '')?.[1] ?? '', 'base64').toString();
  check('the fixture pins an action at the old commit', actionPins(stale).length > 0 && actionPins(stale).every((p) => p === OLDSHA), stale);
  check('the run is green, opens a PR, and is not told the file has no pinned call',
    r.status === 0 && !out.includes('::error::') && calls.includes('pr create --repo askalf/ci'), out + calls);
  check('its public-text.yml is named as the called workflow, not checked as a caller',
    out.includes('.github/workflows/public-text.yml is the called workflow here: only its action pins are bumped'), out);
  check('only public-text.yml is written, and every action pin in it moves to the commit',
    puts.length === 1 && puts[0].startsWith('api -X PUT repos/askalf/ci/contents/.github/workflows/public-text.yml ')
      && actionPins(written).length === actionPins(stale).length && actionPins(written).every((p) => p === NEWSHA), puts.join('\n') + written);
  check('the rest of the file is unchanged', written.replace(new RegExp(NEWSHA, 'g'), OLDSHA).replace(/ # [^\n]*/g, '') === stale.replace(/ # [^\n]*/g, ''), written);
}

console.log('\n  a capped run opens at most CAP bump PRs, in caller order');
if (spawnSync('bash', ['-c', 'true']).status !== 0 || process.platform === 'win32') {
  console.log('  skip the bump step run: no POSIX bash here');
} else {
  const d = mkdtempSync(join(tmpdir(), 'pin-bump-cap-'));
  // Every repository has a caller at the old commit and no watcher; each bump opens a PR.
  const old = caller.replaceAll(NEWSHA, OLDSHA);
  writeFileSync(join(d, 'gh'), `#!/usr/bin/env bash
echo "$*" >> "${d}/calls"
# A_MODE shapes askalf/a: nopin fails it before any PR, partial opens a PR for its fix caller and
# still fails it, since its review caller is missing, ungranted gives it a caller that grants too
# little for the called review, granted one that grants enough.
if [ "$A_MODE" = ungranted ] && [[ "$*" == *"repos/askalf/a/contents/.github/workflows/redline.yml?ref="*" --jq .content" ]]; then echo "${b64('permissions:\n  contents: read\n  pull-requests: read\n' + old)}"; exit 0; fi
if [ "$A_MODE" = granted ] && [[ "$*" == *"repos/askalf/a/contents/.github/workflows/redline.yml?ref="*" --jq .content" ]]; then echo "${b64('permissions:\n  actions: read\n  contents: read\n  pull-requests: read\n' + old)}"; exit 0; fi
if [ "$A_MODE" = nopin ] && [[ "$*" == *"repos/askalf/a/contents/.github/workflows/redline.yml?ref=tip0000 --jq .content" ]]; then echo "${b64('name: x'+String.fromCharCode(10))}"; exit 0; fi
if [ "$A_MODE" = partial ]; then
  case "$*" in
    *"repos/askalf/a/contents/.github/workflows/redline.yml?ref="*) exit 1 ;;
    *"repos/askalf/a/contents/.github/workflows?ref=tip0000 --jq"*) printf '%s\\n' redline-fix.yml; exit 0 ;;
    *"repos/askalf/a/contents/.github/workflows/redline-fix.yml?ref="*" --jq .content") echo "${b64(old)}"; exit 0 ;;
    *"repos/askalf/a/contents/.github/workflows/redline-fix.yml?ref=bot/redline-pin --jq .sha") echo blob1; exit 0 ;;
  esac
fi
case "$*" in
  # PUBLIC is what the App's token lists as public repositories; without it the read fails, and
  # with PUBLIC_CUT it fails after printing them, as a later page that could not be read does.
  "api installation/repositories "*) [ -n "\${PUBLIC:-}" ] || exit 1; printf '%s\\n' $PUBLIC; [ -z "\${PUBLIC_CUT:-}" ] || exit 1 ;;
  *"commits/${NEWSHA}/pulls"*) ;;
  "api repos/askalf/"*" --jq .default_branch") echo main ;;
  *"git/ref/heads/main --jq .object.sha") echo tip0000 ;;
  *"git/ref/heads/bot/redline-pin") exit 1 ;;
  *"contents/.github/workflows/redline.yml?ref="*" --jq .content") echo "${b64(old)}" ;;
  *"contents/.github/workflows/redline.yml?ref=bot/redline-pin --jq .sha") echo blob1 ;;
  *"contents/.github/workflows?ref=tip0000 --jq"*) printf '%s\\n' redline.yml ;;
  "api -X POST repos/askalf/"*"/git/refs"*) ;;
  "api -X PUT repos/askalf/"*) ;;
  "pr list"*) ;;
  # UPPER answers with the address in capitals: GitHub spells a repository its own way there.
  "pr create --repo "*) r="$4"; [ -z "\${UPPER:-}" ] || r="\${r^^}"; echo "https://github.com/$r/pull/1" ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(d, 'gh'), 0o755);
  mkdirSync(join(d, 'work', 'scripts', 'redline'), { recursive: true });
  writeFileSync(join(d, 'work', 'scripts', 'redline', 'pin.mjs'), readFileSync(fileURLToPath(new URL('./pin.mjs', import.meta.url))));
  calledWorkflows(join(d, 'work'));
  const run = (cap, env = {}) => {
    rmSync(join(d, 'calls'), { force: true });
    const r = spawnSync('bash', ['-c', script.join('\n')], { encoding: 'utf8', cwd: join(d, 'work'),
      env: { ...process.env, PATH: `${d}:${process.env.PATH}`, GH_TOKEN: 't', SHA: NEWSHA, SOURCE: 'askalf/ci', CALLER_LIMIT: '30', CALLERS: 'askalf/a askalf/b askalf/c askalf/d',
        BRANCH: 'bot/redline-pin', CALLER_PATHS: '.github/workflows/redline.yml', CAP: String(cap), A_MODE: '', ...env } });
    const calls = existsSync(join(d, 'calls')) ? readFileSync(join(d, 'calls'), 'utf8') : '';
    return { r, calls, created: calls.split('\n').filter((l) => l.startsWith('pr create')).map((l) => / --repo (\S+)/.exec(l)[1]) };
  };
  const capped = run(2);
  check('a cap of 2 opens PRs in the first two callers only, and the run is green',
    capped.r.status === 0 && capped.created.join() === 'askalf/a,askalf/b', capped.r.stdout + capped.r.stderr + capped.calls);
  check('the callers past the cap are named as left for the next run and never read',
    capped.r.stdout.includes('== askalf/c: left for the next run') && !/repos\/askalf\/c(\/|\s|$)/m.test(capped.calls), capped.r.stdout);
  const all = run(0);
  check('no cap bumps every caller', all.r.status === 0 && all.created.join() === 'askalf/a,askalf/b,askalf/c,askalf/d', all.r.stdout + all.r.stderr);
  const early = run(1, { A_MODE: 'nopin' });
  check('a caller that fails before opening a PR is reported and does not count: the next caller gets the slot',
    early.r.status !== 0 && early.r.stdout.includes('::error::askalf/a: the bump did not complete') && early.created.join() === 'askalf/b'
      && early.r.stdout.includes('== askalf/c: left for the next run'), early.r.stdout + early.r.stderr);
  const partial = run(1, { A_MODE: 'partial', CALLER_PATHS: '.github/workflows/redline.yml .github/workflows/redline-fix.yml' });
  check('a caller that opened a PR and then fails is reported and counts, since its PR loads the runners like any other',
    partial.r.status !== 0 && partial.r.stdout.includes('::error::askalf/a: no .github/workflows/redline.yml') && partial.r.stdout.includes('::error::askalf/a: the bump did not complete')
      && partial.created.join() === 'askalf/a' && partial.r.stdout.includes('== askalf/b: left for the next run'), partial.r.stdout + partial.r.stderr);
  const ungranted = run(0, { A_MODE: 'ungranted' });
  check('a caller that does not grant what the called review asks for is named, not bumped, and the others still are',
    ungranted.r.status !== 0 && ungranted.r.stdout.includes('::error::askalf/a: .github/workflows/redline.yml does not grant actions: read, which redline-review.yml at bbbbbbb asks for')
      && ungranted.created.join() === 'askalf/b,askalf/c,askalf/d' && !/-X PUT repos\/askalf\/a\//.test(ungranted.calls), ungranted.r.stdout + ungranted.r.stderr);
  const granted = run(0, { A_MODE: 'granted' });
  check('a caller that grants it is bumped like any other',
    granted.r.status === 0 && granted.created.join() === 'askalf/a,askalf/b,askalf/c,askalf/d', granted.r.stdout + granted.r.stderr);

  // The list comes from settings, so a caller that is not public is named in no file here; the
  // step keeps it out of the log too.
  const masks = (r) => r.stdout.split('\n').filter((l) => l.startsWith('::add-mask::')).map((l) => l.slice('::add-mask::'.length)).join();
  const mixed = run(0, { PUBLIC: 'askalf/a Askalf/C askalf/elsewhere' });
  check('a caller the App\'s token does not list as public is masked before any line names it, and a public one is not',
    mixed.r.status === 0 && masks(mixed.r) === 'askalf/b,askalf/d'
      && mixed.r.stdout.indexOf('::add-mask::askalf/d') < mixed.r.stdout.indexOf('== askalf/a'), mixed.r.stdout + mixed.r.stderr);
  check('with the list of public repositories unread, every caller is masked, and the bump goes on',
    all.r.status === 0 && masks(all.r) === 'askalf/a,askalf/b,askalf/c,askalf/d', all.r.stdout + all.r.stderr);
  const cut = run(0, { PUBLIC: 'askalf/a askalf/c', PUBLIC_CUT: '1' });
  check('a read that fails after it printed some public repositories still masks every caller',
    cut.r.status === 0 && masks(cut.r) === 'askalf/a,askalf/b,askalf/c,askalf/d', cut.r.stdout + cut.r.stderr);
  const cased = run(0, { PUBLIC: 'askalf/a', UPPER: '1' });
  check('a new bump PR is reported by its number: the address, which carries GitHub\'s spelling of the repository, is not printed',
    cased.r.status === 0 && cased.created.length === 4 && cased.r.stdout.split('\n').filter((l) => l === 'opened #1').length === 4
      && !/github\.com|ASKALF/.test(cased.r.stdout + cased.r.stderr), cased.r.stdout + cased.r.stderr);
  check('each caller\'s place in the list is printed above its lines',
    [1, 2, 3, 4].every((n) => mixed.r.stdout.includes(`-- caller ${n} of 4\n== askalf/${'abcd'[n - 1]}`)), mixed.r.stdout);
  const none = run(0, { CALLERS: '' });
  check('an empty list is an error that names the setting, and nothing is read',
    none.r.status !== 0 && none.r.stdout.includes('::error::no callers: set the repository secret or variable REDLINE_CALLERS') && !/repos\/askalf\/[a-d](\/|\s|$)/m.test(none.calls), none.r.stdout + none.r.stderr);
  const long = run(0, { CALLER_LIMIT: '3' });
  check('a list longer than CALLER_LIMIT is refused before any caller is read',
    long.r.status !== 0 && long.r.stdout.includes('::error::4 callers, and the job\'s limit covers 3') && long.created.length === 0 && !/repos\/askalf\/[a-d](\/|\s|$)/m.test(long.calls), long.r.stdout + long.r.stderr);
  rmSync(d, { recursive: true, force: true });
}

console.log('\n  a caller inside its interval is left alone by a paced run');
if (spawnSync('bash', ['-c', 'true']).status !== 0 || process.platform === 'win32') {
  console.log('  skip the bump step run: no POSIX bash here');
} else {
  const d = mkdtempSync(join(tmpdir(), 'pin-bump-interval-'));
  const old = caller.replaceAll(NEWSHA, OLDSHA);
  // MERGED_<name> is when askalf/<name>'s last bump PR merged (unset: never); MERGED_FAIL names a
  // caller whose merged list cannot be read.
  writeFileSync(join(d, 'gh'), `#!/usr/bin/env bash
echo "$*" >> "${d}/calls"
case "$*" in
  "pr list --repo askalf/"*" --head bot/redline-pin --state merged "*)
    [ "$MERGED_FAIL" != "$4" ] || exit 1
    v="MERGED_\${4#askalf/}"; printf '%s\\n' "\${!v:-}"; exit 0 ;;
  *"commits/${NEWSHA}/pulls"*) ;;
  "api repos/askalf/"*" --jq .default_branch") echo main ;;
  *"git/ref/heads/main --jq .object.sha") echo tip0000 ;;
  *"git/ref/heads/bot/redline-pin") exit 1 ;;
  *"contents/.github/workflows/redline.yml?ref="*" --jq .content") echo "${b64(old)}" ;;
  *"contents/.github/workflows/redline.yml?ref=bot/redline-pin --jq .sha") echo blob1 ;;
  *"contents/.github/workflows?ref=tip0000 --jq"*) printf '%s\\n' redline.yml ;;
  "api -X POST repos/askalf/"*"/git/refs"*) ;;
  "api -X PUT repos/askalf/"*) ;;
  "pr list"*) ;;
  "pr create --repo "*) echo "https://github.com/$4/pull/1" ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(d, 'gh'), 0o755);
  mkdirSync(join(d, 'work', 'scripts', 'redline'), { recursive: true });
  writeFileSync(join(d, 'work', 'scripts', 'redline', 'pin.mjs'), readFileSync(fileURLToPath(new URL('./pin.mjs', import.meta.url))));
  calledWorkflows(join(d, 'work'));
  const daysAgo = (n) => new Date(Date.now() - n * 86400e3).toISOString().replace(/\.\d+Z$/, 'Z');
  const run = (env = {}) => {
    rmSync(join(d, 'calls'), { force: true });
    const r = spawnSync('bash', ['-c', script.join('\n')], { encoding: 'utf8', cwd: join(d, 'work'),
      env: { ...process.env, PATH: `${d}:${process.env.PATH}`, GH_TOKEN: 't', SHA: NEWSHA, SOURCE: 'askalf/ci', CALLER_LIMIT: '30', CALLERS: 'askalf/a askalf/b askalf/c',
        BRANCH: 'bot/redline-pin', CALLER_PATHS: '.github/workflows/redline.yml', CAP: '2', PACED: 'true', CALLER_INTERVALS: 'askalf/a=7', CALLER_INTERVALS_OVERRIDE: '', ...env } });
    const calls = existsSync(join(d, 'calls')) ? readFileSync(join(d, 'calls'), 'utf8') : '';
    return { r, calls, created: calls.split('\n').filter((l) => l.startsWith('pr create')).map((l) => / --repo (\S+)/.exec(l)[1]) };
  };
  const recent = daysAgo(2);
  const inside = run({ MERGED_a: recent });
  const due = new Date(Date.parse(recent) + 7 * 86400e3).toISOString().replace(/\.\d+Z$/, 'Z');
  check('a caller whose last bump merged 2 days into a 7-day interval is left alone, with a notice naming when it is due',
    inside.r.status === 0 && inside.r.stdout.includes('== askalf/a: inside its interval, left alone')
      && inside.r.stdout.includes(`::notice::askalf/a: its last bump PR merged ${recent}; its 7-day interval holds the next one until ${due}`), inside.r.stdout + inside.r.stderr);
  check('it is not read past that one lookup, and gets no PR',
    !inside.calls.split('\n').some((l) => /repos\/askalf\/a(\/|\s|$)/.test(l)) && !inside.created.includes('askalf/a'), inside.calls);
  check('it takes no place in the wave: a cap of 2 still opens PRs in the next two callers',
    inside.created.join() === 'askalf/b,askalf/c' && !inside.r.stdout.includes('left for the next run'), inside.r.stdout + inside.calls);
  check('a caller with no interval is never asked when it last merged a bump',
    !/pr list --repo askalf\/(b|c) --head bot\/redline-pin --state merged/.test(inside.calls), inside.calls);
  const past = run({ MERGED_a: daysAgo(8) });
  check('past its interval the caller is bumped like any other, and counts toward the cap',
    past.r.status === 0 && past.created.join() === 'askalf/a,askalf/b' && past.r.stdout.includes('== askalf/c: left for the next run'), past.r.stdout + past.r.stderr);
  const never = run({});
  check('a caller that never merged a bump PR is bumped', never.r.status === 0 && never.created.join() === 'askalf/a,askalf/b', never.r.stdout + never.r.stderr);
  const urgent = run({ MERGED_a: recent, PACED: 'false', CAP: '0' });
  check('an urgent dispatch bumps every caller, inside its interval or not, without asking when it last merged',
    urgent.r.status === 0 && urgent.created.join() === 'askalf/a,askalf/b,askalf/c' && !urgent.calls.includes('--state merged'), urgent.r.stdout + urgent.r.stderr);
  const unread = run({ MERGED_a: recent, MERGED_FAIL: 'askalf/a' });
  check('a caller whose merged bump PRs cannot be read is bumped, with a warning',
    unread.r.status === 0 && unread.r.stdout.includes('::warning::askalf/a: could not read when its last bump PR merged') && unread.created.join() === 'askalf/a,askalf/b', unread.r.stdout + unread.r.stderr);
  const bad = run({ MERGED_a: recent, MERGED_b: recent, CALLER_INTERVALS: 'askalf/a=seven askalf/b askalf/c=-1 askalf/b=7', CAP: '0' });
  check('a malformed entry is named, ignored, and turns the run red; a well-formed one beside it still holds',
    bad.r.status !== 0 && ['askalf/a=seven', 'askalf/b', 'askalf/c=-1'].every((e) => bad.r.stdout.includes(`::error::CALLER_INTERVALS: ${e} is not owner/name=<days>; it is ignored`))
      && bad.created.join() === 'askalf/a,askalf/c' && bad.r.stdout.includes('== askalf/b: inside its interval'), bad.r.stdout + bad.r.stderr);
  const forked = run({ MERGED_a: recent, MERGED_b: recent, CALLER_INTERVALS_OVERRIDE: 'askalf/b=3' });
  check('a fork\'s REDLINE_CALLER_INTERVALS replaces the list',
    forked.r.status === 0 && forked.created.join() === 'askalf/a,askalf/c' && forked.r.stdout.includes('== askalf/b: inside its interval'), forked.r.stdout + forked.r.stderr);
  const cased = run({ MERGED_a: recent, MERGED_b: recent, CALLER_INTERVALS_OVERRIDE: 'Askalf/B=3' });
  check('an interval names its repository in any case: Askalf/B=3 holds askalf/b, which keeps its own spelling in every request',
    cased.r.status === 0 && cased.created.join() === 'askalf/a,askalf/c' && cased.r.stdout.includes('== askalf/b: inside its interval')
      && cased.calls.includes('pr list --repo askalf/b --head bot/redline-pin --state merged'), cased.r.stdout + cased.r.stderr);
  const full = run({ MERGED_c: recent, MERGED_FAIL: 'askalf/c', CALLER_INTERVALS: 'askalf/c=7', CAP: '1' });
  check('once the wave is full, a later caller with an interval is left for the next run without its history being read',
    full.r.status === 0 && full.created.join() === 'askalf/a' && full.r.stdout.includes('== askalf/c: left for the next run')
      && !full.calls.includes('--state merged') && !full.r.stdout.includes('could not read when its last bump PR merged'), full.r.stdout + full.calls);
  rmSync(d, { recursive: true, force: true });
}
{
  const env = bump.match(/^ {6}CALLER_INTERVALS: (.*)$/m);
  check('askalf/dario takes one bump PR a week, and no other caller has an interval',
    env !== null && env[1].trim() === 'askalf/dario=7', env ? env[1] : 'no CALLER_INTERVALS');
  check('a fork overrides the list through REDLINE_CALLER_INTERVALS, and the bump step reads whether the run is paced from the pick',
    bump.includes('      CALLER_INTERVALS_OVERRIDE: ${{ vars.REDLINE_CALLER_INTERVALS }}\n') && bump.includes('          PACED: ${{ steps.pick.outputs.paced }}\n'));
}

console.log('\n  the pick step skips a commit that only moves pins to this repository');
if (spawnSync('bash', ['-c', 'true']).status !== 0 || process.platform === 'win32' || spawnSync('git', ['--version']).status !== 0) {
  console.log('  skip the pick step run: no POSIX bash or git here');
} else {
  const pickAt = lines.findIndex((l) => l.includes('- name: Pick the commit to pin'));
  const pickRunAt = lines.findIndex((l, i) => i > pickAt && l.trim() === 'run: |');
  const pick = [];
  for (const l of lines.slice(pickRunAt + 1)) { if (l.trim() && !l.startsWith('          ')) break; pick.push(l.slice(10)); }
  // PIN_PATHS as the workflow sets it, read from the file so the test follows it.
  const pinPaths = bump.match(/PIN_PATHS: >-\n((?: {8}\S.*\n)+)/)[1].split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
  const d = mkdtempSync(join(tmpdir(), 'pin-pick-'));
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: d, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (files, msg) => {
    for (const [p, c] of Object.entries(files)) { mkdirSync(join(d, p, '..'), { recursive: true }); writeFileSync(join(d, p), c); }
    git('add', '-A'); git('commit', '-q', '-m', msg);
    return git('rev-parse', 'HEAD');
  };
  const SHA1 = '1'.repeat(40), SHA2 = '2'.repeat(40), SHA3 = '3'.repeat(40);
  const review = (pin, extra = '') => `on:\n  workflow_call:\njobs:\n  r:\n    steps:\n      - uses: ${CHECKOUT_RETRY_ACTION}@${pin} # main 2026-10-20, askalf/ci#1\n      - uses: actions/setup-node@${SHA1} # v7\n${extra}`;
  const callerFile = (pin) => `jobs:\n  review:\n    uses: askalf/ci/.github/workflows/redline-review.yml@${pin} # main\n    with:\n      redline-ref: ${pin}\n`;
  const pickRun = (env = {}) => {
    const out = join(d, '.out'); writeFileSync(out, '');
    const r = spawnSync('bash', ['-c', pick.join('\n')], { cwd: d, encoding: 'utf8',
      env: { ...process.env, PIN_PATHS: pinPaths, GITHUB_REPOSITORY: 'askalf/ci', GITHUB_OUTPUT: out, EVENT: 'workflow_dispatch', WAIT_FOR_QUIET: 'false', QUIET_MINUTES: '60', WAVE_SIZE: '3', ...env } });
    return { r, out: readFileSync(out, 'utf8') };
  };
  git('init', '-q', '-b', 'main');
  // The step masks through the checkout's pin.mjs: the real one sits in the scratch checkout,
  // kept out of its history like the step's output file.
  mkdirSync(join(d, 'scripts', 'redline'), { recursive: true });
  writeFileSync(join(d, 'scripts', 'redline', 'pin.mjs'), readFileSync(fileURLToPath(new URL('./pin.mjs', import.meta.url))));
  writeFileSync(join(d, '.git', 'info', 'exclude'), 'scripts/redline/pin.mjs\n.out\n');
  commit({ 'scripts/redline/review.mjs': 'export const v = 1;\n', '.github/workflows/redline-review.yml': review(SHA1) }, 'root');
  const real = commit({ 'scripts/redline/review.mjs': 'export const v = 2;\n' }, 'redline: a real change');
  // The bump PR in this repository: its own caller and the action pins move, nothing else.
  commit({ '.github/workflows/redline-review.yml': review(SHA2).replace('askalf/ci#1', 'askalf/ci#2'), '.github/workflows/redline.yml': callerFile(SHA2) }, 'ci: bump Redline to askalf/ci@2222222');
  commit({ 'README.md': 'not a path a caller runs\n' }, 'docs');
  // The pre-push review runs in no caller: a change to it alone starts no wave.
  commit({ 'scripts/redline/local.mjs': 'export const local = 1;\n', 'scripts/redline/local.test.mjs': '// test\n' }, 'redline local: a change');
  const first = pickRun();
  const sched = pickRun({ EVENT: 'schedule', QUIET_MINUTES: '0' });
  const quiet = pickRun({ WAIT_FOR_QUIET: 'true', QUIET_MINUTES: '0' });
  check('an urgent dispatch is uncapped and unpaced; a scheduled run and a wait-for-quiet dispatch are capped and paced',
    first.out.includes('cap=0\n') && first.out.includes('paced=false\n')
      && [sched, quiet].every((x) => x.r.status === 0 && x.out.includes('cap=3\n') && x.out.includes('paced=true\n')),
    first.out + sched.out + quiet.out);
  check('the newest commit that changes more than pins is picked, past a bump that moves only this repository\'s pins',
    first.r.status === 0 && first.out.includes(`sha=${real}\n`) && first.r.stdout.includes('skipped ') && first.r.stdout.includes('it changes only the revisions of pins to this repository'),
    first.r.stdout + first.r.stderr + first.out);
  const mixed = commit({ '.github/workflows/redline-review.yml': review(SHA3, '      - run: echo new step\n') }, 'redline-review: a pin and a new step');
  const second = pickRun();
  check('a commit that moves a pin and changes another line is a change and is picked',
    second.r.status === 0 && second.out.includes(`sha=${mixed}\n`), second.r.stdout + second.r.stderr + second.out);
  const other = commit({ '.github/workflows/redline-review.yml': review(SHA3, '      - run: echo new step\n').replace(`actions/setup-node@${SHA1}`, `actions/setup-node@${SHA2}`) }, 'build(deps): bump actions/setup-node');
  const third = pickRun();
  check('a pin to another repository is a change: it alters what a caller runs',
    third.r.status === 0 && third.out.includes(`sha=${other}\n`), third.r.stdout + third.r.stderr + third.out);
  // Only the revision and its note are masked: the rest of a pinned line still has to match.
  const cur = review(SHA3, '      - run: echo new step\n').replace(`actions/setup-node@${SHA1}`, `actions/setup-node@${SHA2}`);
  const swapped = cur.replace(`${CHECKOUT_RETRY_ACTION}@${SHA3}`, `${DRIFT_REPORT_ACTION}@${SHA3}`);
  const pathChange = commit({ '.github/workflows/redline-review.yml': swapped }, 'redline-review: a pinned step calls another action');
  const bumped = swapped.replace(`${DRIFT_REPORT_ACTION}@${SHA3} # main 2026-10-20, askalf/ci#1`, `${DRIFT_REPORT_ACTION}@${SHA1} # main 2026-10-22, askalf/ci#9`);
  commit({ '.github/workflows/redline-review.yml': bumped }, 'ci: bump Redline to askalf/ci@1111111');
  const fourth = pickRun();
  check('a commit that changes which action a pinned line calls is a change, though the revision stays',
    fourth.r.status === 0 && fourth.out.includes(`sha=${pathChange}\n`) && fourth.r.stdout.includes('skipped '), fourth.r.stdout + fourth.r.stderr + fourth.out);
  const indent = commit({ '.github/workflows/redline-review.yml': bumped.replace(`      - uses: ${DRIFT_REPORT_ACTION}@`, `        - uses: ${DRIFT_REPORT_ACTION}@`) }, 'redline-review: a pinned line moves');
  const fifth = pickRun();
  check('a commit that changes the indentation of a pinned line is a change',
    fifth.r.status === 0 && fifth.out.includes(`sha=${indent}\n`), fifth.r.stdout + fifth.r.stderr + fifth.out);
  // An owner whose name ends like this repository's is another repository: its pin is not masked.
  const lookalike = `notaskalf/ci/actions/checkout-with-retry`;
  const withLookalike = bumped.replace(`      - run: echo new step\n`, `      - uses: ${lookalike}@${SHA1} # theirs\n      - run: echo new step\n`);
  commit({ '.github/workflows/redline-review.yml': withLookalike }, 'redline-review: a step from another owner');
  const lookalikeBump = commit({ '.github/workflows/redline-review.yml': withLookalike.replace(`${lookalike}@${SHA1}`, `${lookalike}@${SHA2}`) }, 'build(deps): bump notaskalf/ci');
  const sixth = pickRun();
  check('a pin whose owner only ends like this repository\'s is another repository\'s: moving it is a change',
    sixth.r.status === 0 && sixth.out.includes(`sha=${lookalikeBump}\n`), sixth.r.stdout + sixth.r.stderr + sixth.out);
  rmSync(d, { recursive: true, force: true });
}

// The job's limit against the longest list a run takes. A dispatch without wait-for-quiet bumps
// every caller in one run, so the limit must cover them all at the measured rate. It was set when
// the list was short and was not raised as the list grew, until a forced run was cancelled partway
// through. The list is in settings now, so the workflow states the most callers a run takes
// (CALLER_LIMIT), the bump step refuses a longer list, and this holds the limit to that number.
{
  const PER_CALLER_S = 70; // measured 2026-11-02: nine callers in 9.5 minutes
  const HEADROOM = 1.25;
  const most = Number(/^ {6}CALLER_LIMIT: (\d+)\s*$/m.exec(bump)?.[1] ?? 0);
  const jobAt = lines.findIndex((l) => l === '  bump:');
  const limitLine = jobAt < 0 ? null : lines.slice(jobAt + 1).find((l) => /^ {4}timeout-minutes: \d+\s*$/.test(l));
  const limitS = limitLine ? Number(limitLine.trim().split(/\s+/)[1]) * 60 : 0;
  check('CALLER_LIMIT and the bump job limit are read from the workflow', most > 0 && limitS > 0, `most=${most} limit=${limitS}s`);
  const needS = Math.ceil(most * PER_CALLER_S * HEADROOM);
  check(`a forced run fits the limit: ${most} callers at ${PER_CALLER_S} s each with ${HEADROOM}x room need ${needS} s of ${limitS} s`,
    needS <= limitS, `raise timeout-minutes on the bump job to at least ${Math.ceil(needS / 60)}, or lower CALLER_LIMIT`);
  check('CALLERS is set from the secret or the variable REDLINE_CALLERS, and the folded list it replaced is gone',
    /^ {6}CALLERS: \$\{\{ secrets\.REDLINE_CALLERS \|\| vars\.REDLINE_CALLERS \}\}\s*$/m.test(bump) && !/^ {6}CALLERS: >-/m.test(bump));
  // The App token the job mints lasts an hour; a run past it would fail its last writes.
  check(`the limit stays inside the App token's hour: ${limitS} s`, limitS < 3600,
    'a run this long outlives its token: split the wave over two runs instead');
}

console.log('\n  the token: the pin bump App, and no long-lived token');
{
  const steps = bump.split(/\n      - /).slice(1);
  const named = (n) => steps.find((x) => x.startsWith(`name: ${n}\n`)) ?? '';
  const mint = named("Mint the pin bump App's token");
  check('the App step runs only once its client id is set, before the token check',
    mint.includes("if: vars.REDLINE_PIN_BUMP_CLIENT_ID != ''\n") && steps.indexOf(mint) >= 0 && steps.indexOf(mint) < steps.indexOf(named('Check for the token')));
  check('it is create-github-app-token pinned by full sha, with the client id and the key from settings',
    /\n {8}uses: actions\/create-github-app-token@[0-9a-f]{40} # v\d/.test(mint) && mint.includes('client-id: ${{ vars.REDLINE_PIN_BUMP_CLIENT_ID }}\n')
    && mint.includes('private-key: ${{ secrets.REDLINE_PIN_BUMP_APP_KEY }}\n') && mint.includes('owner: ${{ github.repository_owner }}\n'));
  const perms = [...mint.matchAll(/\n {10}permission-([a-z-]+): (\w+)/g)].map((m) => `${m[1]}=${m[2]}`);
  check('its token is narrowed to the three permissions the bump writes with', perms.join(' ') === 'contents=write pull-requests=write workflows=write', perms.join(' '));
  const uses = [...bump.matchAll(/^ +(?:TOKEN|GH_TOKEN): (\$\{\{.*\}\})$/gm)].map((m) => m[1]);
  check('the guard and the bump both take the App token and nothing else: no fine-grained token remains',
    uses.length === 2 && uses.every((u) => u === '${{ steps.app.outputs.token }}') && !/REDLINE_PIN_BUMP_TOKEN/.test(bump), uses.join(' | '));
}

console.log(`\n  ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
