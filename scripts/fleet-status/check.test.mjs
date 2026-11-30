// Tests for check.mjs: the expression evaluator, the refresh-list rule, and the whole check over
// test-fixtures/caller (a caller that passes), then over copies of it with one thing broken each.
// Run: node scripts/fleet-status/check.test.mjs

import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkCaller, condOf, triggersOf, evalExpr, evalIf, homeOf, jobsOf, misfits, onlyStep, Other, uncomment, UNKNOWN, workflowRunList, yamlGaps } from './check.mjs';

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) { console.log(`  ok   ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail ? `\n${detail}` : ''}`); fail++; }
}

const FIXTURE = fileURLToPath(new URL('./test-fixtures/caller', import.meta.url));
/** `keys` matrix keys of `values` values each, as block lines: values ** keys combinations. */
const bigMatrix = (keys, values) => Array.from({ length: keys }, (_, i) => `        k${i}: [${Array.from({ length: values }, (_, j) => j).join(', ')}]`).join('\n');
const failing = (results) => results.filter((r) => !r.ok).map((r) => r.name);
const scratch = [];
/** A copy of the fixture with `edit(file, text)` applied to the named files. */
function variant(edits) {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-status-check-'));
  scratch.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  for (const [f, edit] of Object.entries(edits)) {
    if (edit === null) { rmSync(join(dir, f)); continue; }
    let y = '';
    try { y = readFileSync(join(dir, f), 'utf8'); } catch { /* a new file */ }
    const out = edit(y);
    if (out === y) throw new Error(`the edit to ${f} changed nothing`);
    writeFileSync(join(dir, f), out);
  }
  return dir;
}
/** The names that fail on a variant; each case expects exactly one rule to catch it. */
const caught = (edits, opts) => failing(checkCaller(variant(edits), opts));

console.log('\n  the evaluator');
check('reads literals, paths and functions',
  evalIf("contains(fromJSON('[\"a\",\"b\"]'), x.y[0]) && x.z == null && 'A' == 'a'", { x: { y: ['B'] } })
  && !evalIf("x.y != 'q' && x.y == 'q'", { x: { y: 'q' } }));
{
  // The fuzzer's crash of 2026-11-13 (askalf/ci run 43463587459): `__proto__(...)` passed the
  // function check through Object.prototype and threw a TypeError calling it.
  const plainError = (src, ctx, opts, msg) => {
    try { evalExpr(src, ctx, opts); return false; } catch (e) { return e.constructor === Error && msg.test(e.message); }
  };
  check('a name on Object.prototype is no function: a plain Error, never a TypeError or a built-in',
    ['__proto__', 'toString', 'constructor', 'hasOwnProperty', 'valueOf'].every((f) =>
      plainError(`${f}('x')`, {}, {}, /^unknown function /)
      && plainError(`${f}(a.b)`, { a: { b: 1 } }, { trusted: ['x'] }, /^unknown function /)));
  check('a context or a property named after Object.prototype reads as missing',
    evalExpr('constructor', {}) === null && evalExpr('toString', {}) === null
    && evalExpr('x.constructor', { x: {} }) === null && evalExpr("x['__proto__']", { x: {} }) === null
    && evalExpr('x.toString.name', { x: { a: 1 } }) === null
    && plainError('constructor', {}, { strict: true }, /^unknown context constructor$/)
    && plainError('matrix.constructor', { matrix: { os: 'a' } }, { strict: true }, /^unknown matrix\.constructor$/));
  check('own properties still read, strings and arrays included',
    evalExpr('x.y', { x: { y: 'v' } }) === 'v' && evalExpr('x.y[1]', { x: { y: ['a', 'b'] } }) === 'b'
    && evalExpr('x.y.length', { x: { y: 'abc' } }) === 3 && evalExpr('x.n', { x: { n: null } }) === null);
  const gh = { github: { event: { constructor: 'own' } } };
  check('trusted: a github property named after Object.prototype is UNKNOWN unless the caller supplied it',
    evalExpr('github.constructor', { github: {} }, { trusted: ['x'] }) === UNKNOWN
    && evalExpr('github.event.constructor', gh, { trusted: ['constructor'] }) === 'own');
}
{
  const repo = new Other(['askalf/example'], { repo: true });
  const login = new Other(['dependabot[bot]']);
  const ctx = { r: repo, s: repo, l: login };
  check('a value known by what it is not settles only against itself and what it excludes',
    evalExpr("r == 'ASKALF/example'", ctx) === false && evalExpr("r == 'someone/example'", ctx) === UNKNOWN
    && evalExpr('r == s', ctx) === true && evalExpr('r == null', ctx) === false
    && evalExpr("l != 'dependabot[bot]'", ctx) === true && evalExpr("l == 'contributor'", ctx) === UNKNOWN
    && evalExpr('l == 0', ctx) === UNKNOWN && evalExpr("startsWith(l, 'a')", ctx) === UNKNOWN && evalExpr('l.x', ctx) === UNKNOWN);
}
{
  const inside = 'name: x # c\non:\n  push:\n    branches:\n    - main\n  workflow_run:\n    workflows: [a, \'b c\',\n                "d"]\njobs:\n  a:\n    name: --help smoke\n    if: >-\n      a ==\n      b\n    runs-on: [self-hosted, x-exec]\n    steps:\n      -\n        run: |\n          echo a: b\n\n          echo # c\n      - with: {}\n';
  check('a workflow in the YAML subset has no gaps', yamlGaps(inside).length === 0);
  const gap = (s) => String(yamlGaps(s)[0]);
  check('each shape outside the YAML subset is a gap, from its first line',
    gap("'on':\n  push:\n") === '1' && gap('a: b\n  c\n') === '2' && gap("a: 'b\n  c'\n") === '1'
    && gap('a: &x b\n') === '1' && gap('a: *x\n') === '1' && gap('a: !t b\n') === '1' && gap('---\na: b\n') === '1'
    && gap('a:\n\tb: c\n') === '2' && gap('a: b: c\n') === '1' && gap('a: [b,\n  {c: d}]\n') === '1'
    && gap('a: [b,\nc]\n') === '1' && gap('? a\n: b\n') === '1' && gap('- a\n  b\n') === '2'
    && gap("- { run: 'echo' }\n") === '1' && gap('a: { b: c }\n') === '1' && gap('a: [b, [c]]\n') === '1'
    && gap('on: ["pull\\u005frequest"]\n') === '1' && gap('a: "b\\"c"\n') === '1' && gap("a: 'b''c'\n") === '1'
    && gap("a: ['b''c']\n") === '1' && gap('a: [b: c]\n') === '1');
}
check('&& and || return operands, as Actions does', evalIf("(x && 'ubuntu-latest' || 'ours') == 'ours'", { x: false }));
check('mixed types compare as numbers, as Actions does',
  evalIf("null == ''", {}) && evalIf('false == 0', {}) && evalIf("'1' == 1", {}) && evalIf("true == '1'", {})
  && !evalIf("'a' == 0", {}) && !evalIf("'a' == null", {}) && evalIf("'' == false", {}) && evalIf('null == null', {}));
check('an array equals only itself', !evalIf("fromJSON('[]') == fromJSON('[]')", {}));
check('startsWith compares case-insensitively', evalIf("startsWith(x, '## verification')", { x: '## Verification at abc' }));
let threw = false;
try { evalIf("unknownFn(x)", {}); } catch { threw = true; }
check('an unknown function throws instead of reading as false', threw);

console.log('\n  fields a fork chooses are unknown');
{
  const fork = { github: { repository: 'askalf/example', event_name: 'pull_request', event: { pull_request: { title: 'safe', draft: false, head: { repo: { full_name: 'x/example' } }, user: { login: 'x' } } } } };
  check('a fork\'s title is unknown, not its value', condOf("contains(github.event.pull_request.title, 'safe')", fork) === UNKNOWN);
  check('false && unknown is false', condOf("github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.draft == false", fork) === false);
  check('true || unknown is true', condOf("github.event.pull_request.user.login == 'x' || github.event.pull_request.title == 'y'", fork) === true);
  check('!unknown is unknown, and so is a function of it', condOf('!github.event.pull_request.draft', fork) === UNKNOWN && condOf("startsWith(github.event.pull_request.head.ref, 'a')", fork) === UNKNOWN);
  check('vars and inputs are unknown', condOf("vars.TRUSTED == 'yes'", fork) === UNKNOWN && condOf('inputs.go', fork) === UNKNOWN);
  check('unknown || true is truthy but not the value true, and unknown && false falsy but not false',
    condOf('github.event.pull_request.title || true', fork) === true && condOf('github.event.pull_request.title && false', fork) === false
    && condOf('(github.event.pull_request.title || true) == false', fork) === UNKNOWN
    && condOf('(github.event.pull_request.title && false) == 0', fork) === UNKNOWN
    && condOf('!(github.event.pull_request.title || true)', fork) === false
    && condOf("(github.event.pull_request.title || true) && github.repository == 'other/repo'", fork) === false);
  check('the head repository and the author are read', condOf("github.event.pull_request.head.repo.full_name == 'x/example' && github.event.pull_request.user.login == 'x'", fork) === true);
  check('the evaluator without trusted paths reads every value', evalExpr('github.event.pull_request.title', fork) === 'safe');
}

