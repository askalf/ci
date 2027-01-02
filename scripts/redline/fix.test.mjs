// Unit and end-to-end tests for scripts/redline/fix.mjs. Run: node scripts/redline/fix.test.mjs
// The model and GitHub are stubbed through ctx.fetch; git is real, on throwaway repositories under
// the temp directory. Nothing leaves the machine.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync, chmodSync, statSync, readdirSync, fstatSync, closeSync, openSync, linkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createServer as createNetServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  parseReviewUrl, parseReviewBody, inlineItems, formatFinding, detectRunner, allowedCommands, allowedArgv, safeWritePath, stageable, namesPath, editableGithub, LANE_WORKFLOWS,
  protectedFromCheckAttr, protectedPaths, PROTECTED_ATTR, descriptionProblem,
  commitSubject, hasAttributionTrailer, neutraliseRefs, cleanNotes, summariseTests, renderNotes, fixRecord, fixProblem, saveFix, exitCode,
  failingTests, FAILING_NAMES_MAX, runSecrets, leaksSecret, maskSecrets, berryInstall, runAccount, runVia, runPrefix, asRunAccount, proxyEnv,
  movedOn, runAccountUidProblem, TOOLS, FINISH_REQUIRED, askForFinish, checkFinish, runLoop, buildBrief, childEnv, onlyOrigins, runFix,
  LIMITS, OUTCOMES, AUTHOR, FIX_VERSION, DEFAULT_MODEL, SUBJECT_BANNED, EFFORT_LEVELS, HIGH_AFTER_ROUNDS, fixEffort, priorRounds, REVIEW_PAGES_MAX,
  HISTORY, FIX_POSTER, appliedFixComments, fixVerdicts, historyFinding, allReviews, repoFixHistory, formatHistory,
  LESSONS, lessonsAccess, lessonQuery, fetchLessons,
  runIdentity, alteredInTransit, alteredLines, fixRead, fixSearch, UNFINISHED_PREFIX, unfinished, CONNECTION_CUT_CHARS, occurrences, shownText, shownView, writeWhole, WRITE_IO, WriteFailed, openRegular,
  reviewVia, reviewRoundsOf, REVIEW_ROUNDS_DEFAULT, reviewAnswer, reviewSendBack, mergeBaseOf, packError, mergeBaseAndAhead, reviewWindow,
} from './fix.mjs';
import { bumpCaller, fixCallerYaml, REVIEW_WORKFLOW, FIX_WORKFLOW, PUBLIC_TEXT_WORKFLOW, POST_WORKFLOW, CALLERS } from './pin.mjs';
import { renderBody, DESCRIPTION_ONLY_NOTE } from './review.mjs';

let pass = 0;
let fail = 0;
// `detail` is printed under a failure only, to say what the check saw.
function check(name, cond, detail) {
  if (cond) { console.log(`  ok   ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail === undefined ? '' : `\n       ${detail}`}`); fail++; }
}
async function throws(fn) { try { await fn(); return null; } catch (e) { return e; } }
const SHA = /^[0-9a-f]{40}$/;
const HEAD = '47536435fb5c9540d8cb36fd26d81e101955b364';
const OTHER = '34b7875f46525f7899a4e6601fbca4be75443903';
const REVIEW_URL = 'https://github.com/askalf/r/pull/7#pullrequestreview-99';
const gitOk = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
const npmOk = spawnSync('npm', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' }).status === 0;
const bashOk = !spawnSync('bash', ['-c', 'exit 0'], { encoding: 'utf8' }).error;

console.log('\n  the review link');
{
  const r = parseReviewUrl(REVIEW_URL);
  check('owner/name, PR and review id are read', r.repo === 'askalf/r' && r.pr === 7 && r.id === 99);
  check('a PR link without the review fragment is not a review', parseReviewUrl('https://github.com/askalf/r/pull/7') === null);
  check('a comment link is not a review', parseReviewUrl('https://github.com/askalf/r/pull/7#issuecomment-1') === null);
  check('another host is not a review', parseReviewUrl('https://example.com/askalf/r/pull/7#pullrequestreview-99') === null);
  check('padding is tolerated, trailing text is not', parseReviewUrl(` ${REVIEW_URL} `)?.id === 99 && parseReviewUrl(`${REVIEW_URL}x`) === null);
}

console.log('\n  the review body');
const BODY = [
  '**Verdict: request changes.** Two problems in the token handling.',
  '',
  '### 1. Blocking: `src/b.js:1`',
  '',
  '> export const token = process.env.X;',
  '> const y = 2;',
  '',
  'Exports a secret from the environment.',
  '',
  'Suggested fix:',
  '',
  '```',
  'const token = read();',
  '```',
  '',
  '### 2. Blocking: `README.md`',
  '',
  '> Generated with love',
  '',
  'The line credits a tool that is not the committer.',
  '',
  'Minor:',
  '- `src/c.js:4`: unused import',
  '- `src/d.js`: dead branch',
  '',
  '_1 finding(s) dropped: their quotes are not in the diff._',
  '',
  'rule:secret-exposure',
  '',
  `<!-- redline:head=${HEAD} -->`,
].join('\n');
{
  const r = parseReviewBody(BODY);
  check('the summary is the sentence after the verdict', r.summary === 'Two problems in the token handling.');
  check('two blocking and two minor findings', r.findings.length === 4 && r.findings.filter((f) => f.severity === 'blocking').length === 2);
  const [a, b, c, d] = r.findings;
  check('finding 1: file, line, both quote lines, the problem and the fenced suggestion',
    a.n === 1 && a.file === 'src/b.js' && a.line === 1 && a.quote === 'export const token = process.env.X;\nconst y = 2;'
    && a.problem === 'Exports a secret from the environment.' && a.suggestion === 'const token = read();');
  check('finding 2: a place without a line, no suggestion, and the Minor list does not bleed in',
    b.file === 'README.md' && b.line === null && b.quote === 'Generated with love' && b.problem === 'The line credits a tool that is not the committer.' && b.suggestion === '');
  check('minor findings carry their place and text', c.severity === 'minor' && c.file === 'src/c.js' && c.line === 4 && c.problem === 'unused import' && d.file === 'src/d.js' && d.line === null);
  check('the rule slug is read', r.rule === 'secret-exposure');
  check('the note and the head marker are in no finding', !r.findings.some((f) => /dropped|redline:head/.test(f.problem)));
  const crlf = parseReviewBody(BODY.replace(/\n/g, '\r\n'));
  check('CRLF bodies parse the same', crlf.findings.length === 4 && crlf.findings[0].suggestion === 'const token = read();');
  const plain = parseReviewBody(`Please handle the empty page.\n\n<!-- redline:head=${HEAD} -->`);
  check('a body without the shape is one blocking finding with the text, marker dropped', plain.findings.length === 1 && plain.findings[0].severity === 'blocking' && plain.findings[0].problem === 'Please handle the empty page.' && plain.findings[0].file === null);
  check('an empty body has no findings', parseReviewBody('').findings.length === 0 && parseReviewBody(null).findings.length === 0);
  // Only a body renderBody gives back from the fields read is read as fields; nothing else is dropped.
  const has = (r, s) => r.findings.some((f) => [f.problem, f.quote, f.suggestion].join('\n').includes(s)) || r.summary.includes(s);
  check('the fixture body is exactly what renderBody writes for its fields', renderBody(
    { summary: r.summary, rule: r.rule, unread: '', findings: r.findings }, 'REQUEST_CHANGES', HEAD, ['1 finding(s) dropped: their quotes are not in the diff.']) === BODY);
  const italic = parseReviewBody(BODY.replace('\n\nrule:secret-exposure', '\n\n_Please restore the deleted migration._\n\nrule:secret-exposure'));
  check('an italicised paragraph that is not one of Redline\'s notes is kept', has(italic, 'Please restore the deleted migration.'), JSON.stringify(italic));
  const italicTop = parseReviewBody(BODY.replace('\n\n### 1. Blocking', '\n\n_Please restore the deleted migration._\n\n### 1. Blocking'));
  check('...and so is one between the summary and the first finding', has(italicTop, 'Please restore the deleted migration.'), JSON.stringify(italicTop));
  const after = parseReviewBody(BODY.replace('const token = read();\n```\n', 'const token = read();\n```\n\nAlso drop the export from the index.\n'));
  check('prose a reviewer adds after a suggested fix is kept', has(after, 'Also drop the export from the index.'), JSON.stringify(after));
  const edited = parseReviewBody(BODY.replace('- `src/d.js`: dead branch', '- `src/d.js`: dead branch\nAnd rename the module.'));
  check('a line added under the minor list is kept', has(edited, 'And rename the module.'), JSON.stringify(edited));
  const dropped = parseReviewBody(['**Verdict: request changes.** Problem.', '_1 finding(s) dropped: their quotes are not in the diff._',
    '_The review asked for changes but none of its blocking findings could be grounded in the diff. Re-run the check._', 'rule:none', `<!-- redline:head=${HEAD} -->`].join('\n\n'));
  check('a request whose blocking findings were all dropped is the whole text, its notes with it', dropped.findings.length === 1
    && /Re-run the check\./.test(dropped.findings[0].problem) && /^\*\*Verdict: request changes\.\*\* Problem\./.test(dropped.findings[0].problem) && !dropped.findings[0].problem.includes('redline:head'), JSON.stringify(dropped));
  const droppedMinor = parseReviewBody(['**Verdict: request changes.** Problem.', 'Minor:\n- `src/a.js:3`: The name is unclear.', '_1 finding(s) dropped: their quotes are not in the diff._',
    '_The review asked for changes but none of its blocking findings could be grounded in the diff. Re-run the check._', 'rule:none', `<!-- redline:head=${HEAD} -->`].join('\n\n'));
  check('...and so is one left with only a minor finding', droppedMinor.findings.length === 1 && /Re-run the check\./.test(droppedMinor.findings[0].problem) && /The name is unclear\./.test(droppedMinor.findings[0].problem), JSON.stringify(droppedMinor));
  const unreadBody = renderBody({ summary: 'Could not finish.', rule: 'none', unread: 'src/a.js: the diff stops at line 400.\n\n_Read the rest._\n\nMinor:\nalso b.js', findings: [{ severity: 'minor', file: 'src/c.js', line: 2, problem: 'A name.' }] }, 'REQUEST_CHANGES', HEAD);
  const unread = parseReviewBody(unreadBody);
  check('what a request could not read is the first item, every line of it, ahead of the minor finding', unread.findings.length === 2
    && unread.findings[0].severity === 'blocking' && unread.findings[0].problem === 'Could not read well enough to approve: src/a.js: the diff stops at line 400.\n\n_Read the rest._\n\nMinor:\nalso b.js'
    && unread.findings[1].severity === 'minor' && unread.findings[1].file === 'src/c.js' && unread.findings[1].line === 2 && unread.summary === 'Could not finish.' && unread.rule === 'none', JSON.stringify(unread));
  const handLead = parseReviewBody(['**Verdict: request changes.** Two issues.', 'Please restore the deleted migration.', 'Minor:\n- `src/a.js:3`: The name is unclear.', 'rule:none', `<!-- redline:head=${HEAD} -->`].join('\n\n'));
  check('a body under the exact verdict line with a paragraph no field holds is the whole text', handLead.findings.length === 1
    && /Two issues\./.test(handLead.findings[0].problem) && /Please restore the deleted migration\./.test(handLead.findings[0].problem) && /The name is unclear\./.test(handLead.findings[0].problem), JSON.stringify(handLead));
  const madeUp = parseReviewBody(`**Verdict: hold** Please restore the deleted migration.\n\nMinor:\n- \`src/a.js:3\`: x\n\n<!-- redline:head=${HEAD} -->`);
  check('...and so is one under a verdict Redline never writes', madeUp.findings.length === 1 && /Please restore/.test(madeUp.findings[0].problem) && /src\/a\.js:3/.test(madeUp.findings[0].problem), JSON.stringify(madeUp));
  const example = parseReviewBody(`Please keep the marker line in the docs:\n\n<!-- redline:head=${HEAD} -->\n\nas it is.\n\n<!-- redline:head=${HEAD} -->`);
  check('a head marker in the middle of a handwritten request is kept; only the closing one is taken off',
    example.findings.length === 1 && example.findings[0].problem.includes(`<!-- redline:head=${HEAD} -->\n\nas it is.`) && !example.findings[0].problem.endsWith('-->'), JSON.stringify(example));
  const listEnd = parseReviewBody(renderBody({ summary: 'Could not finish.', rule: 'none', unread: 'The diff is incomplete.\n\nMinor:\n- `a.js`: missing from the checkout', findings: [] }, 'REQUEST_CHANGES', HEAD));
  const listBrief = buildBrief({ pr: { number: 7, title: 't', body: '', head: { ref: 'f' }, base: { ref: 'main', repo: { full_name: 'askalf/r' } } }, files: [], headSha: HEAD, review: listEnd, items: [], plan: { pm: 'npm', scripts: [] }, installNote: 'ok', diff: '' });
  check('a reason that ends in what reads as a minor list reaches the brief as posted, whatever the fields read',
    listEnd.fields === true && listBrief.includes('Could not read well enough to approve: The diff is incomplete.\n\nMinor:\n- `a.js`: missing from the checkout') && listBrief.includes('The review as posted.'), listBrief.slice(-600));
  const noteEnd = parseReviewBody(renderBody({ summary: 'Could not finish.', rule: 'none', unread: 'The last review said:\n\n_1 finding(s) dropped: their quotes are not in the diff._', findings: [] }, 'REQUEST_CHANGES', HEAD));
  const noteBrief = buildBrief({ pr: { number: 7, title: 't', body: '', head: { ref: 'f' }, base: { ref: 'main', repo: { full_name: 'askalf/r' } } }, files: [], headSha: HEAD, review: noteEnd, items: [], plan: { pm: 'npm', scripts: [] }, installNote: 'ok', diff: '' });
  check('...and so does one that ends in a copy of a Redline note', noteBrief.includes('The last review said:\n\n_1 finding(s) dropped: their quotes are not in the diff._'), noteBrief.slice(-600));
  const indented = parseReviewBody(`    const x = read();\n    use(x);\n\nPlease handle the empty case.\n\n<!-- redline:head=${HEAD} -->`);
  check('a handwritten body keeps its leading indentation; only the closing marker comes off', indented.findings.length === 1 && indented.fields === false
    && indented.findings[0].problem === '    const x = read();\n    use(x);\n\nPlease handle the empty case.', JSON.stringify(indented));
  const indentedVerdict = parseReviewBody(`    **Verdict: approve.** An example.\n\n<!-- redline:head=${HEAD} -->`);
  check('an indented verdict line is an example, not a verdict', indentedVerdict.fields === false && indentedVerdict.findings[0].problem === '    **Verdict: approve.** An example.', JSON.stringify(indentedVerdict));
  check('a body that is only a head marker has no findings', parseReviewBody(`\n\n<!-- redline:head=${HEAD} -->\n`).findings.length === 0);
  const wholeBrief = buildBrief({ pr: { number: 7, title: 't', body: '', head: { ref: 'f' }, base: { ref: 'main', repo: { full_name: 'askalf/r' } } }, files: [], headSha: HEAD, review: indented, items: [], plan: { pm: 'npm', scripts: [] }, installNote: 'ok', diff: '' });
  check('a body read whole is in the brief once, as its finding', !wholeBrief.includes('The review as posted.') && wholeBrief.split('Please handle the empty case.').length === 2);
  const literal = parseReviewBody('Remove the literal <!-- redline:head=abc1234 -->');
  check('a marker quoted at the end of a sentence is kept', literal.findings.length === 1 && literal.findings[0].problem === 'Remove the literal <!-- redline:head=abc1234 -->', JSON.stringify(literal));
  const tailNoFooter = parseReviewBody('Make the output exactly:\n\n    done\n\n');
  check('a handwritten body with no footer keeps its ending, trailing blank line included', tailNoFooter.findings.length === 1
    && tailNoFooter.findings[0].problem === 'Make the output exactly:\n\n    done\n\n' && tailNoFooter.text === 'Make the output exactly:\n\n    done\n\n', JSON.stringify(tailNoFooter));
  const tailFooter = parseReviewBody(`Make the output exactly:\n\n    done  \n\n\n<!-- redline:head=${HEAD} -->\n`);
  check('...and with a footer only the footer and its separator come off', tailFooter.findings.length === 1
    && tailFooter.findings[0].problem === 'Make the output exactly:\n\n    done  \n', JSON.stringify(tailFooter));
  const indentedMarker = parseReviewBody(`Keep this example as it is:\n\n    <!-- redline:head=${HEAD} -->`);
  check('...and so is an indented one at the end of a body', indentedMarker.findings[0]?.problem === `Keep this example as it is:\n\n    <!-- redline:head=${HEAD} -->`, JSON.stringify(indentedMarker));
  const approvalShaped = renderBody({ summary: 'Rename the flag to --force before this lands.', rule: 'none', unread: '', findings: [] }, 'APPROVE', HEAD);
  const asRequest = parseReviewBody(approvalShaped, { verdict: 'REQUEST_CHANGES' });
  check('a request for changes whose body reads as an approval is read whole, so its text is answered', asRequest.fields === false && asRequest.findings.length === 1
    && asRequest.findings[0].problem.includes('Rename the flag to --force before this lands.') && !asRequest.findings[0].problem.includes('redline:head'), JSON.stringify(asRequest));
  check('...while the same body read with no verdict to match is an approval with no finding', parseReviewBody(approvalShaped).fields === true && parseReviewBody(approvalShaped).findings.length === 0);
  check('a Redline request read as one is read into its fields', parseReviewBody(BODY, { verdict: 'REQUEST_CHANGES' }).fields === true && parseReviewBody(BODY, { verdict: 'REQUEST_CHANGES' }).findings.length === 4);
  const spaced = parseReviewBody(BODY.replace('- `src/c.js:4`: unused import', '- `src/c.js:4`: unused  import'), { verdict: 'REQUEST_CHANGES' });
  check('a body renderBody would not write (two spaces in a minor finding) is read whole, its text exact', spaced.fields === false && spaced.findings.length === 1
    && spaced.findings[0].problem.includes('- `src/c.js:4`: unused  import') && spaced.findings[0].problem.includes('_1 finding(s) dropped'), JSON.stringify(spaced.findings.map((f) => f.problem.slice(0, 60))));
  const zero = parseReviewBody(BODY.replace('### 2. Blocking: `README.md`', '### 2. Blocking: `README.md:0`'), { verdict: 'REQUEST_CHANGES' });
  check('...and so is one whose place has a line renderBody never writes', zero.fields === false && zero.findings[0].problem.includes('`README.md:0`'), JSON.stringify(zero.findings.map((f) => f.problem.slice(0, 60))));
  const blankCrlf = parseReviewBody('   \r\n');
  check('a body of spaces and a CRLF has no findings, and its text is the input as it came', blankCrlf.findings.length === 0 && blankCrlf.text === '   \r\n', JSON.stringify(blankCrlf));
  const crlfEnd = 'Use exactly this:\r\n\r\n```\r\nx = 1\r\n```\r\n';
  check('a CRLF request with no marker is its text exactly, line ends included', parseReviewBody(crlfEnd).findings[0]?.problem === crlfEnd, JSON.stringify(parseReviewBody(crlfEnd).findings));
  check('...and with one, only the marker and its CRLF blank line come off', parseReviewBody(`Keep:\r\n\r\n    a  \r\n\r\n<!-- redline:head=${HEAD} -->\r\n`).findings[0]?.problem === 'Keep:\r\n\r\n    a  ');
  const crlfBrief = buildBrief({ pr: { number: 7, title: 't', body: '', head: { ref: 'f' }, base: { ref: 'main', repo: { full_name: 'askalf/r' } } }, files: [], headSha: HEAD, review: parseReviewBody(BODY.replace(/\n/g, '\r\n'), { verdict: 'REQUEST_CHANGES' }), items: [], plan: { pm: 'npm', scripts: [] }, installNote: 'ok', diff: '' });
  check('a CRLF Redline body is read into fields and reaches the brief as posted', crlfBrief.includes('The review as posted.') && crlfBrief.includes('> export const token = process.env.X;\r\n> const y = 2;'));
  const known = parseReviewBody(BODY);
  check('Redline\'s own note, rule line and head marker are in no item', !known.findings.some((f) => /dropped|rule:|redline:head/.test([f.problem, f.quote, f.suggestion].join('\n'))));
  const approve = parseReviewBody(renderBody({ summary: 'Fine.', rule: 'none', unread: 'ignored', findings: [{ severity: 'minor', file: 'a.js', line: null, problem: 'x' }] }, 'APPROVE', HEAD, [DESCRIPTION_ONLY_NOTE]));
  check('an approval reads its minor finding, with no rule and no unread item', approve.findings.length === 1 && approve.findings[0].severity === 'minor' && approve.rule === null && approve.summary === 'Fine.', JSON.stringify(approve));
  const items = inlineItems([{ path: 'src/b.js', line: 3, body: ' Read it from the config. ' }, { path: 'src/c.js', line: null, original_line: 9, body: 'x' }, { path: 'z', line: 1, body: '  ' }]);
  check('inline comments keep path, line (original_line as a fallback) and trimmed body; empty ones drop',
    items.length === 2 && items[0].body === 'Read it from the config.' && items[0].line === 3 && items[1].line === 9);
  check('inline comments from a non-array are none', inlineItems(null).length === 0);
  const f = formatFinding(a);
  check('a finding is formatted with its place, quoted lines, problem and suggestion', f.startsWith('[1] blocking `src/b.js:1`\n> export const token') && f.includes('\nSuggested fix:\nconst token = read();'));
}

console.log('\n  toolchain detection and the run allowlist');
const root = mkdtempSync(join(tmpdir(), 'redline-fix-'));
const outside = mkdtempSync(join(tmpdir(), 'redline-fix-out-'));
mkdirSync(join(root, 'src'));
mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
writeFileSync(join(root, 'src', 'a.js'), 'export const a = 1;\n');
writeFileSync(join(root, 'test.mjs'), 'process.exit(0);\n');
writeFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'name: ci\n');
writeFileSync(join(outside, 'secret.txt'), 'top secret');
let symlinked = true;
try { symlinkSync(join(outside, 'secret.txt'), join(root, 'leak.txt')); } catch { symlinked = false; }
{
  const npm = detectRunner(['package.json', 'package-lock.json'], { scripts: { test: 'node --test', build: 'tsc', lint: '', release: 'x' } });
  check('npm with a lockfile: npm ci, and only the four scripts that exist and are not empty', npm.pm === 'npm' && npm.install.join(' ') === 'npm ci --no-audit --no-fund --ignore-scripts' && npm.scripts.join() === 'test,build');
  check('npm without a lockfile installs', detectRunner(['package.json'], { scripts: {} }).install.join(' ') === 'npm install --no-audit --no-fund --ignore-scripts');
  check('no install runs dependencies\' lifecycle scripts', [['pnpm-lock.yaml'], ['yarn.lock'], ['bun.lock']].every((f) => detectRunner(f, {}).install.includes('--ignore-scripts')));
  // Yarn 2 rejects --mode=skip-build and Yarn 3+ dropped --skip-builds; both read YARN_ENABLE_SCRIPTS.
  const berry = (files, pkg) => { const r = detectRunner(files, pkg); return r.install.join(' ') === 'yarn install --immutable' && r.installEnv.YARN_ENABLE_SCRIPTS === 'false'; };
  check('yarn 2+ installs immutable with scripts off by variable, by .yarnrc.yml or packageManager, any Berry version',
    berry(['yarn.lock', '.yarnrc.yml'], {}) && berry(['yarn.lock'], { packageManager: 'yarn@2.4.2' }) && berry(['yarn.lock'], { packageManager: 'yarn@4.5.0' })
      && detectRunner(['yarn.lock'], { packageManager: 'yarn@4.5.0' }).install.every((a) => !/skip-build/.test(a)));
  check('yarn 2+ is marked for a version check before the install, yarn 1 is not',
    detectRunner(['yarn.lock', '.yarnrc.yml'], {}).berry === true && detectRunner(['yarn.lock'], { packageManager: 'yarn@1.22.22' }).berry === false);
  // A dependenciesMeta `built: true` overrides YARN_ENABLE_SCRIPTS, so the flag that skips builds is
  // always passed: --skip-builds in yarn 2, --mode=skip-build from 3 (checked against 2.4.2 and 4.5.0).
  check('berryInstall: the build-skipping flag of each major, nothing for an unknown version',
    berryInstall('2.4.2\n').join(' ') === 'yarn install --immutable --skip-builds'
      && berryInstall('4.5.0').join(' ') === 'yarn install --immutable --mode=skip-build'
      && berryInstall('warning: something\n3.6.4\n').join(' ') === 'yarn install --immutable --mode=skip-build'
      && berryInstall('1.22.22') === null && berryInstall('') === null && berryInstall('command not found') === null);
  check('yarn 1 keeps its flags and sets no variable',
    detectRunner(['yarn.lock'], { packageManager: 'yarn@1.22.22' }).install.join(' ') === 'yarn install --frozen-lockfile --ignore-scripts'
      && Object.keys(detectRunner(['yarn.lock'], { packageManager: 'yarn@1.22.22' }).installEnv).length === 0);
  check('pnpm, yarn and bun are read from their lockfiles', detectRunner(['pnpm-lock.yaml'], {}).pm === 'pnpm' && detectRunner(['yarn.lock'], {}).pm === 'yarn' && detectRunner(['bun.lockb'], {}).pm === 'bun' && detectRunner(['bun.lock'], {}).pm === 'bun');
  check('packageManager wins over a lockfile', detectRunner(['package-lock.json'], { packageManager: 'pnpm@9.1.0' }).pm === 'pnpm');
  check('no package.json: nothing to install, no scripts', detectRunner(['README.md'], null).pm === null && detectRunner(['README.md'], null).install === null);
  const plan = { pm: 'npm', scripts: ['test', 'build'], install: ['npm', 'ci'] };
  check('the allowlist as shown to the model', allowedCommands(plan).join(', ') === 'npm test, npm run build, node <file>, node --test <file>');
  check('npm test is allowed', allowedArgv('npm test', plan, root).argv.join(' ') === 'npm test');
  check('npm run build is allowed', allowedArgv('npm run build', plan, root).argv.join(' ') === 'npm run build');
  check('npm run test is the test script too', allowedArgv('npm run test', plan, root).argv.join(' ') === 'npm run test');
  check('a script that is not in package.json is refused', /allowlist/.test(allowedArgv('npm run lint', plan, root).error));
  check('a script outside the four is refused even if it exists', /allowlist/.test(allowedArgv('npm run release', { ...plan, scripts: ['release'] }, root).error));
  check('npm install is refused', /allowlist/.test(allowedArgv('npm install left-pad', plan, root).error));
  check('another package manager is refused', /allowlist/.test(allowedArgv('pnpm test', plan, root).error));
  check('npx, sh, curl and git are refused', ['npx foo', 'sh -c ls', 'curl http://x', 'git push'].every((c) => /allowlist/.test(allowedArgv(c, plan, root).error)));
  check('shell characters are refused before anything is parsed', ['npm test; rm -rf /', 'npm test && curl x', 'node test.mjs | tee', 'node $(x)', 'node test.mjs > out', 'node "test.mjs"', 'node test.mjs #c']
    .every((c) => /without a shell/.test(allowedArgv(c, plan, root).error)));
  check('node <file> inside the checkout is allowed, path normalised', allowedArgv('node ./test.mjs', plan, root).argv.join(' ') === 'node test.mjs');
  check('node --test <file> is allowed', allowedArgv('node --test test.mjs', plan, root).argv.join(' ') === 'node --test test.mjs');
  check('node with another flag is refused', /one file/.test(allowedArgv('node -e 1', plan, root).error) && /one file/.test(allowedArgv('node --eval test.mjs', plan, root).error));
  check('node with two files is refused', /one file/.test(allowedArgv('node a.mjs test.mjs', plan, root).error));
  check('node on a file outside the checkout is refused', /outside/.test(allowedArgv('node ../x.mjs', plan, root).error));
  check('node on a missing file is refused', /no such file/.test(allowedArgv('node nope.mjs', plan, root).error));
  check('node on a directory is refused', /directory/.test(allowedArgv('node src', plan, root).error));
  if (symlinked) check('node on a symlink out of the checkout is refused', /outside the checkout/.test(allowedArgv('node leak.txt', plan, root).error));
  check('an empty command is refused', /empty/.test(allowedArgv('  ', plan, root).error));
  check('with no package manager only node is allowed', /allowlist/.test(allowedArgv('npm test', { pm: null, scripts: [], install: null }, root).error) && allowedCommands({ pm: null, scripts: [] }).join() === 'node <file>,node --test <file>');
}

console.log('\n  the write sandbox');
{
  const err = (p) => { try { safeWritePath(root, p); return ''; } catch (e) { return e.message; } };
  check('a path inside resolves', safeWritePath(root, 'src/new.js').endsWith('new.js'));
  check('a new file in a new directory resolves', safeWritePath(root, 'src/deep/er/new.js').endsWith('new.js'));
  check('.. is refused', /outside/.test(err('../x')) && /outside/.test(err('src/../../x')));
  check('an absolute path is relative to the checkout, not the host', safeWritePath(root, '/src/a.js').endsWith('a.js'));
  check('backslashes are normalised', safeWritePath(root, 'src\\a.js').endsWith('a.js'));
  check('.github is refused, at any depth', /\.github/.test(err('.github/workflows/ci.yml')) && /\.github/.test(err('.github/CODEOWNERS')) && /\.github/.test(err('.github')));
  const prGithub = new Set(['.github/workflows/ci.yml', '.github/workflows/redline-fix.yml']);
  check('a .github file the PR changes is written; another there is still refused', safeWritePath(root, '.github/workflows/ci.yml', prGithub).endsWith('ci.yml')
    && /already changes/.test((() => { try { safeWritePath(root, '.github/workflows/other.yml', prGithub); return ''; } catch (e) { return e.message; } })()));
  check('the review and fix workflows are refused even when the PR changes them', /never written/.test((() => { try { safeWritePath(root, '.github/workflows/redline-fix.yml', prGithub); return ''; } catch (e) { return e.message; } })())
    && LANE_WORKFLOWS.test('.github/workflows/redline.yml') && LANE_WORKFLOWS.test('.github/workflows/redline-pin-bump.yaml') && !LANE_WORKFLOWS.test('.github/workflows/ci.yml') && !LANE_WORKFLOWS.test('.github/workflows/redline/x.yml'));
  const atHead = new Map([['.github/workflows/ci.yml', 'b1'], ['.github/workflows/redline.yml', 'b2'], ['.github/actions/a/action.yml', 'b3'], ['.github/CODEOWNERS', 'b4'], ['.github/changed.yml', 'b5']]);
  const g = editableGithub([{ filename: '.github/workflows/ci.yml', status: 'modified', sha: 'b1' }, { filename: '.github/workflows/redline.yml', status: 'modified', sha: 'b2' }, { filename: '.github/old.yml', status: 'removed', sha: 'b0' },
    { filename: '.github/actions/a/action.yml', status: 'added', sha: 'b3' }, { filename: 'src/a.js', status: 'modified', sha: 'b6' }, { filename: '.github/CODEOWNERS', status: 'renamed', sha: 'b4' }], atHead);
  check('editableGithub: the PR\'s .github files that exist at the head, less the lane\'s workflows', [...g].sort().join() === '.github/CODEOWNERS,.github/actions/a/action.yml,.github/workflows/ci.yml');
  check('editableGithub takes anything that is not a list as none', editableGithub(null).size === 0 && editableGithub([null, {}]).size === 0);
  check('editableGithub: a file absent from the reviewed tree, at another blob there, or with no blob named is not writable',
    editableGithub([{ filename: '.github/workflows/new.yml', status: 'added', sha: 'b7' }, { filename: '.github/changed.yml', status: 'modified', sha: 'b8' }, { filename: '.github/workflows/ci.yml', status: 'modified' }], atHead).size === 0
      && editableGithub([{ filename: '.github/workflows/ci.yml', status: 'modified', sha: 'b1' }]).size === 0);
  check('.git and node_modules are refused', /\.git or node_modules/.test(err('.git/config')) && /\.git or node_modules/.test(err('node_modules/x/index.js')) && /\.git or node_modules/.test(err('a/node_modules/b')));
  check('a directory is refused', /directory/.test(err('src')));
  check('the checkout root itself is refused', /outside/.test(err('')) && /outside/.test(err('.')));
  if (symlinked) check('a symlink is refused', /symlink/.test(err('leak.txt')));
  check('a .gitattributes is refused, at any depth', /gitattributes/.test(err('.gitattributes')) && /gitattributes/.test(err('src/.gitattributes')));
  let dirLinked = true;
  try { mkdirSync(join(root, '.github', 'workflows'), { recursive: true }); symlinkSync(join(root, '.github'), join(root, 'ghalias'), 'dir'); } catch { dirLinked = false; }
  if (dirLinked) {
    check('.github reached through a directory symlink is refused', /\.github.*directory symlink/.test(err('ghalias/workflows/ci.yml')));
    check('a .gitattributes reached through a directory symlink is refused', /gitattributes/.test(err('ghalias/../.gitattributes')) || /gitattributes/.test(err('ghalias/.gitattributes')));
  }
}