console.log('\n  the refresh list');
const onPr = (name) => `name: ${name}\non:\n  pull_request:\n    types: [opened]\njobs: {}\n`;
const onTarget = (name) => `name: ${name}\non:\n  pull_request_target:\njobs: {}\n`;
const onPush = (name) => `name: ${name}\non:\n  push:\n  # pull_request: is off\njobs: {}\n`;
check('no list: a pull_request workflow beside it is not a misfit', misfits(null, [['review', onPr('review')], ['pulse', onPr('pulse')]]).length === 0);
check('a list must name every pull_request workflow', misfits(['review'], [['review', onPr('review')], ['pulse', onPr('pulse')]]).join() === 'pulse');
check('a list must name a pull_request_target workflow too', misfits(['review'], [['review', onPr('review')], ['triage', onTarget('triage')]]).join() === 'triage');
check('a push workflow, or a commented-out trigger, need not be listed', misfits([], [['deploy', onPush('deploy')]]).length === 0);
check('a list is read from the yaml', String(workflowRunList("on:\n  workflow_run:\n    workflows: [\"ci\", 'review']\n    types: [completed]\n")) === 'ci,review');

console.log('\n  an action path is matched literally');
{
  /** A last job whose one step uses `path` at a full sha, with one input. */
  const stepOf = (path) => `jobs:\n  s:\n    steps:\n      - uses: ${path}@${'0'.repeat(40)}\n        with:\n          x: '1'\n`;
  const literal = (path) => { try { return onlyStep(stepOf(path), path, ['x']); } catch { return 'threw'; } };
  const nearMiss = (seen, path) => { try { return onlyStep(stepOf(seen), path, ['x']); } catch { return 'threw'; } };
  check('a path holding a quantifier matches itself and not what the quantifier would read',
    literal('owner/repo/actions/a+b') === true && nearMiss('owner/repo/actions/aaab', 'owner/repo/actions/a+b') === false);
  check('a path holding brackets matches itself and not the class they would form',
    literal('owner/repo/actions/[x]') === true && nearMiss('owner/repo/actions/x', 'owner/repo/actions/[x]') === false);
  check('a path holding a backslash matches itself and not the escape it would form',
    literal('owner/repo/actions/a\\d') === true && nearMiss('owner/repo/actions/a1', 'owner/repo/actions/a\\d') === false);
  check('a path holding an unbalanced parenthesis matches itself instead of throwing',
    literal('owner/repo/actions/a(b') === true && nearMiss('owner/repo/actions/ab', 'owner/repo/actions/a(b') === false);
}

console.log('\n  the fixture passes');
{
  const results = checkCaller(FIXTURE);
  check('every check passes on the fixture', failing(results).length === 0, failing(results).join('\n'));
  check('the fixture exercises the matrix rule', results.some((r) => r.name.includes('Windows and macOS')));
  // The fixture is the caller to copy, so it is run here against the events GitHub sends, read
  // from run records (askalf/dario, 2026-11-29). A fork PR's pull_request_review run is filed
  // under the base repository with no pull request listed, and the verdict post is a workflow_run
  // run on the default branch. check.mjs holds a caller on the new triggers to both; only a caller
  // still on the earlier triggers is exempt, until its pin carries the script that reads such a run.
  // The condition is read with jobsOf, as the checker reads a folded if:, from the file as checked
  // out with either line ending.
  const lf = readFileSync(join(FIXTURE, 'fleet-status.yml'), 'utf8').replace(/\r\n/g, '\n');
  const HOME = 'askalf/example';
  check('the fixture subscribes to the verdict post and the review relay finishing',
    ['Redline post', 'Fleet review relay'].every((w) => workflowRunList(lf).includes(w))
    && /^name: Redline post$/m.test(readFileSync(join(FIXTURE, 'redline-post.yml'), 'utf8')));
  for (const [ending, own] of [['LF', lf], ['CRLF', lf.replace(/\n/g, '\r\n')]]) {
    const cond = jobsOf(own).find((j) => j.id === 'status')?.cond ?? '';
    const onRun = (event, headRepo, prs, head_branch) => evalIf(cond, { github: { repository: HOME, event_name: 'workflow_run',
      event: { workflow_run: { event, head_branch, head_repository: { full_name: headRepo }, pull_requests: prs } } } });
    check(`${ending}: the status job's if: is read whole`, cond.startsWith("(github.event_name == 'issue_comment'") && cond.endsWith("github.event.label.name == 'verified'))"));
    check(`${ending}: the fixture's job runs when the verdict post finishes: a workflow_run run on the default branch, no PR listed`,
      onRun('workflow_run', HOME, [], 'main') === true);
    check(`${ending}: the fixture's job runs when a fork PR's review relay finishes: filed under this repository, no PR listed`,
      onRun('pull_request_review', HOME, [], 'fix/typo') === true);
    check(`${ending}: the fixture's job does not run for a same-repo PR's relay, a dispatched review, or a push finishing`,
      !onRun('pull_request_review', HOME, [{ number: 7 }], 'feat/x') && !onRun('workflow_dispatch', HOME, [], 'main') && !onRun('push', HOME, [], 'main'));
    check(`${ending}: the fixture's job still runs for a fork's CI and a same-repo PR's CI, and not for same-repo CI with no PR`,
      onRun('pull_request', 'contributor/example', [], 'fix/typo') === true && onRun('pull_request', HOME, [{ number: 7 }], 'feat/x') === true
      && !onRun('pull_request', HOME, [], 'feat/x'));
  }
  check('the home and label are read from the status job', JSON.stringify(homeOf(readFileSync(join(FIXTURE, 'fleet-status.yml'), 'utf8'))) === '{"home":"askalf/example","label":"example-exec"}');
  const crlf = variant(Object.fromEntries(['fleet-status.yml', 'fleet-review-relay.yml', 'ci.yml'].map((f) => [f, (y) => y.replace(/\n/g, '\r\n')])));
  check('a CRLF checkout passes the same', failing(checkCaller(crlf)).length === 0, failing(checkCaller(crlf)).join('\n'));
  const none = variant({ 'fleet-status.yml': (y) => y.replace('  cancel-in-progress: false\n', '') });
  check('no cancel-in-progress line at all passes (the default is false)', failing(checkCaller(none)).length === 0, failing(checkCaller(none)).join('\n'));
  const commented = variant({ 'fleet-status.yml': (y) => y.replace('cancel-in-progress: false', 'cancel-in-progress: false # a running status job finishes') });
  const row = variant({ 'fleet-status.yml': (y) => y.replace('fromJSON(\'["self-hosted","example-exec"]\')', 'fromJSON(\'["self-hosted","fleet-status"]\')') });
  check('the status job on the fleet status row passes, and every other workflow keeps the exec label', failing(checkCaller(row)).length === 0, failing(checkCaller(row)).join('\n'));
  check('the status row label is read from the status job', homeOf(readFileSync(join(row, 'fleet-status.yml'), 'utf8'))?.label === 'fleet-status');
  const release = variant({ 'release.yml': () => "name: release\non:\n  push:\njobs:\n  r:\n    runs-on: ${{ github.repository == 'askalf/example' && fromJSON('[\"self-hosted\",\"fleet-status\"]') || 'ubuntu-latest' }}\n    steps:\n      - run: echo\n" });
  check('a workflow listed as repository-only still may not use the fleet status row',
    failing(checkCaller(release, { repoOnly: ['fleet-status.yml', 'fleet-status-backfill.yml', 'release.yml'] })).some((n) => /not: release\.yml r: fleet-status/.test(n)));
  // A repository named fleet owns fleet-* labels by its name, but not the status row's.
  const toFleet = (y) => y.replaceAll('askalf/example', 'askalf/fleet').replaceAll('example-exec', 'fleet-exec');
  const renamed = Object.fromEntries(readdirSync(FIXTURE).filter((f) => toFleet(readFileSync(join(FIXTURE, f), 'utf8')) !== readFileSync(join(FIXTURE, f), 'utf8')).map((f) => [f, toFleet]));
  const fleet = variant(renamed);
  check('the fixture renamed to askalf/fleet passes', failing(checkCaller(fleet)).length === 0, failing(checkCaller(fleet)).join('\n'));
  const fleetPr = variant({ ...renamed, 'ci.yml': (y) => toFleet(y).replace('fromJSON(\'["self-hosted","fleet-exec"]\') }}\n    steps:\n      - run: echo test', 'fromJSON(\'["self-hosted","fleet-status"]\') }}\n    steps:\n      - run: echo test') });
  check('in askalf/fleet, the fleet status row on a PR-code job still fails',
    failing(checkCaller(fleetPr)).some((n) => /not: ci\.yml test: fleet-status/.test(n)));
  check('cancel-in-progress: false with a trailing comment passes', failing(checkCaller(commented)).length === 0, failing(checkCaller(commented)).join('\n'));
}

console.log('\n  jobs are read one at a time');
/** One job, appended under a workflow's jobs:. `head` is its if: and runs-on lines. */
const job = (id, head) => `\n  ${id}:\n${head}    steps:\n      - run: echo ${id}\n`;
{
  const y = `name: x\non:\n  pull_request:\njobs:\n  a:\n    if: >-\n      startsWith(github.event.comment.body, '## Verification at') &&\n      github.repository == 'askalf/example'\n    runs-on: [self-hosted, 'example-exec'] # ours\n    steps:\n      - run: echo\n  b:\n    if: github.event_name == 'push' # a comment\n    runs-on:\n      - self-hosted\n      - "example-build"\n  c:\n    uses: ./.github/workflows/called.yml\n  d:\n    runs-on: \${{ matrix.os }}\n`;
  const [a, b, c, d] = jobsOf(y);
  check('a folded if: keeps its # and joins its lines', a.cond === "startsWith(github.event.comment.body, '## Verification at') && github.repository == 'askalf/example'");
  check('a flow list drops quotes and the comment', a.labels.join() === 'self-hosted,example-exec' && a.expr === null);
  check('a plain if: drops its comment; a block list is read', b.cond === "github.event_name == 'push'" && b.labels.join() === 'self-hosted,example-build');
  check('a reusable-workflow job has no runs-on', !c.hasRunsOn);
  check('an expression is kept as one', d.expr === 'matrix.os' && d.labels.length === 0);
  const withMatrix = (m) => jobsOf(`jobs:\n  m:\n    strategy:\n      matrix:\n${m}\n    runs-on: \${{ matrix.k0 }}\n`)[0];
  check('a matrix of exactly 256 combinations is expanded', withMatrix(bigMatrix(4, 4)).combos.length === 256);
  const merged = withMatrix(`${bigMatrix(4, 4)}\n        include:\n          - extra: x`).combos;
  check('256 base combinations and an include entry that merges into them are still expanded, with the extra key', merged.length > 256 && merged.some((c) => c.extra === 'x' && c.k0 === 0));
  const entries = Array.from({ length: 257 }, (_, i) => `          - extra: v${i}`).join('\n');
  check('an include list longer than 256 is read as unreadable', withMatrix(`        k0: [0]\n        include:\n${entries}`).combos.length === 1);
  check('a matrix of 257 is read as unreadable, without expanding it', withMatrix(bigMatrix(1, 257)).combos.length === 1 && withMatrix(bigMatrix(12, 6)).combos.length === 1);
  check('a # inside quotes is not a comment', uncomment("x == '## a' # b") === "x == '## a'");
}
{
  const ok = (head) => failing(checkCaller(variant({ 'ci.yml': (y) => `${y}${job('extra', head)}` })));
  check('a literal job on pull requests that keeps fork PRs and Dependabot out passes',
    ok("    if: github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login != 'dependabot[bot]' && github.repository == 'askalf/example'\n    runs-on: [self-hosted, example-exec]\n").length === 0);
  check('a literal job that reads failure() beside a guard that keeps forks out passes',
    ok("    needs: test\n    if: failure() && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login != 'dependabot[bot]' && github.repository == 'askalf/example'\n    runs-on: [self-hosted, example-exec]\n").length === 0);
  check('a literal job on pull requests that reads the draft flag beside the head repository passes',
    ok("    if: >-\n      github.event_name == 'workflow_dispatch' ||\n      (github.event.pull_request.draft == false &&\n       github.event.pull_request.head.repo.full_name == github.repository &&\n       github.event.pull_request.user.login != 'dependabot[bot]')\n    runs-on: [self-hosted, example-exec]\n").length === 0);
  check('an include that adds a Windows entry to the own-code expression passes', failing(checkCaller(variant({ 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        os: [ubuntu-latest]\n        node: [20, 22]\n        include:\n          - os: windows-latest\n            node: 22\n    runs-on: \${{ matrix.os != 'ubuntu-latest' && matrix.os || ((github.repository != 'askalf/example' || github.event.pull_request && (github.event.pull_request.head.repo.full_name != github.repository || github.event.pull_request.user.login == 'dependabot[bot]')) && 'ubuntu-latest' || fromJSON('[\"self-hosted\",\"example-exec\"]')) }}\n    steps:\n      - run: echo\n` }))).length === 0);
  check('a workflow at four-space indentation, guarded, passes', failing(checkCaller(variant({ 'wide.yml': () => "name: wide\non:\n  schedule:\n    - cron: '0 3 * * *'\njobs: # nightly\n    w:\n        if: github.repository == 'askalf/example'\n        runs-on: [self-hosted, example-exec]\n        steps:\n            - run: echo\n" }))).length === 0);
  check('a matrix of GitHub\'s runners read through an expression passes', failing(checkCaller(variant({ 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        runner:\n          - ubuntu-latest\n          - windows-latest\n    runs-on: \${{ matrix.runner }}\n    steps:\n      - run: echo\n` }))).length === 0);
  check('this repository\'s other label (example-build) is its own', failing(checkCaller(variant({ 'nightly.yml': () => `name: nightly\non:\n  schedule:\n    - cron: '0 3 * * *'\njobs:\n${job('n', "    if: github.repository == 'askalf/example'\n    runs-on: [self-hosted, example-build]\n")}` }))).length === 0);
}