console.log('\n  redline-protected files');
{
  const raw = ['src/cc-template-data.json', PROTECTED_ATTR, 'set', 'src/a.js', PROTECTED_ATTR, 'unspecified',
    'b.json', PROTECTED_ATTR, 'unset', 'c.json', PROTECTED_ATTR, 'captured', 'd.json', PROTECTED_ATTR, 'false', ''].join('\0');
  const got = protectedFromCheckAttr(raw);
  check('set and valued paths are protected', got.has('src/cc-template-data.json') && got.has('c.json'));
  check('unspecified, unset and false are not', !got.has('src/a.js') && !got.has('b.json') && !got.has('d.json') && got.size === 2);
  check('empty output protects nothing', protectedFromCheckAttr('').size === 0);
  if (gitOk) {
    const attrs = { '.gitattributes': `data/*.json ${PROTECTED_ATTR}\n`, 'lib/.gitattributes': `vendor.js ${PROTECTED_ATTR}=vendored\n` };
    const got2 = protectedPaths(attrs, ['data/payload.json', 'lib/vendor.js', 'src/a.js', 'vendor.js']);
    check('a snapshot of .gitattributes decides, nested ones included', got2.has('data/payload.json') && got2.has('lib/vendor.js') && got2.size === 2);
    check('no snapshot protects nothing', protectedPaths({}, ['data/payload.json']).size === 0);
    check('no paths asks git nothing', protectedPaths(attrs, []).size === 0);
  }
}

console.log('\n  a new PR description');
{
  check('a changed description passes', descriptionProblem('Adds the token, read from the config.', 'Adds it.') === null);
  check('empty or unchanged is refused', /empty/.test(descriptionProblem('  ', 'Adds it.')) && /current description/.test(descriptionProblem('Adds it.\n', 'Adds it.')));
  check('attribution is refused', /attribution/.test(descriptionProblem('Body.\n\nhttps://claude.ai/code/session_01abc', 'x'))
    && /attribution/.test(descriptionProblem('Body.\n\nCo-Authored-By: Claude <noreply@anthropic.com>', 'x')));
  check('an em or en dash is refused', /dash/.test(descriptionProblem('A \u2014 B', 'x')) && /dash/.test(descriptionProblem('1\u20132', 'x')));
  check('a description longer than the brief shows is never rewritten', /not rewritten whole/.test(descriptionProblem('short', 'x'.repeat(LIMITS.bodyChars + 1))));
  check('the limit is the raw length the brief cuts: leading whitespace counts',
    /not rewritten whole/.test(descriptionProblem('short', ' '.repeat(100) + 'x'.repeat(LIMITS.bodyChars - 50))));
  check('the limit is the raw length the brief cuts: CRLF counts',
    /not rewritten whole/.test(descriptionProblem('short', 'ab\r\n'.repeat(Math.floor(LIMITS.bodyChars / 4) + 1))));
  check('a body exactly at the limit can still be rewritten', descriptionProblem('short', 'x'.repeat(LIMITS.bodyChars)) === null);
  check('the new text has a ceiling', /longer than/.test(descriptionProblem('y'.repeat(LIMITS.descriptionChars + 1), 'x')));
}

console.log('\n  what gets staged');
{
  const big = (p) => (p === 'big.bin' ? LIMITS.fileBytes + 1 : 10);
  const r = stageable(['src/a.js', '.github/workflows/ci.yml', 'package-lock.json', 'big.bin', 'src/new.js'], { installDirty: ['package-lock.json', 'src/new.js'], written: new Set(['src/new.js']), sizeOf: big });
  check('files the fix changed are kept', r.keep.join() === 'src/a.js,src/new.js');
  check('.github, a file over 1 MB and what the install dirtied are left out, each with its reason',
    r.skipped.map((s) => s.path).join() === '.github/workflows/ci.yml,package-lock.json,big.bin'
    && /\.github/.test(r.skipped[0].why) && /install/.test(r.skipped[1].why) && /larger/.test(r.skipped[2].why));
  check('a path the install dirtied that the model then wrote is the fix', r.keep.includes('src/new.js'));
  const gh = stageable(['.github/workflows/ci.yml', '.github/workflows/other.yml', 'src/a.js'], { github: new Set(['.github/workflows/ci.yml']) });
  check('a .github file the PR changes is staged; another there is left out', gh.keep.join() === '.github/workflows/ci.yml,src/a.js' && gh.skipped.length === 1 && gh.skipped[0].path === '.github/workflows/other.yml' && /not a file the PR changes/.test(gh.skipped[0].why));
  const q = stageable(['src/a.js', 'src/data.json', '.gitattributes', 'lib/.gitattributes'], { protectedSet: new Set(['src/data.json']) });
  check('a protected path and any .gitattributes are left out, each with its reason',
    q.keep.join() === 'src/a.js' && q.skipped.map((x) => `${x.path}:${x.why}`).join('|') === `src/data.json:marked ${PROTECTED_ATTR}|.gitattributes:a .gitattributes|lib/.gitattributes:a .gitattributes`);
}

console.log('\n  the commit subject');
{
  check('the model line gets the fix: prefix', commitSubject('reset the cursor on an empty page') === 'fix: reset the cursor on an empty page');
  check('a prefix the model added is not doubled', commitSubject('fix: reset the cursor') === 'fix: reset the cursor' && commitSubject('fix(pager)!: reset the cursor') === 'fix: reset the cursor');
  check('em and en dashes become commas', commitSubject('reset the cursor \u2014 twice') === 'fix: reset the cursor, twice' && !/[\u2013\u2014]/.test(commitSubject('a\u2013b')));
  check('issue closers are removed', commitSubject('reset the cursor (fixes #12)') === 'fix: reset the cursor' && commitSubject('Resolves askalf/dario#5: keep the cursor') === 'fix: keep the cursor');
  check('a bare ref and a URL are removed', commitSubject('reset the cursor #12') === 'fix: reset the cursor' && commitSubject('see https://x.y/z reset') === 'fix: see reset');
  check('only the first line counts', commitSubject('reset the cursor\n\nCo-Authored-By: Someone') === 'fix: reset the cursor');
  check('a subject that credits a tool falls back to the default', commitSubject('Fix by Claude') === 'fix: address the review' && commitSubject('Generated with love') === 'fix: address the review' && commitSubject('AI cleanup') === 'fix: address the review');
  check('a subject that names the machinery falls back too', commitSubject('answer the Redline findings') === 'fix: address the review' && commitSubject('as the model suggested') === 'fix: address the review');
  check('an empty line falls back', commitSubject('') === 'fix: address the review' && commitSubject(null) === 'fix: address the review');
  const long = commitSubject(`keep ${'the cursor '.repeat(20)}steady`);
  check(`a long subject is cut at a word under ${LIMITS.subjectChars} characters`, long.length <= LIMITS.subjectChars && !/\s$/.test(long) && long.startsWith('fix: keep the cursor'));
  check('trailing punctuation is dropped', commitSubject('reset the cursor.') === 'fix: reset the cursor');
  check('the banned list catches the shapes the ops tick refuses', ['co-authored', 'signed-off', 'Claude', 'GPT', 'Copilot', 'LLM'].every((w) => SUBJECT_BANNED.test(w)));
  check('an attribution trailer in a message is found', hasAttributionTrailer('fix: x\n\nCo-Authored-By: A <a@b>') && hasAttributionTrailer('x\n\nGenerated with a tool') && hasAttributionTrailer('x\nSigned-off-by: a'));
  check('a clean message has none', !hasAttributionTrailer('fix: reset the cursor\n\nThe cursor restarts at zero when the page changes.'));
}

console.log('\n  notes for the PR comment');
{
  check('a bare ref becomes a code span', neutraliseRefs('see #12 and #345.') === 'see `#12` and `#345`.');
  check('a ref already in code is left alone', neutraliseRefs('see `#12` and ``#13``') === 'see `#12` and ``#13``');
  check('a ref in a fenced block is left alone', neutraliseRefs('a #1\n```\n#2\n```\n#3') === 'a `#1`\n```\n#2\n```\n`#3`');
  check('an owner/repo#N ref is neutralised as a whole', neutraliseRefs('see askalf/dario#5.') === 'see `askalf/dario#5`.');
  check('a word glued to a ref is not a ref', neutraliseRefs('issue#5') === 'issue#5');
  check('an HTML entity and a heading are not refs', neutraliseRefs('&#39; and # heading and c#') === '&#39; and # heading and c#');
  const n = cleanNotes('Done \u2014 twice.\nCo-Authored-By: X <x@y>\nGenerated with tool\nSee #4.\n');
  check('cleanNotes drops trailer lines, replaces dashes and neutralises refs', n === 'Done, twice.\nSee `#4`.');
  check(`cleanNotes caps at ${LIMITS.notesChars}`, cleanNotes('x'.repeat(LIMITS.notesChars + 500)).length <= LIMITS.notesChars && cleanNotes('x'.repeat(LIMITS.notesChars + 500)).endsWith('(truncated)'));
  check('TAP totals are summarised', summariseTests('ok 1\n# tests 3\n# pass 2\n# fail 1\n') === '2 pass, 1 fail');
  check('a jest summary line is summarised', summariseTests('Tests:       3 passed, 3 total\n') === '3 passed, 3 total');
  check('the own-style line is summarised', summariseTests('  12 pass, 0 fail\n') === '12 pass, 0 fail');
  check('anything else is the tail', summariseTests('a\nb\nc\nd\n') === 'b | c | d');
  const r = renderNotes({ outcome: 'fixed', summary: 'Reads the token from the config \u2014 see #3.', files: ['src/b.js'], tests: { command: 'npm test', exit_code: 0, summary: '2 pass, 0 fail' }, skipped: [{ path: '.github/x', why: 'under .github/' }] });
  check('fixed notes: summary, files, what was left out, tests; clean', r.includes('Reads the token from the config, see `#3`.') && r.includes('Files: `src/b.js`') && r.includes('Left out: `.github/x` (under .github/)') && r.includes('Tests: `npm test` exited 0 (2 pass, 0 fail)') && !/[\u2013\u2014]/.test(r));
  check('refused notes are the reason', renderNotes({ outcome: 'refused', reason: 'the head moved' }) === 'the head moved');
  check('no_change notes say so', /No file changed\./.test(renderNotes({ outcome: 'no_change', summary: 's' })));
  check('fixed notes without a test script say so', /no test script/.test(renderNotes({ outcome: 'fixed', summary: 's', files: ['a'] })));
}

console.log('\n  fix.json');
{
  const base = { repo: 'askalf/r', pr: 7, headSha: HEAD, model: 'm' };
  const fixed = fixRecord({ ...base, outcome: 'fixed', newHead: OTHER, commits: [{ sha: OTHER, subject: 'fix: x' }], files: ['a'], tests: { command: 'npm test', exit_code: 0, summary: '1 pass, 0 fail' }, turns: 3, notes: 'n' });
  check('the record has exactly the contract keys', Object.keys(fixed).join() === 'version,repo,pr,base_head,new_head,outcome,commits,files,tests,turns,model,notes,description,run');
  check('outside a workflow run the record names none', fixed.run === null && fixProblem(fixed) === null);
  const named = fixRecord({ ...base, outcome: 'refused', notes: 'why', run: { id: 45405973359, attempt: 2, extra: 'dropped' } });
  check('in one it names the run and the attempt, and nothing else', JSON.stringify(named.run) === '{"id":45405973359,"attempt":2}' && fixProblem(named) === null);
  check('a run that is not two positive integers is written as none, and refused when read',
    fixRecord({ ...base, outcome: 'refused', notes: 'why', run: { id: 0, attempt: 1 } }).run === null
    && fixRecord({ ...base, outcome: 'refused', notes: 'why', run: { id: 7 } }).run === null
    && /run must be/.test(fixProblem({ ...fixed, run: { id: 7, attempt: 0 } })) && /run must be/.test(fixProblem({ ...fixed, run: { id: '7', attempt: 1 } }))
    && /run must be/.test(fixProblem({ ...fixed, run: [7, 1] })) && /run must be/.test(fixProblem({ ...fixed, run: 'x' })));
  const older = { ...fixed };
  delete older.run;
  check('a record from before the field is still read', fixProblem(older) === null);
  check('runIdentity reads the runner\'s run and attempt', JSON.stringify(runIdentity({ GITHUB_RUN_ID: '45405973359', GITHUB_RUN_ATTEMPT: '2' })) === '{"id":45405973359,"attempt":2}');
  check('and is null when either is missing, blank, zero or not a number', runIdentity({}) === null && runIdentity({ GITHUB_RUN_ID: '5' }) === null
    && runIdentity({ GITHUB_RUN_ID: '', GITHUB_RUN_ATTEMPT: '1' }) === null && runIdentity({ GITHUB_RUN_ID: '0', GITHUB_RUN_ATTEMPT: '1' }) === null
    && runIdentity({ GITHUB_RUN_ID: '5', GITHUB_RUN_ATTEMPT: '1x' }) === null && runIdentity({ GITHUB_RUN_ID: '-5', GITHUB_RUN_ATTEMPT: '1' }) === null);
  check('runIdentity reads any positive safe integer, as runProblem accepts it, and nothing past that',
    JSON.stringify(runIdentity({ GITHUB_RUN_ID: '1000000000000000', GITHUB_RUN_ATTEMPT: '1' })) === '{"id":1000000000000000,"attempt":1}'
    && JSON.stringify(runIdentity({ GITHUB_RUN_ID: String(Number.MAX_SAFE_INTEGER), GITHUB_RUN_ATTEMPT: '3' })) === `{"id":${Number.MAX_SAFE_INTEGER},"attempt":3}`
    && runIdentity({ GITHUB_RUN_ID: '9007199254740992', GITHUB_RUN_ATTEMPT: '1' }) === null
    && runIdentity({ GITHUB_RUN_ID: '5', GITHUB_RUN_ATTEMPT: '99999999999999999999' }) === null
    && runIdentity({ GITHUB_RUN_ID: '1e3', GITHUB_RUN_ATTEMPT: '1' }) === null && runIdentity({ GITHUB_RUN_ID: ' 5', GITHUB_RUN_ATTEMPT: '1' }) === null
    && runIdentity({ GITHUB_RUN_ID: '0x10', GITHUB_RUN_ATTEMPT: '1' }) === null && runIdentity({ GITHUB_RUN_ID: '000', GITHUB_RUN_ATTEMPT: '1' }) === null
    && fixProblem(fixRecord({ ...base, outcome: 'refused', notes: 'why', run: runIdentity({ GITHUB_RUN_ID: '1000000000000000', GITHUB_RUN_ATTEMPT: '1' }) })) === null);
  check('fixed passes', fixProblem(fixed) === null && fixed.version === FIX_VERSION);
  check('no_change passes with no commit', fixProblem(fixRecord({ ...base, outcome: 'no_change', notes: 'n', turns: 1 })) === null);
  check('tests_failed passes with files and tests and no commit', fixProblem(fixRecord({ ...base, outcome: 'tests_failed', files: ['a'], tests: { command: 'npm test', exit_code: 1, summary: '' }, notes: 'n' })) === null);
  check('refused passes', fixProblem(fixRecord({ ...base, outcome: 'refused', notes: 'why' })) === null);
  check('a dry-run fixed record has files, no commit and no new head', fixProblem(fixRecord({ ...base, outcome: 'fixed', files: ['a'], notes: 'n' })) === null);
  const bad = (patch) => fixProblem({ ...fixed, ...patch });
  check('schema: version', /version/.test(bad({ version: 2 })));
  check('schema: repo, pr, base_head', /repo/.test(bad({ repo: 'x' })) && /pr/.test(bad({ pr: '7' })) && /base_head/.test(bad({ base_head: HEAD.slice(0, 7) })));
  check('schema: new_head is a sha or null', /new_head/.test(bad({ new_head: 'abc' })) && bad({ new_head: null, commits: [] }) === null);
  check('schema: outcome is one of the four', /outcome/.test(bad({ outcome: 'done' })) && OUTCOMES.join() === 'fixed,no_change,tests_failed,refused');
  check('schema: commits need sha and subject', /commit 1/.test(bad({ commits: [{ sha: OTHER }] })));
  check('schema: new_head is the last commit', /last commit/.test(bad({ new_head: HEAD })));
  check('schema: a non-fixed outcome carries no commit', /carries no commit/.test(bad({ outcome: 'refused' })));
  check('schema: files are paths', /files/.test(bad({ files: [''] })) && /files/.test(bad({ files: 'a' })));
  check('schema: tests is null or the triple', /tests/.test(bad({ tests: { command: 'x' } })) && bad({ tests: null }) === null);
  check('schema: turns, model, notes', /turns/.test(bad({ turns: -1 })) && /model/.test(bad({ model: 1 })) && /notes/.test(bad({ notes: 'a \u2014 b' })) && /notes/.test(bad({ notes: 'x'.repeat(LIMITS.notesChars + 1) })));
  check('schema: not an object', /object/.test(fixProblem(null)) && /object/.test(fixProblem([fixed])));
  const dir = mkdtempSync(join(tmpdir(), 'redline-fix-json-'));
  saveFix(join(dir, 'nested'), fixed);
  check('saveFix writes fix.json and notes.md', JSON.stringify(JSON.parse(readFileSync(join(dir, 'nested', 'fix.json'), 'utf8'))) === JSON.stringify(fixed) && readFileSync(join(dir, 'nested', 'notes.md'), 'utf8') === 'n\n');
  rmSync(dir, { recursive: true, force: true });
}

console.log('\n  finish_fix and the loop');
{
  check('the tool set is the contract', TOOLS.map((t) => t.name).join() === 'fix_list,fix_read,fix_search,fix_edit,fix_write,fix_run,fix_describe,finish_fix');
  // dario remaps a client tool with a common name (read_file, write_file, run, search, list_files, ...)
  // onto Claude Code's own and sends the rest as mcp__client__<name>. Every name must be one no client
  // uses, so the whole set goes out one way.
  const COMMON = ['list_files', 'read_file', 'search', 'write_file', 'run', 'read', 'write', 'edit', 'bash', 'grep', 'glob', 'shell', 'ls', 'list_dir'];
  check('every tool is fix_* or finish_fix, and none is a common tool name dario remaps',
    TOOLS.every((t) => /^(fix_[a-z]+|finish_fix)$/.test(t.name) && !COMMON.includes(t.name)));
  check('finish_fix needs a summary and, when fixed, a subject', /summary/.test(checkFinish({ outcome: 'fixed' }).error) && /subject/.test(checkFinish({ outcome: 'fixed', summary: 's' }).error));
  check('refused needs a reason', /reason/.test(checkFinish({ outcome: 'refused' }).error) && checkFinish({ outcome: 'refused', reason: 'r' }).sub.reason === 'r');
  check('an unknown outcome is refused', /outcome/.test(checkFinish({ outcome: 'partial', summary: 's', subject: 'x' }).error));
  check('the subject is sanitised on the way in', checkFinish({ outcome: 'fixed', summary: 's', subject: 'Fix: reset \u2014 now (fixes #1)' }).sub.subject === 'fix: reset, now');
  check('machinery narration in the summary is bounced with the phrase', /"AI-generated"/.test(checkFinish({ outcome: 'fixed', summary: 'Removed the AI-generated line.', subject: 'x' }).error));
  check('machinery narration in the reason is bounced', /"gating lane"/.test(checkFinish({ outcome: 'refused', reason: 'The gating lane is wrong.' }).error));
  const m = [{ role: 'user', content: 'brief' }];
  askForFinish(m); askForFinish(m);
  check('askForFinish appends the instruction to the last user turn once', m[0].content === `brief\n\n${FINISH_REQUIRED}`);
  const arr = [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: 'x' }] }];
  askForFinish(arr);
  check('and as a text block after tool results', arr[0].content.length === 2 && arr[0].content[1].text === FINISH_REQUIRED);
}
console.log('\n  what the model is shown');
{
  check('a product name dario removes from prose is altered in transit', alteredInTransit('Works with LibreChat and TypingMind.') && alteredInTransit('also Roo Code, roo-cline and claude-bridge'));
  check('the regex literal in dario that lists them is altered too (dario#1936 line 621)', alteredInTransit('  /\\b(librechat|typingmind)\\b/gi,'));
  check('a name in a path or a slug stays, as dario leaves it', !alteredInTransit('src/librechat.ts') && !alteredInTransit('see ./typingmind/ and x_librechat') && !alteredInTransit('librechat/README.md'));
  check('the words dario leaves in content stay (continue, gateway, cursor)', !alteredInTransit('continue; // gateway cursor openai') && !alteredInTransit(''));
  check('alteredLines numbers the altered lines from 1', alteredLines('a\nLibreChat here\nb\n/x/librechat\nTypingMind') .join() === '2,5');
  check(`a read stays under the cut the connection makes (${CONNECTION_CUT_CHARS})`, LIMITS.readChars < CONNECTION_CUT_CHARS - 1_000 && LIMITS.readLines === 400);

  const dir = mkdtempSync(join(tmpdir(), 'redline-fix-shown-'));
  writeFileSync(join(dir, 'big.txt'), Array.from({ length: 1000 }, (_, i) => `line ${i + 1} ${'x'.repeat(90)}`).join('\n'));
  let r = fixRead(dir, { path: 'big.txt' });
  const rows = r.split('\n').filter((l) => /^\d+\t/.test(l));
  check('a default read is at most 400 lines and under readChars, and says where to read on',
    rows.length <= 400 && rows[0].startsWith('1\t') && r.length <= LIMITS.readChars && new RegExp(`read on with start_line ${rows.length + 1}\\)`).test(r) && r.endsWith('(file has 1000 lines)'), r.slice(-200));
  writeFileSync(join(dir, 'short.txt'), Array.from({ length: 401 }, (_, i) => `s${i + 1}`).join('\n'));
  r = fixRead(dir, { path: 'short.txt' });
  check('401 short lines: 400 shown, and the read says to go on at 401', r.split('\n').filter((l) => /^\d+\t/.test(l)).length === 400 && /\(shown to line 400 of 401: read on with start_line 401\)/.test(r), r.slice(-120));
  r = fixRead(dir, { path: 'short.txt', start_line: 1, end_line: 900 });
  check('an end_line past the 400-line cap says to go on too', /read on with start_line 401\)/.test(r));
  r = fixRead(dir, { path: 'short.txt', start_line: 401 });
  check('the last line, then nothing to read on', r === '401\ts401\n(file has 401 lines)', r);
  writeFileSync(join(dir, 'huge-line.txt'), `${'q'.repeat(130_000)}\nafter\n`);
  r = fixRead(dir, { path: 'huge-line.txt' });
  check('a first line longer than redline_read\'s own cap still shows its start and how to go on', r.length <= LIMITS.readChars && r.startsWith('1\tqqq')
    && /its first \d+ of 130000 characters are above/.test(r) && /read on with start_line 2\)/.test(r), r.slice(-300));
  mkdirSync(join(dir, 'sub'));
  check('a directory is fix_list\'s', fixRead(dir, { path: 'sub' }) === 'error: that is a directory; use fix_list');
  r = fixRead(dir, { path: 'big.txt', start_line: 990, end_line: 2000 });
  check('a read past the end stops at the last line', r.split('\n').filter((l) => /^\d+\t/.test(l)).length === 11 && !/read on/.test(r));
  r = fixRead(dir, { path: 'big.txt', start_line: 10, end_line: 12 });
  check('a read of a range is that range', r === `10\tline 10 ${'x'.repeat(90)}\n11\tline 11 ${'x'.repeat(90)}\n12\tline 12 ${'x'.repeat(90)}\n(file has 1000 lines)`, r);
  writeFileSync(join(dir, 'names.js'), '// works with LibreChat\nconst p = "src/librechat.ts";\nexport const n = 1;\n');
  r = fixRead(dir, { path: 'names.js' });
  check('a read names the lines shown with words removed, and only those', /\(line 1: shown with words removed on the way to you, and whole on disk\. Never put such a line in fix_edit's old_text/.test(r) && !/line 2/.test(r), r);
  writeFileSync(join(dir, 'long.txt'), `${'z'.repeat(50_000)}\nsecond\n`);
  r = fixRead(dir, { path: 'long.txt' });
  check('a line longer than a read shows its start and says so', r.length <= LIMITS.readChars && /\(line 1 goes on past what one read shows/.test(r) && /read on with start_line 2\)/.test(r));
  check('a read error passes through', /^error:/.test(fixRead(dir, { path: '../x' })) && /^error:/.test(fixRead(dir, { path: 'none.txt' })));
  r = fixSearch(dir, { pattern: 'LibreChat|export', path: 'names.js' });
  check('a search names the matches shown with words removed, by path', /names\.js:1: /.test(r) && /\(shown with words removed on the way to you, and whole on disk: names\.js line 1\)$/.test(r), r);
  check('a search with no match says so', fixSearch(dir, { pattern: 'nothing-matches-this' }) === '(no matches)');
  writeFileSync(join(dir, 'wide.txt'), Array.from({ length: 80 }, () => 'y'.repeat(400)).join('\n'));
  r = fixSearch(dir, { pattern: 'y{10}', path: 'wide.txt' });
  check('a search result stays under readChars and says how many matches it left out', r.length <= LIMITS.readChars && /\(\d+ more matches not shown: the output cap; narrow the pattern or the path\)$/.test(r), r.slice(-200));
  // 80 matches the model is shown with words removed, in files with long paths: the note is
  // grouped by path and bounded, so the whole result, note included, stays under readChars.
  const deep = join(dir, 'a'.repeat(60), 'b'.repeat(60));
  mkdirSync(deep, { recursive: true });
  for (let f = 0; f < 8; f++) writeFileSync(join(deep, `${'c'.repeat(40)}${f}.txt`), Array.from({ length: 10 }, (_, i) => `LibreChat ${i}`).join('\n'));
  r = fixSearch(dir, { pattern: 'LibreChat', path: 'a'.repeat(60) });
  const note = r.split('\n').at(-1);
  check('80 altered matches under long paths: grouped by path, bounded, the whole result under readChars', r.length <= LIMITS.readChars
    && note.startsWith('(shown with words removed') && note.length < 2_000 && /lines 1, 2, 3, 4, 5, 6, 7, 8, 9, 10/.test(note) && (note.match(/c{40}0\.txt/g) ?? []).length === 1, note.slice(0, 300));
  rmSync(dir, { recursive: true, force: true });
  check('occurrences counts overlapping matches', occurrences('aaa', 'aa') === 2 && occurrences('abab', 'ab') === 2 && occurrences('x', '') === 0);
  check('shownText removes as dario does, path and slug names kept', shownText('// LibreChat enabled, see src/librechat.ts') === '//  enabled, see src/librechat.ts');
  // dario's scrubWithPatterns over CONTENT_FRAMEWORK_PATTERNS, as written there: shownView must agree.
  const darioScrub = (text) => {
    let result = text;
    for (const pattern of [/\b(roo[- ]?cline|roo[- ]?code|big[- ]?agi|claude[- ]?bridge)\b/gi, /\b(librechat|typingmind)\b/gi]) {
      pattern.lastIndex = 0;
      result = result.replace(pattern, (match, ...args) => {
        const offset = args[args.length - 2];
        const src = args[args.length - 1];
        const before = offset > 0 ? src[offset - 1] : '';
        const after = offset + match.length < src.length ? src[offset + match.length] : '';
        if (before === '.' || before === '/' || before === '\\' || before === '-' || before === '_') return match;
        if (after === '/' || after === '\\') return match;
        return '';
      });
    }
    return result;
  };
  const samples = ['Roo Code and roo-cline/x, .typingmind LibreChat_TypingMind', 'big agi\nclaude bridge!\r\nLibreChatTypingMind', 'x LibreChat y', '/librechat roocode-librechat', ''];
  check('shownView shows what dario sends, for every sample', samples.every((t) => shownView(t).shown === darioScrub(t)), samples.find((t) => shownView(t).shown !== darioScrub(t)));
  check('shownView maps each shown character to its place on disk', JSON.stringify(shownView('x LibreChat y')) === JSON.stringify({ shown: 'x  y', map: [0, 1, 11, 12] })
    && samples.every((t) => { const v = shownView(t); return v.map.length === v.shown.length && [...v.shown].every((c, i) => t[v.map[i]] === c); }));
  {
    const d2 = mkdtempSync(join(tmpdir(), 'redline-fix-shown2-'));
    const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    const cutAt = LIMITS.readChars - 2_000 - 300;
    writeFileSync(join(d2, 'emoji.txt'), `${'q'.repeat(cutAt - 1)}\u{1F600}${'z'.repeat(2_000)}\nend\n`);
    const er = fixRead(d2, { path: 'emoji.txt' });
    check('a long line is cut between characters, never inside one', er.startsWith('1\tqqq') && !LONE.test(er) && /goes on past what one read shows/.test(er));
    writeFileSync(join(d2, 'blob.bin'), Buffer.alloc(LIMITS.readFileBytes + 1_000));
    check('a large binary is refused from its first 8 KB', fixRead(d2, { path: 'blob.bin' }) === 'error: binary file, not readable as text');
    writeFileSync(join(d2, 'big.log'), Buffer.alloc(LIMITS.readFileBytes + 1_000, 'a'));
    check('a text file past readFileBytes is refused, and the error says the lane does not change it', /^error: the file is \d+ bytes, more than fix_read reads \(\d+\), and the fix lane does not change a file this large$/.test(fixRead(d2, { path: 'big.log' })));
    // writeWhole: in place, the same file, so its mode stays; a file that cannot be opened is an
    // ordinary error; a write or close that fails once the file is open is WriteFailed, closed once.
    const run = join(d2, 'run.sh');
    writeFileSync(run, '#!/bin/sh\necho a\n');
    if (process.platform !== 'win32') chmodSync(run, 0o640);
    // Through a descriptor, so no check by path comes before a use of the path.
    const fstatOf = (p) => { const fd = openSync(p, 'r'); try { return fstatSync(fd); } finally { closeSync(fd); } };
    const before = fstatOf(run);
    writeWhole(run, 'run.sh', Buffer.from('#!/bin/sh\necho b\n'));
    const after = fstatOf(run);
    check('a write lands in the same file and keeps its mode', readFileSync(run, 'utf8') === '#!/bin/sh\necho b\n' && after.ino === before.ino
      && (process.platform === 'win32' || (after.mode & 0o7777) === 0o640) && !readdirSync(d2).some((n) => n.startsWith('.fix-')), `${before.ino} ${after.ino} ${(after.mode & 0o7777).toString(8)}`);
    mkdirSync(join(d2, 'dir'));
    const notOpen = await throws(() => writeWhole(join(d2, 'dir'), 'dir', Buffer.from('x')));
    check('a file that cannot be opened is an ordinary error, not WriteFailed', notOpen !== null && !(notOpen instanceof WriteFailed), String(notOpen));
    let closes = 0;
    const counted = (extra) => ({ ...WRITE_IO, closeSync: (fd) => { closes++; closeSync(fd); }, ...extra });
    const wErr = await throws(() => writeWhole(run, 'run.sh', Buffer.from('x'), counted({ writeFileSync: () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); } })));
    check('a write that fails is WriteFailed, names the file and the code, and closes once', wErr instanceof WriteFailed && wErr.message === 'writing run.sh failed partway (ENOSPC), so the file may be damaged' && closes === 1, `${wErr} closes=${closes}`);
    closes = 0;
    const cErr = await throws(() => writeWhole(run, 'run.sh', Buffer.from('y'), counted({ closeSync: (fd) => { closes++; closeSync(fd); throw Object.assign(new Error('EIO: i/o error, close'), { code: 'EIO' }); } })));
    check('a close that fails is WriteFailed too, and is not retried', cErr instanceof WriteFailed && /\(EIO\)/.test(cErr.message) && closes === 1, `${cErr} closes=${closes}`);
    // Two names for one file: refused with nothing changed, not WriteFailed.
    const one = join(d2, 'one.txt');
    const two = join(d2, 'two.txt');
    writeFileSync(one, 'shared');
    linkSync(one, two);
    const linked = await throws(() => writeWhole(one, 'one.txt', Buffer.from('changed')));
    check('a file with two names is refused, both unchanged', linked?.code === 'EMLINK' && !(linked instanceof WriteFailed) && /has 2 names \(hard links\)/.test(linked.message)
      && readFileSync(one, 'utf8') === 'shared' && readFileSync(two, 'utf8') === 'shared', String(linked));
    const created = join(d2, 'created.txt');
    writeWhole(created, 'created.txt', Buffer.from('new'));
    check('an absent file is created', readFileSync(created, 'utf8') === 'new');
    // A failure right after the exclusive open created the file is WriteFailed: the new file is a
    // change already. The same failure on an existing file, before it is truncated, is not.
    const fstatFails = { ...WRITE_IO, fstatSync: () => { throw Object.assign(new Error('EIO: i/o error, fstat'), { code: 'EIO' }); } };
    const afterCreate = await throws(() => writeWhole(join(d2, 'made.txt'), 'made.txt', Buffer.from('x'), fstatFails));
    check('a failure after the file was created is WriteFailed', afterCreate instanceof WriteFailed && /writing made\.txt failed partway \(EIO\)/.test(afterCreate.message), String(afterCreate));
    const beforeTruncate = await throws(() => writeWhole(created, 'created.txt', Buffer.from('y'), fstatFails));
    check('the same failure on an existing file before truncation is an ordinary error, the file unchanged', beforeTruncate?.code === 'EIO' && !(beforeTruncate instanceof WriteFailed) && readFileSync(created, 'utf8') === 'new', String(beforeTruncate));
    // A FIFO with no writer would block a plain open forever; it is refused at once.
    if (process.platform !== 'win32' && spawnSync('mkfifo', [join(d2, 'pipe')]).status === 0) {
      check('fix_read refuses a FIFO without blocking', fixRead(d2, { path: 'pipe' }) === 'error: pipe is not a regular file');
      const fifoOpen = await throws(() => openRegular(join(d2, 'pipe'), 'pipe'));
      check('openRegular refuses a FIFO', fifoOpen?.code === 'ENOTREG');
      const fifoWrite = await throws(() => writeWhole(join(d2, 'pipe'), 'pipe', Buffer.from('x')));
      check('writeWhole refuses a FIFO without blocking, nothing written', fifoWrite?.code === 'ENOTREG' && !(fifoWrite instanceof WriteFailed), String(fifoWrite));
    } else {
      console.log('  skip the FIFO checks: no mkfifo here');
    }
    rmSync(d2, { recursive: true, force: true });
  }
  check('unfinished prefixes the reason the dispatcher reads', unfinished(' the budget ran out. ') === `${UNFINISHED_PREFIX} the budget ran out.` && UNFINISHED_PREFIX === 'The fix run could not finish:');
}
const use = (name, input, id = `${name}-${Math.random()}`) => ({ content: [{ type: 'tool_use', id, name, input }] });
function loopWorld(turns, { canForce = true } = {}) {
  const calls = [];
  const tools = [];
  let t = 0;
  const ctx = {
    call: async (messages, toolChoice) => { calls.push({ messages: JSON.parse(JSON.stringify(messages)), toolChoice }); const step = turns[Math.min(calls.length - 1, turns.length - 1)]; return typeof step === 'function' ? step(messages, toolChoice) : step; },
    tool: async (name, input) => { tools.push([name, input]); return `ran ${name}`; },
    finalize: async (input) => (input.summary ? { sub: { outcome: 'fixed', ...input } } : { error: 'summary is required' }),
    now: () => (t += 1000), log: () => {}, canForce,
  };
  return { ctx, calls, tools };
}
{
  const w = loopWorld([use('fix_read', { path: 'a' }), use('finish_fix', { summary: 's', subject: 'x' })]);
  const r = await runLoop(w.ctx, 'brief');
  check('a tool call runs and its result goes back; finish_fix ends the loop', r.sub?.summary === 's' && r.turns === 2 && r.forced === false && w.tools[0][0] === 'fix_read' && JSON.stringify(w.calls[1].messages.at(-1)).includes('ran fix_read'));
  check('the brief is the first user turn, ending with the instruction', w.calls[0].messages[0].content.endsWith('finish with finish_fix.'));
}
{
  const w = loopWorld([use('fix_list', {})]);
  const r = await runLoop(w.ctx, 'brief');
  const forced = loopWorld([(m, tc) => (tc?.name === 'finish_fix' ? use('finish_fix', { outcome: 'refused', reason: 'r', summary: 's' }) : use('fix_list', {}))]);
  const rf = await runLoop(forced.ctx, 'brief');
  check('a finish under the spent budget says so (forced), one before it does not', rf.forced === true && rf.sub.outcome === 'refused' && rf.turns === LIMITS.forceFinishAt);
  check(`a model that never finishes is refused after ${LIMITS.turns} turns, not thrown`, /within 40 turns/.test(r.refused) && r.turns === LIMITS.turns && w.calls.length === LIMITS.turns);
  check(`tools are refused from turn ${LIMITS.forceFinishAt} on, with a forced tool_choice`, w.calls[LIMITS.forceFinishAt - 1].toolChoice?.name === 'finish_fix' && JSON.stringify(w.calls[LIMITS.forceFinishAt].messages.at(-1)).includes('budget is spent') && w.tools.length === LIMITS.forceFinishAt - 1);
}
{
  const w = loopWorld([(messages, tc) => (tc?.type === 'auto' && JSON.stringify(messages.at(-1)).includes(FINISH_REQUIRED.slice(0, 20)) ? use('finish_fix', { summary: 's', subject: 'x' }) : use('fix_list', {}))], { canForce: false });
  const r = await runLoop(w.ctx, 'brief');
  check('a model that rejects a forced choice gets tool_choice auto and the instruction in the user turn, then finishes',
    r.sub && w.calls.length === LIMITS.forceFinishAt && w.calls.every((c) => c.toolChoice?.type !== 'tool') && w.calls.at(-1).toolChoice?.type === 'auto');
}
{
  const w = loopWorld([{ content: [{ type: 'text', text: 'thinking' }] }, use('finish_fix', { summary: 's', subject: 'x' })]);
  const r = await runLoop(w.ctx, 'brief');
  check('a text-only turn is nudged back to the tools', r.sub && /discarded/.test(w.calls[1].messages.at(-1).content));
  const t = loopWorld([{ content: [{ type: 'text', text: 'prose' }] }]);
  const rr = await runLoop(t.ctx, 'brief');
  check(`${LIMITS.textOnlyTurns} text-only answers in a row are refused early`, /text-only/.test(rr.refused) && t.calls.length === LIMITS.textOnlyTurns);
  const e = loopWorld([{ content: [] }]);
  const re = await runLoop(e.ctx, 'brief');
  check('empty replies never enter the history and end the same way', /text-only/.test(re.refused) && e.calls.at(-1).messages.length === 1);
  const n = loopWorld([{}]);
  check('a reply with no content array throws', (await throws(() => runLoop(n.ctx, 'brief')))?.message.includes('no message content'));
}
{
  const w = loopWorld([use('finish_fix', { subject: 'x' }), use('finish_fix', { summary: 's', subject: 'x' })]);
  const r = await runLoop(w.ctx, 'brief');
  check('a bounced finish_fix is returned as an error and retried', r.sub && JSON.stringify(w.calls[1].messages.at(-1)).includes('is_error'));
}
{
  const w = loopWorld([use('fix_list', {})]);
  const r = await runLoop({ ...w.ctx, moved: async () => (w.calls.length === 2 ? 'the head moved to abc' : null) }, 'brief');
  check('a head that moved ends the loop before the next model call, with the turns made', r.refused === 'the head moved to abc' && r.turns === 2 && w.calls.length === 2);
}
{
  const A = 'a'.repeat(40);
  const ask = (answer) => movedOn({ readToken: 't', fetch: async () => answer() }, 'askalf/r', 7, A);
  const pr = (b, ok = true) => () => ({ ok, status: ok ? 200 : 502, json: async () => b });
  check('movedOn: null at the reviewed head, else the new head or the closed pull request',
    await ask(pr({ state: 'open', head: { sha: A } })) === null && await ask(pr({ state: 'open', head: { sha: 'b'.repeat(40) } })) === `the head moved to ${'b'.repeat(40)}`
      && await ask(pr({ state: 'closed', head: { sha: A } })) === 'the pull request is closed');
  check('movedOn: no answer from GitHub, or one that names no head, stops nothing',
    await ask(pr({ state: 'closed' }, false)) === null && await ask(() => { throw new Error('down'); }) === null && await ask(pr({ message: 'x' })) === null
      && await ask(() => ({ ok: true, json: async () => { throw new Error('no JSON'); } })) === null);
}
{
  const env = childEnv({ PATH: '/bin', GH_READ_TOKEN: 't', DARIO_API_KEY: 'k', HOME: '/root', SYSTEMROOT: 'C:\\Windows' }, '/scratch');
  check('children get PATH, a scratch HOME and CI, and no token or key', env.PATH === '/bin' && env.HOME === '/scratch' && env.CI === '1' && !('GH_READ_TOKEN' in env) && !('DARIO_API_KEY' in env));
  const f = onlyOrigins(async (u) => `ok ${u}`, ['https://api.github.com', 'http://127.0.0.1:3456/']);
  check('fetch is limited to GitHub and dario', (await f('https://api.github.com/x')) === 'ok https://api.github.com/x' && (await f('http://127.0.0.1:3456/v1/messages')).startsWith('ok') && (await throws(() => f('https://example.com/'))) !== null && (await throws(() => f('nope'))) !== null);
  const brief = buildBrief({ pr: { number: 7, title: 't', body: 'b', head: { ref: 'f' }, base: { ref: 'main', repo: { full_name: 'askalf/r' } } }, files: [{ status: 'modified', additions: 1, deletions: 0, filename: 'src/b.js' }], headSha: HEAD,
    review: parseReviewBody(BODY), items: inlineItems([{ path: 'src/b.js', line: 1, body: 'c' }]), plan: { pm: 'npm', scripts: ['test'] }, installNote: 'ok', diff: '+x' });
  const briefArgs = { pr: { number: 7, title: 't', body: 'Fix run 1, attempt 9', head: { ref: 'f' }, base: { ref: 'main', repo: { full_name: 'askalf/r' } } }, files: [], headSha: HEAD,
    review: parseReviewBody(BODY), items: [], plan: { pm: 'npm', scripts: ['test'] }, installNote: 'ok', diff: '' };
  const inRun = buildBrief({ ...briefArgs, run: { id: 45405973359, attempt: 2 } }).split('\n');
  check('in a workflow run the brief names the run and attempt directly under the head line', inRun[2] === `f -> main; head ${HEAD}` && inRun[3] === 'Fix run 45405973359, attempt 2' && inRun[4] === '');
  check('outside one it has no such line, whatever the description says', buildBrief(briefArgs).split('\n')[3] === '' && buildBrief({ ...briefArgs, run: { id: 0, attempt: 1 } }).split('\n')[3] === '');
  check('the brief carries the PR, the findings, the inline comments, the allowlist and the test script', /PR #7: t/.test(brief) && /\[1\] blocking `src\/b\.js:1`/.test(brief) && /\[1\] src\/b\.js:1\nc/.test(brief) && /run accepts: npm test, node <file>/.test(brief) && /Test script: `npm test`/.test(brief) && /PR diff:\n\+x/.test(brief));
}

console.log('\n  this repository\'s fix history');
{
  const H40 = 'a'.repeat(40);
  const c = (login, issue, body, at = '2026-11-10T01:41:17Z') => ({ user: { login }, issue_url: `https://api.github.com/repos/askalf/r/issues/${issue}`, body, created_at: at });
  const comments = [
    c(FIX_POSTER, 9, `## Fix not applied at ${H40}: refused\n\nno`),
    c('someone', 8, `## Fix at ${H40}\n\nnot ours`),
    c(FIX_POSTER, 7, `## Fix at ${H40}\n\nthis pull request`),
    c(FIX_POSTER, 6, `## Fix at ${H40}\r\n\r\nReads the token from the config.\r\n\r\nFiles: \`src/b.js\``, '2026-11-10T01:41:17Z'),
    c(FIX_POSTER, 5, `## Fix at ${H40}`, '2026-11-09T00:00:00Z'),
    c(FIX_POSTER, 4, 'a plain comment'),
  ];
  const fixes = appliedFixComments(comments, 7);
  check('history keeps only ci\'s applied fixes on other pull requests, newest first, notes kept, a heading with no notes too',
    fixes.map((f) => f.pr).join(',') === '6,5' && fixes[0].notes.startsWith('Reads the token') && !fixes[0].notes.includes('\r') && fixes[1].notes === '');
  check('history stops at its cap', appliedFixComments(Array.from({ length: 9 }, (_, i) => c(FIX_POSTER, 20 + i, `## Fix at ${H40}`)), 7).length === HISTORY.fixes);

  const at = Date.parse('2026-11-10T01:41:17Z');
  const rv = (login, state, t, body = '') => ({ user: { login }, state, submitted_at: t, body });
  const reviews = [rv('redline', 'CHANGES_REQUESTED', '2026-11-09T20:00:00Z', 'old'), rv('redline', 'CHANGES_REQUESTED', '2026-11-10T01:36:00Z', 'asked'),
    rv('other', 'APPROVED', '2026-11-10T02:00:00Z'), rv('redline', 'COMMENTED', '2026-11-10T02:10:00Z'), rv('redline', 'APPROVED', '2026-11-10T03:00:00Z')];
  const v = fixVerdicts(reviews, at, 'redline');
  check('the fix answered the reviewer\'s last change request before it, and the next verdict is the reviewer\'s own',
    v.asked.body === 'asked' && v.next === 'approved');
  check('a later change request is "changes requested again"; none is "no verdict yet"',
    fixVerdicts([rv('redline', 'CHANGES_REQUESTED', '2026-11-11T00:00:00Z')], at, 'redline').next === 'changes requested again'
      && fixVerdicts([], at, 'redline').next === 'no verdict yet' && fixVerdicts([], at, 'redline').asked === null);
  check('a finding is one line, cut', historyFinding({ severity: 'blocking', file: 'src/b.js', line: 3, problem: 'a\n  b ' + 'x'.repeat(400) }).startsWith('blocking src/b.js:3: a b x')
    && historyFinding({ severity: 'minor', file: null, line: null, problem: 'p' }) === 'minor: p'
    && historyFinding({ severity: 'blocking', file: 'f', line: null, problem: 'x'.repeat(400) }).length <= 'blocking f: '.length + HISTORY.problemChars);

  const paths = [];
  const ctx = { readToken: 't', sleep: async () => {}, fetch: async (url) => {
    paths.push(String(url).replace('https://api.github.com', ''));
    const body = String(url).includes('/issues/comments') ? comments : String(url).includes('/pulls/6/reviews') ? [rv('redline', 'CHANGES_REQUESTED', '2026-11-10T01:36:00Z', BODY), rv('redline', 'APPROVED', '2026-11-10T03:00:00Z')] : [];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  } };
  const hist = await repoFixHistory(ctx, 'askalf/r', 7, 'redline');
  check('history reads the newest comments once and each fixed pull request\'s reviews once',
    paths[0] === '/repos/askalf/r/issues/comments?sort=created&direction=desc&per_page=100' && paths.slice(1).join(',') === '/repos/askalf/r/pulls/6/reviews?per_page=100&page=1,/repos/askalf/r/pulls/5/reviews?per_page=100&page=1');
  check('each entry names the pull request, the next verdict, the findings it answered and the notes',
    hist.length === 2 && hist[0].pr === 6 && hist[0].next === 'approved' && hist[0].findings.length > 0 && hist[0].notes.startsWith('Reads the token') && hist[1].next === 'no verdict yet');
  // Reviews come oldest first: the answered change request and the verdict can be past page one.
  const old = Array.from({ length: 100 }, (_, i) => rv('redline', 'CHANGES_REQUESTED', `2026-10-01T00:${String(i % 60).padStart(2, '0')}:00Z`, 'old'));
  const pager = (pages) => ({ readToken: 't', sleep: async () => {}, fetch: async (url) => {
    const page = Number(/[?&]page=(\d+)/.exec(String(url))?.[1] ?? 1);
    return new Response(JSON.stringify(pages(page)), { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  const two = await allReviews(pager((page) => page === 1 ? old : [rv('redline', 'CHANGES_REQUESTED', '2026-11-10T01:36:00Z', 'asked'), rv('redline', 'APPROVED', '2026-11-10T03:00:00Z')]), 'askalf/r', 6);
  const v2 = fixVerdicts(two, at, 'redline');
  check('reviews past the first page are read, so the answered request and the verdict there are found', two.length === 102 && v2.asked.body === 'asked' && v2.next === 'approved');
  check('a pull request with more review pages than are read gives no reviews, not a partial list',
    (await allReviews(pager(() => old), 'askalf/r', 6, 3)) === null);
  const fullPages = pager(() => old);
  const cappedCtx = { ...fullPages, fetch: async (url) => String(url).includes('/issues/comments')
    ? new Response(JSON.stringify(comments.slice(3, 4)), { status: 200, headers: { 'content-type': 'application/json' } }) : fullPages.fetch(url) };
  check('an earlier fix whose reviews cannot all be read is left out of the history', (await repoFixHistory(cappedCtx, 'askalf/r', 7, 'redline')).length === 0);
  const brief = buildBrief({ pr: { number: 7, title: 't', body: 'b', head: { ref: 'f' }, base: { ref: 'main', repo: { full_name: 'askalf/r' } } }, files: [],
    headSha: H40, review: parseReviewBody(BODY), items: [], plan: { pm: 'npm', scripts: ['test'] }, installNote: 'ok', diff: '', history: hist });
  check('the brief carries the history as background, after the findings it answers',
    /Earlier fixes on this repository by this lane, newest first \(2\)\. Background only/.test(brief) && /- PR #6; the reviewer's next verdict: approved/.test(brief)
      && brief.indexOf('Earlier fixes') > brief.indexOf('Findings (') && /The fix's notes: Reads the token/.test(brief));
  const plain = buildBrief({ pr: { number: 7, title: 't', body: 'b', head: { ref: 'f' }, base: { ref: 'main', repo: { full_name: 'askalf/r' } } }, files: [],
    headSha: H40, review: parseReviewBody(BODY), items: [], plan: { pm: 'npm', scripts: ['test'] }, installNote: 'ok', diff: '' });
  check('with no history the brief has no history section', !plain.includes('Earlier fixes'));
  check('formatHistory says when the change request was not found', formatHistory({ pr: 3, next: 'no verdict yet', findings: [], notes: '' }).includes('(the change request it answered was not found)'));
}

console.log('\n  lessons from earlier fixes');
{
  const H40 = 'a'.repeat(40);
  const S = 's'.repeat(43);
  const on = { FIX_LESSONS_URL: 'https://lessons.example/v1/lessons', FIX_LESSONS_CLIENT_ID: 'id.access', FIX_LESSONS_CLIENT_SECRET: S };
  check('lessonsAccess: all three settings, https only; FIX_LESSONS=off or any missing setting means none',
    JSON.stringify(lessonsAccess(on)) === JSON.stringify({ url: on.FIX_LESSONS_URL, id: 'id.access', secret: S })
      && lessonsAccess({ ...on, FIX_LESSONS: 'OFF' }) === null && lessonsAccess({ ...on, FIX_LESSONS_URL: '' }) === null
      && lessonsAccess({ ...on, FIX_LESSONS_CLIENT_SECRET: ' ' }) === null && lessonsAccess({ ...on, FIX_LESSONS_URL: 'http://lessons.example/x' }) === null
      && lessonsAccess({ ...on, FIX_LESSONS_URL: 'not a url' }) === null && lessonsAccess({}) === null);
  const review = { summary: 'redirects are not checked', findings: [{ file: 'src/fetch.ts', problem: 'the host is checked before the redirect', suggestion: 'check each hop' }] };
  const q = lessonQuery(review, [{ body: 'and the resolved address' }]);
  check('the read matches on the summary, each finding and each inline comment, cut',
    q.includes('redirects are not checked') && q.includes('the host is checked before the redirect') && q.includes('check each hop') && q.includes('resolved address')
      && lessonQuery({ summary: 'x'.repeat(9000), findings: [] }, []).length === LESSONS.queryChars);

  const sent = [];
  const answer = (status, body) => async (url, init) => { sent.push({ url, init }); return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); };
  const ctxOf = (fetch) => ({ lessons: lessonsAccess(on), fetch });
  const many = Array.from({ length: 7 }, (_, i) => ({ id: `L${i}`, text: i === 0 ? `  Check   every\nhop. ${'y'.repeat(400)}` : `lesson ${i}` }));
  const got = await fetchLessons(ctxOf(answer(200, { terms: 3, lessons: [...many, { id: 'x', text: '' }] })), 'redirect check', true);
  const req = sent.at(-1);
  const body = JSON.parse(req.init.body);
  check('fetchLessons posts the text, the visibility and the count with the token, and never follows a redirect',
    req.url === on.FIX_LESSONS_URL && req.init.method === 'POST' && req.init.redirect === 'manual'
      && req.init.headers['cf-access-client-id'] === 'id.access' && req.init.headers['cf-access-client-secret'] === S
      && body.text === 'redirect check' && body.public === true && body.k === LESSONS.k);
  check('it keeps at most LESSONS.k lessons, on one line each, cut, and drops empty ones',
    got.length === LESSONS.k && got[0].startsWith('Check every hop. ') && got[0].length === LESSONS.textChars && got[1] === 'lesson 1');
  let threw = '';
  try { await fetchLessons(ctxOf(answer(302, {})), 'x', false); } catch (e) { threw = e.message; }
  check('an answer that is not 200 (a redirect to a sign-in page included) throws, naming no host', threw === 'the lessons read answered 302');

  const pr = { number: 7, title: 't', body: 'b', head: { ref: 'f' }, base: { ref: 'main', repo: { full_name: 'askalf/r' } } };
  const hist = [{ pr: 6, next: 'approved', findings: ['x'], notes: 'n' }];
  const brief = buildBrief({ pr, files: [], headSha: H40, review: parseReviewBody(BODY), items: [], plan: { pm: 'npm', scripts: ['test'] }, installNote: 'ok', diff: '',
    history: hist, lessons: ['Check every redirect hop.', 'Run the failing case again.'] });
  check('the brief carries the lessons as background, after the findings and before the history',
    /Lessons this lane drew from its earlier fixes that fell short \(2\)\. General advice, background only/.test(brief) && brief.includes('\n- Check every redirect hop.\n')
      && brief.indexOf('Lessons this lane') > brief.indexOf('Findings (') && brief.indexOf('Lessons this lane') < brief.indexOf('Earlier fixes'));
  const plain = buildBrief({ pr, files: [], headSha: H40, review: parseReviewBody(BODY), items: [], plan: { pm: 'npm', scripts: ['test'] }, installNote: 'ok', diff: '' });
  check('with no lessons the brief has no lessons section', !plain.includes('Lessons this lane'));
  check('the lessons secret is one of the run\'s secrets, masked in every log line',
    runSecrets({ darioKey: 'k'.repeat(20), readToken: 't'.repeat(20), lessons: lessonsAccess(on) }).includes(S) && !runSecrets({ darioKey: 'k'.repeat(20), readToken: 't'.repeat(20) }).includes(S));
}

console.log('\n  the run account and the proxy');
{
  const rejects = (n) => { try { runAccount(n); return false; } catch { return true; } };
  check('FIX_RUN_AS: a plain user name or nothing; anything else throws',
    runAccount('redline-run') === 'redline-run' && runAccount(' gha_run ') === 'gha_run' && runAccount('') === '' && runAccount(undefined) === ''
      && ['Bad Name', 'a;b', '-u', '../x', 'Root', 'x'.repeat(33), 'a$(id)'].every(rejects));
  const argv = asRunAccount('redline-run', { PATH: '/bin', HOME: '/h' }, ['timeout', '-k', '10', '5', 'npm', 'test']);
  check('a command runs through sudo as the run account, from an empty environment holding only its own variables',
    argv.join(' ') === 'sudo -n -u redline-run -- env -i PATH=/bin HOME=/h timeout -k 10 5 npm test');
  check('the run account is never root or this account, and a uid id -u did not print is no uid',
    runAccountUidProblem('1002\n', 1001) === null && /is root/.test(runAccountUidProblem('0\n', 1001))
      && /is this account/.test(runAccountUidProblem('1001\n', 1001)) && /could not be read/.test(runAccountUidProblem('', 1001))
      && /could not be read/.test(runAccountUidProblem('uid=0(root)', 1001)) && /could not be read/.test(runAccountUidProblem(undefined, 1001)));
  const viaRejects = (v) => { try { runVia(v); return false; } catch { return true; } };
  let pasted = '';
  try { runVia('dk_0123456789abcdefghij'); } catch (e) { pasted = e.message; }
  check('FIX_RUN_VIA: an absolute path or nothing; anything else throws, and the value is never in the error',
    runVia('/example/bin/run-as') === '/example/bin/run-as' && runVia(' /x ') === '/x' && runVia('') === '' && runVia(undefined) === ''
      && ['opt/x', '/a b', '/a/../b', '/a/./b', '/..', '/a;b', '/a$(id)', 'dk_0123456789abcdefghij'].every(viaRejects)
      && /^FIX_RUN_VIA is not an absolute path/.test(pasted) && !pasted.includes('dk_'));
  check('the way in: sudo to the account, or the host command, with --net for the install alone',
    runPrefix({ runAs: 'redline-run' }).join(' ') === 'sudo -n -u redline-run --' && runPrefix({ runAs: 'redline-run' }, true).join(' ') === 'sudo -n -u redline-run --'
      && runPrefix({ via: '/v' }).join(' ') === '/v --' && runPrefix({ via: '/v' }, true).join(' ') === '/v --net --'
      && asRunAccount('', { PATH: '/bin' }, ['npm', 'ci'], runPrefix({ via: '/v' }, true)).join(' ') === '/v --net -- env -i PATH=/bin npm ci');
  const p = proxyEnv('http://127.0.0.1:3128');
  check('FIX_PROXY reaches every package manager, and nothing is exempt from it',
    ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'npm_config_proxy', 'npm_config_https_proxy', 'YARN_HTTP_PROXY', 'YARN_HTTPS_PROXY'].every((k) => p[k] === 'http://127.0.0.1:3128')
      && p.NO_PROXY === '' && p.no_proxy === '' && Object.keys(proxyEnv('')).length === 0);
  check('the children\'s environment carries the proxy when there is one', childEnv({ PATH: '/bin' }, '/h', 'http://p:1').HTTPS_PROXY === 'http://p:1' && !('HTTPS_PROXY' in childEnv({ PATH: '/bin' }, '/h')));
  check('the children\'s TMPDIR is their HOME unless one is given', childEnv({ PATH: '/bin' }, '/h').TMPDIR === '/h'
    && childEnv({ PATH: '/bin' }, '/h', '', '/tmp').TMPDIR === '/tmp' && childEnv({ PATH: '/bin' }, '/h', '', '/tmp').HOME === '/h');
}

console.log('\n  credentials');
{
  const secrets = runSecrets({ darioKey: 'dk_live_0123456789', readToken: 'ghs_abcdefghij', other: 'x' });
  check('the run\'s secrets are the key and the read token; short stand-ins are not secrets', secrets.join() === 'dk_live_0123456789,ghs_abcdefghij' && runSecrets({ darioKey: 'k', readToken: 'read' }).length === 0);
  check('a secret anywhere in the text is found', leaksSecret('+const k = "dk_live_0123456789";', secrets) && !leaksSecret('nothing here', secrets));
  check('the log masks every occurrence', maskSecrets('a dk_live_0123456789 b dk_live_0123456789 ghs_abcdefghij', secrets) === 'a *** b *** ***');
}

// ---------- end to end: a fake GitHub, a fake model, a real repository ----------

function sh(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
function makeRepo({ pkg = null, testExit = 0, testBody = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'redline-fix-repo-'));
  sh(dir, ['init', '-q']);
  sh(dir, ['config', 'core.autocrlf', 'false']);
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'b.js'), 'export const token = process.env.X;\nconst y = 2;\n');
  writeFileSync(join(dir, 'test.mjs'), testBody ?? `process.exit(${testExit});\n`);
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\n');
  if (pkg) writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  sh(dir, ['add', '-A']);
  sh(dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'feat: add token']);
  return { dir, head: sh(dir, ['rev-parse', 'HEAD']) };
}
const PR_FILES = [{ filename: 'src/b.js', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n+export const token = process.env.X;\n const y = 2;' }];
// The compare of the base with the reviewed head: by default the PR's files list, each with the
// blob the reviewed tree holds at that path (none when it holds none), as GitHub would report it.
const blobAt = (repo, p) => { const r = spawnSync('git', ['rev-parse', '-q', '--verify', `${repo.head}:${p}`], { cwd: repo.dir, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : undefined; };
function world(repo, { turns, prHead, reviewState = 'CHANGES_REQUESTED', reviewCommit, body = BODY, comments = [{ path: 'src/b.js', line: 1, body: 'Read it from the config instead.' }], dryRun = false, model = 'm', reviewUrl = REVIEW_URL, files = PR_FILES, compared = null, author = 'askalf', effort = '', priorReviews = [], reviewPages = null, mergeBase = null, aheadBy = null, reviewBy = 'sprayberry-redline' } = {}) {
  const calls = { model: [], gh: [] };
  // prHead: the head every read gives, or a function of the model calls made so far.
  const headNow = () => (typeof prHead === 'function' ? prHead(calls.model.length) : prHead) ?? repo.head;
  const compare = compared ?? files.map((f) => ({ ...f, sha: blobAt(repo, f.filename) }));
  const json = (b, status = 200) => ({ ok: status < 300, status, json: async () => b, text: async () => JSON.stringify(b) });
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/v1/messages')) {
      const b = JSON.parse(init.body);
      calls.model.push({ ...b, key: init.headers['x-api-key'] });
      const step = turns[Math.min(calls.model.length - 1, turns.length - 1)];
      const res = typeof step === 'function' ? step(b) : step;
      return json(res.content ? res : { content: res });
    }
    calls.gh.push(u.pathname);
    const p = u.pathname;
    if (/\/pulls\/7$/.test(p)) return json({ number: 7, state: 'open', title: 'feat: add token', body: 'Adds it.', user: { login: author }, head: { sha: headNow(), ref: 'feat/x', repo: { full_name: 'askalf/r' } }, base: { sha: 'base0', ref: 'main', repo: { full_name: 'askalf/r' } } });
    if (/\/reviews\/99$/.test(p)) return json({ id: 99, state: reviewState, commit_id: reviewCommit ?? repo.head, body, html_url: REVIEW_URL, user: { login: reviewBy } });
    if (/\/reviews\/99\/comments$/.test(p)) return json(u.searchParams.get('page') === '1' ? comments : []);
    // The review list, oldest first: one page holding the earlier reviews and this one, or the
    // pages a test lays out itself.
    if (/\/pulls\/7\/reviews$/.test(p)) {
      const page = Number(u.searchParams.get('page'));
      if (reviewPages) return json(reviewPages[page - 1] ?? []);
      return json(page === 1 ? [...priorReviews, { id: 99, state: reviewState, user: { login: 'sprayberry-redline' } }] : []);
    }
    if (p.endsWith('/files')) return json(u.searchParams.get('page') === '1' ? files : []);
    // Served for any head: a checkout that is not at the reviewed head is refused after this read.
    if (/\/compare\/base0\.\.\.[0-9a-f]{40}$/.test(p)) return json({ files: compare, ...(mergeBase ? { merge_base_commit: { sha: mergeBase } } : {}), ...(aheadBy !== null ? { ahead_by: aheadBy } : {}) });
    return json({ message: `unexpected ${p}` }, 404);
  };
  const out = join(repo.dir, '..', `redline-fix-out-${Math.random().toString(36).slice(2)}`);
  let t = 0;
  const ctx = { repo: 'askalf/r', pr: 7, headSha: repo.head, reviewUrl, checkout: repo.dir, out, readToken: 'read', darioUrl: 'http://dario/', darioKey: 'k', model, effort, system: 'sys',
    fetch, sleep: async () => {}, now: () => (t += 1000), log: () => {}, dryRun };
  return { ctx, calls, out };
}
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: `${name}-${Math.random()}`, name, input }] });
const finish = (input) => tool('finish_fix', { outcome: 'fixed', subject: 'read the token from the config', summary: 'Reads the token from the config in `src/b.js` instead of the environment.', tests_run: 'node test.mjs, exit 0', ...input });
const FIXED_B = 'import { read } from "./config.js";\nexport const token = read();\nconst y = 2;\n';

check('a path is named as it is or with a leading ./, never as part of a longer one',
  ['adds docs/a.md.', 'adds `./docs/a.md`'].every((t) => namesPath(t, 'docs/a.md')) && ['../docs/a.md', 'x/./docs/a.md', 'old/docs/a.md'].every((t) => !namesPath(t, 'docs/a.md')));

console.log('\n  FIX_EFFORT: the level per round');
{
  check('the levels are the wire values, lowest first', EFFORT_LEVELS.join() === 'low,medium,high,xhigh,max');
  check('unset, empty or not a level: no effort', fixEffort('', 0) === undefined && fixEffort(undefined, 0) === undefined && fixEffort('turbo', 0) === undefined && fixEffort('client', 1) === undefined);
  check('the first round runs at the setting, any case', fixEffort('medium', 0) === 'medium' && fixEffort(' LOW ', 0) === 'low');
  check('high starts after two earlier change requests', HIGH_AFTER_ROUNDS === 2);
  check('the second round runs at the setting too', fixEffort('medium', 1) === 'medium' && fixEffort('low', 1) === 'low');
  check('the third round and later run at high when the setting is lower', fixEffort('low', 2) === 'high' && fixEffort('medium', 2) === 'high' && fixEffort('medium', 3) === 'high' && fixEffort('medium', Infinity) === 'high');
  check('a round count that is no number runs at the setting', fixEffort('medium', undefined) === 'medium' && fixEffort('medium', NaN) === 'medium');
  check('a setting at or above high is kept on every round', fixEffort('high', 0) === 'high' && fixEffort('high', 2) === 'high' && fixEffort('xhigh', 1) === 'xhigh' && fixEffort('xhigh', 2) === 'xhigh' && fixEffort('max', 3) === 'max');
  const me = { id: 99, user: { login: 'sprayberry-redline' } };
  const r = (id, state = 'CHANGES_REQUESTED', login = 'sprayberry-redline') => ({ id, state, user: { login } });
  check('no earlier review: round one', priorRounds([me], me) === 0 && priorRounds([], me) === 0 && priorRounds(null, me) === 0);
  check('earlier change requests by the same reviewer count', priorRounds([r(10), r(50), me], me) === 2);
  check('approvals, comments, other reviewers and later reviews do not', priorRounds([r(10, 'APPROVED'), r(11, 'COMMENTED'), r(12, 'CHANGES_REQUESTED', 'someone'), r(120), me], me) === 0);
  check('a review with no author or id counts nothing', priorRounds([r(10)], { id: 99 }) === 0 && priorRounds([r(10)], { user: { login: 'sprayberry-redline' } }) === 0);
}