console.log('\n  each break is caught');
const STATUS = 'fleet-status.yml';
const cases = [
  ['a pull_request workflow missing from the refresh list', { 'lint.yml': () => onPr('lint') }, /are all listed \(missing: lint\)/],
  ['a fork pull_request let into the job', { [STATUS]: (y) => y.replace("github.event.pull_request.head.repo.full_name == github.repository &&\n", "true &&\n") }, /fork's pull_request event does not run/],
  ['any label event let in', { [STATUS]: (y) => y.replace("(!contains(fromJSON('[\"labeled\",\"unlabeled\"]'), github.event.action) ||", "(true ||") }, /any other label added or removed does not run it/],
  ['the verified label kept out', { [STATUS]: (y) => y.replace("github.event.label.name == 'verified'))", "github.event.label.name == 'checked'))") }, /the verified label added or removed runs it/],
  ['any comment let in', { [STATUS]: (y) => y.replace("(startsWith(github.event.comment.body, '## Verification at') ||", "(true ||") }, /any other comment does not run it/],
  ['a checkout step in the status job', { [STATUS]: (y) => y.replace('    steps:\n', '    steps:\n      - uses: actions/checkout@0000000000000000000000000000000000000000\n') }, /no other action/],
  ['a run step in the status job', { [STATUS]: (y) => `${y}      - run: node x.mjs\n` }, /has no run step/],
  ['the action at a branch, not a sha', { [STATUS]: (y) => y.replace(/fleet-status@[0-9a-f]{40}/, 'fleet-status@main') }, /at a full commit sha, and no other action/],
  ['the fork path without the head branch', { [STATUS]: (y) => y.replace(/\n {10}head-branch: .*/, '') }, /head repo and branch/],
  ['a step reading the PR head sha', { [STATUS]: (y) => y.replace('          head-branch:', '          sha: ${{ github.event.pull_request.head.sha }}\n          head-branch:') }, /PR head ref or sha/],
  ['cancel-in-progress on every run, as an expression', { [STATUS]: (y) => y.replace('cancel-in-progress: false', 'cancel-in-progress: ${{ true }}') }, /no run is cancelled/],
  ['cancel-in-progress on every run, literal', { [STATUS]: (y) => y.replace('cancel-in-progress: false', 'cancel-in-progress: true') }, /no run is cancelled/],
  ['cancel-in-progress on pull_request runs', { [STATUS]: (y) => y.replace('cancel-in-progress: false', "cancel-in-progress: ${{ github.event_name == 'pull_request' }}") }, /no run is cancelled/],
  ['the older line that cancelled a workflow_run run (every caller moved on 2026-10-25)', { [STATUS]: (y) => y.replace('cancel-in-progress: false', "cancel-in-progress: ${{ github.event_name == 'workflow_run' }}") }, /no run is cancelled/],
  ['a second job in fleet-status.yml', { [STATUS]: (y) => `${y}  extra:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n` }, /runs only the status job/],
  ['another repository\'s exec label on the status job', { [STATUS]: (y) => y.replace('fromJSON(\'["self-hosted","example-exec"]\')', 'fromJSON(\'["self-hosted","other-exec"]\')') }, /the status job's runner label is the repository's own \(other-exec\)/],
  ['the fleet status row on a job that runs PR code', { 'ci.yml': (y) => y.replace('fromJSON(\'["self-hosted","example-exec"]\') }}\n    steps:\n      - run: echo test', 'fromJSON(\'["self-hosted","fleet-status"]\') }}\n    steps:\n      - run: echo test') }, /this repository's own \(not: ci\.yml test: fleet-status\)/],
  ['the fleet status row as a literal label outside the status workflows', { 'ci.yml': (y) => `${y}${job('extra', "    if: github.repository == 'askalf/example'\n    runs-on: [self-hosted, fleet-status]\n")}` }, /this repository's own \(not: ci\.yml extra: fleet-status\)/],
  ['another repository\'s runner label', { 'ci.yml': (y) => y.replace('fromJSON(\'["self-hosted","example-exec"]\') }}\n    steps:\n      - run: echo test', 'fromJSON(\'["self-hosted","other-exec"]\') }}\n    steps:\n      - run: echo test') }, /this repository's own \(not: ci\.yml test: other-exec\)/],
  ['another repository\'s label in a quoted flow list', { 'ci.yml': (y) => `${y}${job('extra', "    runs-on: ['self-hosted', 'other-exec']\n")}` }, /this repository's own \(not: ci\.yml extra: other-exec\)/],
  ['another repository\'s label in a block list', { 'ci.yml': (y) => `${y}${job('extra', '    runs-on:\n      - self-hosted\n      - other-exec\n')}` }, /this repository's own \(not: ci\.yml extra: other-exec\)/],
  ['another repository\'s label under labels:', { 'ci.yml': (y) => `${y}${job('extra', '    runs-on:\n      group: ours\n      labels: [self-hosted, other-exec]\n')}` }, /this repository's own \(not: ci\.yml extra: other-exec\)/],
  ['a fork repository sent to our runners', { 'ci.yml': (y) => y.replace("(github.repository != 'askalf/example' || github.event.pull_request", '(github.event.pull_request') }, /ci\.yml test: in a fork repository every event runs on GitHub's|not: ci\.yml test: <unreadable>/],
  ['Dependabot sent to our runners', { 'ci.yml': (y) => y.replace(" || github.event.pull_request.user.login == 'dependabot[bot]')) && 'ubuntu-latest' || fromJSON('[\"self-hosted\",\"example-exec\"]') }}\n    steps:\n      - run: echo test", ")) && 'ubuntu-latest' || fromJSON('[\"self-hosted\",\"example-exec\"]') }}\n    steps:\n      - run: echo test") }, /ci\.yml test: a Dependabot PR runs on GitHub's/],
  ['the repository-only expression on a PR job', { 'ci.yml': (y) => y.replace(/runs-on: \$\{\{ \(github\.repository != 'askalf\/example' .*\n    steps:\n      - run: echo test/, "runs-on: ${{ github.repository == 'askalf/example' && fromJSON('[\"self-hosted\",\"example-exec\"]') || 'ubuntu-latest' }}\n    steps:\n      - run: echo test") }, /ci\.yml test: only a job that never runs PR code uses it/],
  ['a literal label with no if:', { 'deploy.yml': () => `name: deploy\non:\n  push:\njobs:\n${job('d', '    runs-on: [self-hosted, example-exec]\n')}` }, /deploy\.yml d: a literal self-hosted job's if: keeps forks off/],
  ['a literal job unguarded while another job in the file is guarded', { 'ci.yml': (y) => `${y}${job('guarded', '    if: github.repository == \'askalf/example\'\n    runs-on: ubuntu-latest\n')}${job('open', '    runs-on: [self-hosted, example-exec]\n')}` }, /ci\.yml open: a literal self-hosted job's if: keeps forks, fork PRs and Dependabot PRs off/],
  ['a literal job on pull requests guarded by the repository alone', { 'ci.yml': (y) => `${y}${job('pr', "    if: github.repository == 'askalf/example'\n    runs-on: [self-hosted, example-exec]\n")}` }, /ci\.yml pr: a literal self-hosted job's if: keeps forks, fork PRs and Dependabot PRs off/],
  ['a literal job that keeps fork PRs out but lets Dependabot in', { 'ci.yml': (y) => `${y}${job('pr', '    if: github.event.pull_request.head.repo.full_name == github.repository\n    runs-on: [self-hosted, example-exec]\n')}` }, /ci\.yml pr: a literal self-hosted job's if:/],
  ['a bare self-hosted label with no if:', { 'deploy.yml': () => `name: deploy\non:\n  schedule:\n    - cron: '0 * * * *'\njobs:\n${job('d', '    runs-on: self-hosted\n')}` }, /deploy\.yml d: a literal self-hosted job's if:/],
  ['a comment on jobs: hiding an unguarded foreign runner', { 'ci.yml': (y) => `${y.replace(/^jobs:$/m, 'jobs: # build jobs')}${job('extra', '    runs-on: [self-hosted, other-exec]\n')}` }, /not: ci\.yml extra: other-exec/],
  ['four-space jobs hiding an unguarded foreign runner', { 'wide.yml': () => 'name: wide\non:\n  pull_request:\njobs:\n    w:\n        runs-on: [self-hosted, other-exec]\n        steps:\n            - run: echo\n' }, /not: wide\.yml w: other-exec/],
  ['four-space jobs hiding an unguarded literal of ours', { 'wide.yml': () => 'name: wide\non:\n  pull_request:\njobs:\n    w:\n        runs-on: [self-hosted, example-exec]\n        steps:\n            - run: echo\n' }, /wide\.yml w: a literal self-hosted job's if:/],
  ['a job written as a flow mapping', { 'ci.yml': (y) => `${y}\n  odd: { runs-on: [self-hosted, example-exec], steps: [{ run: echo }] }\n` }, /ci\.yml: every runs-on is in a job this check reads/],
  ['an expression giving the bare self-hosted label', { 'ci.yml': (y) => `${y}${job('extra', "    runs-on: ${{ 'self-hosted' }}\n")}` }, /ci\.yml extra: only a job that never runs PR code uses it/],
  ['an expression reading a context this check cannot see', { 'ci.yml': (y) => `${y}${job('extra', '    runs-on: ${{ vars.RUNNER }}\n')}` }, /not: ci\.yml extra: <unreadable>/],
  ['an expression reading a matrix key the job does not define', { 'ci.yml': (y) => `${y}${job('extra', '    runs-on: ${{ matrix.runner }}\n')}` }, /not: ci\.yml extra: <unreadable>/],
  ['a matrix value that is itself an expression', { 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        runner: \${{ fromJSON(vars.RUNNERS) }}\n    runs-on: \${{ matrix.runner }}\n    steps:\n      - run: echo\n` }, /not: ci\.yml extra: <unreadable>/],
  ['a matrix that lists a self-hosted runner', { 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        runner: [ubuntu-latest, other-exec]\n    runs-on: \${{ matrix.runner }}\n    steps:\n      - run: echo\n` }, /not: ci\.yml extra: other-exec/],
  ['a runner group with no labels', { 'ci.yml': (y) => `${y}${job('extra', '    runs-on:\n      group: big\n')}` }, /not: ci\.yml extra: <unreadable>/],
  ['a literal job guarded by a field the fork chooses', { 'ci.yml': (y) => `${y}${job('pr', "    if: github.event.pull_request.head.repo.full_name == github.repository || contains(github.event.pull_request.title, '[safe]')\n    runs-on: [self-hosted, example-exec]\n")}` }, /ci\.yml pr: a literal self-hosted job's if:/],
  ['a literal job guarded by a variable', { 'ci.yml': (y) => `${y}${job('pr', "    if: vars.SELF_HOSTED == 'on'\n    runs-on: [self-hosted, example-exec]\n")}` }, /ci\.yml pr: a literal self-hosted job's if:/],
  ['a runner expression that a fork\'s title steers', { 'ci.yml': (y) => `${y}${job('extra', "    runs-on: \${{ contains(github.event.pull_request.title, '[hosted]') && 'ubuntu-latest' || fromJSON('[\"self-hosted\",\"example-exec\"]') }}\n")}` }, /not: ci\.yml extra: <unreadable>/],
  ['a matrix include that adds a self-hosted runner', { 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        runner: [ubuntu-latest]\n        include:\n          - runner: self-hosted\n    runs-on: \${{ matrix.runner }}\n    steps:\n      - run: echo\n` }, /ci\.yml extra: only a job that never runs PR code uses it/],
  ['a matrix include written as a flow mapping', { 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        runner: [ubuntu-latest]\n        include:\n          - { runner: other-exec }\n    runs-on: \${{ matrix.runner }}\n    steps:\n      - run: echo\n` }, /not: ci\.yml extra: <unreadable>/],
  ['a non-os matrix key that sends one combination to our runners', { 'ci.yml': (y) => y.replace("    runs-on: ${{ (github.repository != 'askalf/example'", "    strategy:\n      matrix:\n        variant: [safe, unsafe]\n    runs-on: ${{ matrix.variant == 'unsafe' && fromJSON('[\"self-hosted\",\"example-exec\"]') || (github.repository != 'askalf/example'") }, /ci\.yml test: only a job that never runs PR code uses it/],
  ['a literal guard that loose comparison makes true', { 'ci.yml': (y) => `${y}${job('pr', "    if: github.repository == 'askalf/example' && null == ''\n    runs-on: [self-hosted, example-exec]\n")}` }, /ci\.yml pr: a literal self-hosted job's if:/],
  ['a boolean matrix value that sends a fork PR to our runners', { 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        flag: [false]\n    runs-on: \${{ matrix.flag && 'ubuntu-latest' || fromJSON('["self-hosted","example-exec"]') }}\n    steps:\n      - run: echo\n` }, /ci\.yml extra: only a job that never runs PR code uses it/],
  ['a block-list boolean matrix value that sends a fork PR to our runners', { 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        flag:\n          - false\n    runs-on: \${{ matrix.flag && 'ubuntu-latest' || fromJSON('["self-hosted","example-exec"]') }}\n    steps:\n      - run: echo\n` }, /ci\.yml extra: only a job that never runs PR code uses it/],
  ['two include entries that together send a fork PR to our runners', { 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        os: [ubuntu-latest]\n        include:\n          - a: 'yes'\n          - b: 'yes'\n    runs-on: \${{ matrix.a == 'yes' && matrix.b == 'yes' && fromJSON('["self-hosted","example-exec"]') || 'ubuntu-latest' }}\n    steps:\n      - run: echo\n` }, /ci\.yml extra: only a job that never runs PR code uses it/],
  ['a matrix value YAML versions read differently', { 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        flag: [no]\n    runs-on: \${{ matrix.flag && 'ubuntu-latest' || fromJSON('["self-hosted","example-exec"]') }}\n    steps:\n      - run: echo\n` }, /not: ci\.yml extra: <unreadable>/],
  ['a matrix key with no space after its colon', { 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        os:ubuntu-latest\n    runs-on: \${{ matrix.os }}\n    steps:\n      - run: echo\n` }, /not: ci\.yml extra: <unreadable>/],
  ['a matrix of more jobs than Actions allows', { 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n${bigMatrix(12, 6)}\n    runs-on: \${{ matrix.k0 }}\n    steps:\n      - run: echo\n` }, /not: ci\.yml extra: <unreadable>/],
  ['an include key with no space after its colon', { 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        os: [ubuntu-latest]\n        include:x\n    runs-on: \${{ matrix.os }}\n    steps:\n      - run: echo\n` }, /not: ci\.yml extra: <unreadable>/],
  ['an include entry with a nested value', { 'ci.yml': (y) => `${y}\n  extra:\n    strategy:\n      matrix:\n        os: [ubuntu-latest]\n        include:\n          - os: ubuntu-latest\n            cfg:\n              runner: other-exec\n    runs-on: \${{ matrix.os }}\n    steps:\n      - run: echo\n` }, /not: ci\.yml extra: <unreadable>/],
  ['a status token that cannot write statuses', { [STATUS]: (y) => y.replace('      statuses: write', '      statuses: read') }, /status token reads what the action reads and writes statuses/],
  ['a status token that cannot read checks', { [STATUS]: (y) => y.replace('      checks: read\n', '') }, /status token reads what the action reads and writes statuses/],
  ['a status token with a write it does not need', { [STATUS]: (y) => y.replace('      statuses: write', '      statuses: write\n      contents: write') }, /status token reads what the action reads and writes statuses/],
  ['a backfill token that cannot write statuses', { 'fleet-status-backfill.yml': (y) => y.replace('      statuses: write', '      statuses: read') }, /backfill's token reads what the action reads and writes statuses/],
  ['a self-test that runs only when a PR closes', { 'fleet-status-self-test.yml': (y) => y.replace('    types: [opened, synchronize, reopened, ready_for_review]', '    types: [closed]') }, /self-test runs on every PR that changes a workflow/],
  ['a self-test that leaves a workflow out', { 'fleet-status-self-test.yml': (y) => y.replace('      - .github/workflows/**\n', "      - .github/workflows/**\n      - '!.github/workflows/redline.yml'\n") }, /self-test runs on every PR that changes a workflow/],
  ['a status job whose failure is ignored', { [STATUS]: (y) => y.replace('    timeout-minutes: 5\n', '    timeout-minutes: 5\n    continue-on-error: true\n') }, /status job has only if, runs-on, timeout-minutes, permissions and steps/],
  ['a backfill job that never runs', { 'fleet-status-backfill.yml': (y) => y.replace('    timeout-minutes: 10\n', '    timeout-minutes: 10\n    if: false\n') }, /backfill is one job with only runs-on, timeout-minutes, permissions and steps/],
  ['a self-test check step that never runs', { 'fleet-status-self-test.yml': (y) => y.replace(/(\n {6}- uses: askalf\/ci\/actions\/fleet-status-check@[^\n]*\n)/, '$1        if: false\n') }, /self-test's steps are the checkout and the pinned check alone/],
  ['a self-test job that never runs', { 'fleet-status-self-test.yml': (y) => y.replace('    timeout-minutes: 5\n', '    timeout-minutes: 5\n    if: false\n') }, /self-test job has only runs-on, timeout-minutes, permissions and steps/],
  ['a self-test job whose failure is ignored', { 'fleet-status-self-test.yml': (y) => y.replace('    timeout-minutes: 5\n', '    timeout-minutes: 5\n    continue-on-error: true\n') }, /self-test job has only runs-on, timeout-minutes, permissions and steps/],
  ['a self-test check step whose failure is ignored', { 'fleet-status-self-test.yml': (y) => y.replace(/(\n {6}- uses: askalf\/ci\/actions\/fleet-status-check@[^\n]*\n)/, '$1        continue-on-error: true\n') }, /self-test's steps are the checkout and the pinned check alone/],
  ['a self-test with a step after the check', { 'fleet-status-self-test.yml': (y) => `${y}      - run: exit 0\n` }, /self-test's steps are the checkout and the pinned check alone/],
  ['a backfill all-open that only starts with true', { 'fleet-status-backfill.yml': (y) => y.replace("all-open: 'true'", "all-open: 'trueish'") }, /backfill runs askalf\/ci\/actions\/fleet-status over every open PR/],
  ['a fork head repo with text after the expression', { [STATUS]: (y) => y.replace('head_repository.full_name }}', 'head_repository.full_name }}x') }, /fork path hands the action the head repo and branch/],
  ['a status step that never runs', { [STATUS]: (y) => y.replace(/(\n {6}- uses: [^\n]*\n)/, '$1        if: false\n') }, /status job's one step is the pinned action/],
  ['a status step with its if: before uses', { [STATUS]: (y) => y.replace('      - uses: ', '      - if: false\n        uses: ') }, /status job's one step is the pinned action/],
  ['a status step in all-open mode', { [STATUS]: (y) => `${y}          all-open: 'true'\n` }, /status job's one step is the pinned action/],
  ['a status step with an extra key after with', { [STATUS]: (y) => `${y}        continue-on-error: true\n` }, /status job's one step is the pinned action/],
  ['a backfill step that never runs', { 'fleet-status-backfill.yml': (y) => y.replace(/(\n {6}- uses: [^\n]*\n)/, '$1        if: false\n') }, /backfill's one step is the pinned action/],
  ['a refresh on runs requested rather than completed', { [STATUS]: (y) => y.replace('    types: [completed]', '    types: [requested]') }, /runs on exactly the events its lanes read/],
  ['a status trigger without the label events', { [STATUS]: (y) => y.replace('ready_for_review, labeled, unlabeled]', 'ready_for_review]') }, /runs on exactly the events its lanes read/],
  ['a status trigger narrowed by paths', { [STATUS]: (y) => y.replace('    types: [submitted, edited, dismissed]', '    types: [submitted, edited, dismissed]\n    branches: [main]') }, /runs on exactly the events its lanes read/],
  ['a status job that also runs on pull_request_target', { [STATUS]: (y) => y.replace('  issue_comment:', '  pull_request_target:\n  issue_comment:') }, /runs on exactly the events its lanes read/],
  ['a run step written as a flow mapping in the status job', { [STATUS]: (y) => `${y}      - { run: 'echo unexpected' }\n` }, /fleet-status\.yml: is in the YAML subset this check reads/],
  ['a second action written as a flow mapping in the status job', { [STATUS]: (y) => `${y}      - { uses: 'someone/action@v1' }\n` }, /fleet-status\.yml: is in the YAML subset this check reads/],
  ['a run step after a wide dash in the status job', { [STATUS]: (y) => `${y}      -   run: echo unexpected\n` }, /fleet-status\.yml: is in the YAML subset this check reads/],
  ['an escaped PR trigger', { 'pr.yml': () => `name: pr\non: ["pull\\u005frequest"]\njobs:\n${job('p', "    if: github.repository == 'askalf/example'\n    runs-on: [self-hosted, example-exec]\n")}` }, /pr\.yml: is in the YAML subset this check reads \(not line 2\)/],
  ['a quoted on: key hiding a PR trigger', { 'pr.yml': () => `name: pr\n'on':\n  pull_request:\njobs:\n${job('p', "    if: github.repository == 'askalf/example'\n    runs-on: [self-hosted, example-exec]\n")}` }, /pr\.yml: is in the YAML subset this check reads \(not line 2\)/],
  ['an if: whose next line continues it', { 'ci.yml': (y) => `${y}${job('pr', "    if: github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login != 'dependabot[bot]' && github.repository == 'askalf/example'\n      || github.event_name == 'pull_request'\n    runs-on: [self-hosted, example-exec]\n")}` }, /ci\.yml: is in the YAML subset this check reads/],
  ['an if: in a quoted string over two lines', { 'ci.yml': (y) => `${y}${job('pr', "    if: \"github.repository == 'askalf/example'\n      || true\"\n    runs-on: [self-hosted, example-exec]\n")}` }, /ci\.yml: is in the YAML subset this check reads/],
  ['a literal guard that compares an unknown-or-true value', { 'ci.yml': (y) => `${y}${job('pr', "    if: (github.event.pull_request.title || true) == false && github.repository == 'askalf/example'\n    runs-on: [self-hosted, example-exec]\n")}` }, /ci\.yml pr: a literal self-hosted job's if: keeps forks, fork PRs and Dependabot PRs off/],
  ['a literal guard that lets one outside author in', { 'ci.yml': (y) => `${y}${job('pr', "    if: github.repository == 'askalf/example' && github.event.pull_request.user.login == 'contributor'\n    runs-on: [self-hosted, example-exec]\n")}` }, /ci\.yml pr: a literal self-hosted job's if: keeps forks, fork PRs and Dependabot PRs off/],
  ['a literal guard that lets one fork repository in', { 'ci.yml': (y) => `${y}${job('pr', "    if: github.repository == 'askalf/example' && (github.event.pull_request.head.repo.full_name == github.repository || github.event.pull_request.head.repo.full_name == 'someone/example') && github.event.pull_request.user.login != 'dependabot[bot]'\n    runs-on: [self-hosted, example-exec]\n")}` }, /ci\.yml pr: a literal self-hosted job's if: keeps forks, fork PRs and Dependabot PRs off/],
  ['a runner expression that sends one outside author to our runners', { 'ci.yml': (y) => y.replace("    runs-on: ${{ (github.repository != 'askalf/example'", "    runs-on: ${{ github.event.pull_request.user.login == 'contributor' && fromJSON('[\"self-hosted\",\"example-exec\"]') || (github.repository != 'askalf/example'") }, /not: ci\.yml test: <unreadable>/],
  ['a literal guard on a github field the scenarios do not supply', { 'ci.yml': (y) => `${y}${job('pr', "    if: github.repository == 'askalf/example' && github.actor == 'contributor'\n    runs-on: [self-hosted, example-exec]\n")}` }, /ci\.yml pr: a literal self-hosted job's if:/],
  ['a literal job guarded only by failure() after another job', { 'ci.yml': (y) => `${y}${job('after', '    needs: test\n    if: failure()\n    runs-on: [self-hosted, example-exec]\n')}` }, /ci\.yml after: a literal self-hosted job's if:/],
  ['a literal job guarded only by cancelled()', { 'ci.yml': (y) => `${y}${job('after', '    needs: test\n    if: cancelled() && github.repository == \'askalf/example\'\n    runs-on: [self-hosted, example-exec]\n')}` }, /ci\.yml after: a literal self-hosted job's if:/],
  ['a called workflow guarded by the repository alone', { 'called.yml': () => `name: called\non:\n  workflow_call:\njobs:\n${job('c', "    if: github.repository == 'askalf/example'\n    runs-on: [self-hosted, example-exec]\n")}` }, /called\.yml c: a literal self-hosted job's if: keeps forks, fork PRs and Dependabot PRs off/],
  ['a runs-on alias', { 'ci.yml': (y) => `${y}${job('extra', '    runs-on: *ours\n')}` }, /not: ci\.yml extra: <unreadable>/],
  ['the status action without the PR number', { [STATUS]: (y) => y.replace(/\n {10}pr: .*/, '') }, /gets the PR number/],
  ['the status action with the comment path dropped from the PR number', { [STATUS]: (y) => y.replace(' || github.event.issue.number', '') }, /gets the PR number/],
  ['the status action with a constant PR number', { [STATUS]: (y) => y.replace(/(\n {10}pr: ).*/, '$1${{ 7 }}') }, /gets the PR number/],
  ['the status action with a PR number that ignores the event', { [STATUS]: (y) => y.replace(/(\n {10}pr: ).*/, '$1${{ github.event.pull_request.number || 7 }}') }, /gets the PR number/],
  ['the status action as a dry run', { [STATUS]: (y) => y.replace('          head-branch:', "          dry-run: 'true'\n          head-branch:") }, /no dry-run/],
  ['CodeQL on our runners', { 'codeql.yml': (y) => y.replace('    runs-on: ubuntu-latest', "    runs-on: ${{ (github.repository != 'askalf/example' || github.event.pull_request && (github.event.pull_request.head.repo.full_name != github.repository || github.event.pull_request.user.login == 'dependabot[bot]')) && 'ubuntu-latest' || fromJSON('[\"self-hosted\",\"example-exec\"]') }}") }, /CodeQL runs on GitHub's runners/],
  ['a self-test with a push trigger', { 'fleet-status-self-test.yml': (y) => y.replace('on:\n', 'on:\n  push:\n') }, /self-test runs on pull_request, and a dispatch, alone/],
  ['a self-test with a write token', { 'fleet-status-self-test.yml': (y) => y.replace('      contents: read\n', '      contents: write\n') }, /self-test token reads contents alone/],
  ['a self-test without the check action', { 'fleet-status-self-test.yml': (y) => y.replace(/\n      - uses: askalf\/ci\/actions\/fleet-status-check@.*/, '') }, /self-test runs askalf\/ci\/actions\/fleet-status-check/],
  ['a backfill with a second schedule', { 'fleet-status-backfill.yml': (y) => y.replace("    - cron: '23,53 * * * *'\n", "    - cron: '23,53 * * * *'\n    - cron: '0 3 * * *'\n") }, /backfill runs on a schedule, at least hourly/],
  ['a backfill without all-open', { 'fleet-status-backfill.yml': (y) => y.replace("all-open: 'true'", "all-open: 'false'") }, /over every open PR/],
  ['a relay that misses submitted reviews', { 'fleet-review-relay.yml': (y) => y.replace('[submitted, edited, dismissed]', '[edited, dismissed]') }, /relay fires on every review submitted, edited or dismissed/],
  ['a relay with a branch filter', { 'fleet-review-relay.yml': (y) => y.replace('    types: [submitted, edited, dismissed]\n', '    types: [submitted, edited, dismissed]\n    branches: [main]\n') }, /relay fires on every review submitted, edited or dismissed/],
  ['a relay that also fires on pushes', { 'fleet-review-relay.yml': (y) => y.replace('    types: [submitted, edited, dismissed]\n', '    types: [submitted, edited, dismissed]\n  push:\n') }, /relay fires on every review submitted, edited or dismissed/],
  ['a relay with a token',{ 'fleet-review-relay.yml': (y) => y.replace('permissions: {}', 'permissions:\n  contents: read') }, /relay has no token/],
  ['no relay', { 'fleet-review-relay.yml': null }, /relay is listed/],
  // What a fork PR's lanes, and a head a PR leaves, depend on.
  ['a fork\'s relay told by its head repository, which GitHub never sends', { [STATUS]: (y) => y.replace(
    "(contains(fromJSON('[\"pull_request_review\",\"workflow_run\"]'), github.event.workflow_run.event) &&\n         github.event.workflow_run.pull_requests[0] == null)",
    "(github.event.workflow_run.event == 'pull_request_review' &&\n         github.event.workflow_run.head_repository.full_name != github.repository)") }, /review relay finishing on a fork PR runs it/],
  ['the verdict post finishing kept out', { [STATUS]: (y) => y.replace('["pull_request_review","workflow_run"]', '["pull_request_review"]') }, /verdict post finishing runs it/],
  ['the verdict post not listed', { [STATUS]: (y) => y.replace(", 'Redline post']", ']') }, /verdict post, Redline post, is here and listed/],
  ['no verdict post workflow', { 'redline-post.yml': null }, /verdict post, Redline post, is here and listed/],
  ['the pull_request_target events not let in', { [STATUS]: (y) => y.replace("      github.event_name == 'pull_request_target' ||\n", '') }, /a PR opening, reopening, being pushed to and closing run it/],
  ['a close let in for same-repo PRs alone', { [STATUS]: (y) => y.replace("      github.event_name == 'pull_request_target' ||\n",
    "      (github.event_name == 'pull_request_target' && github.event.pull_request.head.repo.full_name == github.repository) ||\n") }, /a PR opening, reopening, being pushed to and closing run it/],
  ['a fork PR opening kept out of the job', { [STATUS]: (y) => y.replace("      github.event_name == 'pull_request_target' ||\n",
    "      (github.event_name == 'pull_request_target' && contains(fromJSON('[\"closed\",\"synchronize\"]'), github.event.action)) ||\n") }, /a PR opening, reopening, being pushed to and closing run it/],
  ['no former head', { [STATUS]: (y) => y.replace(/\n {10}former-head: .*/, '') }, /exactly pr, head-repo, head-branch, per-commit, former-head/],
  ['lanes per commit not asked for', { [STATUS]: (y) => y.replace("          per-commit: 'true'\n", '') }, /exactly pr, head-repo, head-branch, per-commit, former-head/],
  ['a backfill that computes each PR alone beside a per-commit status job', { 'fleet-status-backfill.yml': (y) => y.replace("          per-commit: 'true'\n", '') }, /backfill's one step is the pinned action with all-open and per-commit/],
  ['a per-commit caller with no backfill at all', { 'fleet-status-backfill.yml': null }, /the backfill, fleet-status-backfill.yml, is here/],
  ['a reconciliation that runs once a day', { 'fleet-status-backfill.yml': (y) => y.replace("'23,53 * * * *'", "'23 4 * * *'") }, /backfill runs on a schedule, at least hourly/],
  ['a reconciliation on weekdays alone', { 'fleet-status-backfill.yml': (y) => y.replace("'23,53 * * * *'", "'23 * * * 1-5'") }, /backfill runs on a schedule, at least hourly/],
  ['a backfill that also runs on pushes', { 'fleet-status-backfill.yml': (y) => y.replace('  workflow_dispatch:\n', '  workflow_dispatch:\n  push:\n') }, /backfill runs on a schedule, at least hourly/],
  ['a backfill left on an older pin than the status job', { 'fleet-status-backfill.yml': (y) => y.replace(/fleet-status@[0-9a-f]{40}/, 'fleet-status@2222222222222222222222222222222222222222') }, /backfill and the status job pin the action at the same commit/],
  ['a backfill with lanes per commit turned off', { 'fleet-status-backfill.yml': (y) => y.replace("per-commit: 'true'", "per-commit: 'false'") }, /backfill computes lanes per commit, as the status job does/],
  ['lanes per commit turned off', { [STATUS]: (y) => y.replace("per-commit: 'true'", "per-commit: 'false'") }, /computes lanes per commit/],
  ['a fork PR opening not heard', { [STATUS]: (y) => y.replace('    types: [opened, reopened, closed, synchronize]\n', '    types: [closed, synchronize]\n') }, /runs on exactly the events its lanes read/],
  ['a former head that is not the push\'s before', { [STATUS]: (y) => y.replace('former-head: ${{ github.event.before }}', 'former-head: ${{ github.event.after }}') }, /former head from the push event's before/],
  ['a close not subscribed to', { [STATUS]: (y) => y.replace('    types: [opened, reopened, closed, synchronize]\n', '    types: [opened, reopened, synchronize]\n') }, /runs on exactly the events its lanes read/],
  ['a push heard twice, on pull_request too', { [STATUS]: (y) => y.replace('    types: [ready_for_review, labeled, unlabeled]\n', '    types: [synchronize, ready_for_review, labeled, unlabeled]\n') }, /runs on exactly the events its lanes read/],
];
for (const [name, edits, expect] of cases) {
  const names = caught(edits);
  check(`${name}: caught`, names.some((n) => expect.test(n)), names.join('\n') || '(nothing failed)');
}
// A caller whose pin has not moved: the earlier triggers, the three inputs, and either if: it can
// have (the one main's callers hold, and the one that also lets in a base-repo relay and the verdict
// post). Both pass, held to the rules as they were.
const toEarlier = (y) => y
  .replace('    types: [ready_for_review, labeled, unlabeled]\n  pull_request_target:\n    types: [opened, reopened, closed, synchronize]\n',
    '    types: [opened, synchronize, reopened, ready_for_review, labeled, unlabeled]\n')
  .replace("      github.event_name == 'pull_request_target' ||\n", '')
  .replace(/\n {10}former-head: .*/, '').replace("          per-commit: 'true'\n", '');
const toMains = (y) => toEarlier(y).replace(
  "(github.event.workflow_run.head_repository.full_name != github.repository ||\n          github.event.workflow_run.pull_requests[0] != null)) ||\n        (contains(fromJSON('[\"pull_request_review\",\"workflow_run\"]'), github.event.workflow_run.event) &&\n         github.event.workflow_run.pull_requests[0] == null)))",
  "github.event.workflow_run.head_repository.full_name == github.repository &&\n         github.event.workflow_run.pull_requests[0] != null) ||\n        (contains(fromJSON('[\"pull_request\",\"pull_request_target\",\"pull_request_review\"]'), github.event.workflow_run.event) &&\n         github.event.workflow_run.head_repository.full_name != github.repository)))");
const BACKFILL = 'fleet-status-backfill.yml';
const backfillAlone = (y) => y.replace("          per-commit: 'true'\n", '').replace("  schedule:\n    - cron: '23,53 * * * *'\n", '');
for (const [what, edit] of [['with the if: that lets the new runs in', toEarlier], ['with the if: main\'s callers hold', toMains]]) {
  const names = caught({ [STATUS]: edit, [BACKFILL]: backfillAlone });
  check(`a caller on the earlier triggers, ${what}, passes`, names.length === 0, names.join('\n'));
}
{
  const y = readFileSync(join(FIXTURE, STATUS), 'utf8');
  check('the two earlier callers differ, and neither is the fixture', toMains(y) !== toEarlier(y) && toEarlier(y) !== y && /head_repository\.full_name != github\.repository\)\)\)/.test(toMains(y)));
}
check('a caller on the earlier triggers is not held to the verdict post', caught({ [STATUS]: toEarlier, [BACKFILL]: backfillAlone, 'redline-post.yml': null }).length === 0);
check('a caller on the earlier triggers may not backfill per commit or on a schedule: its status job computes each PR alone',
  caught({ [STATUS]: toEarlier }).join() === 'the backfill runs on a dispatch alone,the backfill\'s one step is the pinned action with all-open alone, and no other key');
check('a per-commit backfill on a dispatch alone still passes, until every caller\'s pin carries the schedule rule',
  caught({ [BACKFILL]: (y) => y.replace("  schedule:\n    - cron: '23,53 * * * *'\n", '') }).length === 0);
check('a schedule added below the dispatch passes: the order of the two triggers changes nothing',
  caught({ [BACKFILL]: (y) => y.replace("  schedule:\n    - cron: '23,53 * * * *'\n  workflow_dispatch:\n", "  workflow_dispatch:\n  schedule:\n    - cron: '23,53 * * * *'\n") }).length === 0);
check('a schedule nested under workflow_dispatch declares no scheduled event, and is caught',
  caught({ [BACKFILL]: (y) => y.replace("  schedule:\n    - cron: '23,53 * * * *'\n  workflow_dispatch:\n", "  workflow_dispatch:\n    schedule:\n      - cron: '23,53 * * * *'\n") })
    .some((n) => /backfill runs on a schedule, at least hourly/.test(n)));
check('the same cron in double quotes passes',
  caught({ [BACKFILL]: (y) => y.replace("'23,53 * * * *'", '"23,53 * * * *"') }).length === 0);
check('a cron under a key that is not schedule is caught',
  caught({ [BACKFILL]: (y) => y.replace('  schedule:\n', '  push:\n') }).some((n) => /backfill runs on a schedule, at least hourly/.test(n)));
// The same triggers written another way are the same workflow: the check reads structure.
const wide = (y) => y.replace("  schedule:\n    - cron: '23,53 * * * *'\n  workflow_dispatch:\n", "    schedule:\n        - cron: '23,53 * * * *'\n    workflow_dispatch:\n");
const flush = (y) => y.replace("    - cron: '23,53 * * * *'\n", "  - cron: '23,53 * * * *'\n");
check('the triggers indented four spaces under on: pass', caught({ [BACKFILL]: wide }).length === 0);
check('a cron value aligned with more than one space after the key passes',
  caught({ [BACKFILL]: (y) => y.replace("- cron: '23,53 * * * *'", "- cron:   '23,53 * * * *'") }).length === 0);
check('a cron list written flush with schedule: passes', caught({ [BACKFILL]: flush }).length === 0);
check('a dispatch alone, indented four spaces, passes for a caller on the earlier triggers and for a per-commit one',
  caught({ [STATUS]: toEarlier, [BACKFILL]: (y) => backfillAlone(y).replace('  workflow_dispatch:\n', '    workflow_dispatch:\n') }).length === 0
  && caught({ [BACKFILL]: (y) => y.replace("  schedule:\n    - cron: '23,53 * * * *'\n  workflow_dispatch:\n", '    workflow_dispatch:\n') }).length === 0);
check('two crons flush with schedule: are still two schedules, and caught',
  caught({ [BACKFILL]: (y) => flush(y).replace("  - cron: '23,53 * * * *'\n", "  - cron: '23,53 * * * *'\n  - cron: '0 3 * * *'\n") }).some((n) => /backfill runs on a schedule, at least hourly/.test(n)));
check('triggersOf reads keys at the block\'s own indentation and their lines, and no inline or flow form',
  JSON.stringify(triggersOf("on:\n    workflow_dispatch:\n    schedule:\n    - cron: 'x'\njobs:\n")) === '{"workflow_dispatch":[],"schedule":["- cron: \'x\'"]}'
  && triggersOf('on: workflow_dispatch\njobs:\n') === null && triggersOf('on:\n  workflow_dispatch: {}\njobs:\n') === null
  && triggersOf('on:\n  push:\n  push:\njobs:\n') === null && JSON.stringify(triggersOf('on:\n  constructor:\njobs:\n')) === '{"constructor":[]}');
check('a trigger named __proto__ is a trigger like any other, and a backfill that has one is caught',
  Object.keys(triggersOf('on:\n  __proto__:\n  workflow_dispatch:\njobs:\n')).join() === '__proto__,workflow_dispatch'
  && caught({ [BACKFILL]: (y) => y.replace('  workflow_dispatch:\n', '  workflow_dispatch:\n  __proto__:\n') }).some((n) => /backfill runs on a schedule, at least hourly/.test(n))
  && caught({ [STATUS]: toEarlier, [BACKFILL]: (y) => backfillAlone(y).replace('  workflow_dispatch:\n', '  workflow_dispatch:\n  __proto__:\n') }).some((n) => /backfill runs on a dispatch alone/.test(n)));
check('a caller on the earlier triggers needs no backfill', caught({ [STATUS]: toEarlier, [BACKFILL]: null }).length === 0);
check('an hourly reconciliation at one minute passes', caught({ [BACKFILL]: (y) => y.replace("'23,53 * * * *'", "'7 * * * *'") }).length === 0);
check('a caller on the earlier triggers may not ask for lanes per commit: it does not hear a fork PR open or any PR close',
  caught({ [BACKFILL]: backfillAlone, [STATUS]: (y) => toEarlier(y).replace('          head-branch:', "          per-commit: 'true'\n          head-branch:") }).some((n) => /exactly pr, head-repo, head-branch, and no other key/.test(n)));
check('a caller on the earlier triggers may not pass a former head',
  caught({ [BACKFILL]: backfillAlone, [STATUS]: (y) => toEarlier(y).replace('          head-branch:', '          former-head: ${{ github.event.before }}\n          head-branch:') }).some((n) => /exactly pr, head-repo, head-branch, and no other key/.test(n)));
check('a self-test with no paths filter, which runs on every PR, passes',
  failing(checkCaller(variant({ 'fleet-status-self-test.yml': (y) => y.replace('    paths:\n      - .github/workflows/**\n', '') }))).length === 0);
check('a self-test that runs on every PR but only when it opens is caught',
  caught({ 'fleet-status-self-test.yml': (y) => y.replace('    types: [opened, synchronize, reopened, ready_for_review]\n    paths:\n      - .github/workflows/**\n', '    types: [opened]\n') })
    .some((n) => /self-test runs on every PR that changes a workflow/.test(n)));
check('too few own-code expressions for the floor', caught({}, { minOwn: 4 }).some((n) => /at least 4/.test(n)));
check('a repository-only expression on a listed file is allowed',
  failing(checkCaller(variant({ 'pulse.yml': () => "name: pulse\non:\n  schedule:\n    - cron: '0 * * * *'\njobs:\n  p:\n    runs-on: ${{ github.repository == 'askalf/example' && fromJSON('[\"self-hosted\",\"example-exec\"]') || 'ubuntu-latest' }}\n    steps:\n      - run: echo\n" }), { repoOnly: ['fleet-status.yml', 'fleet-status-backfill.yml', 'pulse.yml'] })).length === 0);
check('a missing fleet-status.yml is one failure, not a crash', caught({ [STATUS]: null }).join() === 'fleet-status.yml is here');

console.log('\n  the CLI');
{
  const cli = fileURLToPath(new URL('./check.mjs', import.meta.url));
  const run = (dir, env = {}) => spawnSync(process.execPath, [cli, dir], { env: { ...process.env, ...env }, encoding: 'utf8' });
  check('a passing caller exits 0', run(FIXTURE).status === 0);
  const broken = run(variant({ 'fleet-review-relay.yml': null }));
  check('a failing caller exits 1 and names the failure', broken.status === 1 && /FAIL the review relay is listed/.test(broken.stdout));
  check('FS_MIN_OWN is read', run(FIXTURE, { FS_MIN_OWN: '9' }).status === 1);
  check('a bad FS_MIN_OWN is a usage error', run(FIXTURE, { FS_MIN_OWN: 'many' }).status === 2);
  check('a missing directory is a usage error', run(join(FIXTURE, 'nope')).status === 2);
}

for (const d of scratch) rmSync(d, { recursive: true, force: true });
console.log(`\n  ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