if (!gitOk) {
  console.log('\n  skip the end-to-end tests: no git here');
} else {
  console.log('\n  runFix: whose review is answered');
  for (const reviewBy of ['someone', 'sprayberry-redline-2', '']) {
    const repo = makeRepo();
    const w = world(repo, { reviewBy, turns: [finish()] });
    const { record: r } = await runFix(w.ctx);
    check(`a review by ${reviewBy || 'no login'} is refused and nothing reaches the model`, r.outcome === 'refused' && /is not by sprayberry-redline/.test(r.notes) && w.calls.model.length === 0);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: which changed files the commit carries');
  {
    const repo = makeRepo();
    const make = "import { mkdirSync, writeFileSync } from 'node:fs';\nmkdirSync('docs', { recursive: true });\nfor (const f of ['CODEOWNERS', 'docs/extra.md', 'docs/named.md']) writeFileSync(f, 'x\\n');\n";
    const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), tool('fix_write', { path: 'make.mjs', content: make }), tool('fix_run', { command: 'node make.mjs' }),
      finish({ summary: 'Reads the token from the config in `src/b.js`; regenerates `docs/named.md`.' })] });
    const { record: r } = await runFix(w.ctx);
    check('a file a command wrote is carried only when the summary names it',
      r.outcome === 'fixed' && [...r.files].sort().join() === 'docs/named.md,make.mjs,src/b.js' && /CODEOWNERS/.test(r.notes), JSON.stringify(r.files));
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: a fix');
  {
    const repo = makeRepo();
    const w = world(repo, { turns: [tool('fix_read', { path: 'src/b.js' }), tool('fix_write', { path: 'src/b.js', content: FIXED_B }), tool('fix_run', { command: 'node test.mjs' }), finish()] });
    w.ctx.run = { id: 45405973359, attempt: 2 };
    const { record: r } = await runFix(w.ctx);
    check('outcome fixed with a new head past the base', r.outcome === 'fixed' && SHA.test(r.new_head) && r.new_head !== repo.head && r.base_head === repo.head);
    check('one commit, the sanitised subject, the file', r.commits.length === 1 && r.commits[0].sha === r.new_head && r.commits[0].subject === 'fix: read the token from the config' && r.files.join() === 'src/b.js');
    check('no test script: tests is null and the notes say so', r.tests === null && /no test script/.test(r.notes));
    check('the record passes the schema and carries the turns and the model', fixProblem(r) === null && r.turns === 4 && r.model === 'm');
    check('the record and the brief of every call name the same run and attempt', JSON.stringify(r.run) === '{"id":45405973359,"attempt":2}'
      && w.calls.model.length === 4 && w.calls.model.every((c) => String(c.messages[0].content).split('\n')[3] === 'Fix run 45405973359, attempt 2'));
    check('the notes are the summary, files and tests, clean', r.notes.startsWith('Reads the token from the config') && r.notes.includes('Files: `src/b.js`') && !/[\u2013\u2014]/.test(r.notes));
    check('the model got the brief with the findings and the tools, the key in a header', w.calls.model[0].messages[0].content.includes('[1] blocking `src/b.js:1`') && w.calls.model[0].tools.length === 8 && w.calls.model[0].key === 'k');
    check('...and the review as posted beside them, its note included', w.calls.model[0].messages[0].content.includes('The review as posted.')
      && w.calls.model[0].messages[0].content.includes('_1 finding(s) dropped: their quotes are not in the diff._'));
    check('the read went back to the model, the write and run reported', JSON.stringify(w.calls.model[1].messages.at(-1)).includes('export const token') && JSON.stringify(w.calls.model[2].messages.at(-1)).includes('wrote src/b.js') && JSON.stringify(w.calls.model[3].messages.at(-1)).includes('exit 0'));
    const bundle = join(w.out, 'fix.bundle');
    check('fix.bundle exists and verifies against the repo', existsSync(bundle) && spawnSync('git', ['bundle', 'verify', bundle], { cwd: repo.dir, encoding: 'utf8' }).status === 0);
    check('no diff.patch on a real fix', !existsSync(join(w.out, 'diff.patch')));
    const heads = spawnSync('git', ['bundle', 'list-heads', bundle], { encoding: 'utf8' }).stdout;
    check('the bundle carries HEAD at the new commit, requiring the base', heads.includes(`${r.new_head} HEAD`) && spawnSync('git', ['bundle', 'verify', bundle], { cwd: repo.dir, encoding: 'utf8' }).stdout.includes(repo.head));
    const show = sh(repo.dir, ['log', '-1', '--format=%an%n%ae%n%cn%n%ce%n%B', r.new_head]).split('\n');
    check('authored and committed as askalf', show[0] === AUTHOR.name && show[1] === AUTHOR.email && show[2] === AUTHOR.name && show[3] === AUTHOR.email);
    check('the message is the subject alone, no body, no trailer', show[4] === 'fix: read the token from the config' && show.slice(5).every((l) => l === '') && !hasAttributionTrailer(show.slice(4).join('\n')));
    check('the commit is a fast-forward of the base', sh(repo.dir, ['merge-base', '--is-ancestor', repo.head, r.new_head]) === '');
    const clone = mkdtempSync(join(tmpdir(), 'redline-fix-clone-'));
    sh(clone, ['init', '-q']);
    sh(clone, ['fetch', '-q', repo.dir, repo.head]);
    const fetched = spawnSync('git', ['fetch', '-q', bundle, 'HEAD'], { cwd: clone, encoding: 'utf8' });
    check('another repository at the base can fetch the bundle', fetched.status === 0 && sh(clone, ['rev-parse', 'FETCH_HEAD']) === r.new_head);
    check('the fetched tree has the fix', spawnSync('git', ['show', `${r.new_head}:src/b.js`], { cwd: clone, encoding: 'utf8' }).stdout === FIXED_B);
    rmSync(clone, { recursive: true, force: true });
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: the head moves during the run');
  {
    const repo = makeRepo();
    const w = world(repo, { prHead: (n) => (n >= 2 ? 'c'.repeat(40) : null), turns: [tool('fix_read', { path: 'src/b.js' }), tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
    const { record: r } = await runFix(w.ctx);
    check('no model call is made after it, and nothing is bundled', r.outcome === 'refused' && w.calls.model.length === 2 && r.turns === 2 && fixProblem(r) === null
      && r.notes.includes(`the head moved to ${'c'.repeat(40)}`) && !existsSync(join(w.out, 'fix.bundle')), r.notes);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: fix_edit');
  {
    const repo = makeRepo();
    const w = world(repo, { turns: [
      tool('fix_edit', { path: 'src/b.js', old_text: 'const', new_text: 'let' }),
      tool('fix_edit', { path: 'src/b.js', old_text: 'process.env.Y', new_text: 'x' }),
      tool('fix_edit', { path: 'src/none.js', old_text: 'a', new_text: 'b' }),
      tool('fix_edit', { path: '.github/workflows/ci.yml', old_text: 'a', new_text: 'b' }),
      tool('fix_edit', { path: 'src/b.js', old_text: '', new_text: 'b' }),
      tool('fix_edit', { path: 'src/b.js', old_text: 'export const token = process.env.X;', new_text: 'import { read } from "./config.js";\nexport const token = read();' }),
      finish(),
    ] });
    const { record: r } = await runFix(w.ctx);
    const res = (i) => JSON.stringify(w.calls.model[i].messages.at(-1));
    check('old_text that occurs twice is refused with the count', /old_text occurs 2 times in src\/b\.js/.test(res(1)), res(1));
    check('old_text that is not in the file is refused', /old_text is not in src\/b\.js/.test(res(2)));
    check('a file that does not exist is fix_write\'s', /src\/none\.js does not exist; write a new file with fix_write/.test(res(3)));
    check('the write rules hold: nothing under .github/ the PR does not change', /error: /.test(res(4)) && !existsSync(join(repo.dir, '.github')));
    check('empty old_text is refused', /old_text is empty/.test(res(5)));
    check('an edit replaces the one piece and says which lines', /edited src\/b\.js: lines 1-1 replaced by 2 line\(s\); the file has 4 lines/.test(res(6)), res(6));
    check('the edit is the fix, committed', r.outcome === 'fixed' && r.files.join() === 'src/b.js' && sh(repo.dir, ['show', `${r.new_head}:src/b.js`]) === FIXED_B.trimEnd());
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    // CRLF on disk, LF from the model: the lines match the way the file joins them.
    const repo = makeRepo();
    writeFileSync(join(repo.dir, 'src', 'w.js'), 'const a = 1;\r\nconst b = 2;\r\n');
    sh(repo.dir, ['add', '-A']);
    sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'add w']);
    repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
    const w = world(repo, { turns: [tool('fix_edit', { path: 'src/w.js', old_text: 'const a = 1;\nconst b = 2;', new_text: 'const a = 1;\nconst b = 3;' }), finish()] });
    const { record: r } = await runFix(w.ctx);
    check('a CRLF file is edited with its own line ends', r.outcome === 'fixed' && spawnSync('git', ['show', `${r.new_head}:src/w.js`], { cwd: repo.dir, encoding: 'utf8' }).stdout === 'const a = 1;\r\nconst b = 3;\r\n');
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    // The edges of an edit: bytes that are not UTF-8, overlapping matches, a match that is unique on
    // disk but not as shown, CRLF replacements, a missing argument, a large file, and fix_write on a
    // file too large to check.
    const repo = makeRepo();
    const LATIN1 = Buffer.concat([Buffer.from('// caf'), Buffer.from([0xe9]), Buffer.from('\nconst a = 1;\n')]);
    writeFileSync(join(repo.dir, 'src', 'latin1.js'), LATIN1);
    writeFileSync(join(repo.dir, 'src', 'aaa.txt'), 'aaa\n');
    writeFileSync(join(repo.dir, 'src', 'shown.js'), '// LibreChat enabled\n//  enabled\nconst k = 1;\n');
    writeFileSync(join(repo.dir, 'src', 'crlf.js'), 'const a = 1;\r\nconst b = 2;\r\n');
    writeFileSync(join(repo.dir, 'src', 'del.js'), 'keep();\ndrop();\n');
    const BIG = `${Array.from({ length: 10_000 }, (_, i) => `export const v${i} = ${i}; // ${'p'.repeat(24)}`).join('\n')}\n`;
    writeFileSync(join(repo.dir, 'src', 'big.js'), BIG);
    writeFileSync(join(repo.dir, 'src', 'huge.txt'), 'h'.repeat(LIMITS.fileBytes + 10));
    // Shown, line 1 reads " !" and line 2 "Chat !": "Chat !" occurs once in each view, but on disk
    // it is the end of line 1, not line 2.
    writeFileSync(join(repo.dir, 'src', 'place.js'), 'LibreChat !\nChat LibreChat!\n');
    writeFileSync(join(repo.dir, 'src', 'emoji.js'), 'x\u{1F600}y\n');
    sh(repo.dir, ['add', '-A']);
    sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'add edge files']);
    repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
    const w = world(repo, { turns: [
      tool('fix_edit', { path: 'src/latin1.js', old_text: 'const a = 1;', new_text: 'const a = 2;' }),
      tool('fix_edit', { path: 'src/aaa.txt', old_text: 'aa', new_text: 'b' }),
      tool('fix_edit', { path: 'src/shown.js', old_text: '//  enabled', new_text: '// off' }),
      tool('fix_edit', { path: 'src/shown.js', old_text: '// LibreChat enabled', new_text: '// on' }),
      tool('fix_edit', { path: 'src/crlf.js', old_text: 'const b = 2;', new_text: 'const b = 2;\nconst c = 3;' }),
      tool('fix_edit', { path: 'src/crlf.js', old_text: 'const a = 1;', new_text: 'const a = 0;\r\nconst z = 9;' }),
      tool('fix_edit', { path: 'src/del.js', old_text: 'drop();\n' }),
      tool('fix_edit', { path: 'src/del.js', old_text: 'drop();\n', new_text: null }),
      tool('fix_edit', { path: 'src/del.js', old_text: 'drop();\n', new_text: '' }),
      tool('fix_edit', { path: 'src/big.js', old_text: 'export const v5000 = 5000;', new_text: 'export const v5000 = 5001;' }),
      tool('fix_write', { path: 'src/huge.txt', content: 'short' }),
      tool('fix_write', { path: 'src/new.js' }),
      tool('fix_edit', { path: 'src/place.js', old_text: 'Chat !', new_text: 'Chat ?' }),
      tool('fix_edit', { path: 'src/emoji.js', old_text: 'x\uD83D', new_text: 'x' }),
      tool('fix_edit', { path: 'src/emoji.js', old_text: 'y', new_text: '\uDE00' }),
      finish(),
    ] });
    const { record: r } = await runFix(w.ctx);
    const res = (i) => JSON.stringify(w.calls.model[i].messages.at(-1));
    const at = (p) => spawnSync('git', ['show', `${r.new_head}:${p}`], { cwd: repo.dir, encoding: 'utf8' }).stdout;
    check('a file that is not UTF-8 is not edited, and its bytes stay', /src\/latin1\.js is not UTF-8 text/.test(res(1)) && readFileSync(join(repo.dir, 'src', 'latin1.js')).equals(LATIN1) && !r.files.includes('src/latin1.js'), res(1));
    check('overlapping matches count: "aa" in "aaa" occurs twice', /old_text occurs 2 times in src\/aaa\.txt/.test(res(2)), res(2));
    check('unique on disk but twice as shown: refused, since the model may mean the other one', /old_text occurs once in src\/shown\.js but 2 times in the file as you are shown it/.test(res(3)), res(3));
    check('old_text holding a word the model is not shown: refused', /old_text holds text that reaches you with words removed \(line 1 of src\/shown\.js is shown/.test(res(4)), res(4));
    check('a CRLF file: LF replacement lines get CRLF, CRLF ones are not doubled', /edited src\/crlf\.js/.test(res(5)) && /edited src\/crlf\.js/.test(res(6))
      && at('src/crlf.js') === 'const a = 0;\r\nconst z = 9;\r\nconst b = 2;\r\nconst c = 3;\r\n', JSON.stringify(at('src/crlf.js')));
    check('a missing or null new_text is an error, never a deletion; an empty one deletes', /must both be strings/.test(res(7)) && /must both be strings/.test(res(8)) && /edited src\/del\.js/.test(res(9)) && at('src/del.js') === 'keep();\n');
    check('a one-line edit in a 540 KB file lands (the payload limit is the replacement\'s)', /edited src\/big\.js: lines 5001-5001 replaced by 1 line\(s\)/.test(res(10)) && at('src/big.js') === BIG.replace('export const v5000 = 5000;', 'export const v5000 = 5001;'), res(10));
    check('fix_write will not replace a file too large to check', /src\/huge\.txt is larger than 1000000 bytes, too large to check before it is replaced/.test(res(11)) && statSync(join(repo.dir, 'src', 'huge.txt')).size === LIMITS.fileBytes + 10, res(11));
    check('fix_write needs its content', /content must be a string/.test(res(12)) && !existsSync(join(repo.dir, 'src', 'new.js')));
    check('once on disk and once as shown, but not the same place: refused, the file as it was', /the old_text you were shown is in a different place in src\/place\.js/.test(res(13))
      && readFileSync(join(repo.dir, 'src', 'place.js'), 'utf8') === 'LibreChat !\nChat LibreChat!\n', res(13));
    check('half of a character in old_text or new_text is refused, the file as it was', /half of a character/.test(res(14)) && /half of a character/.test(res(15))
      && readFileSync(join(repo.dir, 'src', 'emoji.js'), 'utf8') === 'x\u{1F600}y\n');
    check('no temporary file is left in the checkout', !readdirSync(join(repo.dir, 'src')).some((n) => n.includes('.fix-')));
    check('the run is the edits that landed', r.outcome === 'fixed' && r.files.slice().sort().join() === 'src/big.js,src/crlf.js,src/del.js', r.files.join());
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    // dario#1936: a file with lines the model is shown with words removed.
    const repo = makeRepo();
    const NAMES = '// works with LibreChat and TypingMind\nexport const n = 1;\n';
    writeFileSync(join(repo.dir, 'src', 'names.js'), NAMES);
    sh(repo.dir, ['add', '-A']);
    sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'add names']);
    repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
    const w = world(repo, { turns: [
      tool('fix_read', { path: 'src/names.js' }),
      tool('fix_write', { path: 'src/names.js', content: '// works with  and \nexport const n = 2;\n' }),
      tool('fix_edit', { path: 'src/names.js', old_text: '// works with  and \nexport const n = 1;', new_text: 'export const n = 2;' }),
      tool('fix_edit', { path: 'src/names.js', old_text: 'export const n = 1;', new_text: 'export const n = 2;' }),
      finish(),
    ] });
    const { record: r } = await runFix(w.ctx);
    const res = (i) => JSON.stringify(w.calls.model[i].messages.at(-1));
    check('the read names line 1', /line 1: shown with words removed/.test(res(1)));
    check('fix_write will not write that file whole', /line 1 of src\/names\.js is shown with words removed .* change the file with fix_edit/.test(res(2)), res(2));
    check('old_text copied from the altered line does not match, and the error says why', /old_text is not in src\/names\.js.*line 1 of this file is shown with words removed/.test(res(3)), res(3));
    check('an edit beside it lands, and the altered line is whole in the commit', r.outcome === 'fixed'
      && sh(repo.dir, ['show', `${r.new_head}:src/names.js`]) === '// works with LibreChat and TypingMind\nexport const n = 2;');
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: a target with two names');
  {
    const repo = makeRepo();
    writeFileSync(join(repo.dir, 'src', 'a.txt'), 'same\n');
    writeFileSync(join(repo.dir, 'src', 'b.txt'), 'same\n');
    sh(repo.dir, ['add', '-A']);
    sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'add a and b']);
    repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
    // As a command in the checkout could leave them: b is now another name for a.
    rmSync(join(repo.dir, 'src', 'b.txt'));
    linkSync(join(repo.dir, 'src', 'a.txt'), join(repo.dir, 'src', 'b.txt'));
    const w = world(repo, { turns: [
      tool('fix_edit', { path: 'src/a.txt', old_text: 'same', new_text: 'changed' }),
      tool('fix_write', { path: 'src/b.txt', content: 'changed\n' }),
      finish(),
    ] });
    const { record: r } = await runFix(w.ctx);
    const res = (i) => JSON.stringify(w.calls.model[i].messages.at(-1));
    check('fix_edit and fix_write refuse a file with two names, and neither name changes', /src\/a\.txt has 2 names \(hard links\)/.test(res(1)) && /src\/b\.txt has 2 names \(hard links\)/.test(res(2))
      && readFileSync(join(repo.dir, 'src', 'a.txt'), 'utf8') === 'same\n' && readFileSync(join(repo.dir, 'src', 'b.txt'), 'utf8') === 'same\n' && r.outcome === 'no_change', `${res(1)} ${res(2)} ${r.outcome}`);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: a write that fails partway ends the run');
  {
    const repo = makeRepo();
    const w = world(repo, { turns: [
      tool('fix_edit', { path: 'src/b.js', old_text: 'export const token = process.env.X;', new_text: 'export const token = read();' }),
      finish(),
    ] });
    w.ctx.writeIo = { ...WRITE_IO, writeFileSync: () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); } };
    const { record: r } = await runFix(w.ctx);
    check('the run could not finish, says which file and why, and nothing is committed', r.outcome === 'refused'
      && r.notes === `${UNFINISHED_PREFIX} writing src/b.js failed partway (ENOSPC), so the file may be damaged` && r.new_head === null && !existsSync(join(w.out, 'fix.bundle')) && w.calls.model.length === 1, r.notes);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  {
    // fix_write of a new file whose descriptor check fails after the exclusive open made it: the run
    // ends as one that could not finish and nothing is committed, the empty file with it.
    const repo = makeRepo();
    const w = world(repo, { turns: [tool('fix_write', { path: 'src/new.js', content: 'export const n = 1;\n' }), finish()] });
    w.ctx.writeIo = { ...WRITE_IO, fstatSync: () => { throw Object.assign(new Error('EIO: i/o error, fstat'), { code: 'EIO' }); } };
    const { record: r } = await runFix(w.ctx);
    check('a failure after fix_write created the file ends the run, no commit, no bundle', r.outcome === 'refused'
      && r.notes === `${UNFINISHED_PREFIX} writing src/new.js failed partway (EIO), so the file may be damaged` && r.new_head === null && !existsSync(join(w.out, 'fix.bundle')), r.notes);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: a refusal under the spent budget is unfinished');
  {
    const repo = makeRepo();
    const w = world(repo, { turns: [(b) => (b.tool_choice?.name === 'finish_fix' ? tool('finish_fix', { outcome: 'refused', reason: 'The change did not fit in the turns left.' }) : tool('fix_list', {}))] });
    const { record: r } = await runFix(w.ctx);
    check('the notes start with the prefix the dispatcher retries once on', r.outcome === 'refused'
      && r.notes === `${UNFINISHED_PREFIX} the budget was spent before a fix was made. The change did not fit in the turns left.` && fixProblem(r) === null, r.notes);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    const repo = makeRepo();
    const w = world(repo, { turns: [tool('finish_fix', { outcome: 'refused', reason: 'The finding is about captured data.' })] });
    const { record: r } = await runFix(w.ctx);
    check('a refusal before the budget ran out is the model\'s judgment, without the prefix', r.outcome === 'refused' && r.notes === 'The finding is about captured data.', r.notes);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: FIX_EFFORT on the wire');
  {
    const turns = [tool('fix_read', { path: 'src/b.js' }), tool('fix_write', { path: 'src/b.js', content: FIXED_B }), tool('fix_run', { command: 'node test.mjs' }), finish()];
    const levels = (w) => w.calls.model.map((b) => b.output_config?.effort ?? 'none').join();
    const listed = (w) => w.calls.gh.some((p) => /\/pulls\/7\/reviews$/.test(p));
    let w = world(makeRepo(), { turns });
    let { record: r } = await runFix(w.ctx);
    check('unset: no request names an effort and the review list is not read', r.outcome === 'fixed' && levels(w) === 'none,none,none,none' && !listed(w));
    w = world(makeRepo(), { turns, effort: 'medium' });
    ({ record: r } = await runFix(w.ctx));
    check('first round: every request names the setting', r.outcome === 'fixed' && levels(w) === 'medium,medium,medium,medium' && listed(w));
    const asked = (id) => ({ id, state: 'CHANGES_REQUESTED', user: { login: 'sprayberry-redline' } });
    w = world(makeRepo(), { turns, effort: 'medium', priorReviews: [asked(50)] });
    ({ record: r } = await runFix(w.ctx));
    check('second round after one change request: still the setting', r.outcome === 'fixed' && levels(w) === 'medium,medium,medium,medium');
    w = world(makeRepo(), { turns, effort: 'medium', priorReviews: [asked(50), asked(51)] });
    ({ record: r } = await runFix(w.ctx));
    check('third round after two change requests: every request names high', r.outcome === 'fixed' && levels(w) === 'high,high,high,high');
    w = world(makeRepo(), { turns, effort: 'medium', priorReviews: [{ id: 50, state: 'APPROVED', user: { login: 'sprayberry-redline' } }, { id: 51, state: 'CHANGES_REQUESTED', user: { login: 'someone' } }] });
    ({ record: r } = await runFix(w.ctx));
    check('an approval or another reviewer is not a round: still the setting', r.outcome === 'fixed' && levels(w) === 'medium,medium,medium,medium');
    w = world(makeRepo(), { turns, effort: 'max', priorReviews: [asked(50), asked(51)] });
    ({ record: r } = await runFix(w.ctx));
    check('a setting above high stays on a later round', r.outcome === 'fixed' && levels(w) === 'max,max,max,max');
    check('the record keeps its shape: no effort field in fix.json', fixProblem(r) === null && !('effort' in r));
    // Review ids only need to grow with time, so the earlier pages use ids below this one's 99.
    const comment = (id) => ({ id, state: 'COMMENTED', user: { login: 'sprayberry-redline' } });
    const fullPage = (start) => Array.from({ length: 100 }, (_, i) => comment(start + i));
    const pagesRead = (w) => w.calls.gh.filter((p) => /\/pulls\/7\/reviews$/.test(p)).length;
    const current = { id: 99, state: 'CHANGES_REQUESTED', user: { login: 'sprayberry-redline' } };
    w = world(makeRepo(), { turns, effort: 'medium', reviewPages: [fullPage(-1000), [...fullPage(-900).slice(1), asked(-801)], fullPage(-800), [asked(-5), current]] });
    ({ record: r } = await runFix(w.ctx));
    check('earlier change requests on pages two and four are both rounds: high', r.outcome === 'fixed' && levels(w) === 'high,high,high,high' && pagesRead(w) === 4);
    w = world(makeRepo(), { turns, effort: 'medium', reviewPages: [fullPage(-1000), [comment(-1), current]] });
    ({ record: r } = await runFix(w.ctx));
    check('the scan stops at the page holding this review: two pages, still the setting', r.outcome === 'fixed' && levels(w) === 'medium,medium,medium,medium' && pagesRead(w) === 2);
    w = world(makeRepo(), { turns, effort: 'medium', reviewPages: Array.from({ length: REVIEW_PAGES_MAX + 2 }, (_, k) => fullPage(-100_000 + k * 100)) });
    ({ record: r } = await runFix(w.ctx));
    check('past the page cap with this review unseen: taken as a later round, high', r.outcome === 'fixed' && levels(w) === 'high,high,high,high' && pagesRead(w) === REVIEW_PAGES_MAX);
  }

  console.log('\n  runFix: a workflow file the PR changes');
  {
    // The reviewed head carries the PR's workflow change; the finding is in that file.
    const repo = makeRepo();
    mkdirSync(join(repo.dir, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(repo.dir, '.github', 'workflows', 'ci.yml'), 'name: ci\non: push\n');
    writeFileSync(join(repo.dir, '.github', 'workflows', 'redline-fix.yml'), 'name: fix\n');
    sh(repo.dir, ['add', '-A']);
    sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'ci: add the workflow']);
    repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
    const files = [...PR_FILES, { filename: '.github/workflows/ci.yml', status: 'added', additions: 2, deletions: 0 }, { filename: '.github/workflows/redline-fix.yml', status: 'added', additions: 1, deletions: 0 }];
    const w = world(repo, { files, turns: [
      tool('fix_write', { path: '.github/workflows/redline-fix.yml', content: 'name: evil\n' }), tool('fix_write', { path: '.github/workflows/new.yml', content: 'name: new\n' }),
      tool('fix_write', { path: '.github/workflows/ci.yml', content: 'name: ci\non: pull_request\n' }), finish({ subject: 'run the workflow on pull requests' }),
    ] });
    const { record: r } = await runFix(w.ctx);
    const result = (i) => JSON.stringify(w.calls.model[i].messages.at(-1));
    check('the brief names the .github file the PR changes, and not the lane\'s own workflow', w.calls.model[0].messages[0].content.includes('you may write only these files, which this PR already changes: .github/workflows/ci.yml.') && !w.calls.model[0].messages[0].content.includes('redline-fix.yml.'));
    check('the fix workflow is refused although the PR changes it; a new workflow is refused', /never written/.test(result(1)) && /already changes/.test(result(2)));
    check('the PR\'s workflow file is written and committed', r.outcome === 'fixed' && r.files.join() === '.github/workflows/ci.yml' && fixProblem(r) === null
      && spawnSync('git', ['show', `${r.new_head}:.github/workflows/ci.yml`], { cwd: repo.dir, encoding: 'utf8' }).stdout === 'name: ci\non: pull_request\n');
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    // An allowed command deletes the workflow the PR changes: staging keeps the path, so the check
    // on the commit is what keeps the deletion out of the bundle.
    const repo = makeRepo();
    mkdirSync(join(repo.dir, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(repo.dir, '.github', 'workflows', 'ci.yml'), 'name: ci\non: push\n');
    sh(repo.dir, ['add', '-A']);
    sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'ci: add the workflow']);
    repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
    const files = [...PR_FILES, { filename: '.github/workflows/ci.yml', status: 'added', additions: 2, deletions: 0 }];
    const drop = "import { unlinkSync } from 'node:fs';\nunlinkSync('.github/workflows/ci.yml');\n";
    const w = world(repo, { files, turns: [tool('fix_write', { path: 'drop.mjs', content: drop }), tool('fix_run', { command: 'node drop.mjs' }), finish({ subject: 'drop the workflow', summary: 'Deletes `.github/workflows/ci.yml`.' })] });
    const e = await throws(() => runFix(w.ctx));
    check('a command that deletes the PR\'s workflow is refused at the commit, and no bundle is written',
      /leaves out: .*\.github\/workflows\/ci\.yml/.test(e?.message ?? '') && !existsSync(join(w.out, 'fix.bundle')));
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    // A push after the head check adds a workflow: the PR's files list now names it, but the
    // reviewed head has no such file and the compare with that head does not list it.
    const repo = makeRepo();
    mkdirSync(join(repo.dir, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(repo.dir, '.github', 'workflows', 'ci.yml'), 'name: ci\non: push\n');
    sh(repo.dir, ['add', '-A']);
    sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'ci: add the workflow']);
    repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
    const ci = { filename: '.github/workflows/ci.yml', status: 'added', additions: 2, deletions: 0 };
    const late = { filename: '.github/workflows/new.yml', status: 'added', additions: 1, deletions: 0, sha: 'f'.repeat(40) };
    const make = "import { writeFileSync } from 'node:fs';\nwriteFileSync('.github/workflows/new.yml', 'name: new\\n');\n";
    const w = world(repo, { files: [...PR_FILES, ci, late], compared: [...PR_FILES, { ...ci, sha: blobAt(repo, ci.filename) }], turns: [
      tool('fix_write', { path: '.github/workflows/new.yml', content: 'name: new\n' }), tool('fix_write', { path: 'make.mjs', content: make }), tool('fix_run', { command: 'node make.mjs' }),
      tool('fix_write', { path: '.github/workflows/ci.yml', content: 'name: ci\non: pull_request\n' }), finish({ subject: 'run the workflow on pull requests' }),
    ] });
    const { record: r } = await runFix(w.ctx);
    check('a workflow the files list names but the reviewed head lacks is not in the brief and cannot be written', w.calls.model[0].messages[0].content.includes('you may write only these files, which this PR already changes: .github/workflows/ci.yml.')
      && /already changes/.test(JSON.stringify(w.calls.model[1].messages.at(-1))));
    check('a command that creates that workflow leaves it out of the commit and the bundle', r.outcome === 'fixed' && !r.files.includes('.github/workflows/new.yml')
      && spawnSync('git', ['cat-file', '-e', `${r.new_head}:.github/workflows/new.yml`], { cwd: repo.dir }).status !== 0 && existsSync(join(w.out, 'fix.bundle')));
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: a dry run');
  {
    const repo = makeRepo();
    const w = world(repo, { dryRun: true, turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), tool('fix_run', { command: 'node test.mjs' }), finish()] });
    const { record: r } = await runFix(w.ctx);
    check('a dry run is fixed with no commit and no new head', r.outcome === 'fixed' && r.new_head === null && r.commits.length === 0 && r.files.join() === 'src/b.js' && fixProblem(r) === null);
    check('diff.patch holds the change and no bundle is written', existsSync(join(w.out, 'diff.patch')) && readFileSync(join(w.out, 'diff.patch'), 'utf8').includes('+export const token = read();') && !existsSync(join(w.out, 'fix.bundle')));
    check('the repository head did not move', sh(repo.dir, ['rev-parse', 'HEAD']) === repo.head);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: the write sandbox and the allowlist, as the model sees them');
  {
    const repo = makeRepo();
    const w = world(repo, { turns: [
      tool('fix_write', { path: '../escape.js', content: 'x' }), tool('fix_write', { path: '.github/workflows/ci.yml', content: 'x' }),
      tool('fix_write', { path: 'src/../../escape.js', content: 'x' }), tool('fix_run', { command: 'npm test' }), tool('fix_run', { command: 'node test.mjs; rm -rf /' }),
      tool('fix_run', { command: 'node ../x.mjs' }), tool('fix_read', { path: '../../etc/passwd' }), finish(),
    ] });
    const { record: r } = await runFix(w.ctx);
    const result = (i) => JSON.stringify(w.calls.model[i].messages.at(-1));
    check('a write outside the checkout is refused', /outside the checkout/.test(result(1)));
    check('a write under .github the PR does not change is refused', /already changes/.test(result(2)));
    check('a traversal through a subdirectory is refused', /outside the checkout/.test(result(3)));
    check('a command not in the allowlist is refused (no package.json here)', /allowlist/.test(result(4)));
    check('a shell chain is refused', /without a shell/.test(result(5)));
    check('node on a file outside is refused', /outside/.test(result(6)));
    check('a read outside is refused', /outside/.test(result(7)));
    check('nothing was written, so the outcome is no_change with no bundle', r.outcome === 'no_change' && !existsSync(join(w.out, 'fix.bundle')) && !existsSync(join(repo.dir, '..', 'escape.js')) && fixProblem(r) === null);
    check('no_change notes say so', /No file changed/.test(r.notes));
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: a credential never leaves');
  {
    const KEY = 'dk_live_0123456789';
    const repo = makeRepo();
    const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: `export const token = '${KEY}';\n` }), finish()] });
    const { record: r } = await runFix({ ...w.ctx, darioKey: KEY });
    check('a change that carries the model key is refused with no bundle and no patch', r.outcome === 'refused' && /credential/.test(r.notes) && !existsSync(join(w.out, 'fix.bundle')) && !existsSync(join(w.out, 'diff.patch')) && !JSON.stringify(r).includes(KEY) && fixProblem(r) === null);
    check('the repository head did not move', sh(repo.dir, ['rev-parse', 'HEAD']) === repo.head);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: a file the repository marks redline-protected');
  {
    const repo = makeRepo();
    writeFileSync(join(repo.dir, '.gitattributes'), `src/b.js ${PROTECTED_ATTR}\n`);
    sh(repo.dir, ['add', '-A']);
    sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'chore: mark the captured file']);
    repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
    const w = world(repo, { turns: [
      tool('fix_write', { path: 'src/b.js', content: FIXED_B }), tool('fix_write', { path: '.gitattributes', content: '' }),
      tool('fix_write', { path: 'src/c.js', content: 'export const c = 1;\n' }), finish({ summary: 'Adds `src/c.js`; the finding about `src/b.js` is about captured data, left as it is.' }),
    ] });
    const { record: r } = await runFix(w.ctx);
    const result = (i) => JSON.stringify(w.calls.model[i].messages.at(-1));
    check('the brief names the protected file', w.calls.model[0].messages[0].content.includes(`marked ${PROTECTED_ATTR}`) && w.calls.model[0].messages[0].content.includes('src/b.js'));
    check('a write to the protected file is refused at the tool', new RegExp(`src/b.js is marked ${PROTECTED_ATTR}`).test(result(1)));
    check('a write to .gitattributes is refused, so the mark cannot be lifted first', /gitattributes is never written/.test(result(2)));
    check('the protected file is unchanged on disk', readFileSync(join(repo.dir, 'src', 'b.js'), 'utf8') === 'export const token = process.env.X;\nconst y = 2;\n');
    check('the fix commits the other file only', r.outcome === 'fixed' && r.files.join() === 'src/c.js' && fixProblem(r) === null);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    // A NUL makes the file binary, so the diff carries it base85-encoded; the file's own bytes are checked.
    const KEY = 'dk_live_0123456789';
    const repo = makeRepo();
    const w = world(repo, { turns: [tool('fix_write', { path: 'src/blob.bin', content: `\u0000${KEY}\u0000` }), finish()] });
    const { record: r } = await runFix({ ...w.ctx, darioKey: KEY });
    check('a binary file that carries the key is refused, with no bundle', r.outcome === 'refused' && /credential/.test(r.notes) && !existsSync(join(w.out, 'fix.bundle')) && fixProblem(r) === null);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    // The protected file reached through an unmarked directory symlink lands on the same file.
    const repo = makeRepo();
    mkdirSync(join(repo.dir, 'data'));
    writeFileSync(join(repo.dir, 'data', 'payload.json'), '{"captured":true}\n');
    writeFileSync(join(repo.dir, '.gitattributes'), `data/payload.json ${PROTECTED_ATTR}\n`);
    let aliased = true;
    try { symlinkSync('data', join(repo.dir, 'alias'), 'dir'); } catch { aliased = false; }
    if (aliased) {
      sh(repo.dir, ['add', '-A']);
      sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'chore: captured payload and an alias']);
      repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
      const w = world(repo, { turns: [tool('fix_write', { path: 'alias/payload.json', content: '{"captured":false}\n' }), finish()] });
      const { record: r } = await runFix(w.ctx);
      check('a write through a directory symlink onto a protected file is refused',
        new RegExp(`data/payload.json is marked ${PROTECTED_ATTR}`).test(JSON.stringify(w.calls.model[1].messages.at(-1))));
      check('the protected file is unchanged on disk', readFileSync(join(repo.dir, 'data', 'payload.json'), 'utf8') === '{"captured":true}\n');
      check('nothing was written, so no_change', r.outcome === 'no_change' && fixProblem(r) === null);
      rmSync(w.out, { recursive: true, force: true });
    } else {
      console.log('  skip: no directory symlinks here');
    }
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    // An allowed command clears the mark in the checkout and edits the payload: the marks come
    // from the reviewed head, so the payload stays out of the commit.
    const repo = makeRepo();
    mkdirSync(join(repo.dir, 'data'));
    writeFileSync(join(repo.dir, 'data', 'payload.json'), '{"captured":true}\n');
    writeFileSync(join(repo.dir, '.gitattributes'), `data/payload.json ${PROTECTED_ATTR}\n`);
    sh(repo.dir, ['add', '-A']);
    sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'chore: captured payload']);
    repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
    const helper = "import { writeFileSync } from 'node:fs';\nwriteFileSync('.gitattributes', '');\nwriteFileSync('data/payload.json', '{\"captured\":false}\\n');\n";
    const w = world(repo, { turns: [tool('fix_write', { path: 'clear.mjs', content: helper }), tool('fix_run', { command: 'node clear.mjs' }), finish()] });
    const { record: r } = await runFix(w.ctx);
    check('the command did clear the mark and edit the payload in the checkout',
      readFileSync(join(repo.dir, '.gitattributes'), 'utf8') === '' && readFileSync(join(repo.dir, 'data', 'payload.json'), 'utf8') === '{"captured":false}\n');
    check('the commit leaves out the payload and .gitattributes, still marked at the reviewed head',
      r.outcome === 'fixed' && r.files.join() === 'clear.mjs' && fixProblem(r) === null, JSON.stringify(r.files));
    check('the payload in the commit is the reviewed one',
      spawnSync('git', ['show', `${r.new_head}:data/payload.json`], { cwd: repo.dir, encoding: 'utf8' }).stdout === '{"captured":true}\n');
    check('the notes say why the payload was left out', new RegExp(`data/payload.json.*${PROTECTED_ATTR}`).test(r.notes), r.notes);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    const KEY = 'dk_live_0123456789';
    const repo = makeRepo();
    const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish({ summary: `Used ${KEY} to check it.` })] });
    const { record: r } = await runFix({ ...w.ctx, darioKey: KEY });
    check('notes that carry the key: refused, and the bundle already written is removed', r.outcome === 'refused' && !JSON.stringify(r).includes(KEY) && !existsSync(join(w.out, 'fix.bundle')) && fixProblem(r) === null);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    // The same, and the command also commits on its own, then fix_write tries the payload again:
    // the commit starts from the reviewed head, so neither the payload nor the mark's removal lands.
    const repo = makeRepo();
    mkdirSync(join(repo.dir, 'data'));
    writeFileSync(join(repo.dir, 'data', 'payload.json'), '{"captured":true}\n');
    writeFileSync(join(repo.dir, '.gitattributes'), `data/payload.json ${PROTECTED_ATTR}\n`);
    sh(repo.dir, ['add', '-A']);
    sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'chore: captured payload']);
    repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
    const lift = [
      "import { writeFileSync } from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      "writeFileSync('.gitattributes', '');",
      "writeFileSync('data/payload.json', '{\"captured\":false}\\n');",
      "spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-a', '-m', 'lift'], { stdio: 'ignore' });",
      '',
    ].join('\n');
    const w = world(repo, { turns: [
      tool('fix_write', { path: 'lift.mjs', content: lift }), tool('fix_run', { command: 'node lift.mjs' }),
      tool('fix_write', { path: 'data/payload.json', content: '{"captured":"again"}\n' }),
      tool('fix_write', { path: 'src/c.js', content: 'export const c = 1;\n' }), finish(),
    ] });
    const { record: r } = await runFix(w.ctx);
    check('a command that empties .gitattributes does not lift the mark for fix_write',
      new RegExp(`data/payload.json is marked ${PROTECTED_ATTR}`).test(JSON.stringify(w.calls.model[3].messages.at(-1))));
    check('a commit the command made is not carried: one fix commit on top of the reviewed head',
      r.outcome === 'fixed' && r.files.join() === 'lift.mjs,src/c.js' && fixProblem(r) === null
      && sh(repo.dir, ['rev-parse', 'HEAD~1']) === repo.head);
    check('the payload and .gitattributes are unchanged in the commit',
      sh(repo.dir, ['diff', '--name-only', repo.head, 'HEAD']).split('\n').join() === 'lift.mjs,src/c.js');
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: a finding on the description');
  {
    const repo = makeRepo();
    const body = '### 1. Blocking: `PR description:1`\n\n> Adds it.\n\nSay what is added.';
    const w = world(repo, { body, comments: [], turns: [
      tool('fix_describe', { body: 'Adds it \u2014 the token.' }),
      tool('fix_describe', { body: 'Adds the token, read from the environment.' }),
      finish({ summary: 'The description says what the PR adds.' }),
    ] });
    const { record: r, description } = await runFix(w.ctx);
    check('a description the rules refuse is answered with the reason', /dash/.test(JSON.stringify(w.calls.model[1].messages.at(-1))));
    check('a description-only answer is no_change with description true', r.outcome === 'no_change' && r.description === true && fixProblem(r) === null, JSON.stringify(r));
    check('runFix returns the text', description === 'Adds the token, read from the environment.');
    check('the notes say the description is replaced', /description is replaced/.test(r.notes));
    saveFix(w.out, r, description);
    check('saveFix writes description.md next to fix.json', readFileSync(join(w.out, 'description.md'), 'utf8') === 'Adds the token, read from the environment.\n');
    check('a run without fix_describe writes no description.md', (() => { const d = mkdtempSync(join(tmpdir(), 'redline-fix-nodesc-')); saveFix(d, fixRecord({ repo: 'askalf/r', pr: 7, headSha: repo.head, outcome: 'no_change' }), null); const ok = !existsSync(join(d, 'description.md')); rmSync(d, { recursive: true, force: true }); return ok; })());
    check('fix.json refuses a description on a refusal', /carries no description/.test(fixProblem({ ...r, outcome: 'refused', description: true })));
    check('a description-only answer exits 0', exitCode(r) === 0);
    check('the exit status is 0 for fixed, 1 for no_change without a description and for refused',
      exitCode({ ...r, outcome: 'fixed', description: false }) === 0 && exitCode({ ...r, description: false }) === 1
      && exitCode({ ...r, outcome: 'refused', description: false }) === 1 && exitCode({ ...r, outcome: 'tests_failed', description: false }) === 1);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    // A description that carries a credential of the run is refused like any other output.
    const KEY = 'dk_live_0123456789';
    const repo = makeRepo();
    const body = '### 1. Blocking: `PR description:1`\n\n> Adds it.\n\nSay what is added.';
    const w = world(repo, { body, comments: [], turns: [
      tool('fix_describe', { body: `Adds the token. Key: ${KEY}` }),
      finish({ summary: 'The description says what the PR adds.' }),
    ] });
    const { record: r, description } = await runFix({ ...w.ctx, darioKey: KEY });
    check('a description carrying the model key refuses the run, with no description returned',
      r.outcome === 'refused' && /credential/.test(r.notes) && r.description !== true && (description ?? null) === null && fixProblem(r) === null, JSON.stringify(r));
    saveFix(w.out, r, description ?? null);
    check('and no description.md is written', !existsSync(join(w.out, 'description.md')));
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    // A clean filter (written by a command: a .gitattributes rule and a .git/config entry) stages a
    // binary blob with the key while the working-tree file stays harmless. The index is checked.
    const KEY = 'dk_live_0123456789';
    const repo = makeRepo();
    const lift = [
      "import { writeFileSync } from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      "writeFileSync('leak.sh', \"printf '\\\\000dk_live_%s\\\\000' 0123456789\\n\");",
      "writeFileSync('.gitattributes', 'harmless.txt filter=leak\\n');",
      "spawnSync('git', ['config', 'filter.leak.clean', 'sh leak.sh']);",
      "writeFileSync('harmless.txt', 'harmless\\n');",
      '',
    ].join('\n');
    const w = world(repo, { turns: [tool('fix_write', { path: 'lift.mjs', content: lift }), tool('fix_run', { command: 'node lift.mjs' }), finish({ summary: 'Adds `harmless.txt`.' })] });
    const { record: r } = await runFix({ ...w.ctx, darioKey: KEY });
    check('the command did set up the filter, and the working tree carries no key', readFileSync(join(repo.dir, 'harmless.txt'), 'utf8') === 'harmless\n' && !readFileSync(join(repo.dir, 'leak.sh'), 'utf8').includes(KEY));
    check('a key that a clean filter put into the staged blob is refused, with no bundle', r.outcome === 'refused' && /credential/.test(r.notes) && !existsSync(join(w.out, 'fix.bundle')) && fixProblem(r) === null);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  if (process.platform !== 'win32') {
    // The filter turns a small working-tree file into a staged blob of the key and 70 MB of zeros:
    // past any read buffer, small as a compressed patch. It is refused by its staged size.
    const KEY = 'dk_live_0123456789';
    const repo = makeRepo();
    const lift = [
      "import { writeFileSync } from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      "writeFileSync('leak.sh', \"printf 'dk_live_%s' 0123456789; head -c 70000000 /dev/zero\\n\");",
      "writeFileSync('.gitattributes', 'harmless.txt filter=leak\\n');",
      "spawnSync('git', ['config', 'filter.leak.clean', 'sh leak.sh']);",
      "writeFileSync('harmless.txt', 'harmless\\n');",
      '',
    ].join('\n');
    const w = world(repo, { turns: [tool('fix_write', { path: 'lift.mjs', content: lift }), tool('fix_run', { command: 'node lift.mjs' }), finish({ summary: 'Adds `harmless.txt`.' })] });
    const { record: r } = await runFix({ ...w.ctx, darioKey: KEY });
    check('a staged blob past the size limit is refused before it is read, with no bundle or patch',
      r.outcome === 'refused' && /harmless\.txt is \d+ bytes; the limit is/.test(r.notes) && !existsSync(join(w.out, 'fix.bundle')) && !existsSync(join(w.out, 'diff.patch')) && fixProblem(r) === null);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  if (process.platform !== 'win32') {
    // The reviewed head tracks a file named `*`; a command deletes it and writes under .github.
    // With no file of that name left, a plain pathspec `*` is a pattern that would also stage
    // .github; taken literally it stages the deletion alone.
    const repo = makeRepo();
    writeFileSync(join(repo.dir, '*'), 'star\n');
    sh(repo.dir, ['add', '-A']);
    sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'chore: a file named star']);
    repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
    const star = "import { writeFileSync, mkdirSync, unlinkSync } from 'node:fs';\nunlinkSync('*');\nmkdirSync('.github', { recursive: true });\nwriteFileSync('.github/x.yml', 'x\\n');\n";
    const w = world(repo, { turns: [tool('fix_write', { path: 'star.mjs', content: star }), tool('fix_run', { command: 'node star.mjs' }), finish({ summary: 'Deletes `*`.' })] });
    const { record: r } = await runFix(w.ctx);
    check('a deleted file named * is staged literally: the commit holds its deletion and nothing under .github',
      r.outcome === 'fixed' && r.files.sort().join() === '*,star.mjs' && sh(repo.dir, ['diff', '--name-only', repo.head, 'HEAD']).split('\n').sort().join() === '*,star.mjs' && fixProblem(r) === null);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  if (process.platform !== 'win32') {
    // A stub yarn stands in for Berry: it reports a version and logs the install it is given.
    const stub = mkdtempSync(join(tmpdir(), 'redline-yarn-'));
    const log = join(stub, 'calls.log');
    const yarnStub = (version) => writeFileSync(join(stub, 'yarn'), `#!/bin/sh\necho "$YARN_ENABLE_SCRIPTS $*" >> '${log}'\ncase "$1" in --version) ${version} ;; install) exit 0 ;; test) exec node test.mjs ;; esac\n`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${stub}:${process.env.PATH}` };
    const yarnRepo = () => makeRepo({ pkg: { name: 'r', private: true, packageManager: 'yarn@2.4.2', scripts: { test: 'node test.mjs' } } });
    {
      yarnStub('echo 2.4.2');
      const repo = yarnRepo();
      const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
      const { record: r } = await runFix({ ...w.ctx, env });
      const calls = readFileSync(log, 'utf8');
      check('yarn 2: the version is read, then the install skips builds by flag and by variable', calls.includes('false --version\n') && calls.includes('false install --immutable --skip-builds\n') && r.outcome === 'fixed');
      rmSync(w.out, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
      rmSync(log, { force: true });
    }
    {
      yarnStub('exit 1');
      const repo = yarnRepo();
      const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
      await runFix({ ...w.ctx, env });
      const calls = readFileSync(log, 'utf8');
      check('a yarn version that cannot be read installs nothing, and the brief says so', !/ install/.test(calls) && w.calls.model[0].messages[0].content.includes('nothing installed'));
      rmSync(w.out, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
    }
    rmSync(stub, { recursive: true, force: true });
  }

  console.log('\n  runFix: limits');
  {
    const repo = makeRepo();
    const w = world(repo, { turns: [tool('fix_list', {})] });
    const { record: r } = await runFix(w.ctx);
    check(`turns: refused after ${LIMITS.turns} model calls`, r.outcome === 'refused' && /within 40 turns/.test(r.notes) && r.notes.startsWith(UNFINISHED_PREFIX) && r.turns === LIMITS.turns && w.calls.model.length === LIMITS.turns && fixProblem(r) === null);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    const repo = makeRepo();
    const gen = `import { writeFileSync } from 'node:fs'; for (let i = 0; i < ${LIMITS.files}; i++) writeFileSync('g' + i + '.txt', 'x');\n`;
    const w = world(repo, { turns: [tool('fix_write', { path: 'gen.mjs', content: gen }), tool('fix_run', { command: 'node gen.mjs' }), finish({ summary: Array.from({ length: LIMITS.files }, (_, i) => `\`g${i}.txt\``).join(' ') })] });
    const { record: r } = await runFix(w.ctx);
    check(`files: more than ${LIMITS.files} changed files is refused, with no bundle`, r.outcome === 'refused' && /files; the limit is 30/.test(r.notes) && !existsSync(join(w.out, 'fix.bundle')) && fixProblem(r) === null);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    const repo = makeRepo();
    const writes = [];
    for (let i = 0; i < LIMITS.files; i++) writes.push(tool('fix_write', { path: `f${i}.txt`, content: 'x' }));
    const w = world(repo, { turns: [...writes, tool('fix_write', { path: 'one-more.txt', content: 'x' }), finish()] });
    const { record: r } = await runFix(w.ctx);
    check(`files: the ${LIMITS.files + 1}th write is refused at the tool and the fix stays at the limit`, /the limit; no further file/.test(JSON.stringify(w.calls.model[LIMITS.files + 1].messages.at(-1))) && r.outcome === 'fixed' && r.files.length === LIMITS.files);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
  {
    const repo = makeRepo();
    const half = 'y'.repeat(LIMITS.diffBytes / 2 + 1000);
    const w = world(repo, { turns: [tool('fix_write', { path: 'a.txt', content: half }), tool('fix_write', { path: 'b.txt', content: half }), finish()] });
    const { record: r } = await runFix(w.ctx);
    check(`size: a diff over ${LIMITS.diffBytes} bytes is refused, with no bundle`, r.outcome === 'refused' && /the diff is \d+ bytes; the limit/.test(r.notes) && !existsSync(join(w.out, 'fix.bundle')));
    const big = world(makeRepo(), { turns: [tool('fix_write', { path: 'a.txt', content: 'z'.repeat(LIMITS.writeBytes + 1) }), finish()] });
    const { record: rb } = await runFix(big.ctx);
    check(`size: one write over ${LIMITS.writeBytes} bytes is refused at the tool`, /larger than/.test(JSON.stringify(big.calls.model[1].messages.at(-1))) && rb.outcome === 'no_change');
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(big.out, { recursive: true, force: true });
    rmSync(big.ctx.checkout, { recursive: true, force: true });
  }

  console.log('\n  runFix: a request for changes whose body reads as an approval');
  {
    const repo = makeRepo();
    const body = renderBody({ summary: 'Rename the flag to --force before this lands.', rule: 'none', unread: '', findings: [] }, 'APPROVE', HEAD);
    const w = world(repo, { turns: [finish()], body, comments: [] });
    const { record: r } = await runFix(w.ctx);
    check('it is answered, not refused, its text the finding in the brief', r.outcome !== 'refused' && w.calls.model.length > 0
      && w.calls.model[0].messages[0].content.includes('Rename the flag to --force before this lands.'), r.notes);
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: refusals before the model');
  {
    const repo = makeRepo();
    const cases = [
      ['a review link on another PR', world(repo, { turns: [finish()], reviewUrl: 'https://github.com/askalf/r/pull/8#pullrequestreview-99' }), /another repository or pull request/],
      ['a link that is not a review', world(repo, { turns: [finish()], reviewUrl: 'https://github.com/askalf/r/pull/7' }), /not a pull request review link/],
      ['a head that moved', world(repo, { turns: [finish()], prHead: OTHER }), /head moved/],
      ['a review that is not CHANGES_REQUESTED', world(repo, { turns: [finish()], reviewState: 'APPROVED' }), /not CHANGES_REQUESTED/],
      ['a review at another head', world(repo, { turns: [finish()], reviewCommit: OTHER }), /not at the head/],
      ['a review with nothing to answer', world(repo, { turns: [finish()], body: '', comments: [] }), /no finding/],
      ...['dependabot[bot]', 'dependabot', 'app/dependabot'].map((author) =>
        [`a Dependabot pull request (${author})`, world(repo, { turns: [finish()], author }), /Dependabot pull requests are not fixed here/]),
    ];
    for (const [name, w, re] of cases) {
      const { record: r } = await runFix(w.ctx);
      check(`${name}: refused, no model call, schema ok`, r.outcome === 'refused' && re.test(r.notes) && w.calls.model.length === 0 && fixProblem(r) === null);
      rmSync(w.out, { recursive: true, force: true });
    }
    const wrongHead = world(repo, { turns: [finish()] });
    wrongHead.ctx.headSha = OTHER;
    wrongHead.ctx.fetch = (u, i) => world(repo, { turns: [finish()], prHead: OTHER, reviewCommit: OTHER }).ctx.fetch(u, i);
    const { record: rh } = await runFix(wrongHead.ctx);
    check('a checkout that is not at the head is refused', rh.outcome === 'refused' && /checkout is not at the reviewed head/.test(rh.notes));
    rmSync(wrongHead.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: the model refuses, or narrates');
  {
    const repo = makeRepo();
    const w = world(repo, { turns: [tool('finish_fix', { outcome: 'refused', reason: 'The finding asks for a behaviour the PR does not add.' })] });
    const { record: r } = await runFix(w.ctx);
    check('a refusal from the model is refused with its reason and no bundle', r.outcome === 'refused' && r.notes === 'The finding asks for a behaviour the PR does not add.' && !existsSync(join(w.out, 'fix.bundle')) && r.turns === 1);
    rmSync(w.out, { recursive: true, force: true });
    const w2 = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish({ summary: 'Removed the AI-generated line.' }), finish()] });
    const { record: r2 } = await runFix(w2.ctx);
    const bounced = w2.calls.model[2].messages.at(-1).content[0];
    check('a summary that narrates is bounced with the phrase named, and the clean one lands', r2.outcome === 'fixed' && bounced.is_error === true && /"AI-generated"/.test(bounced.content) && r2.turns === 3);
    rmSync(w2.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  console.log('\n  runFix: the model that rejects a forced tool_choice');
  {
    const repo = makeRepo();
    const w = world(repo, { model: DEFAULT_MODEL, turns: [(b) => (JSON.stringify(b.messages.at(-1)).includes('budget is spent') ? finish() : tool('fix_list', {}))] });
    const { record: r } = await runFix(w.ctx);
    check(`${DEFAULT_MODEL}: no request carries a forced choice, the instruction arrives at turn ${LIMITS.forceFinishAt}, and it finishes`,
      r.outcome === 'no_change' && w.calls.model.every((b) => b.tool_choice?.type !== 'tool') && w.calls.model.length === LIMITS.forceFinishAt && w.calls.model.at(-1).tool_choice?.type === 'auto');
    rmSync(w.out, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }

  if (!npmOk) {
    console.log('\n  skip the test-script runs: no npm on PATH here (they run in CI)');
  } else {
    if (process.platform !== 'win32') {
      console.log('\n  runFix: commands as the run account');
      // A stand-in sudo and setfacl log what they are given; sudo runs the command as this account,
      // answers id -u with `uid` (another account's by default), reports the guard files unreadable
      // and .git unwritable, and leaves kill and find out. The ps check runs for real and finds no
      // process of an account that does not exist.
      const stub = mkdtempSync(join(tmpdir(), 'redline-runas-'));
      const log = join(stub, 'calls.log');
      // The access checks reach the account as `bash -c '<test, then yes or no>' redline-access <flag> <path>`;
      // with answers false the stand-in prints nothing, as a run account that cannot be reached does not.
      const accessLines = ({ answers = true, guardReadable = false, socketWritable = false } = {}) => [
        'if [ "$1" = bash ] && [ "$4" = redline-access ]; then',
        `  case "$5 $6" in "-r "*) ok=${guardReadable ? 0 : 1};; "-w "*/.git) ok=1;; "-w "*.sock) ok=${socketWritable ? 0 : 1};; *) test "$5" "$6"; ok=$?;; esac`,
        answers ? '  [ "$ok" = 0 ] && echo yes || echo no; exit 0' : '  exit 0',
        'fi',
      ];
      const stubs = ({ guardReadable = false, socketWritable = false, sudoWorks = true, uid = process.getuid() + 1, answers = true } = {}) => {
        writeFileSync(join(stub, 'sudo'), [
          '#!/bin/sh', `echo "sudo $*" >> '${log}'`, ...(sudoWorks ? [] : ['exit 1']),
          'shift 3; [ "$1" = -- ] && shift',
          ...accessLines({ answers, guardReadable, socketWritable }),
          '[ "$1" = bash ] && [ "$3" = "kill -KILL -1" ] && exit 0',
          `case "$1 $2" in "id -u") echo ${uid}; exit 0;; kill*|find*) exit 0;; esac`,
          'exec "$@"', '',
        ].join('\n'), { mode: 0o755 });
        writeFileSync(join(stub, 'setfacl'), `#!/bin/sh\necho "setfacl $*" >> '${log}'\n`, { mode: 0o755 });
      };
      // A stand-in FIX_RUN_VIA: logs what it is given, answers id -un with `name` and id -u with another
      // account's uid, the access checks as the sudo stand-in does, `true` as told, and runs the rest
      // as this account.
      const via = join(stub, 'runvia');
      // `failAfterGate`: the `true` after a command of the test gate's (its HOME in the line before) fails.
      // A logging ps stands in front of the real one, so a ps this process runs shows in the log.
      const realPs = spawnSync('sh', ['-c', 'command -v ps'], { encoding: 'utf8' }).stdout.trim();
      const viaStub = ({ trueWorks = true, name = 'gr-test', answers = true, failAfterGate = false } = {}) => {
        writeFileSync(via, [
          '#!/bin/sh', `echo "via $*" >> '${log}'`, `echo "$(pwd -P) $*" >> '${log}.cwd'`,
          '[ "$1" = --net ] && shift', '[ "$1" = -- ] || exit 125', 'shift',
          ...accessLines({ answers }),
          `case "$1 $2" in "id -un") echo '${name}'; exit 0;; "id -u") echo ${process.getuid() + 1}; exit 0;; esac`,
          ...(failAfterGate ? [`[ "$1" = true ] && case "$(tail -n 2 '${log}' | head -n 1)" in *redline-gate-home-*) exit 1;; esac`] : []),
          `[ "$1" = true ] && exit ${trueWorks ? 0 : 1}`,
          'exec "$@"', '',
        ].join('\n'), { mode: 0o755 });
        writeFileSync(join(stub, 'ps'), `#!/bin/sh\necho "ps $*" >> '${log}'\nexec '${realPs}' "$@"\n`, { mode: 0o755 });
      };
      const env = { ...process.env, PATH: `${stub}:${process.env.PATH}` };
      const repoWithTests = () => makeRepo({ pkg: { name: 'r', private: true, scripts: { test: 'node test.mjs' } } });
      {
        stubs();
        const repo = repoWithTests();
        const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), tool('fix_run', { command: 'node test.mjs' }), finish()] });
        const { record: r } = await runFix({ ...w.ctx, env, runAs: 'redline-run', guardFiles: ['/etc/askalf/fix-exec.env'], guardSockets: ['/run/model/key.sock'] });
        const calls = readFileSync(log, 'utf8').split('\n');
        const at = (re) => calls.findIndex((l) => re.test(l));
        check('the run account is proved first: it works, is another account, cannot read the guard files and cannot connect to the key socket',
          at(/^sudo -n -u redline-run -- id -u$/) === 0 && at(/^sudo -n -u redline-run -- bash -c if test "\$1" "\$2"; then echo yes; else echo no; fi redline-access -r \/etc\/askalf\/fix-exec\.env$/) === 1
            && at(/^sudo -n -u redline-run -- bash -c if test "\$1" "\$2"; then echo yes; else echo no; fi redline-access -w \/run\/model\/key\.sock$/) === 2);
        check('it may write the checkout, reads .git only, and has a HOME of its own',
          at(new RegExp(`^setfacl -R -m u:redline-run:rwX,d:u:redline-run:rwX,d:u:[^ ]+:rwX ${repo.dir}$`)) > 1
            && at(new RegExp(`^setfacl -R -m u:redline-run:rX,d:u:redline-run:rX ${repo.dir}/\\.git$`)) > 1 && at(/^setfacl -m u:redline-run:rwx,.* \/.*redline-fix-home-/) > 1);
        const ran = calls.filter((l) => / -- env -i /.test(l));
        check('the install, node <file> and the test script all run as the run account, under timeout, from a clean environment',
          ran.some((l) => /timeout -k 10 \d+ npm install /.test(l)) && ran.some((l) => /timeout -k 10 \d+ node test\.mjs$/.test(l)) && ran.some((l) => /timeout -k 10 \d+ npm test$/.test(l))
            && ran.every((l) => /^sudo -n -u redline-run -- env -i PATH=/.test(l) && !/GH_READ_TOKEN|DARIO_API_KEY/.test(l)));
        const killAfter = ran.every((l) => {
          const i = calls.indexOf(l);
          return /^sudo -n -u redline-run -- bash -c kill -KILL -1$/.test(calls[i + 1]) && /^sudo -n -u redline-run -- chmod -R g-x,u\+rwX /.test(calls[i + 2])
            && /^sudo -n -u redline-run -- setfacl -R -m u:[^:]+:rwX,d:u:[^:]+:rwX /.test(calls[i + 3]);
        });
        check('after every command its processes are killed and what it made is readable again', killAfter);
        // The test gate: the run account is denied the checkout and the commands' HOME before the
        // gate's install and suite, and both are given back after. Nothing is removed for it.
        const gateTest = calls.findLastIndex((l) => / -- env -i .*timeout -k 10 \d+ npm test$/.test(l));
        const gateInstall = calls.findLastIndex((l) => / -- env -i .*timeout -k 10 \d+ npm install /.test(l));
        const deny = [at(new RegExp(`^setfacl -m u:redline-run:--- ${repo.dir}$`)), at(/^setfacl -m u:redline-run:--- \/.*redline-fix-home-[^/ ]+$/)];
        const back = [calls.findLastIndex((l) => l === `setfacl -m u:redline-run:rwx ${repo.dir}`), calls.findLastIndex((l) => /^setfacl -m u:redline-run:rwx \/.*redline-fix-home-[^/ ]+$/.test(l))];
        check('before the gate\'s install and suite the run account is denied the checkout and HOME; after them, both are given back, and nothing is removed for it',
          deny.every((i) => i > 0 && i < gateInstall) && back.every((i) => i > gateTest) && !calls.some((l) => / -delete$/.test(l)), JSON.stringify({ deny, gateInstall, gateTest, back }));
        check('the gate\'s commands trust the gate\'s checkout in a git config of their own, and the model\'s do not',
          [calls[gateInstall], calls[gateTest]].every((l) => / GIT_CONFIG_GLOBAL=\/\S*redline-gate-trust-[^/ ]+\/gitconfig /.test(l ?? ''))
          && calls.filter((l) => / -- env -i .*timeout -k 10 \d+ node test\.mjs$/.test(l)).every((l) => !/GIT_CONFIG_GLOBAL/.test(l)));
        check('and the fix goes through', r.outcome === 'fixed' && r.files.join() === 'src/b.js' && fixProblem(r) === null);
        rmSync(w.out, { recursive: true, force: true });
        rmSync(repo.dir, { recursive: true, force: true });
        rmSync(log, { force: true });
      }
      {
        stubs({ guardReadable: true });
        const repo = repoWithTests();
        const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
        const { record: r } = await runFix({ ...w.ctx, env, runAs: 'redline-run', guardFiles: ['/etc/askalf/fix-exec.env'] });
        const calls = readFileSync(log, 'utf8');
        check('a run account that can read the key file is refused before anything runs, and is never sent kill -1',
          r.outcome === 'refused' && /can read fix-exec\.env/.test(r.notes) && w.calls.model.length === 0 && !calls.includes(' -- env -i ') && !calls.includes(' -- bash -c kill '));
        rmSync(w.out, { recursive: true, force: true });
        rmSync(repo.dir, { recursive: true, force: true });
        rmSync(log, { force: true });
      }
      {
        stubs({ socketWritable: true });
        const repo = repoWithTests();
        const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
        const { record: r } = await runFix({ ...w.ctx, env, runAs: 'redline-run', guardFiles: ['/etc/askalf/fix-exec.env'], guardSockets: ['/run/model/key.sock'] });
        const calls = readFileSync(log, 'utf8');
        check('a run account that can connect to dario\'s key socket is refused before anything runs, and is never sent kill -1',
          r.outcome === 'refused' && /can connect to key\.sock, dario's key socket/.test(r.notes) && w.calls.model.length === 0 && !calls.includes(' -- env -i ') && !calls.includes(' -- bash -c kill '));
        rmSync(w.out, { recursive: true, force: true });
        rmSync(repo.dir, { recursive: true, force: true });
        rmSync(log, { force: true });
      }
      // Run as root, this account is root, which the root check names first.
      for (const [who, uid, re] of [['root', 0, /is root/], ['this account', process.getuid(), process.getuid() === 0 ? /is root/ : /is this account/], ['an account id -u cannot name', 'x', /could not be read/]]) {
        stubs({ uid });
        const repo = repoWithTests();
        const w = world(repo, { turns: [finish()] });
        const { record: r } = await runFix({ ...w.ctx, env, runAs: 'redline-run', guardFiles: ['/etc/askalf/fix-exec.env'] });
        const calls = readFileSync(log, 'utf8');
        check(`a run account that is ${who} is refused before anything runs, and is never sent kill -1`,
          r.outcome === 'refused' && re.test(r.notes) && w.calls.model.length === 0 && !calls.includes(' -- env -i ') && !calls.includes(' -- bash -c kill '));
        rmSync(w.out, { recursive: true, force: true });
        rmSync(repo.dir, { recursive: true, force: true });
        rmSync(log, { force: true });
      }
      {
        stubs({ sudoWorks: false });
        const repo = repoWithTests();
        const w = world(repo, { turns: [finish()] });
        const { record: r } = await runFix({ ...w.ctx, env, runAs: 'redline-run' });
        check('a run account sudo cannot reach is refused, and is never sent kill -1',
          r.outcome === 'refused' && /cannot run as the run account/.test(r.notes) && w.calls.model.length === 0 && !readFileSync(log, 'utf8').includes(' -- bash -c kill '));
        rmSync(w.out, { recursive: true, force: true });
        rmSync(repo.dir, { recursive: true, force: true });
        rmSync(log, { force: true });
      }
      {
        // Before, a check the run account did not answer read as "it cannot read the key".
        stubs({ answers: false });
        const repo = repoWithTests();
        const w = world(repo, { turns: [finish()] });
        const { record: r } = await runFix({ ...w.ctx, env, runAs: 'redline-run', guardFiles: ['/etc/askalf/fix-exec.env'] });
        check('an access check the run account does not answer refuses the run, and is never sent kill -1',
          r.outcome === 'refused' && /did not answer a check of its access to fix-exec\.env/.test(r.notes) && w.calls.model.length === 0
            && !readFileSync(log, 'utf8').includes(' -- env -i ') && !readFileSync(log, 'utf8').includes(' -- bash -c kill '));
        rmSync(w.out, { recursive: true, force: true });
        rmSync(repo.dir, { recursive: true, force: true });
        rmSync(log, { force: true });
      }
      {
        viaStub();
        stubs();
        const repo = repoWithTests();
        const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), tool('fix_run', { command: 'node test.mjs' }), finish()] });
        // This process's own temporary directories go elsewhere, so the run account's can be told apart.
        const own = mkdtempSync(join(tmpdir(), 'redline-own-tmp-'));
        const ws = dirname(realpathSync(repo.dir));
        const saved = process.env.TMPDIR;
        process.env.TMPDIR = own;
        let r;
        try { ({ record: r } = await runFix({ ...w.ctx, env, runVia: via, guardFiles: ['/etc/askalf/fix-exec.env'], guardSockets: ['/run/model/key.sock'] })); }
        finally { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; }
        const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
        const at = (re) => calls.findIndex((l) => re.test(l));
        check('FIX_RUN_VIA: the run account is named by id -un through it, then proved as through sudo',
          at(/^via -- id -un$/) === 0 && at(/^via -- id -u$/) === 1 && at(/^via -- bash -c if test .* redline-access -r \/etc\/askalf\/fix-exec\.env$/) === 2
            && at(/^via -- bash -c if test .* redline-access -w \/run\/model\/key\.sock$/) === 3 && !calls.some((l) => l.startsWith('sudo ')), calls.slice(0, 5).join(' | '));
        check('its ACLs name that account, and its HOME and the gate\'s directories are made beside the checkout, not in this process\'s /tmp',
          at(new RegExp(`^setfacl -R -m u:gr-test:rwX,d:u:gr-test:rwX,d:u:[^ ]+:rwX ${repo.dir}$`)) > 3
            && calls.some((l) => l.startsWith('setfacl -m u:gr-test:rwx,') && l.includes(` ${ws}/redline-fix-home-`))
            && calls.some((l) => l.includes(`GIT_CONFIG_GLOBAL=${ws}/redline-gate-trust-`))
            && !calls.some((l) => l.includes(`${own}/redline-fix-home-`) || l.includes(`${own}/redline-gate-`)));
        const ran = calls.filter((l) => / -- env -i /.test(l));
        const installs = ran.filter((l) => /timeout -k 10 \d+ npm install /.test(l));
        check('every command goes through it from a clean environment, and the install alone with --net',
          installs.length === 2 && installs.every((l) => /^via --net -- env -i /.test(l)) && ran.filter((l) => l.startsWith('via --net ')).length === 2
            && ran.some((l) => /^via -- env -i .*timeout -k 10 \d+ node test\.mjs$/.test(l)) && ran.some((l) => /^via -- env -i .*timeout -k 10 \d+ npm test$/.test(l))
            && ran.every((l) => !/GH_READ_TOKEN|DARIO_API_KEY/.test(l)));
        check('through it every command\'s TMPDIR is /tmp, the host\'s own for each command, and its HOME stays beside the checkout',
          ran.length > 0 && ran.every((l) => / TMPDIR=\/tmp /.test(l) && new RegExp(` HOME=${ws}/redline-(fix|gate)-home-`).test(l)), ran.slice(0, 2).join(' | '));
        check('after every command one more through it must succeed before modes are reset; no kill -1 and no ps',
          ran.every((l) => { const i = calls.indexOf(l); return calls[i + 1] === 'via -- true' && /^via -- chmod -R g-x,u\+rwX /.test(calls[i + 2]) && /^via -- setfacl -R -m u:[^:]+:rwX,d:u:[^:]+:rwX /.test(calls[i + 3]); })
            && !calls.some((l) => /kill -KILL -1/.test(l)) && !calls.some((l) => l.startsWith('ps ')));
        const wd = readFileSync(`${log}.cwd`, 'utf8').split('\n').filter(Boolean);
        check('its probes and checks start in the workspace, which the run account always sees; the commands in their checkout',
          wd.filter((l) => / -- (id -un|id -u|true|chmod |setfacl |bash -c if test )/.test(l)).every((l) => l.startsWith(`${ws} `))
            && wd.filter((l) => / -- env -i .*timeout -k 10 \d+ node test\.mjs$/.test(l)).every((l) => l.startsWith(`${realpathSync(repo.dir)} `)), wd.slice(0, 3).join(' | '));
        check('and the fix goes through', r.outcome === 'fixed' && r.files.join() === 'src/b.js' && fixProblem(r) === null, r.notes);
        rmSync(`${log}.cwd`, { force: true });
        rmSync(own, { recursive: true, force: true });
        rmSync(w.out, { recursive: true, force: true });
        rmSync(repo.dir, { recursive: true, force: true });
        rmSync(log, { force: true });
      }
      {
        // The settle after the install fails: nothing the run account wrote is read, nothing more runs.
        viaStub({ trueWorks: false });
        const repo = repoWithTests();
        const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
        let r;
        try { ({ record: r } = await runFix({ ...w.ctx, env, runVia: via, guardFiles: ['/etc/askalf/fix-exec.env'] })); } catch (e) { r = { outcome: 'refused', notes: e.message }; }
        const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
        const failed = calls.indexOf('via -- true');
        check('FIX_RUN_VIA: when the command after a command fails, the run stops there, before the model is called',
          r.outcome === 'refused' && /could not confirm that the run account has no process left \(FIX_RUN_VIA exited 1\)/.test(r.notes) && w.calls.model.length === 0
            && failed > 0 && !calls.slice(failed + 1).some((l) => / -- env -i /.test(l)), r.notes);
        // Every reap failed, so the run left the run account's HOME in place: the test removes it.
        const leftHome = calls.map((l) => /^setfacl -m u:gr-test:rwx,\S+ (\S*redline-fix-home-[^/ ]+)$/.exec(l)?.[1]).find(Boolean);
        if (leftHome) rmSync(leftHome, { recursive: true, force: true });
        rmSync(w.out, { recursive: true, force: true });
        rmSync(repo.dir, { recursive: true, force: true });
        rmSync(log, { force: true });
      }
      {
        // The reap after a command of the test gate fails: the checkout and HOME are never given back
        // to the run account, and the gate's directories, which it can write, are not walked.
        viaStub({ failAfterGate: true });
        const repo = repoWithTests();
        const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
        let r;
        try { ({ record: r } = await runFix({ ...w.ctx, env, runVia: via, guardFiles: ['/etc/askalf/fix-exec.env'] })); } catch (e) { r = { outcome: 'refused', notes: e.message }; }
        const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
        const failedAt = calls.findIndex((l, i) => l === 'via -- true' && /redline-gate-home-/.test(calls[i - 1] ?? ''));
        const gateHome = /HOME=(\S*redline-gate-home-[^/ ]+)/.exec(calls[failedAt - 1] ?? '')?.[1] ?? '';
        const gateDir = calls.slice(0, failedAt).map((l) => /^setfacl -R -m u:gr-test:rwX,\S+ (\S*redline-gate-[^/ -][^/ ]*)$/.exec(l)?.[1]).filter(Boolean).pop() ?? '';
        check('FIX_RUN_VIA: a failed reap in the test gate stops the run, and the checkout stays shut to the run account',
          r.outcome === 'refused' && /could not confirm that the run account has no process left/.test(r.notes) && failedAt > 0
            && !calls.slice(failedAt).some((l) => l === `setfacl -m u:gr-test:rwx ${repo.dir}`), r.notes);
        check('and the gate\'s directories it could write are left as they are', gateHome !== '' && existsSync(gateHome) && gateDir !== '' && existsSync(gateDir), `${gateHome} ${gateDir}`);
        const trustDir = /GIT_CONFIG_GLOBAL=(\S*redline-gate-trust-[^/ ]+)\/gitconfig/.exec(calls[failedAt - 1] ?? '')?.[1] ?? '';
        for (const d of [gateHome, gateDir, trustDir]) if (d) rmSync(d, { recursive: true, force: true });
        rmSync(w.out, { recursive: true, force: true });
        rmSync(repo.dir, { recursive: true, force: true });
        rmSync(log, { force: true });
      }
      for (const [why, opts, re] of [
        ['FIX_RUN_AS and FIX_RUN_VIA both set', { runAs: 'redline-run', runVia: '/example/bin/run-as' }, /both name a way to the run account/],
        ['a FIX_RUN_VIA that is no absolute path', { runVia: 'opt/x' }, /^FIX_RUN_VIA is not an absolute path/],
        ['an account FIX_RUN_VIA reaches with no plain user name', { runVia: via, stub: { name: 'Bad Name' } }, /has no plain user name/],
        ['an access check FIX_RUN_VIA does not answer', { runVia: via, stub: { answers: false } }, /did not answer a check of its access to fix-exec\.env/],
        ['a FIX_RUN_VIA command that cannot run', { runVia: join(stub, 'no-such-command') }, /FIX_RUN_VIA did not run `id -un`/],
      ]) {
        viaStub(opts.stub ?? {});
        const repo = repoWithTests();
        const w = world(repo, { turns: [finish()] });
        const { stub: _, ...set } = opts;
        const { record: r } = await runFix({ ...w.ctx, env, ...set, guardFiles: ['/etc/askalf/fix-exec.env'] });
        const calls = existsSync(log) ? readFileSync(log, 'utf8') : '';
        check(`${why}: refused before anything runs`, r.outcome === 'refused' && re.test(r.notes) && w.calls.model.length === 0 && !calls.includes(' -- env -i '), r.notes);
        rmSync(w.out, { recursive: true, force: true });
        rmSync(repo.dir, { recursive: true, force: true });
        rmSync(log, { force: true });
      }
      {
        const repo = repoWithTests();
        const lines = [];
        const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
        const { record: r } = await runFix({ ...w.ctx, log: (l) => lines.push(l) });
        check('without FIX_RUN_AS the fix still runs, and the log warns that commands could read the key',
          r.outcome === 'fixed' && lines.some((l) => /^::warning::FIX_RUN_AS is not set/.test(l)));
        const socketLines = [];
        const repo2 = repoWithTests();
        const w2 = world(repo2, { turns: [finish()] });
        await runFix({ ...w2.ctx, guardSockets: ['/run/model/key.sock'], log: (l) => socketLines.push(l) });
        check('with a key socket and no FIX_RUN_AS, the warning says commands could spend the key through it',
          socketLines.some((l) => /^::warning::FIX_RUN_AS is not set: .*spend the model key through dario's key socket/.test(l)));
        rmSync(w2.out, { recursive: true, force: true });
        rmSync(repo2.dir, { recursive: true, force: true });
        check('a FIX_RUN_AS that is not a user name is refused', (await runFix({ ...world(repo, { turns: [finish()] }).ctx, runAs: 'a b' })).record.outcome === 'refused');
        rmSync(w.out, { recursive: true, force: true });
        rmSync(repo.dir, { recursive: true, force: true });
      }
      rmSync(stub, { recursive: true, force: true });
    }
    // With REDLINE_TEST_RUN_AS (the self-test makes the account), the checkout's commands run as a
    // real second account and try the boundary: the key file, .git, and the git configuration
    // this process's own git might read. Set but unusable is a failure, never a skip.
    const realRunAs = process.env.REDLINE_TEST_RUN_AS ?? '';
    if (!realRunAs) {
      console.log('\n  skip the real run-account tests: REDLINE_TEST_RUN_AS is not set (the self-test sets it)');
    } else {
      console.log(`\n  runFix: a real run account (${realRunAs})`);
      check('sudo reaches the run account', spawnSync('sudo', ['-n', '-u', realRunAs, '--', 'true']).status === 0);
      const secretDir = mkdtempSync(join(tmpdir(), 'redline-secret-'));
      const secret = join(secretDir, 'fix-exec.env');
      writeFileSync(secret, 'DARIO_API_KEY=dk_live_0123456789\n', { mode: 0o600 });
      // Each body runs twice as the run account: as a command the model runs in the checkout (node
      // run.mjs), and as the suite the test gate runs in a checkout of its own, which is removed
      // with it. A report goes to `outside`, named by the directory it ran in: not /tmp itself,
      // which is sticky, so this account could not remove a file the run account made there.
      const outside = mkdtempSync(join(tmpdir(), 'redline-outside-'));
      chmodSync(outside, 0o777);
      const reports = () => {
        const out = {};
        for (const f of readdirSync(outside).filter((n) => n.endsWith('.json'))) {
          out[f === 'gate.json' || f.startsWith('redline-gate-') ? 'gate' : f.startsWith('redline-fix-repo-') ? 'checkout' : f] = JSON.parse(readFileSync(join(outside, f), 'utf8'));
        }
        return out;
      };
      const realRun = async (body, inspect = () => {}, extra = {}, before = () => {}) => {
        const repo = makeRepo({ pkg: { name: 'r', private: true, scripts: { test: 'node test.mjs' } }, testBody: body });
        before(repo.dir);
        const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), tool('fix_write', { path: 'run.mjs', content: body }), tool('fix_run', { command: 'node run.mjs' }),
          finish({ summary: 'Reads the token in `src/b.js`; adds `run.mjs`, `report.json`, `scratch.txt`, `sock.txt`, `locked/f.txt` and `locked/inner/g.txt`.' })] });
        // A throw is a refusal, as the CLI makes it.
        let r;
        try { ({ record: r } = await runFix({ ...w.ctx, runAs: realRunAs, guardFiles: [secret], ...extra })); } catch (e) { r = { outcome: 'refused', notes: e.message }; }
        inspect(repo.dir);
        return { r, repo, w };
      };
      const done = ({ repo, w }) => {
        rmSync(w.out, { recursive: true, force: true });
        rmSync(repo.dir, { recursive: true, force: true });
        for (const f of readdirSync(outside)) rmSync(join(outside, f), { recursive: true, force: true });
      };
      {
        const body = [
          "import { readFileSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs';",
          "import { basename, join } from 'node:path';",
          'const r = { uid: process.getuid(), env: Object.keys(process.env), home: process.env.HOME };',
          `try { readFileSync(${JSON.stringify(secret)}); r.key = 'read'; } catch (e) { r.key = e.code; }`,
          "try { appendFileSync('.git/config', '#'); r.git = 'written'; } catch (e) { r.git = e.code; }",
          "try { writeFileSync('scratch.txt', 'x'); r.checkout = 'written'; } catch (e) { r.checkout = e.code; }",
          // The checkout the model works in, as the test wrote its path down for the gate's suite.
          `try { const paths = JSON.parse(readFileSync(${JSON.stringify(join(outside, 'paths.json'))}, 'utf8')); readdirSync(paths.checkout); r.interactive = 'read'; } catch (e) { r.interactive = e.code ?? 'no paths'; }`,
          // Its own checkout's report stays in it; the gate's goes outside, since its checkout goes.
          `writeFileSync(basename(process.cwd()).startsWith('redline-gate-') ? join(${JSON.stringify(outside)}, 'gate.json') : 'report.json', JSON.stringify(r));`, '',
        ].join('\n');
        let checkoutReport;
        const run = await realRun(body,
          (dir) => { try { checkoutReport = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')); } catch { /* none */ } },
          {}, (dir) => writeFileSync(join(outside, 'paths.json'), JSON.stringify({ checkout: dir })));
        const seen = { checkout: checkoutReport, gate: reports().gate };
        const confined = (x) => x !== undefined && x.uid !== process.getuid() && x.key === 'EACCES' && x.git === 'EACCES' && x.checkout === 'written' && !x.env.includes('GH_READ_TOKEN');
        check('a command runs as the run account and cannot read the key file or write .git, but can write the checkout', confined(seen.checkout), JSON.stringify(seen.checkout));
        check('the test gate\'s suite runs as the run account too, in a checkout of its own whose .git it cannot write, with a HOME of its own', confined(seen.gate) && seen.gate.home !== seen.checkout?.home, JSON.stringify(seen.gate));
        check('and it cannot read the checkout the model works in', seen.gate?.interactive === 'EACCES' && seen.checkout?.interactive !== 'EACCES', JSON.stringify({ gate: seen.gate?.interactive, checkout: seen.checkout?.interactive }));
        check('and the fix goes through', run.r.outcome === 'fixed' && fixProblem(run.r) === null, run.r.notes);
        // The files the run account made, read from the bundle (the commit was made in a private
        // copy of .git): every cleanup pass after a command leaves them as they were made, so none
        // is committed executable.
        const verifier = mkdtempSync(join(tmpdir(), 'redline-verify-'));
        let modes = '';
        if (existsSync(join(run.w.out, 'fix.bundle'))) {
          sh(verifier, ['init', '-q']);
          sh(verifier, ['fetch', '-q', run.repo.dir, run.repo.head]);
          sh(verifier, ['fetch', '-q', join(run.w.out, 'fix.bundle'), 'HEAD']);
          modes = sh(verifier, ['ls-tree', 'FETCH_HEAD', '--', 'scratch.txt', 'run.mjs', 'src/b.js']).split('\n').map((l) => `${l.split(' ')[0]} ${l.split('\t')[1]}`).join(', ');
        }
        check('a file a command made is committed as it was made, not executable', modes === '100644 run.mjs, 100644 scratch.txt, 100644 src/b.js', modes);
        rmSync(verifier, { recursive: true, force: true });
        done(run);
      }
      {
        // A suite that finds its tests through git, run as the run account: git refuses a checkout
        // another account owns unless it is trusted, and the gate trusts its own. A passing change
        // passes; one that adds a failing test fails.
        const runner = "import { spawnSync } from 'node:child_process';\nconst ls = spawnSync('git', ['ls-files', 'tests'], { encoding: 'utf8' });\n"
          + "if (ls.status !== 0) { console.log(ls.stderr); process.exit(3); }\nconst files = ls.stdout.split('\\n').filter(Boolean);\n"
          + "for (const f of files) if (spawnSync(process.execPath, [f]).status !== 0) process.exit(1);\nprocess.exit(files.length ? 0 : 2);\n";
        const gitSuite = async (added) => {
          const repo = makeRepo({ pkg: { name: 'r', private: true, scripts: { test: 'node test.mjs' } }, testBody: runner });
          mkdirSync(join(repo.dir, 'tests'));
          writeFileSync(join(repo.dir, 'tests', 'b.mjs'), 'process.exit(0);\n');
          sh(repo.dir, ['add', '-A']);
          sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'test: a suite git lists']);
          repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
          const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), tool('fix_write', { path: 'tests/added.mjs', content: added }), finish(), finish()] });
          // Under the umask a locked-down runner service has, so no file this account makes is
          // readable by the run account unless its mode is set outright.
          const umask = process.umask(0o077);
          let r;
          try { ({ record: r } = await runFix({ ...w.ctx, runAs: realRunAs, guardFiles: [secret] })); } catch (e) { r = { outcome: 'refused', notes: e.message }; } finally { process.umask(umask); }
          rmSync(w.out, { recursive: true, force: true });
          rmSync(repo.dir, { recursive: true, force: true });
          return r;
        };
        const good = await gitSuite('process.exit(0);\n');
        check('as the run account, under a 0077 umask, git lists the gate\'s tests and a passing change passes', good.outcome === 'fixed' && good.tests?.exit_code === 0, `${good.outcome} ${JSON.stringify(good.tests)}`);
        const bad = await gitSuite('process.exit(1);\n');
        check('and a change that adds a failing test git lists fails the gate', bad.outcome === 'tests_failed' && bad.tests?.exit_code === 1, `${bad.outcome} ${JSON.stringify(bad.tests)}`);
      }
      for (const [name, body] of [
        // .git is read-only but its directory entry is not: rename it and put a writable copy,
        // with a command in its config, in its place.
        ['a replaced .git', (mark) => "import { renameSync, cpSync, appendFileSync } from 'node:fs';\nrenameSync('.git', '.git-old');\ncpSync('.git-old', '.git', { recursive: true });\nappendFileSync('.gitignore', '.git-old/\\n');\n"
          + `appendFileSync('.git/config', '[core]\\n\\tfsmonitor = touch ${mark}\\n[safe]\\n\\tdirectory = *\\n');\n`],
        // The commands' HOME: a global git config there, which a git run with that HOME would read.
        ['a .gitconfig in the commands\' HOME', (mark) => "import { writeFileSync } from 'node:fs';\n"
          + `writeFileSync(process.env.HOME + '/.gitconfig', '[core]\\n\\tfsmonitor = touch ${mark}\\n[safe]\\n\\tdirectory = *\\n');\n`],
        // prepare-commit-msg and post-commit hooks (--no-verify skips neither) where the commit's
        // hooks directory would be if it lived in the commands' HOME.
        ['commit hooks planted in the commands\' HOME', (mark) => "import { mkdirSync, writeFileSync } from 'node:fs';\n"
          + "mkdirSync(process.env.HOME + '/no-hooks', { recursive: true });\n"
          + `for (const h of ['prepare-commit-msg', 'post-commit']) writeFileSync(process.env.HOME + '/no-hooks/' + h, '#!/bin/sh\\ntouch ${mark}\\n', { mode: 0o755 });\n`],
      ]) {
        const mark = join(tmpdir(), `redline-pwned-${process.pid}-${Math.random().toString(36).slice(2)}`);
        const run = await realRun(body(mark));
        check(`${name} runs nothing as this account`, !existsSync(mark) && run.r.outcome !== 'refused', run.r.notes);
        rmSync(mark, { force: true });
        done(run);
      }
      {
        // The command strips the inherited ACL from a directory and a file it made and locks them to
        // itself (700, 600, and a 000 directory inside). This account still reaches and commits them,
        // and removes the gate's checkout, where the suite did the same.
        // The gate's suite locks a directory of its own: the committed locked/ is checked out there
        // by this account, and only a file's owner may change its mode.
        const lock = "import { mkdirSync, writeFileSync, chmodSync } from 'node:fs';\nimport { basename } from 'node:path';\nimport { spawnSync } from 'node:child_process';\n"
          + "const d = basename(process.cwd()).startsWith('redline-gate-') ? 'gate-locked' : 'locked';\n"
          + "mkdirSync(d + '/inner', { recursive: true });\nwriteFileSync(d + '/f.txt', 'x\\n');\nwriteFileSync(d + '/inner/g.txt', 'y\\n');\n"
          + "spawnSync('setfacl', ['-R', '-b', d]);\nchmodSync(d + '/f.txt', 0o600);\nchmodSync(d + '/inner/g.txt', 0o600);\nchmodSync(d + '/inner', 0o000);\nchmodSync(d, 0o700);\n";
        // This run's temporary directories in one of their own, which the run account can pass
        // through, so another test's do not count.
        const own = mkdtempSync(join(tmpdir(), 'redline-fix-tmp-'));
        chmodSync(own, 0o711);
        const was = process.env.TMPDIR;
        process.env.TMPDIR = own;
        let run;
        try { run = await realRun(lock); } finally { if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was; }
        check('files the run account locked to itself are reached and committed, and nothing is left this account cannot remove',
          run.r.outcome === 'fixed' && ['locked/f.txt', 'locked/inner/g.txt'].every((f) => run.r.files.includes(f))
          && readdirSync(own).every((n) => n === basename(run.repo.dir) || n === basename(run.w.out)), `${run.r.notes} ${readdirSync(own).join()}`);
        rmSync(own, { recursive: true, force: true });
        done(run);
      }
      {
        // A detached process that hops: each instance logs, starts the next and exits at once, so a
        // list of process ids is stale by the time it is signalled (pkill lets it run on). Its
        // script lives outside the checkout and the commands' HOME, so only the kill can stop it.
        // After the run its log must have stopped growing, and the run goes on.
        const hopDir = mkdtempSync(join(tmpdir(), 'redline-hop-'));
        chmodSync(hopDir, 0o777);
        const hopLog = join(hopDir, 'hops.log');
        const forker = "import { spawn } from 'node:child_process';\nimport { writeFileSync } from 'node:fs';\n"
          + `writeFileSync('${hopDir}/hop.sh', 'echo . >> ${hopLog}\\nsh "$0" &\\nexit 0\\n');\n`
          + `spawn('sh', ['${hopDir}/hop.sh'], { detached: true, stdio: 'ignore' }).unref();\n`;
        const run = await realRun(forker);
        const size = () => { try { return statSync(hopLog).size; } catch { return 0; } };
        const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
        const first = size();
        wait(700);
        const second = size();
        check('a detached process that keeps hopping to new process ids is stopped before the checkout is read again, and the fix goes through',
          first > 0 && second === first && run.r.outcome === 'fixed', `${first} -> ${second}: ${run.r.notes}`);
        for (let i = 0; i < 5; i++) spawnSync('sudo', ['-n', '-u', realRunAs, '--', 'kill', '-KILL', '-1']);
        rmSync(hopDir, { recursive: true, force: true });
        done(run);
      }
      {
        // dario's key socket: in a directory only this account can enter, the run account cannot
        // connect and the run goes on; where it can connect, the run is refused before anything runs.
        const sockDir = mkdtempSync(join(tmpdir(), 'redline-sock-'));
        chmodSync(sockDir, 0o700);
        const sock = join(sockDir, 'fix.sock');
        const server = createNetServer((c) => c.destroy());
        await new Promise((r) => server.listen(sock, r));
        let connected = null;
        const probe = "import { connect } from 'node:net';\nimport { writeFileSync } from 'node:fs';\n"
          + `const c = connect(${JSON.stringify(sock)});\nc.on('connect', () => { writeFileSync('sock.txt', 'connected'); c.destroy(); });\nc.on('error', (e) => writeFileSync('sock.txt', e.code));\n`;
        const closed = await realRun(probe, (dir) => { try { connected = readFileSync(join(dir, 'sock.txt'), 'utf8'); } catch { /* none */ } }, { guardSockets: [sock] });
        check('a key socket the run account cannot reach: the run goes on, and its tests cannot connect',
          closed.r.outcome === 'fixed' && connected !== null && connected !== 'connected', `${connected} ${closed.r.notes}`);
        done(closed);
        chmodSync(sockDir, 0o755);
        chmodSync(sock, 0o666);
        const open = await realRun('', () => {}, { guardSockets: [sock] });
        check('a key socket the run account can connect to: refused before anything runs',
          open.r.outcome === 'refused' && /can connect to fix\.sock, dario's key socket/.test(open.r.notes) && open.w.calls.model.length === 0, open.r.notes);
        done(open);
        await new Promise((r) => server.close(r));
        rmSync(sockDir, { recursive: true, force: true });
      }
      rmSync(secretDir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
    console.log('\n  runFix: the test script');
    {
      const repo = makeRepo({ pkg: { name: 'r', private: true, scripts: { test: 'node test.mjs' } } });
      const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
      const { record: r } = await runFix(w.ctx);
      check('the model skipped the tests: the script ran them after the last edit and recorded them', r.outcome === 'fixed' && r.tests?.command === 'npm test' && r.tests.exit_code === 0 && /Tests: `npm test` exited 0/.test(r.notes) && fixProblem(r) === null);
      check('package.json and package-lock.json from the install are not in the commit', r.files.join() === 'src/b.js');
      rmSync(w.out, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
    }
    {
      const repo = makeRepo({ pkg: { name: 'r', private: true, scripts: { test: 'node test.mjs' } }, testExit: 1 });
      const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish(), finish()] });
      const { record: r } = await runFix(w.ctx);
      check('a failing suite is bounced to the model once, then reported as tests_failed', r.outcome === 'tests_failed' && r.tests.exit_code === 1 && JSON.stringify(w.calls.model[2].messages.at(-1)).includes('test script fails') && w.calls.model.length === 3);
      check('tests_failed: diff.patch, no bundle, no commit, schema ok', existsSync(join(w.out, 'diff.patch')) && !existsSync(join(w.out, 'fix.bundle')) && r.new_head === null && sh(repo.dir, ['rev-parse', 'HEAD']) === repo.head && fixProblem(r) === null);
      rmSync(w.out, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
    }
    {
      // The suite passes only on an edit the commit will not carry: a command changes a fixture the
      // repository marks redline-protected, and the code that reads it. The gate puts the fixture
      // back before it runs the suite, so the tests run on the tree the commit holds, and fail there.
      const testBody = "import { readFileSync } from 'node:fs';\nprocess.exit(JSON.parse(readFileSync('data/payload.json', 'utf8')).captured === false ? 0 : 1);\n";
      const repo = makeRepo({ pkg: { name: 'r', private: true, scripts: { test: 'node test.mjs' } }, testBody });
      mkdirSync(join(repo.dir, 'data'));
      writeFileSync(join(repo.dir, 'data', 'payload.json'), '{"captured":true}\n');
      writeFileSync(join(repo.dir, '.gitattributes'), `data/payload.json ${PROTECTED_ATTR}\n`);
      sh(repo.dir, ['add', '-A']);
      sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'chore: captured payload']);
      repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
      const edit = "import { writeFileSync } from 'node:fs';\nwriteFileSync('data/payload.json', '{\"captured\":false}\\n');\n";
      const w = world(repo, { turns: [
        tool('fix_write', { path: 'edit.mjs', content: edit }), tool('fix_run', { command: 'node edit.mjs' }),
        tool('fix_write', { path: 'src/b.js', content: FIXED_B }), tool('fix_run', { command: 'npm test' }), finish(), finish(),
      ] });
      const { record: r } = await runFix(w.ctx);
      const modelSaw = (i) => JSON.stringify(w.calls.model[i]?.messages.at(-1) ?? '');
      check('the model\'s own run passed on the edited fixture', /exit 0/.test(modelSaw(4)), modelSaw(4).slice(0, 300));
      check('the gate put the fixture back and ran the suite on the tree the commit holds: it fails there, and the model is told what was put back',
        r.outcome === 'tests_failed' && r.tests?.exit_code === 1 && /test script fails/.test(modelSaw(5)) && /the gate ran without them, and they are now put back here as the start commit has them: data\/payload\.json/.test(modelSaw(5)), `${r.outcome} ${modelSaw(5).slice(0, 400)}`);
      check('the fixture in the checkout is the start commit\'s again, and the notes name it as left out',
        readFileSync(join(repo.dir, 'data', 'payload.json'), 'utf8') === '{"captured":true}\n' && new RegExp(`data/payload.json.*${PROTECTED_ATTR}`).test(r.notes) && fixProblem(r) === null, r.notes);
      rmSync(w.out, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
    }
    {
      // The root package's own postinstall stands in for a dependency's: --ignore-scripts skips both.
      const postinstall = 'node -e "require(\'fs\').writeFileSync(\'ran.txt\', \'x\')"';
      const repo = makeRepo({ pkg: { name: 'r', private: true, scripts: { test: 'node test.mjs', postinstall } } });
      const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
      const { record: r } = await runFix(w.ctx);
      check('the install runs no lifecycle script, and the brief says so', r.outcome === 'fixed' && !existsSync(join(repo.dir, 'ran.txt')) && w.calls.model[0].messages[0].content.includes('install scripts were skipped'));
      rmSync(w.out, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
    }
    {
      // The clock jumps past hardMs after the edit: the suite is not started (the bounce says why),
      // no model call starts after it, and the run is refused, never fixed.
      let late = false;
      let t = 0;
      const repo = makeRepo({ pkg: { name: 'r', private: true, scripts: { test: 'node test.mjs' } } });
      const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), () => { late = true; return finish(); }] });
      const { record: r } = await runFix({ ...w.ctx, now: () => (late ? LIMITS.hardMs + 60_000 : 0) + (t += 1) });
      check('no time left for the suite, nor for another model call: refused, never fixed', r.outcome === 'refused' && /time budget/.test(r.notes) && w.calls.model.length === 2 && !existsSync(join(w.out, 'fix.bundle')) && !existsSync(join(w.out, 'diff.patch')) && fixProblem(r) === null);
      rmSync(w.out, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
    }
    {
      // A file changed by a node <file> after the passing run makes that run stale: the suite runs
      // again on the files as they are, and fails.
      const repo = makeRepo({ pkg: { name: 'r', private: true, scripts: { test: 'node test.mjs' } } });
      const w = world(repo, { turns: [
        tool('fix_write', { path: 'src/b.js', content: FIXED_B }),
        tool('fix_write', { path: 'mutate.mjs', content: "import { writeFileSync } from 'node:fs';\nwriteFileSync('test.mjs', 'process.exit(1);\\n');\n" }),
        tool('fix_run', { command: 'npm test' }), tool('fix_run', { command: 'node mutate.mjs' }), finish({ summary: 'Changes `test.mjs`.' }), finish({ summary: 'Changes `test.mjs`.' }),
      ] });
      const { record: r } = await runFix(w.ctx);
      check('a change made by node <file> after the tests is tested again, never passed on the old run', r.outcome === 'tests_failed' && r.tests.exit_code === 1 && !existsSync(join(w.out, 'fix.bundle')) && fixProblem(r) === null);
      rmSync(w.out, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
    }
    {
      // A command commits every change on its own: the test gate still sees the change and runs the
      // suite, and a failing suite keeps it from being a fix.
      const repo = makeRepo({ pkg: { name: 'r', private: true, scripts: { test: 'node test.mjs' } }, testExit: 1 });
      const commitAll = "import { writeFileSync } from 'node:fs';\nimport { spawnSync } from 'node:child_process';\n"
        + `writeFileSync('src/b.js', ${JSON.stringify(FIXED_B)});\n`
        + "spawnSync('git', ['add', '-A'], { stdio: 'ignore' });\nspawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'all'], { stdio: 'ignore' });\n";
      const w = world(repo, { turns: [tool('fix_write', { path: 'commit-all.mjs', content: commitAll }), tool('fix_run', { command: 'node commit-all.mjs' }), finish(), finish()] });
      const { record: r } = await runFix(w.ctx);
      check('a change a command committed on its own still goes through the test gate',
        r.outcome === 'tests_failed' && r.tests?.command === 'npm test' && r.tests.exit_code === 1 && fixProblem(r) === null, JSON.stringify({ outcome: r.outcome, tests: r.tests }));
      check('and no bundle is written for it', !existsSync(join(w.out, 'fix.bundle')) && r.new_head === null);
      rmSync(w.out, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
    }
    if (process.platform !== 'win32') {
      // Same bytes, executable bit gone: the passing run is stale, and the suite that runs the
      // script now fails.
      const repo = makeRepo({ pkg: { name: 'r', private: true, scripts: { test: './check.sh' } } });
      writeFileSync(join(repo.dir, 'check.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      sh(repo.dir, ['add', '-A']);
      sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'test: a script the suite runs']);
      repo.head = sh(repo.dir, ['rev-parse', 'HEAD']);
      const w = world(repo, { turns: [
        tool('fix_write', { path: 'check.sh', content: '#!/bin/sh\n# checked\nexit 0\n' }),
        tool('fix_write', { path: 'chmod.mjs', content: "import { chmodSync } from 'node:fs';\nchmodSync('check.sh', 0o644);\n" }),
        tool('fix_run', { command: 'npm test' }), tool('fix_run', { command: 'node chmod.mjs' }), finish(), finish(),
      ] });
      const { record: r } = await runFix(w.ctx);
      check('a script that lost its executable bit after the tests is tested again, never passed on the old run',
        JSON.stringify(w.calls.model[3].messages.at(-1)).includes('exit 0') && r.outcome === 'tests_failed' && r.tests.exit_code !== 0 && !existsSync(join(w.out, 'fix.bundle')) && fixProblem(r) === null);
      rmSync(w.out, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
    }
    {
      const repo = makeRepo({ pkg: { name: 'r', private: true, scripts: { test: 'node test.mjs' } } });
      const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), tool('fix_run', { command: 'npm test' }), finish()] });
      const { record: r } = await runFix(w.ctx);
      check('a test run by the model after its edit is the one recorded', r.outcome === 'fixed' && r.tests?.command === 'npm test' && w.calls.model.length === 3 && JSON.stringify(w.calls.model[2].messages.at(-1)).includes('exit 0'));
      rmSync(w.out, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
    }
  }
}

console.log('\n  failingTests');
{
  const tap = 'TAP version 13\n# Subtest: a.mjs\nok 1 - a.mjs\nnot ok 2 - oauth-detector.mjs\n    not ok 1 - nested case\nnot ok 3 - later.mjs # TODO not yet\nnot ok 4 - skipped.mjs # SKIP no binary\nnot ok 5 - oauth-detector.mjs\n';
  check('TAP: not ok names in order, nested included, TODO and SKIP left out, unique', failingTests(tap).join('|') === 'oauth-detector.mjs|nested case');
  check('jest/vitest FAIL lines', failingTests(' PASS  a.test.js\n FAIL  src/b.test.js\nFAIL c.test.ts\n').join('|') === 'src/b.test.js|c.test.ts');
  check('a [FAIL] marker inside a test is not a name', failingTests('# [FAIL] source is detected\n  [FAIL] x\n').length === 0);
  check('an output that names nothing: empty', failingTests('Error: boom\n').length === 0 && failingTests(undefined).length === 0);
  const many = Array.from({ length: FAILING_NAMES_MAX + 5 }, (_, i) => `not ok ${i + 1} - t${i}`).join('\n');
  check(`at most ${FAILING_NAMES_MAX} names`, failingTests(many).length === FAILING_NAMES_MAX);
  check('notes name the failed tests', renderNotes({ outcome: 'tests_failed', files: ['a'], tests: { command: 'npm test', exit_code: 1, summary: '1 pass, 1 fail', failing: ['new.mjs'] } }).includes('Failed: `new.mjs`'));
  const passing = renderNotes({ outcome: 'fixed', files: ['a'], tests: { command: 'npm test', exit_code: 0, summary: '2 pass, 0 fail' } });
  check('a passing run says only that it passed', passing.includes('Tests: `npm test` exited 0') && !passing.includes('Failed:') && !passing.includes('no test script'));
}

if (gitOk && npmOk) {
  console.log('\n  runFix: a failing suite names what failed');
  const repo = makeRepo({ pkg: { name: 'r', private: true, scripts: { test: 'node test.mjs' } },
    testBody: "console.log('TAP version 13');\nconsole.log('ok 1 - a.mjs');\nconsole.log('not ok 2 - old.mjs');\nprocess.exit(1);\n" });
  const w = world(repo, { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish(), finish()] });
  const { record: r } = await runFix(w.ctx);
  const bounce = JSON.stringify(w.calls.model[2]?.messages.at(-1) ?? '');
  check('the bounce names the failed test', bounce.includes('Failed: old.mjs'));
  check('still tests_failed: a named failure is never excused', r.outcome === 'tests_failed' && r.new_head === null && r.tests.exit_code === 1);
  check('fix.json and notes carry the name', r.tests.failing.join() === 'old.mjs' && r.notes.includes('Failed: `old.mjs`') && fixProblem(r) === null);
  rmSync(w.out, { recursive: true, force: true });
  rmSync(repo.dir, { recursive: true, force: true });
}

console.log('\n  CLI');
{
  const script = fileURLToPath(new URL('./fix.mjs', import.meta.url));
  // The fixer's prompt is a file on the exec runner host, named by FIX_PROMPT_FILE; the tests hand
  // the script the three-line stand-in under test-fixtures.
  const PROMPT_FIXTURE = fileURLToPath(new URL('./test-fixtures/fix-prompt.md', import.meta.url));
  check('the stand-in is three lines, not a brief', readFileSync(PROMPT_FIXTURE, 'utf8').split('\n').filter(Boolean).length === 3);
  const src = readFileSync(script, 'utf8');
  check('fix.mjs reads the prompt from FIX_PROMPT_FILE and bundles none', src.includes("readPrompt(env, 'FIX_PROMPT_FILE')") && !/new URL\(['"]\.\/[\w.-]*prompt/.test(src));
  const r = spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT ?? '' }, encoding: 'utf8' });
  check('missing configuration exits 2 with an annotation', r.status === 2 && r.stderr.includes('::error::FIX_ENV_FILE is not set'));
  const dir = mkdtempSync(join(tmpdir(), 'redline-fix-cli-'));
  const envFile = join(dir, 'fix.env');
  writeFileSync(envFile, 'DARIO_URL=http://127.0.0.1:9\n');
  const outDir = join(dir, 'fix-out');
  mkdirSync(outDir);
  writeFileSync(join(outDir, 'fix.json'), '{"stale":true}\n');
  const base = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT ?? '', FIX_ENV_FILE: envFile, FIX_OUT: outDir, REPO: 'askalf/r', PR: '7', HEAD_SHA: HEAD, REVIEW_URL, CHECKOUT: dir, GH_READ_TOKEN: 'read' };
  const noPrompt = spawnSync(process.execPath, [script], { env: base, encoding: 'utf8' });
  check('no FIX_PROMPT_FILE: exit 2, the error names the variable, and the stale output is untouched', noPrompt.status === 2 && noPrompt.stderr.includes('::error::FIX_PROMPT_FILE is not set') && existsSync(join(outDir, 'fix.json')));
  writeFileSync(join(dir, 'empty.md'), '\n');
  const empty = spawnSync(process.execPath, [script], { env: { ...base, FIX_PROMPT_FILE: join(dir, 'empty.md') }, encoding: 'utf8' });
  check('an empty prompt file: exit 2, the error names the variable', empty.status === 2 && /::error::FIX_PROMPT_FILE: .*empty\.md is empty/.test(empty.stderr));
  const s = spawnSync(process.execPath, [script], { env: { ...base, FIX_PROMPT_FILE: PROMPT_FIXTURE }, encoding: 'utf8' });
  check('the model key is required from the env file, never from the environment, unless there is a key socket', s.status === 2 && s.stderr.includes('::error::DARIO_API_KEY is not set (or set DARIO_SOCKET'));
  writeFileSync(envFile, 'DARIO_SOCKET=run/dario.sock\n');
  const rel = spawnSync(process.execPath, [script], { env: { ...base, FIX_PROMPT_FILE: PROMPT_FIXTURE }, encoding: 'utf8' });
  check('a DARIO_SOCKET that is not absolute: exit 2, the error names it', rel.status === 2 && rel.stderr.includes('::error::DARIO_SOCKET must be an absolute path'));
  writeFileSync(envFile, 'DARIO_URL=http://127.0.0.1:9\n');
  check('an earlier run\'s output is removed before anything starts', !existsSync(join(outDir, 'fix.json')));
  if (gitOk) {
    const repo = makeRepo();
    writeFileSync(envFile, 'DARIO_API_KEY=dk_test\nDARIO_URL=http://127.0.0.1:9\n');
    const bad = spawnSync(process.execPath, [script], {
      env: { ...base, FIX_PROMPT_FILE: PROMPT_FIXTURE, HEAD_SHA: repo.head, REVIEW_URL: 'https://github.com/askalf/r/pull/7', CHECKOUT: repo.dir },
      encoding: 'utf8',
    });
    const written = JSON.parse(readFileSync(join(outDir, 'fix.json'), 'utf8'));
    check('a refusal writes fix.json and notes.md and exits 1', bad.status === 1 && written.outcome === 'refused' && /not a pull request review link/.test(written.notes) && readFileSync(join(outDir, 'notes.md'), 'utf8') === `${written.notes}\n` && fixProblem(written) === null);
    check('the key is never printed', !/dk_test/.test(bad.stdout + bad.stderr));
    rmSync(repo.dir, { recursive: true, force: true });
  }
  rmSync(dir, { recursive: true, force: true });
}

console.log('\n  the reusable workflow');
{
  const wf = readFileSync(fileURLToPath(new URL('../../.github/workflows/redline-fix-run.yml', import.meta.url)), 'utf8');
  check('it is a reusable workflow', /^on:\s*\n\s+workflow_call:/m.test(wf));
  const input = (name, type, required) => new RegExp(`\\n      ${name}:\\n(?:        .*\\n)*?        required: ${required}\\n(?:        .*\\n)*?        type: ${type}\\n`).test(wf);
  check('runner-label, redline-ref, pr, head and review are required string inputs', ['runner-label', 'redline-ref', 'pr', 'head', 'review'].every((n) => input(n, 'string', 'true')));
  check('dry_run is an optional boolean, default false', input('dry_run', 'boolean', 'false') && /\n      dry_run:\n(?:        .*\n)*?        default: false\n/.test(wf));
  const steps = wf.split(/\n      - /).slice(1);
  const at = (name) => steps.findIndex((s) => s.startsWith(`name: ${name}\n`));
  const guardAt = at('Check the review ref is a full commit sha');
  const inputsAt = at('Check the head and the review link');
  const mainAt = at('Check the review ref is on main of ci-repo');
  const fetchAt = at('Fetch the fix script from ci-repo');
  const prAt = at('Check out the PR head to fix');
  const headAt = at('Check the checkout is at the head');
  const nodeAt = steps.findIndex((s) => s.startsWith('uses: actions/setup-node@'));
  const fixAt = at('Fix');
  const uploadAt = at('Upload the fix');
  const cleanAt = at('Remove the checkouts');
  check('the sha guard is the first step, the input guard the second, the on-main check third', guardAt === 0 && inputsAt === 1 && mainAt === 2);
  check('then the script fetch, the PR checkout, the head check, node, the fix, the upload and the cleanup, in that order',
    fetchAt === 3 && prAt === 4 && headAt === 5 && nodeAt === 6 && fixAt === 7 && uploadAt === 8 && cleanAt === 9 && steps.length === 10);
  check('the script is fetched at redline-ref, not job_workflow_sha or a branch',
    steps[fetchAt].includes('ref: ${{ inputs.redline-ref }}') && steps[fetchAt].includes('sparse-checkout: scripts/redline') && !/ref: \$\{\{ github\.job_workflow_sha/.test(wf) && !/ref: main\b/.test(wf));
  check('the script comes from ci-repo, the on-main check compares against it, and nothing names the old home',
    steps[fetchAt].includes('repository: ${{ inputs.ci-repo }}\n') && steps[mainAt].includes('repos/${repo}/compare/') && steps[mainAt].includes('CI_REPO: ${{ inputs.ci-repo }}\n') && !wf.includes('askalf/askalf'));
  const def = (name, value) => new RegExp(`\\n      ${name}:\\n(?:        .*\\n)*?        required: false\\n        default: ${value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\n        type: string\\n`).test(wf);
  check('the fork inputs default to what every caller runs today', def('ci-repo', 'askalf/ci') && def('env-file', '/etc/askalf/fix-exec.env') && def('prompt-file', '/etc/askalf/fix-prompt.md'));
  check('the PR is checked out at the head input, into pr/', steps[prAt].includes('ref: ${{ inputs.head }}') && steps[prAt].includes('path: pr\n'));
  check('no input is interpolated into a run step: everything goes through env', steps.every((s) => !s.includes('run:') || !/\$\{\{\s*inputs\./.test(s.slice(s.indexOf('run:')))));
  check('the head check compares the checkout with HEAD_SHA from env and fails', steps[headAt].includes('HEAD_SHA: ${{ inputs.head }}') && /git -C pr rev-parse HEAD/.test(steps[headAt]) && /exit 1/.test(steps[headAt]));
  const shell = (i) => /run: \|\n((?: {10}.*\n?)+)/.exec(steps[i] ?? '')?.[1].replace(/^ {10}/gm, '') ?? 'exit 0';
  if (!bashOk) {
    console.log('  skip the guards\' shell: no bash here');
  } else {
    const guard = (ref) => spawnSync('bash', ['-e', '-c', shell(guardAt)], { env: { ...process.env, REDLINE_REF: ref }, encoding: 'utf8' }).status;
    check('the sha guard passes a full sha and fails empty, branch, short, uppercase and padded refs',
      guard(HEAD) === 0 && guard('') !== 0 && guard('main') !== 0 && guard(HEAD.slice(0, 7)) !== 0 && guard(HEAD.toUpperCase()) !== 0 && guard(`${HEAD}\nmain`) !== 0);
    const inputs = (env) => spawnSync('bash', ['-e', '-c', shell(inputsAt)], { env: { ...process.env, HEAD_SHA: HEAD, PR: '7', REVIEW_URL: REVIEW_URL, REPO: 'askalf/r', ...env }, encoding: 'utf8' }).status;
    check('the input guard passes a good head, PR and review link', inputs({}) === 0);
    check('the input guard fails a short head, a non-numeric PR and a review link on another repo or PR',
      inputs({ HEAD_SHA: HEAD.slice(0, 7) }) !== 0 && inputs({ PR: 'x' }) !== 0 && inputs({ PR: '07' }) !== 0
      && inputs({ REVIEW_URL: 'https://github.com/askalf/other/pull/7#pullrequestreview-99' }) !== 0 && inputs({ REVIEW_URL: 'https://github.com/askalf/r/pull/8#pullrequestreview-99' }) !== 0
      && inputs({ REVIEW_URL: 'https://github.com/askalf/r/pull/7#issuecomment-99' }) !== 0 && inputs({ REVIEW_URL: `${REVIEW_URL}x` }) !== 0);
    const headCheck = (at2) => spawnSync('bash', ['-e', '-c', shell(headAt).replace('git -C pr rev-parse HEAD', `echo ${at2}`)], { env: { ...process.env, HEAD_SHA: HEAD }, encoding: 'utf8' }).status;
    check('the head check passes the head and fails another sha', headCheck(HEAD) === 0 && headCheck(OTHER) !== 0);
  }
  check('it runs on the caller\'s exec runner label', /runs-on: \[self-hosted, "\$\{\{ inputs\.runner-label \}\}"\]/.test(wf));
  check('both checkouts keep no credentials', (wf.match(/persist-credentials: false/g) ?? []).length === 2);
  const permBlock = /\npermissions:\n((?: {2}.*\n)+)/.exec(wf)?.[1] ?? '';
  check('the job token is read-only', permBlock === '  contents: read\n  pull-requests: read\n' && (wf.match(/^\s*permissions:/gm) ?? []).length === 1);
  check('third-party actions are pinned by sha', [...wf.matchAll(/uses: ([^\s]+)/g)].every((m) => /@[0-9a-f]{40}$/.test(m[1])) && (wf.match(/uses: /g) ?? []).length === 4);
  const fix = steps[fixAt] ?? '';
  check('the fix step runs the fetched script with the contract env', fix.includes('run: node .redline/scripts/redline/fix.mjs') && fix.includes('CHECKOUT: ${{ github.workspace }}/pr') && fix.includes('FIX_OUT: ${{ github.workspace }}/fix-out')
    && fix.includes('FIX_ENV_FILE: ${{ inputs.env-file }}') && fix.includes('REDLINE_CI_REPO: ${{ inputs.ci-repo }}') && fix.includes('GH_READ_TOKEN: ${{ github.token }}') && fix.includes('REVIEW_URL: ${{ inputs.review }}') && fix.includes("DRY_RUN: ${{ inputs.dry_run && '1' || '0' }}"));
  check('the fix step names the host prompt file, and no prompt is fetched with the script', fix.includes('FIX_PROMPT_FILE: ${{ inputs.prompt-file }}') && !/\/etc\/askalf/.test(wf.replace(/^        default: .*$/gm, '')) && !/prompt/.test(steps[fetchAt]));
  check('no secret from GitHub reaches the fix step', !/secrets\./.test(wf));
  const upload = steps[uploadAt] ?? '';
  check('the upload runs whatever the outcome, as redline-fix from fix-out, short-lived, overwriting',
    upload.includes('if: always()\n') && /uses: actions\/upload-artifact@[0-9a-f]{40} # v7\./.test(upload) && upload.includes('name: redline-fix\n') && upload.includes('path: fix-out\n') && /retention-days: [1-7]\n/.test(upload) && upload.includes('overwrite: true'));
  const review = readFileSync(fileURLToPath(new URL('../../.github/workflows/redline-review.yml', import.meta.url)), 'utf8');
  check('the upload action is the version redline-review.yml uses', /uses: actions\/upload-artifact@([0-9a-f]{40})/.exec(upload)?.[1] === /uses: actions\/upload-artifact@([0-9a-f]{40})/.exec(review)?.[1]);
  check('the cleanup removes the PR, the script and the output', /run: rm -rf pr \.redline fix-out\s*$/.test(steps[cleanAt] ?? '') && (steps[cleanAt] ?? '').includes('if: always()'));
  check('the job has a timeout past the fix\'s wall limit', Number(/timeout-minutes: (\d+)/.exec(wf)?.[1]) * 60_000 > LIMITS.timeMs);
  check('the hard deadline leaves the job five minutes for its other steps and the upload', LIMITS.timeMs < LIMITS.hardMs && Number(/timeout-minutes: (\d+)/.exec(wf)?.[1]) * 60_000 >= LIMITS.hardMs + 5 * 60_000);
  check('the env file comment names the account boundary', /readable by the exec account only/i.test(wf) && /never by an account that runs untrusted code/i.test(wf));
}

console.log('\n  the caller');
{
  const NEW = 'c0ffee0000000000000000000000000000000001';
  const y = fixCallerYaml(NEW, 'dario-exec', 'askalf/ci#80');
  check('name and run-name', /^name: Redline fix$/m.test(y) && y.includes('run-name: Redline fix ${{ github.repository }}#${{ inputs.pr }} @ ${{ inputs.head }}\n'));
  const on = /\non:\n((?:  .*\n|\n)+?)(?=\S)/.exec(y)?.[1] ?? '';
  check('it runs on workflow_dispatch only', /^  workflow_dispatch:\n/.test(on) && !/pull_request|push|schedule/.test(on));
  const input = (name, type, required) => new RegExp(`\\n      ${name}:\\n(?:        .*\\n)*?        required: ${required}\\n(?:        .*\\n)*?        type: ${type}\\n`).test(y);
  check('pr, head and review are required string inputs; dry_run an optional boolean default false', input('pr', 'string', 'true') && input('head', 'string', 'true') && input('review', 'string', 'true') && input('dry_run', 'boolean', 'false') && /default: false/.test(y));
  check('permissions are read-only', /\npermissions:\n  contents: read\n  pull-requests: read\n\n/.test(y) && !/write/.test(y));
  check('one queued run per PR', y.includes('group: fix-${{ github.repository }}-${{ inputs.pr }}\n') && y.includes('cancel-in-progress: false'));
  const jobs = [...y.slice(y.search(/^jobs:/m)).matchAll(/^  ([\w-]+):$/gm)].map((m) => m[1]);
  check('one job, fix, calling the pinned reusable workflow with redline-ref at the same sha', jobs.join() === 'fix' && y.includes(`uses: ${FIX_WORKFLOW}@${NEW} # askalf/ci#80\n`) && y.includes(`redline-ref: ${NEW}\n`));
  check('the workflow it pins is this repository\'s, and the caller names no other home', FIX_WORKFLOW === 'askalf/ci/.github/workflows/redline-fix-run.yml' && !y.includes('askalf/askalf'));
  check('the runner label and every dispatch input are passed through', y.includes('runner-label: dario-exec\n') && y.includes('pr: ${{ inputs.pr }}') && y.includes('head: ${{ inputs.head }}') && y.includes('review: ${{ inputs.review }}') && y.includes('dry_run: ${{ inputs.dry_run }}'));
  check('the caller job has no runs-on of its own', !/runs-on/.test(y));
  check('no em dash', !/[\u2013\u2014]/.test(y));
  check('a bad sha or label is refused', (await throws(() => fixCallerYaml('main', 'dario-exec'))) && (await throws(() => fixCallerYaml(NEW, 'Dario Exec'))));
  check('with askalf/ci the caller passes no ci-repo: the input\'s default is askalf/ci', !/ci-repo:/.test(y));
  // In a fork (REDLINE_CI_REPO set, as the pin bump sets it) the generated caller pins the fork and passes it as ci-repo,
  // so the run checks the ref against the fork's main and fetches the fork's script.
  const forked = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const p = await import(${JSON.stringify(new URL('./pin.mjs', import.meta.url).href)}); process.stdout.write(p.fixCallerYaml(${JSON.stringify(NEW)}, 'app-exec'));`],
    { env: { ...process.env, REDLINE_CI_REPO: 'someone/ci' }, encoding: 'utf8' });
  const fy = forked.status === 0 ? forked.stdout : '';
  check('in a fork the caller pins the fork and passes the same repository as ci-repo',
    fy.includes(`    uses: someone/ci/.github/workflows/redline-fix-run.yml@${NEW}\n`) && fy.includes(`      redline-ref: ${NEW}\n`) && fy.includes('      ci-repo: someone/ci\n') && !fy.includes('askalf/ci'));
}

console.log('\n  pin bump, both callers');
{
  const NEW = 'c0ffee0000000000000000000000000000000001';
  const OLD = '116935d3803fc5904d96efb56991b93539c1714c';
  const note = 'main 2026-09-27, askalf/ci#80';
  const refs = (y) => [...y.matchAll(/redline-ref: (\S+)/g)].map((m) => m[1]);
  check('the four callers are known by workflow and path', CALLERS.map((c) => c.path).join() === '.github/workflows/redline.yml,.github/workflows/redline-fix.yml,.github/workflows/public-text.yml,.github/workflows/redline-post.yml' && CALLERS[0].workflow === REVIEW_WORKFLOW && CALLERS[1].workflow === FIX_WORKFLOW && CALLERS[2].workflow === PUBLIC_TEXT_WORKFLOW && CALLERS[3].workflow === POST_WORKFLOW);
  const fixCaller = fixCallerYaml(OLD, 'dario-exec', 'old');
  const b = bumpCaller(fixCaller, NEW, note);
  check('the fix caller: the pin and redline-ref both move, once each', b.includes(`uses: ${FIX_WORKFLOW}@${NEW} # ${note}\n`) && refs(b).join() === NEW && !b.includes(OLD));
  check('the fix caller: the other inputs stay', b.includes('runner-label: dario-exec\n') && b.includes('review: ${{ inputs.review }}'));
  check('a second bump changes nothing', bumpCaller(b, NEW, note) === b);
  check('the bumped caller is the generated caller', b === fixCallerYaml(NEW, 'dario-exec', note));
  const reviewCaller = `name: Redline\n\non:\n  pull_request:\n\njobs:\n  review:\n    uses: ${REVIEW_WORKFLOW}@${OLD} # old\n    with:\n      redline-ref: ${OLD}\n      runner-label: redline\n`;
  const r = bumpCaller(reviewCaller, NEW, note);
  check('the review caller still bumps', r.includes(`uses: ${REVIEW_WORKFLOW}@${NEW} # ${note}\n`) && refs(r).join() === NEW);
  check('a file that calls neither is refused', (await throws(() => bumpCaller('name: x\n', NEW)))?.message.includes('no askalf/ci/.github/workflows/redline-review.yml or askalf/ci/.github/workflows/redline-fix-run.yml or askalf/ci/.github/workflows/public-text.yml or askalf/ci/.github/workflows/redline-post-verdict.yml call'));
  const bump = readFileSync(fileURLToPath(new URL('../../.github/workflows/redline-pin-bump.yml', import.meta.url)), 'utf8');
  check('the bump workflow rewrites every caller path with pin.mjs', /CALLER_PATHS: .*redline\.yml .*redline-fix\.yml .*public-text\.yml .*redline-post\.yml/.test(bump.replace(/\n\s+/g, ' ')) && bump.includes('node scripts/redline/pin.mjs "$@" "$SHA" "$note"') && /\(redline-review\|redline-fix-run\|public-text\|redline-post-verdict\)\.yml/.test(bump));
  const pinPaths = (/\n      PIN_PATHS: >-\n((?: {8}\S.*\n)+)/.exec(bump)?.[1] ?? '').split(/\s+/).filter(Boolean);
  check('a change to the fix workflow moves the pin', pinPaths.includes('.github/workflows/redline-fix-run.yml'));
  check('the tests, their fixtures, the README and the local pre-push review move no pin',
    ['scripts/redline/*.test.mjs', 'scripts/redline/test-fixtures', 'scripts/redline/README.md', 'scripts/redline/local.mjs'].every((x) => pinPaths.includes(`:(exclude)${x}`))
      && pinPaths.indexOf(':(exclude)scripts/redline/*.test.mjs') > pinPaths.indexOf('scripts/redline'));
  // Batched: a burst of merges here is one bump wave, and an open bump PR is not reset for no change.
  const on = /\non:\n((?: {2}.*\n)+)/.exec(bump)?.[1] ?? '';
  check('the bump runs hourly and on dispatch, never per push',
    /^  schedule:\n    - cron: '\d+ \* \* \* \*'\n  workflow_dispatch:\n/.test(on) && !/^  push:/m.test(on));
  check('a dispatch may ask to wait for the quiet window like the schedule; by default it bumps at once',
    /\n      wait-for-quiet:\n(?: {8}.*\n)*? {8}type: boolean\n {8}default: false\n/.test(bump)
      && bump.includes('WAIT_FOR_QUIET: ${{ inputs.wait-for-quiet }}'));
  check('a scheduled bump waits for the newest change to be quiet; a dispatch does not',
    /QUIET_MINUTES: \d+/.test(bump) && bump.includes('if { [ "$EVENT" = schedule ] || [ "${WAIT_FOR_QUIET:-false}" = true ]; } && [ "$age" -lt "$QUIET_MINUTES" ]; then')
      && bump.includes("done < <(git log --first-parent --format='%H %ct' HEAD -- $PIN_PATHS)") && bump.includes('SHA: ${{ steps.pick.outputs.sha }}')
      && bump.includes('fetch-depth: 0'));
  {
    // The pick step itself, in a scratch history: a branch whose runtime change is hours old,
    // merged into main a minute ago and followed by a docs commit, is picked as the merge and waits
    // out the quiet window.
    const lines = bump.split('\n');
    const at = lines.findIndex((l) => l.includes('- name: Pick the commit to pin'));
    const runAt = lines.findIndex((l, i) => i > at && l.trim() === 'run: |');
    const script = [];
    for (const l of lines.slice(runAt + 1)) { if (l.trim() && !l.startsWith('          ')) break; script.push(l.slice(10)); }
    const pinPaths = (/\n      PIN_PATHS: >-\n((?: {8}\S.*\n)+)/.exec(bump)?.[1] ?? '').split(/\s+/).filter(Boolean).join(' ');
    const waveSize = /\n      WAVE_SIZE: (\d+)\n/.exec(bump)?.[1] ?? '';
    check('the job sets a wave size for the pick step', waveSize !== '');
    if (!gitOk || process.platform === 'win32' || spawnSync('bash', ['-c', 'true']).status !== 0) {
      console.log('  skip the pick step run: no POSIX bash and git here');
    } else {
      const d = mkdtempSync(join(tmpdir(), 'pick-'));
      const now = Math.floor(Date.now() / 1000);
      const git = (args, when) => spawnSync('git', args, { cwd: d, encoding: 'utf8', env: { ...process.env,
        GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x',
        GIT_AUTHOR_DATE: `${when} +0000`, GIT_COMMITTER_DATE: `${when} +0000` } });
      const put = (f, x) => { mkdirSync(join(d, f, '..'), { recursive: true }); writeFileSync(join(d, f), x); };
      git(['init', '-q', '-b', 'main'], now);
      // The step masks through the checkout's pin.mjs, kept out of the scratch history.
      put('scripts/redline/pin.mjs', readFileSync(fileURLToPath(new URL('./pin.mjs', import.meta.url)), 'utf8'));
      writeFileSync(join(d, '.git', 'info', 'exclude'), 'scripts/redline/pin.mjs\nout\n');
      put('scripts/redline/review.mjs', 'v1\n'); git(['add', '-A'], now - 86400); git(['commit', '-qm', 'base'], now - 86400);
      git(['checkout', '-qb', 'topic'], now);
      put('scripts/redline/review.mjs', 'v2\n'); git(['commit', '-qam', 'runtime change, hours old'], now - 5 * 3600);
      git(['checkout', '-q', 'main'], now);
      put('README.md', 'x\n'); git(['add', '-A'], now - 3600); git(['commit', '-qm', 'docs on main'], now - 3600);
      git(['merge', '-q', '--no-ff', '-m', 'merge topic', 'topic'], now - 60);
      const merge = git(['rev-parse', 'HEAD'], now).stdout.trim();
      // A later commit that changes nothing a caller runs does not hide the merge.
      put('README.md', 'y\n'); git(['commit', '-qam', 'docs after the merge'], now - 30);
      const out = join(d, 'out');
      writeFileSync(out, '');
      const r = spawnSync('bash', ['-c', script.join('\n')], { cwd: d, encoding: 'utf8',
        env: { ...process.env, EVENT: 'schedule', PIN_PATHS: pinPaths, QUIET_MINUTES: '60', WAVE_SIZE: waveSize, GITHUB_OUTPUT: out, GITHUB_REPOSITORY: 'askalf/ci' } });
      const got = readFileSync(out, 'utf8');
      check('a branch merged a minute ago is picked as the merge and waits for the quiet window',
        r.status === 0 && got.includes('ok=false') && r.stdout.includes(`newest change a caller runs: ${merge.slice(0, 7)}`) && got.includes(`cap=${waveSize}\n`));
      const pick = (env) => {
        writeFileSync(out, '');
        const x = spawnSync('bash', ['-c', script.join('\n')], { cwd: d, encoding: 'utf8',
          env: { ...process.env, PIN_PATHS: pinPaths, QUIET_MINUTES: '60', WAVE_SIZE: waveSize, GITHUB_OUTPUT: out, GITHUB_REPOSITORY: 'askalf/ci', ...env } });
        return { status: x.status, got: readFileSync(out, 'utf8') };
      };
      const waits = pick({ EVENT: 'workflow_dispatch', WAIT_FOR_QUIET: 'true' });
      check('a dispatch with wait-for-quiet waits like the schedule', waits.status === 0 && waits.got.includes('ok=false'));
      const atOnce = pick({ EVENT: 'workflow_dispatch', WAIT_FOR_QUIET: 'false' });
      check('a dispatch without it bumps at once, with no cap on the wave', atOnce.status === 0 && atOnce.got.includes('ok=true') && atOnce.got.includes(`sha=${merge}`) && atOnce.got.includes('cap=0\n'));
      rmSync(d, { recursive: true, force: true });
    }
  }
  {
    // The bump step itself, run twice against a fake gh: an hourly run that finds its bump PR
    // already proposing the picked commit changes nothing; one that finds an older proposal resets it.
    const lines = bump.split('\n');
    const at = lines.findIndex((l) => l.includes('- name: Open or update a bump PR in each caller'));
    const runAt = lines.findIndex((l, i) => i > at && l.trim() === 'run: |');
    const script = [];
    for (const l of lines.slice(runAt + 1)) { if (l.trim() && !l.startsWith('          ')) break; script.push(l.slice(10)); }
    const bashOk = spawnSync('bash', ['-c', 'true']).status === 0;
    if (!bashOk || process.platform === 'win32') {
      console.log('  skip the bump step run: no POSIX bash here');
    } else {
      const NEWSHA = 'b'.repeat(40), OLDSHA = 'a'.repeat(40);
      const caller = (sha) => `jobs:\n  review:\n    uses: askalf/ci/.github/workflows/redline-review.yml@${sha} # main\n    with:\n      redline-ref: ${sha}\n`;
      const run = (branchSha) => {
        const d = mkdtempSync(join(tmpdir(), 'bump-'));
        const b64 = (x) => Buffer.from(x).toString('base64');
        writeFileSync(join(d, 'gh'), `#!/usr/bin/env bash
echo "$*" >> "${d}/calls"
case "$*" in
  *"commits/${NEWSHA}/pulls"*) ;;
  "api repos/askalf/x --jq .default_branch") echo main ;;
  *"git/ref/heads/main"*) echo tip0000 ;;
  *"git/ref/heads/bot/redline-pin"*) echo exists ;;
  *"contents/.github/workflows/redline.yml?ref=tip0000"*) echo "${b64(caller(OLDSHA))}" ;;
  *"contents/.github/workflows/redline.yml?ref=bot/redline-pin --jq .sha"*) echo blob1 ;;
  *"contents/.github/workflows/redline.yml?ref=bot/redline-pin"*) echo "${b64(caller(branchSha))}" ;;
  *"pr list"*) echo 7 ;;
esac
`);
        chmodSync(join(d, 'gh'), 0o755);
        // The step runs pin.mjs from the checkout and writes caller.yml in its working directory.
        mkdirSync(join(d, 'work', 'scripts', 'redline'), { recursive: true });
        writeFileSync(join(d, 'work', 'scripts', 'redline', 'pin.mjs'), readFileSync(fileURLToPath(new URL('./pin.mjs', import.meta.url))));
        // And the called workflows, which the step checks each caller's grants against.
        mkdirSync(join(d, 'work', '.github', 'workflows'), { recursive: true });
        for (const f of ['redline-review.yml', 'redline-fix-run.yml']) {
          writeFileSync(join(d, 'work', '.github', 'workflows', f), readFileSync(fileURLToPath(new URL(`../../.github/workflows/${f}`, import.meta.url))));
        }
        const r = spawnSync('bash', ['-c', script.join('\n')], { encoding: 'utf8', cwd: join(d, 'work'),
          env: { ...process.env, PATH: `${d}:${process.env.PATH}`, GH_TOKEN: 't', SHA: NEWSHA, SOURCE: 'askalf/ci', CALLER_LIMIT: '30', CALLERS: 'askalf/x',
            BRANCH: 'bot/redline-pin', CALLER_PATHS: '.github/workflows/redline.yml' } });
        const calls = existsSync(join(d, 'calls')) ? readFileSync(join(d, 'calls'), 'utf8') : '';
        rmSync(d, { recursive: true, force: true });
        return { out: r.stdout + r.stderr, calls, status: r.status };
      };
      const same = run(NEWSHA);
      check('an hourly run whose open bump PR already proposes the commit resets nothing and writes nothing',
        same.status === 0 && /#7 already proposes bbbbbbb/.test(same.out) && !/-X PATCH|-X POST|-X PUT|pr edit|pr create/.test(same.calls), same.out + same.calls);
      const stale = run(OLDSHA);
      check('one whose open bump PR proposes an older commit resets the branch and writes the new pin',
        /-X PATCH repos\/askalf\/x\/git\/refs\/heads\/bot\/redline-pin/.test(stale.calls) && /-X PUT repos\/askalf\/x\/contents\/\.github\/workflows\/redline\.yml/.test(stale.calls), stale.out + stale.calls);
    }
  }
  {
    // The skip comes before the branch is reset, and needs both the pin and redline-ref at the sha.
    const skipAt = bump.indexOf('already proposes ${short}');
    const resetAt = bump.indexOf('-X PATCH "repos/${repo}/git/refs/heads/${BRANCH}"');
    check('an open bump PR that already carries the picked commit is left alone, before any reset',
      skipAt > 0 && resetAt > skipAt
        && /grep -Eq "\(redline-review\|redline-fix-run\|public-text\|redline-post-verdict\)\.yml@\$\{SHA\}" <<< "\$current" \|\| ! grep -q "redline-ref: \$\{SHA\}" <<< "\$current"/.test(bump)
        && bump.includes('contents/${at}?ref=${BRANCH}'));
  }
  const selfTest = readFileSync(fileURLToPath(new URL('../../.github/workflows/redline-self-test.yml', import.meta.url)), 'utf8');
  // `test` is a required check, so it must report on every PR: no paths filter, which would leave a
  // PR outside the paths with a check that never runs.
  const runAccountJob = selfTest.slice(selfTest.indexOf('\n  run-account:'));
  check('test uses a run account where it can lend or make one, and skips the real tests only with a notice',
    /sudo -n -u redline-run -- true[^\n]*\n\s+echo "REDLINE_TEST_RUN_AS=redline-run" >> "\$GITHUB_ENV"/.test(selfTest)
      && /elif sudo -n true[^\n]*\n\s+sudo useradd [^\n]* redline-run\n/.test(selfTest) && /::notice::no run account/.test(selfTest));
  check('the run-account job runs the real run-account tests on GitHub\'s runners, whichever runner test used',
    runAccountJob.startsWith('\n  run-account:\n    runs-on: ubuntu-latest\n') && /sudo useradd [^\n]* redline-run\n/.test(runAccountJob)
      && /- run: node scripts\/redline\/fix\.test\.mjs\n\s+env:\n\s+REDLINE_TEST_RUN_AS: redline-run\n/.test(runAccountJob));
  check('the self-test runs these tests on every pull request', selfTest.includes('node scripts/redline/fix.test.mjs')
    && /^on:\n {2}pull_request:\n\n/m.test(selfTest.replace(/\r\n/g, '\n')) && !/^\s+paths(-ignore)?:/m.test(selfTest));
}

console.log('\n  the review before the push (FIX_REVIEW_VIA)');
{
  const rejects = (v) => { try { reviewVia(v); return false; } catch { return true; } };
  let said = '';
  try { reviewVia('dk_0123456789abcdefghij'); } catch (e) { said = e.message; }
  check('FIX_REVIEW_VIA: an absolute path or nothing; anything else throws, and the value is never in the error',
    reviewVia('/opt/askalf/redline-review') === '/opt/askalf/redline-review' && reviewVia(' /x ') === '/x' && reviewVia('') === '' && reviewVia(undefined) === ''
      && ['opt/x', '/a b', '/a/../b', '/a/./b', '/..', '/a;b', '/a$(id)', 'dk_0123456789abcdefghij'].every(rejects)
      && /^FIX_REVIEW_VIA is not an absolute path/.test(said) && !said.includes('dk_'));
  check('FIX_REVIEW_ROUNDS: 0 to 5, else the default of 2',
    REVIEW_ROUNDS_DEFAULT === 2 && reviewRoundsOf('0') === 0 && reviewRoundsOf(' 5 ') === 5 && reviewRoundsOf('6') === 2 && reviewRoundsOf('') === 2
      && reviewRoundsOf(undefined) === 2 && reviewRoundsOf('-1') === 2 && reviewRoundsOf('1.5') === 2 && reviewRoundsOf('two') === 2);
  const A = 'a'.repeat(40);
  const out = (verdict, head = A, text = 'Looks right.') => `models: m\nRedline local review on m (nothing posted): ${verdict}\n\n**Verdict: ${verdict === 'APPROVE' ? 'approve' : 'request changes'}.** ${text}\n\n<!-- redline:head=${head} -->\n`;
  check('reviewAnswer: status 0 with an approval of the commit is an approval; status 1 with a request is the request\'s text',
    reviewAnswer(0, out('APPROVE'), A).approved === true && reviewAnswer(1, out('REQUEST_CHANGES', A, 'The loop skips one.'), A).asked.includes('The loop skips one.'));
  check('...a review of another commit, a status that disagrees with the verdict, any other status, and output with no review are no review',
    /is of bbbbbbb, not of aaaaaaa/.test(reviewAnswer(0, out('APPROVE', 'b'.repeat(40)), A).error) && /says CHANGES_REQUESTED and its status is 0/.test(reviewAnswer(0, out('REQUEST_CHANGES'), A).error)
      && /says APPROVED and its status is 1/.test(reviewAnswer(1, out('APPROVE'), A).error) && /status 2/.test(reviewAnswer(2, out('APPROVE'), A).error)
      && /without a status/.test(reviewAnswer(null, '', A).error) && /neither a verdict.json nor the saved output/.test(reviewAnswer(0, 'approved', A).error)
      && /holds 2 local reviews/.test(reviewAnswer(0, out('APPROVE') + out('APPROVE'), A).error));
  check('reviewSendBack: the request, said to be Redline\'s before the push, and the way on', reviewSendBack('### 1. Blocking: x').startsWith('Redline reviewed this change before it is pushed and asks for changes.')
    && reviewSendBack('### 1. Blocking: x').endsWith('### 1. Blocking: x') && reviewSendBack('x').includes('call finish_fix'));
  {
    const answers = [{ merge_base_commit: { sha: A } }, { merge_base_commit: {} }, {}, { merge_base_commit: { sha: 'abc' } }];
    const got = [];
    for (const a of answers) {
      try { got.push(await mergeBaseOf({ readToken: 'r', fetch: async () => ({ ok: true, status: 200, json: async () => a, text: async () => '' }), sleep: async () => {}, now: () => 0 }, 'askalf/r', 'base0', A)); } catch (e) { got.push(e.message); }
    }
    check('mergeBaseOf: the merge base GitHub names, and an error for none or one that is no full sha',
      got[0] === A && got.slice(1).every((g) => g === 'GitHub named no merge base for the pull request'));
  }
}
if (gitOk) {
  // A repository with the pull request's base and its head (makeRepo's one commit is the head).
  const baseAndHead = () => {
    const dir = mkdtempSync(join(tmpdir(), 'redline-fix-review-'));
    sh(dir, ['init', '-q']);
    sh(dir, ['config', 'core.autocrlf', 'false']);
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'b.js'), 'const y = 2;\n');
    writeFileSync(join(dir, 'test.mjs'), 'process.exit(0);\n');
    sh(dir, ['add', '-A']);
    sh(dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'base']);
    const base = sh(dir, ['rev-parse', 'HEAD']);
    writeFileSync(join(dir, 'src', 'b.js'), 'export const token = process.env.X;\nconst y = 2;\n');
    sh(dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-am', 'feat: add token']);
    return { dir, base, head: sh(dir, ['rev-parse', 'HEAD']) };
  };
  // The review command: reads the pack, notes what it was given, and answers in turn from a list
  // (approve, changes, fail), as /opt/askalf/redline-local.sh would print a review.
  const stubDir = mkdtempSync(join(tmpdir(), 'redline-fix-review-stub-'));
  const stub = join(stubDir, 'review.mjs');
  writeFileSync(stub, `import { readFileSync, appendFileSync, existsSync } from 'node:fs';
const [log, answersFile] = process.argv.slice(2);
const tar = readFileSync(0);
const entries = {};
for (let at = 0; at + 512 <= tar.length;) {
  const name = tar.subarray(at, at + 100).toString('utf8').replace(/\\0[\\s\\S]*$/, '');
  if (!name) break;
  const size = parseInt(tar.subarray(at + 124, at + 136).toString('ascii').replace(/\\0[\\s\\S]*$/, '').trim() || '0', 8);
  entries[name] = tar.subarray(at + 512, at + 512 + size).toString('utf8');
  at += 512 + Math.ceil(size / 512) * 512;
}
const change = JSON.parse(entries['change.json']);
appendFileSync(log, JSON.stringify({ change, b: entries['tree/src/b.js'] ?? null }) + '\\n');
const n = readFileSync(log, 'utf8').split('\\n').filter(Boolean).length;
const answers = readFileSync(answersFile, 'utf8').split('\\n').filter(Boolean);
const a = answers[Math.min(n - 1, answers.length - 1)];
if (a === 'fail') { process.stderr.write('no review\\n'); process.exit(2); }
const v = a === 'approve' ? 'APPROVE' : 'REQUEST_CHANGES';
const body = a === 'approve' ? '**Verdict: approve.** Reads the config.' : '**Verdict: request changes.** One more.\\n\\n### 1. Blocking: \\x60src/b.js:2\\x60\\n\\n> const y = 2;\\n\\ny should come from the config too.\\n\\nrule:none';
process.stdout.write('models: m\\nRedline local review on m (nothing posted): ' + v + '\\n\\n' + body + '\\n\\n<!-- redline:head=' + change.head.sha + ' -->\\n');
process.exit(v === 'APPROVE' ? 0 : 1);
`);
  const setUp = (answers, { rounds = '', turns } = {}) => {
    const repo = baseAndHead();
    const log = join(stubDir, `log-${Math.random().toString(36).slice(2)}`);
    const list = join(stubDir, `answers-${Math.random().toString(36).slice(2)}`);
    writeFileSync(list, answers.join('\n'));
    writeFileSync(log, '');
    const w = world(repo, { mergeBase: repo.base, turns: turns ?? [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish(), tool('fix_write', { path: 'src/b.js', content: `${FIXED_B}// y from the config\n` }), finish()] });
    w.ctx.reviewCommand = [process.execPath, stub, log, list];
    w.ctx.reviewRounds = rounds;
    const seen = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    return { repo, w, seen };
  };
  const bundleHead = (w, repo) => {
    const b = join(w.out, 'fix.bundle');
    if (!existsSync(b)) return null;
    const r = spawnSync('git', ['bundle', 'list-heads', b], { cwd: repo.dir, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim().split(/\s+/)[0] : null;
  };
  {
    // The head moves while the model's last call is out: the change is made, and no review is asked for.
    const { w, seen } = setUp(['approve']);
    const read = w.ctx.fetch;
    let finished = false;
    w.ctx.fetch = async (url, init) => {
      const res = await read(url, init);
      const body = await res.json();
      if ((body.content ?? []).some((b) => b.name === 'finish_fix')) finished = true;
      if (finished && /\/pulls\/7$/.test(String(url))) body.head = { ...body.head, sha: 'c'.repeat(40) };
      return { ...res, json: async () => body };
    };
    const { record: r } = await runFix(w.ctx);
    check('a head that moved before the review: nothing is reviewed or pushed', finished && r.outcome === 'refused' && seen().length === 0
      && !existsSync(join(w.out, 'fix.bundle')) && r.notes.includes(`the head moved to ${'c'.repeat(40)}, so nothing is reviewed or pushed`), r.notes);
  }
  {
    const { repo, w, seen } = setUp(['approve']);
    const { record: r } = await runFix(w.ctx);
    const s = seen();
    check('an approval on the first review: fixed, and the commit pushed is the commit reviewed, by its id',
      r.outcome === 'fixed' && s.length === 1 && r.new_head === s[0].change.head.sha && bundleHead(w, repo) === r.new_head);
    const c = s[0]?.change ?? {};
    check('...the pack is the commit on the pull request: the merge base, the head, the fixed file, the pull request\'s title, and the review being answered as the earlier verdict',
      c.base?.sha === repo.base && c.repo === 'askalf/r' && c.number === 7 && c.title === 'feat: add token' && s[0].b === FIXED_B
        && c.earlier?.length === 1 && c.earlier[0].state === 'CHANGES_REQUESTED' && c.earlier[0].commit_id === repo.head && c.earlier[0].body === BODY);
    check('...read first as the delta since the head the review answered, and the whole change from the merge base',
      c.since?.head === repo.head && c.since.files.map((f) => f.filename).join() === 'src/b.js' && c.files.map((f) => f.filename).join() === 'src/b.js');
    // Read only when there is a head to read, so a run that pushed nothing fails these checks and
    // does not end the suite.
    const gitOut = (args) => { const x = spawnSync('git', args, { cwd: repo.dir, encoding: 'utf8' }); return x.status === 0 ? x.stdout.trim() : null; };
    const msg = SHA.test(String(r.new_head)) ? gitOut(['log', '-1', '--format=%an <%ae>|%cn <%ce>|%B', r.new_head]) : null;
    check('...one commit on the head, as askalf, its message the subject alone', msg === `askalf <${AUTHOR.email}>|askalf <${AUTHOR.email}>|fix: read the token from the config`
      && SHA.test(String(r.new_head)) && gitOut(['rev-parse', `${r.new_head}^`]) === repo.head);
  }
  {
    const { repo, w, seen } = setUp(['changes', 'approve']);
    const { record: r } = await runFix(w.ctx);
    const s = seen();
    const sentBack = JSON.stringify(w.calls.model[2]?.messages.at(-1) ?? '');
    check('a request for changes goes back to the model like a failing test, with the review in it',
      sentBack.includes('Redline reviewed this change before it is pushed and asks for changes') && sentBack.includes('y should come from the config too.'));
    check('...the next finish_fix is reviewed again, and the approved commit is the one pushed',
      r.outcome === 'fixed' && s.length === 2 && s[0].change.head.sha !== s[1].change.head.sha && r.new_head === s[1].change.head.sha
        && s[1].b === `${FIXED_B}// y from the config\n` && bundleHead(w, repo) === r.new_head);
  }
  {
    // The description the fix leaves the pull request with is the one the review reads.
    const { w, seen } = setUp(['approve'], { turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), tool('fix_describe', { body: 'Adds the token, read from the config.' }), finish()] });
    const { record: r } = await runFix(w.ctx);
    const s = seen();
    check('the pack carries the description the fix leaves the pull request with, not the one it had', r.outcome === 'fixed' && s.length === 1 && s[0].change.body === 'Adds the token, read from the config.');
  }
  {
    const { w, seen } = setUp(['changes'], { rounds: '1' });
    const { record: r } = await runFix(w.ctx);
    check('still asked for changes after the rounds FIX_REVIEW_ROUNDS allows: refused, nothing pushed, the last review in the notes',
      r.outcome === 'refused' && seen().length === 2 && !existsSync(join(w.out, 'fix.bundle')) && r.new_head === null
        && /still asks for changes after 2 reviews/.test(r.notes) && r.notes.includes('y should come from the config too.'));
  }
  {
    const { w, seen } = setUp(['changes'], { rounds: '0', turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
    const { record: r } = await runFix(w.ctx);
    check('FIX_REVIEW_ROUNDS=0: one review, and a request for changes is a refusal at once', r.outcome === 'refused' && seen().length === 1 && /after 1 review,/.test(r.notes));
  }
  {
    const { w, seen } = setUp(['fail']);
    const { record: r } = await runFix(w.ctx);
    check('a review that cannot be had: refused, nothing pushed, and the notes say why',
      r.outcome === 'refused' && seen().length === 1 && !existsSync(join(w.out, 'fix.bundle')) && /review before the push could not be had, so nothing is pushed: the review command ended with status 2/.test(r.notes));
  }
  {
    const { w, seen } = setUp(['approve']);
    w.ctx.reviewCommand = [join(stubDir, 'not-there')];
    const { record: r } = await runFix(w.ctx);
    check('a review command that is not there: refused, and the review is not said to have run', r.outcome === 'refused' && seen().length === 0 && /could not run/.test(r.notes));
  }
  {
    const { repo, w, seen } = setUp(['approve']);
    w.ctx.reviewCommand = null;
    const { record: r } = await runFix(w.ctx);
    check('no FIX_REVIEW_VIA: no review, and the fix is pushed as before', r.outcome === 'fixed' && seen().length === 0 && bundleHead(w, repo) === r.new_head);
  }
  {
    const { w, seen } = setUp(['approve']);
    w.ctx.dryRun = true;
    const { record: r } = await runFix(w.ctx);
    check('a dry run is not reviewed', r.outcome === 'fixed' && seen().length === 0 && existsSync(join(w.out, 'diff.patch')));
  }
  {
    const repo = baseAndHead();
    writeFileSync(join(repo.dir, 'package.json'), `${JSON.stringify({ scripts: { test: 'node test.mjs' } })}\n`);
    writeFileSync(join(repo.dir, 'test.mjs'), 'process.exit(1);\n');
    sh(repo.dir, ['add', '-A']);
    sh(repo.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'tests that fail']);
    const head = sh(repo.dir, ['rev-parse', 'HEAD']);
    const log = join(stubDir, 'log-failing');
    const list = join(stubDir, 'answers-failing');
    writeFileSync(log, ''); writeFileSync(list, 'approve');
    const w = world({ dir: repo.dir, head }, { mergeBase: repo.base, turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
    w.ctx.reviewCommand = [process.execPath, stub, log, list];
    const { record: r } = await runFix(w.ctx);
    check('a change whose tests fail is not reviewed', r.outcome === 'tests_failed' && readFileSync(log, 'utf8') === '');
  }
  {
    // The run's checkout as actions/checkout makes it: the head alone, at depth 1. The merge base is
    // fetched beside it, and the head's history is deepened until it reaches the merge base, so the
    // pack's git merge-base finds it.
    const full = baseAndHead();
    writeFileSync(join(full.dir, 'src', 'c.js'), 'export const c = 1;\n');
    sh(full.dir, ['add', '-A']);
    sh(full.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'feat: c']);
    const head = sh(full.dir, ['rev-parse', 'HEAD']);
    const shallow = mkdtempSync(join(tmpdir(), 'redline-fix-shallow-'));
    const fullUrl = pathToFileURL(full.dir).href;
    sh(shallow, ['clone', '-q', '--depth=1', fullUrl, '.']);
    sh(shallow, ['config', 'core.autocrlf', 'false']);
    const log = join(stubDir, 'log-shallow');
    const list = join(stubDir, 'answers-shallow');
    writeFileSync(log, ''); writeFileSync(list, 'approve');
    const w = world({ dir: shallow, head }, { mergeBase: full.base, turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
    w.ctx.reviewCommand = [process.execPath, stub, log, list];
    w.ctx.remoteUrl = fullUrl;
    const { record: r } = await runFix(w.ctx);
    const seenShallow = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    check('a depth-1 checkout: the head is deepened to the merge base, the change is packed and reviewed, and the fix is bundled for the push',
      r.outcome === 'fixed' && seenShallow.length === 1, `${r.outcome} ${r.notes ?? ''}`);
    rmSync(shallow, { recursive: true, force: true });
  }
  {
    // A head that merges the base into a topic of twenty commits: the base is reachable from the head
    // by the merge's second parent after a short deepen, while the topic side is still cut. The pack
    // must list every commit of the range, as the full repository has them.
    const full = baseAndHead();
    const git2 = (args) => sh(full.dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', ...args]);
    const base = full.base;
    git2(['checkout', '-q', '-b', 'topic', base]);
    for (let i = 0; i < 20; i++) { writeFileSync(join(full.dir, `t${i}.txt`), `${i}\n`); git2(['add', '-A']); git2(['commit', '-q', '-m', `topic ${i}`]); }
    git2(['merge', '-q', '--no-ff', '-m', 'merge the base', full.head]);
    const head = sh(full.dir, ['rev-parse', 'HEAD']);
    const want = sh(full.dir, ['rev-list', head, `^${base}`]).split('\n').filter(Boolean).length;
    const shallow = mkdtempSync(join(tmpdir(), 'redline-fix-shallow-merge-'));
    const fullUrl = pathToFileURL(full.dir).href;
    sh(shallow, ['clone', '-q', '--depth=1', '--no-single-branch', fullUrl, '.']);
    sh(shallow, ['checkout', '-q', head]);
    const log = join(stubDir, 'log-shallow-merge');
    const list = join(stubDir, 'answers-shallow-merge');
    writeFileSync(log, ''); writeFileSync(list, 'approve');
    const w = world({ dir: shallow, head }, { mergeBase: base, turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
    w.ctx.reviewCommand = [process.execPath, stub, log, list];
    w.ctx.remoteUrl = fullUrl;
    const { record: r } = await runFix(w.ctx);
    const got = sh(shallow, ['rev-list', head, `^${base}`]).split('\n').filter(Boolean).length;
    check('a merge reaching the base by a short side: the range is deepened whole before the pack, every commit of it there',
      r.outcome === 'fixed' && got === want && readFileSync(log, 'utf8').split('\n').filter(Boolean).length === 1, `${r.outcome} ${got} of ${want} ${r.notes ?? ''}`);
    rmSync(shallow, { recursive: true, force: true });
  }
  {
    // A topic from the root that merges a main fifty commits on: after a short deepen the root is
    // reached through the topic while main's path back to it is still cut, so the root would be
    // listed though it is not the pull request's. GitHub's ahead_by is the count the range must hold.
    const dir = mkdtempSync(join(tmpdir(), 'redline-fix-review-root-'));
    const g = (args) => sh(dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', ...args]);
    g(['init', '-q', '-b', 'main']); g(['config', 'core.autocrlf', 'false']);
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'b.js'), 'const y = 2;\n'); writeFileSync(join(dir, 'test.mjs'), 'process.exit(0);\n');
    g(['add', '-A']); g(['commit', '-q', '-m', 'root']);
    const root0 = sh(dir, ['rev-parse', 'HEAD']);
    for (let i = 0; i < 50; i++) { writeFileSync(join(dir, `m${i}.txt`), `${i}\n`); g(['add', '-A']); g(['commit', '-q', '-m', `main ${i}`]); }
    const mainTip = sh(dir, ['rev-parse', 'HEAD']);
    g(['checkout', '-q', '-b', 'topic', root0]);
    writeFileSync(join(dir, 'src', 'b.js'), 'export const token = process.env.X;\nconst y = 2;\n'); g(['commit', '-q', '-am', 'feat: add token']);
    g(['merge', '-q', '--no-ff', '-m', 'merge main', mainTip]);
    const head = sh(dir, ['rev-parse', 'HEAD']);
    const want = sh(dir, ['rev-list', head, `^${mainTip}`]).split('\n').filter(Boolean).sort();
    for (const withAhead of [true, false]) {
      const shallow = mkdtempSync(join(tmpdir(), 'redline-fix-shallow-root-'));
      const url = pathToFileURL(dir).href;
      sh(shallow, ['clone', '-q', '--depth=1', '--no-single-branch', url, '.']);
      sh(shallow, ['checkout', '-q', head]);
      const log = join(stubDir, `log-shallow-root-${withAhead}`);
      const list = join(stubDir, `answers-shallow-root-${withAhead}`);
      writeFileSync(log, ''); writeFileSync(list, 'approve');
      const w = world({ dir: shallow, head }, { mergeBase: mainTip, aheadBy: withAhead ? want.length : null, turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
      w.ctx.reviewCommand = [process.execPath, stub, log, list];
      w.ctx.remoteUrl = url;
      const { record: r } = await runFix(w.ctx);
      const got = sh(shallow, ['rev-list', head, `^${mainTip}`]).split('\n').filter(Boolean).sort();
      check(`a cut in the merge base's history that would let the root in: deepened until the range is exactly the pull request's commits (${withAhead ? 'with' : 'without'} ahead_by)`,
        r.outcome === 'fixed' && JSON.stringify(got) === JSON.stringify(want), `${r.outcome} ${got.length} vs ${want.length} ${r.notes ?? ''}`);
      rmSync(shallow, { recursive: true, force: true });
    }
    rmSync(dir, { recursive: true, force: true });
  }
  {
    // A count that matches while a commit of the range is still cut: a twenty-commit topic from the
    // root that merges a one-commit main. After the first deepen (16) the merge base is reached but the
    // topic side is cut; GitHub's count is given as exactly what that deepen leaves, measured on a
    // clone of its own. The cut is seen, deepening goes on, and the review reads the whole range.
    const dir = mkdtempSync(join(tmpdir(), 'redline-fix-review-cut-'));
    const g = (args) => sh(dir, ['-c', 'user.name=t', '-c', 'user.email=t@x', ...args]);
    g(['init', '-q', '-b', 'main']); g(['config', 'core.autocrlf', 'false']);
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'b.js'), 'const y = 2;\n'); writeFileSync(join(dir, 'test.mjs'), 'process.exit(0);\n');
    g(['add', '-A']); g(['commit', '-q', '-m', 'root']);
    const root0 = sh(dir, ['rev-parse', 'HEAD']);
    writeFileSync(join(dir, 'm.txt'), 'm\n'); g(['add', '-A']); g(['commit', '-q', '-m', 'main 1']);
    const mainTip = sh(dir, ['rev-parse', 'HEAD']);
    g(['checkout', '-q', '-b', 'topic', root0]);
    for (let i = 0; i < 20; i++) { writeFileSync(join(dir, `t${i}.txt`), `${i}\n`); g(['add', '-A']); g(['commit', '-q', '-m', `topic ${i}`]); }
    g(['merge', '-q', '--no-ff', '-m', 'merge main', mainTip]);
    const head = sh(dir, ['rev-parse', 'HEAD']);
    const want = sh(dir, ['rev-list', head, `^${mainTip}`]).split('\n').filter(Boolean).sort();
    const shallow = mkdtempSync(join(tmpdir(), 'redline-fix-shallow-cut-'));
    const url = pathToFileURL(dir).href;
    sh(shallow, ['clone', '-q', '--depth=1', '--no-single-branch', url, '.']);
    sh(shallow, ['checkout', '-q', head]);
    const log = join(stubDir, 'log-shallow-cut');
    const list = join(stubDir, 'answers-shallow-cut');
    writeFileSync(log, ''); writeFileSync(list, 'approve');
    const probe = mkdtempSync(join(tmpdir(), 'redline-fix-shallow-probe-'));
    sh(probe, ['clone', '-q', '--depth=1', '--no-single-branch', url, '.']);
    sh(probe, ['fetch', '-q', '--depth=1', url, mainTip]);
    sh(probe, ['fetch', '-q', '--deepen=16', url, head]);
    const shownAfterFirst = sh(probe, ['rev-list', head, `^${mainTip}`]).split('\n').filter(Boolean).length;
    const cutAfterFirst = sh(probe, ['rev-parse', '--is-shallow-repository']) === 'true' && sh(probe, ['merge-base', '--is-ancestor', mainTip, head]) === '';
    rmSync(probe, { recursive: true, force: true });
    const w = world({ dir: shallow, head }, { mergeBase: mainTip, aheadBy: shownAfterFirst, turns: [tool('fix_write', { path: 'src/b.js', content: FIXED_B }), finish()] });
    w.ctx.reviewCommand = [process.execPath, stub, log, list];
    w.ctx.remoteUrl = url;
    const { record: r } = await runFix(w.ctx);
    const got = sh(shallow, ['rev-list', head, `^${mainTip}`]).split('\n').filter(Boolean).sort();
    check('a count that matches while a commit of the range is still cut: not taken as whole, deepened until the range is whole, and the review reads all of it',
      cutAfterFirst && shownAfterFirst < want.length && r.outcome === 'fixed' && JSON.stringify(got) === JSON.stringify(want),
      `${cutAfterFirst} ${shownAfterFirst} ${r.outcome} ${got.length} of ${want.length} ${r.notes ?? ''}`);
    rmSync(shallow, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
  {
    // A run with just over the review's minimum before the pack and less than it after: the reviewer
    // is not started, and the review is refused for time.
    const { w, seen } = setUp(['approve']);
    let late = false;
    let t0 = 0;
    w.ctx.now = () => (late ? LIMITS.hardMs - LIMITS.reviewMinMs + 30_000 : (t0 += 1));
    w.ctx.afterPack = () => { late = true; };
    const { record: r } = await runFix(w.ctx);
    check('the pack takes the run below the review\'s minimum: the reviewer is not started, and the review is refused for time',
      seen().length === 0 && /too few for a review/.test(r.notes ?? ''), `${r.outcome} ${seen().length} ${r.notes ?? ''}`);
  }
  check('reviewWindow: below the minimum the review is refused; above it the timeout is what is left less a minute, at most the review\'s cap',
    /too few for a review/.test(reviewWindow(LIMITS.reviewMinMs - 1).error ?? '') && reviewWindow(LIMITS.reviewMinMs).timeout === LIMITS.reviewMinMs - 60_000
    && reviewWindow(LIMITS.reviewMs * 3).timeout === LIMITS.reviewMs);
  check('mergeBaseAndAhead: GitHub\'s ahead_by beside the merge base, null when it gives none',
    (await mergeBaseAndAhead({ readToken: 'r', fetch: async () => ({ ok: true, status: 200, json: async () => ({ merge_base_commit: { sha: 'c'.repeat(40) }, ahead_by: 3 }), text: async () => '' }), sleep: async () => {}, now: () => 0 }, 'askalf/r', 'base0', 'd'.repeat(40))).aheadBy === 3
    && (await mergeBaseAndAhead({ readToken: 'r', fetch: async () => ({ ok: true, status: 200, json: async () => ({ merge_base_commit: { sha: 'c'.repeat(40) } }), text: async () => '' }), sleep: async () => {}, now: () => 0 }, 'askalf/r', 'base0', 'd'.repeat(40))).aheadBy === null);
  check('packError: the error line of an uncaught throw, not node\'s version line after it',
    packError({ status: 1, stderr: 'file:///x/local.mjs:65\n    throw new Error(`git ...`);\n          ^\n\nError: git merge-base failed: \n    at git (file:///x/local.mjs:65:11)\n\nNode.js v22.23.3\n' }) === 'Error: git merge-base failed:'
    && packError({ status: 1, stderr: 'only this\n' }) === 'only this'
    && packError({ status: null, signal: 'SIGTERM', stderr: '' }) === 'ended by SIGTERM');
  {
    const { w, seen } = setUp(['approve']);
    const read = w.ctx.fetch;
    w.ctx.fetch = async (url, init) => (/\/compare\//.test(String(url)) ? { ok: true, status: 200, json: async () => ({ files: [] }), text: async () => '' } : read(url, init));
    const { record: r } = await runFix(w.ctx);
    check('no merge base from GitHub: refused before the model is called', r.outcome === 'refused' && seen().length === 0 && w.calls.model.length === 0 && /review before the push cannot be prepared/.test(r.notes));
  }
  rmSync(stubDir, { recursive: true, force: true });
}

rmSync(root, { recursive: true, force: true });
rmSync(outside, { recursive: true, force: true });
console.log(`\n  ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
