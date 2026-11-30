#!/usr/bin/env node
// Checks a repository's fleet-status callers, as the fleet-status-check action runs it on a pull
// request: the workflows are read as text, nothing in them is executed.
//
// What it holds a repository to:
//   - fleet-status.yml refreshes on every workflow that runs on pull_request or
//     pull_request_target, runs one status job, groups and cancels only workflow_run runs, and its
//     job if: keeps a fork's pull_request and pull_request_review events out (they carry a read-only
//     token and the PR merge ref's workflow) while letting a fork's finished CI, review relay and
//     verification comments in, and runs on a label event only for the one label the lanes read.
//   - The status job runs actions/fleet-status of askalf/ci at a full commit sha and nothing else:
//     no checkout, no run step. That is what lets a fork's events run it with a write token.
//   - The self-test runs on pull_request (and a dispatch) alone, and runs fleet-status-check: on
//     every PR that changes a workflow, or on every PR where it is a required check.
//   - The backfill, where there is one, runs actions/fleet-status with all-open, reporting the
//     way the status job does. Each PR on its own, it is a dispatch over the open same-repo PRs.
//     Per commit, it is over every open PR, at the status job's pin, on a schedule as well: the
//     reconciliation for an event GitHub held or never delivered.
//   - Every runs-on, read per job in each form YAML allows (expression, flow list, block list,
//     bare label, labels: mapping), names only GitHub's labels, self-hosted, or this repository's
//     own (<repo>-exec, <repo>-build). The own-code expression sends a fork's PR, a Dependabot PR
//     and every run in a fork repository to GitHub's runners; the repository-only expression, for
//     jobs that never run PR code, is kept to the workflows listed in FS_REPO_ONLY; a literal
//     self-hosted runs-on needs that job's own if: to keep out a fork's PR and a Dependabot PR
//     (where the workflow runs on pull requests) and a fork repository's pushes and schedules;
//     CodeQL stays on GitHub's runners.
//   - It fails closed. Jobs are read at whatever indentation the file uses, and a runs-on outside
//     a job it read fails. A runner expression is evaluated under every event and every matrix
//     value the job defines; one that reads anything else, or gives anything but labels, fails.
//     A PR field a fork's author chooses (title, branch, labels, draft) and the vars, inputs and
//     needs contexts are UNKNOWN: a guard keeps a fork out only if it is false whatever they hold.
//   - The status action gets the PR number on every event that has one, and never runs dry.
//   - The review relay is listed, fires on pull_request_review alone, and has no token or action.
//   - A PR opening, reopening, being pushed to and closing are heard on pull_request_target, for
//     every PR; the action is asked for lanes per commit and given the push's former head; and the
//     verdict post is listed. A caller still on the earlier triggers (EARLIER_TRIGGERS) is held to
//     the rules as they were until its pin has moved, and may not ask for lanes per commit.
//
// The home repository is read from the status job's runs-on, so the same check runs in a fork
// repository, where github.repository is the fork's. The status job runs on the repository's own
// exec label or on its fleet status row (label fleet-status): a read-tier runner that holds no exec
// slot, since the job checks out nothing and only calls the API. That label is allowed only in
// fleet-status.yml and fleet-status-backfill.yml. Every other label is one of GitHub's runners,
// self-hosted, or one that starts with the repository's name (<repo>-exec, <repo>-build); each job
// on a self-hosted label is held to the guard rules below.
//
// CLI: node check.mjs [workflows dir, default .github/workflows]
//   FS_REPO_ONLY  space-separated workflow files allowed the repository-only expression
//                 (default: fleet-status.yml fleet-status-backfill.yml)
//   FS_MIN_OWN    the fewest own-code expressions the repository uses (default 1)

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const STATUS_ACTION = 'askalf/ci/actions/fleet-status';
export const CHECK_ACTION = 'askalf/ci/actions/fleet-status-check';
export const SELF_TEST_NAME = 'Fleet status self-test';
export const RELAY_NAME = 'Fleet review relay';
export const DEFAULT_REPO_ONLY = ['fleet-status.yml', 'fleet-status-backfill.yml'];
// The fleet status row's label: a read-tier runner each repository registers for these jobs alone.
export const STATUS_LABEL = 'fleet-status';
export const GROUP = "github.event_name == 'workflow_run' && format('fleet-status-{0}-{1}-{2}', github.event.workflow_run.event, github.event.workflow_run.head_repository.full_name, github.event.workflow_run.head_branch) || format('fleet-status-run-{0}', github.run_id)";

/** A value this check cannot know: one a fork's author sets, or a context it does not supply. */
export const UNKNOWN = Symbol('unknown');
export const UNKNOWN_TRUTHY = Symbol('unknown, truthy');
export const UNKNOWN_FALSY = Symbol('unknown, falsy');
/**
 * A string this check knows only by what it is not: a fork PR's author is any login, and a fork's
 * repository is any repository but this one. It equals itself and is unequal to the strings it
 * excludes; any other comparison with it, or function or property read on it, is UNKNOWN. A
 * repository's full name has a slash, so it is never a number and is unequal to every value that
 * is not a string; a login may be all digits, so only strings settle a comparison with one.
 */
export class Other {
  constructor(not = [], { repo = false } = {}) { this.not = not.map((s) => s.toLowerCase()); this.repo = repo; }
}
const STATUS_FNS = new Set(['success', 'failure', 'cancelled']);
const UNKNOWN_CONTEXTS = new Set(['vars', 'inputs', 'needs', 'env', 'steps', 'secrets', 'job', 'runner']);

/**
 * A small evaluator for the Actions expression subset the workflows use: string and number
 * literals, null, true, false, property paths, !, ==, !=, &&, ||, contains(), fromJSON(),
 * startsWith(), endsWith() and the status functions. Strings compare case-insensitively, as
 * Actions does. Returns the value, as Actions does (&& and || return an operand).
 *
 * strict: a context the caller did not supply, or a matrix key the job does not define, throws
 * instead of reading as null.
 * trusted: the github.event paths whose values the event's sender cannot choose (a fork can set
 * its PR's title, body, branch, labels and draft state, but not its head repository or its
 * author's login). Any other github.event path, and the contexts in UNKNOWN_CONTEXTS, read as
 * UNKNOWN, which spreads three-valued: `false && UNKNOWN` is false, `true || UNKNOWN` is true, and
 * anything else UNKNOWN touches is UNKNOWN. A condition is only false when it is false whatever
 * those values are. Also UNKNOWN when trusted: a context, or a github property, the caller did not
 * supply (github.actor is a fork PR's author, github.head_ref its branch), and the status functions
 * other than always(), since whether an earlier job failed or the run was cancelled is not
 * something a fork is kept from arranging.
 */
export function evalExpr(src, ctx, { strict = false, trusted = null } = {}) {
  const toks = [];
  const re = /\s*(?:('(?:[^']|'')*')|(\d+)|(==|!=|&&|\|\||[!(),[\].])|([A-Za-z_][\w-]*))/y;
  for (let i = 0; !/^\s*$/.test(src.slice(i));) {
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) throw new Error(`cannot read the expression at: ${src.slice(i, i + 30)}`);
    i = re.lastIndex;
    toks.push(m[1] ? { t: 'lit', v: m[1].slice(1, -1).replace(/''/g, "'") }
      : m[2] ? { t: 'lit', v: Number(m[2]) }
        : m[3] ? { t: m[3] } : { t: 'id', v: m[4] });
  }
  let p = 0;
  const peek = () => toks[p]?.t;
  const eat = (t) => { if (peek() !== t) throw new Error(`expected ${t} at token ${p}`); return toks[p++]; };
  // UNKNOWN_TRUTHY and UNKNOWN_FALSY are values this check does not know but whose truthiness it
  // does (`UNKNOWN || true` is truthy, but could be the unknown value); to anything that reads the
  // value, a comparison, a function or a property, they are UNKNOWN.
  const U = (v) => v === UNKNOWN || v === UNKNOWN_TRUTHY || v === UNKNOWN_FALSY;
  const S = (v) => v instanceof Other;
  const truthy = (v) => !(v === null || v === undefined || v === false || v === 0 || v === '');
  const isTrue = (v) => v === UNKNOWN_TRUTHY || (!U(v) && truthy(v));
  const isFalse = (v) => v === UNKNOWN_FALSY || (!U(v) && !truthy(v));
  // Actions' ==: two strings compare case-insensitively; two values of one other type compare as
  // that type (an object or array only to itself); values of different types are both coerced to
  // numbers (null and '' are 0, true is 1, a string that is not a number and any object are NaN),
  // so null == '' and false == 0 are true.
  const num = (v) => (v === null || v === undefined ? 0 : typeof v === 'boolean' ? Number(v) : typeof v === 'number' ? v
    : typeof v === 'string' ? (v.trim() === '' ? 0 : /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$|^\s*0x[0-9a-f]+\s*$/i.test(v) ? Number(v) : NaN) : NaN);
  const kind = (v) => (v === null || v === undefined ? 'null' : Array.isArray(v) ? 'object' : typeof v);
  const eq = (a, b) => {
    if (U(a) || U(b)) return UNKNOWN;
    if (S(a) || S(b)) {
      if (a === b) return true;
      const [s, o] = S(a) ? [a, b] : [b, a];
      if (typeof o !== 'string') return s.repo && !S(o) ? false : UNKNOWN;
      return s.not.includes(o.toLowerCase()) ? false : UNKNOWN;
    }
    if (kind(a) === kind(b)) return kind(a) === 'string' ? a.toLowerCase() === b.toLowerCase() : kind(a) === 'null' ? true : a === b;
    return num(a) === num(b);
  };
  const fns = {
    contains: (h, n) => (Array.isArray(h) ? h.some((x) => eq(x, n) === true) : String(h ?? '').toLowerCase().includes(String(n ?? '').toLowerCase())),
    fromJSON: (x) => JSON.parse(x),
    startsWith: (h, n) => String(h ?? '').toLowerCase().startsWith(String(n ?? '').toLowerCase()),
    endsWith: (h, n) => String(h ?? '').toLowerCase().endsWith(String(n ?? '').toLowerCase()),
    // A job's status functions, as they read before any step has run; only always() is read when trusted.
    always: () => true,
    success: () => true,
    failure: () => false,
    cancelled: () => false,
  };
  // Every lookup by a name from the expression reads own properties only: `__proto__(x)`,
  // `toString()`, a context named `constructor` or a path like github.event.constructor would
  // otherwise reach Object.prototype, where Actions has no such function, context or property.
  const own = (o, key) => o !== null && o !== undefined && Object.hasOwn(Object(o), key);
  // Whether a github.event path is one the sender cannot choose: a trusted path, or on the way to one.
  const known = (path) => trusted.some((t) => t === path || t.startsWith(`${path}.`) || path.startsWith(`${t}.`));
  const primary = () => {
    const k = toks[p++];
    if (k?.t === 'lit') return k.v;
    if (k?.t === '(') { const v = or(); eat(')'); return v; }
    if (k?.t === '!') { const v = primary(); return isTrue(v) ? false : isFalse(v) ? true : UNKNOWN; }
    if (k?.t !== 'id') throw new Error(`unexpected token ${p - 1}`);
    if (k.v === 'null') return null;
    if (k.v === 'true' || k.v === 'false') return k.v === 'true';
    if (peek() === '(') {
      p++;
      const args = [];
      if (peek() !== ')') for (args.push(or()); peek() === ','; p++, args.push(or()));
      eat(')');
      if (!own(fns, k.v)) throw new Error(`unknown function ${k.v}`);
      if (trusted && STATUS_FNS.has(k.v)) return UNKNOWN;
      return args.some((a) => U(a) || S(a)) ? UNKNOWN : fns[k.v](...args);
    }
    if (strict && !own(ctx, k.v) && !(trusted && UNKNOWN_CONTEXTS.has(k.v))) throw new Error(`unknown context ${k.v}`);
    let v = trusted && (UNKNOWN_CONTEXTS.has(k.v) || !own(ctx, k.v)) ? UNKNOWN : own(ctx, k.v) ? ctx[k.v] ?? null : null;
    const path = [k.v];
    for (let depth = 0; ; depth++) {
      let key;
      if (peek() === '.') { p++; key = eat('id').v; } else if (peek() === '[') { p++; key = or(); eat(']'); } else return v;
      if (U(v) || S(v)) { v = UNKNOWN; continue; }
      if (U(key)) { v = UNKNOWN; continue; }
      if (strict && k.v === 'matrix' && depth === 0 && !own(v, key)) throw new Error(`unknown matrix.${key}`);
      path.push(String(key));
      if (trusted && k.v === 'github' && depth === 0 && !own(v, String(key))) { v = UNKNOWN; continue; }
      v = trusted && path[0] === 'github' && path[1] === 'event' && path.length > 2 && !known(path.slice(2).join('.')) ? UNKNOWN : own(v, key) ? v[key] ?? null : null;
    }
  };
  const cmp = () => { let v = primary(); while (peek() === '==' || peek() === '!=') { const op = toks[p++].t; const r = primary(); const e = eq(v, r); v = U(e) ? UNKNOWN : op === '==' ? e : !e; } return v; };
  // Actions' && gives its first falsy operand or its last; || its first truthy operand or its last.
  // Beside an UNKNOWN, `UNKNOWN && <falsy>` is falsy and `UNKNOWN || <truthy>` truthy, but either
  // could be the unknown value itself, so they are UNKNOWN_FALSY and UNKNOWN_TRUTHY, never a
  // boolean a comparison could go on to read; with any other operand the result stays UNKNOWN.
  const and = () => { let v = cmp(); while (peek() === '&&') { p++; const r = cmp(); v = isFalse(v) ? v : isTrue(v) ? r : isFalse(r) ? UNKNOWN_FALSY : UNKNOWN; } return v; };
  const or = () => { let v = and(); while (peek() === '||') { p++; const r = and(); v = isTrue(v) ? v : isFalse(v) ? r : isTrue(r) ? UNKNOWN_TRUTHY : UNKNOWN; } return v; };
  const v = or();
  if (p !== toks.length) throw new Error(`trailing tokens from ${p}`);
  return v;
}

const truthy = (v) => !(v === null || v === undefined || v === false || v === 0 || v === '');
export const evalIf = (src, ctx) => truthy(evalExpr(src, ctx));
/** The github.event paths a fork's PR cannot choose. */
export const TRUSTED_PR_PATHS = ['pull_request.head.repo.full_name', 'pull_request.user.login'];
/** A condition as true, false or UNKNOWN, with every other event path the sender's to choose. */
export const condOf = (src, ctx) => {
  const v = evalExpr(src, ctx, { trusted: TRUSTED_PR_PATHS });
  return v === UNKNOWN ? UNKNOWN : v === UNKNOWN_TRUTHY ? true : v === UNKNOWN_FALSY ? false : truthy(v);
};


/** A plain YAML value without its trailing comment: a # after a space, outside quotes. */
export function uncomment(s) {
  let q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = ''; } else if (c === "'" || c === '"') q = c;
    else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).trim();
  }
  return s.trim();
}

/**
 * The lines of a workflow outside the YAML subset this check reads, 1-based. Its readers go line
 * by line, so a workflow they could misread fails instead of passing on a partial reading. Every
 * line is blank, a comment, inside a block scalar, `- ` items (one space after each dash, as the
 * readers expect), or an unquoted `key:`; a value is
 * empty, a block scalar indicator, `{}`, a flow sequence of scalars, or one scalar, all on one
 * line. A quoted scalar has no escapes (no backslash in double quotes, no doubled single quote),
 * since the readers here do not decode them. A scalar that continues on a further-indented line,
 * a flow mapping or anything nested in a flow sequence, a quoted or complex key, a tab in the
 * indentation, an anchor, alias or tag, and a document marker are outside it.
 */
export function yamlGaps(y) {
  const gaps = [];
  const lines = y.split('\n');
  let block = null; // a block scalar's content is indented past this
  let scalarAt = null; // after a value on its line, a line indented past this would continue it
  const QUOTED = /^(?:'[^']*'|"[^"\\]*")$/;
  const plain = (s) => s !== '' && !/^[&*!%@`|>?,[\]{}#'"]/.test(s) && !/^-(\s|$)/.test(s) && !/:(\s|$)/.test(s);
  // A flow sequence of scalars, each quoted without escapes or plain; a trailing comma is allowed.
  const flowSeq = (s) => {
    if (!/^\[.*\]$/.test(s)) return false;
    const items = [];
    let cur = '';
    let q = '';
    for (const c of s.slice(1, -1)) {
      if (q) { cur += c; if (c === q) q = ''; continue; }
      if (c === "'" || c === '"') q = c;
      if (c === ',') { items.push(cur.trim()); cur = ''; } else cur += c;
    }
    if (q) return false;
    items.push(cur.trim());
    if (items.length > 1 && items[items.length - 1] === '') items.pop();
    if (items.length === 1 && items[0] === '') return true;
    return items.every((x) => (/^['"]/.test(x) ? QUOTED.test(x) : plain(x)));
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*$/.test(l)) continue;
    const ind = /^ */.exec(l)[0].length;
    if (block !== null) { if (ind > block) continue; block = null; }
    if (/^ *\t/.test(l)) { gaps.push(i + 1); continue; }
    if (/^\s*#/.test(l)) continue;
    if (scalarAt !== null && ind > scalarAt) { gaps.push(i + 1); continue; }
    scalarAt = null;
    let rest = l.slice(ind);
    let col = ind;
    let dashAt = null;
    for (let d; (d = /^-( |$)/.exec(rest));) { dashAt = col; col += d[0].length; rest = rest.slice(d[0].length); }
    if (rest === '' || /^#/.test(rest)) continue;
    const key = /^([A-Za-z0-9_][\w.-]*):(?:\s+(.*))?$/.exec(rest);
    if (!key && dashAt === null) { gaps.push(i + 1); continue; }
    const at = key ? col : dashAt;
    const x = uncomment(key ? key[2] ?? '' : rest);
    if (x === '') continue;
    if (/^[|>][-+1-9]*$/.test(x)) { block = at; continue; }
    // A flow sequence may run over further-indented lines, up to the line that ends it.
    if (x.startsWith('[')) {
      let flow = x;
      let j = i + 1;
      for (; j < lines.length && !flow.endsWith(']'); j++) {
        if (/^\s*(#.*)?$/.test(lines[j])) continue;
        if (/^ *\t/.test(lines[j]) || /^ */.exec(lines[j])[0].length <= at) break;
        flow += ` ${uncomment(lines[j])}`;
      }
      if (!flowSeq(flow)) { gaps.push(i + 1); continue; }
      i = j - 1;
      scalarAt = at;
      continue;
    }
    const ok = /^['"]/.test(x) ? QUOTED.test(x) : x.startsWith('{') ? /^\{\s*\}$/.test(x) : plain(x);
    if (!ok) { gaps.push(i + 1); continue; }
    scalarAt = at;
  }
  return gaps;
}

/** The expression inside `${{ ... }}`, or the text as it is (a job if: may leave the braces off). */
const unwrap = (s) => (/^\$\{\{\s*([\s\S]*?)\s*\}\}$/.exec(s.trim())?.[1] ?? s.trim());

/** Marks a runs-on this check cannot read; it is never hosted and never ours, so it fails. */
export const UNREADABLE = '<unreadable>';
/** The most jobs one matrix may generate in Actions; a base product or an include list larger than this is read as unreadable here. */
export const MATRIX_MAX_JOBS = 256;
const indentOf = (l) => /^ */.exec(l)[0].length;
const content = (l) => l.trim() !== '' && !/^\s*#/.test(l);

/**
 * The jobs of a workflow, each with its own runs-on and if:, at whatever indentation the file uses.
 * runs-on is read in each form a job writes it: an expression, a flow list (quoted items or not), a
 * block list, a bare label, or a mapping with `labels:`; any other form (an alias, a block scalar,
 * a group with no labels) is UNREADABLE. `labels` is every label it names, quotes dropped; `expr`
 * is the expression when it is one; `combos` is every matrix combination, read from the job's
 * strategy. A job that calls a reusable workflow has no runs-on.
 * @returns {Array<{id:string, cond:string, expr:string|null, labels:string[], combos:Array<Record<string,string|null>>, hasRunsOn:boolean}>}
 */
export function jobsOf(y) {
  const at = /^jobs:[ \t]*(#.*)?$/m.exec(y);
  if (!at) return [];
  const body = [];
  for (const l of y.slice(at.index + at[0].length).split('\n').slice(1)) {
    if (/^[^\s#]/.test(l)) break;
    body.push(l);
  }
  const first = body.find(content);
  if (!first) return [];
  const jobIndent = indentOf(first);
  const blocks = [];
  for (const l of body) {
    const m = content(l) && indentOf(l) === jobIndent ? /^\s*([\w-]+):\s*(#.*)?$/.exec(l) : null;
    if (m) blocks.push({ id: m[1], lines: [] });
    else if (content(l) && indentOf(l) <= jobIndent) blocks.push({ id: UNREADABLE, lines: [] });
    else if (blocks.length) blocks[blocks.length - 1].lines.push(l);
  }
  const strip = (s) => uncomment(s).replace(/^['"]|['"]$/g, '');
  const listItems = (s) => (/^\[.*\]$/.test(s) ? s.slice(1, -1).split(',').map(strip).filter(Boolean) : [UNREADABLE]);
  return blocks.map(({ id, lines }) => {
    const firstProp = lines.find(content);
    const propIndent = firstProp ? indentOf(firstProp) : jobIndent + 2;
    // The value of a key at `indent` within `ls`: the rest of its line, and the content lines under it.
    const valueIn = (ls, key, indent) => {
      const i = ls.findIndex((l) => indentOf(l) === indent && new RegExp(`^\\s*${key}:(\\s|$)`).test(l));
      if (i < 0) return null;
      const rest = ls[i].slice(ls[i].indexOf(':') + 1).trim();
      const under = [];
      for (const l of ls.slice(i + 1)) {
        if (!content(l)) continue;
        if (indentOf(l) <= indent) break;
        under.push(l);
      }
      return { rest, under };
    };
    const value = (key) => valueIn(lines, key, propIndent);
    // A block scalar (>- or |) keeps every character, # included; a plain line loses its comment.
    const ifv = value('if');
    const cond = !ifv ? '' : unwrap(/^[>|][-+]?$/.test(ifv.rest) ? ifv.under.map((l) => l.trim()).join(' ') : uncomment(ifv.rest));
    const ro = value('runs-on');
    let expr = null;
    let labels = [];
    if (ro) {
      const rest = uncomment(ro.rest);
      if (rest.startsWith('${{')) expr = /\}\}$/.test(rest) ? unwrap(rest) : UNREADABLE;
      else if (rest.startsWith('[')) labels = listItems(rest);
      else if (/^[>|*&!{]/.test(rest)) labels = [UNREADABLE];
      else if (rest) labels = [strip(rest)];
      else {
        const subIndent = ro.under.length ? indentOf(ro.under[0]) : 0;
        const list = ro.under.filter((l) => indentOf(l) === subIndent);
        if (list.length && list.every((l) => /^\s*-\s+/.test(l))) labels = list.map((l) => strip(l.replace(/^\s*-\s+/, '')));
        else {
          const lab = valueIn(ro.under, 'labels', subIndent);
          if (!lab) labels = [UNREADABLE];
          else if (lab.rest) labels = lab.rest.startsWith('[') ? listItems(lab.rest) : [strip(lab.rest)];
          else labels = lab.under.map((l) => (/^\s*-\s+/.test(l) ? strip(l.replace(/^\s*-\s+/, '')) : UNREADABLE));
        }
        if (!labels.length) labels = [UNREADABLE];
      }
    }
    // The matrix values a runs-on expression may read: each key's flow or block list under
    // strategy.matrix. A value that is itself an expression is not a value this check can use.
    // include entries are applied as Actions applies them, in order: each is added to every base
    // combination whose original values it does not change, so compatible entries accumulate on one
    // combination, and an entry that fits none is a combination of its own. exclude only removes
    // base combinations, so it is ignored, and every entry is also checked alone, which covers one
    // whose base combinations were all excluded: checking more combinations can only fail more.
    const matrix = {};
    const include = [];
    let readable = true;
    const strategy = value('strategy');
    const mx = strategy?.under.length ? valueIn(strategy.under, 'matrix', indentOf(strategy.under[0])) : null;
    if (mx && (uncomment(mx.rest) !== '' || !mx.under.length)) readable = false;
    if (mx?.under.length) {
      const keyIndent = indentOf(mx.under[0]);
      // A value as YAML types it, since Actions compares and tests the typed value: quoted is a
      // string; true, false, null and decimal numbers are what they say. Words and number forms
      // that YAML versions read differently (yes, on, 0x1f, .inf), mappings, aliases, tags and
      // escapes are not values this check can use.
      const scalar = (s) => {
        const x = uncomment(s).trim();
        if (/\$\{\{|^[[{*&!|>%@`]/.test(x)) return UNREADABLE;
        const q = /^'([^']*)'$|^"([^"\\]*)"$/.exec(x);
        if (q) return q[1] ?? q[2];
        if (/^['"]/.test(x) || /:(\s|$)/.test(x)) return UNREADABLE;
        if (/^(true|True|TRUE)$/.test(x)) return true;
        if (/^(false|False|FALSE)$/.test(x)) return false;
        if (/^(null|Null|NULL|~|)$/.test(x)) return null;
        if (/^[-+]?(\.\d+|\d+(\.\d*)?)([eE][-+]?\d+)?$/.test(x)) return Number(x);
        if (/^(y|n|yes|no|on|off)$/i.test(x) || /^[-+]?(0[xob]|\.(inf|nan)$)/i.test(x) || /^\.(inf|nan)$/i.test(x)) return UNREADABLE;
        return x;
      };
      const flow = (s) => {
        const x = uncomment(s);
        if (!/^\[.*\]$/.test(x)) return [UNREADABLE];
        const items = x.slice(1, -1).split(',').map((i) => i.trim());
        if (items.length && items[items.length - 1] === '') items.pop();
        return items.length && !items.includes('') ? items.map(scalar) : [UNREADABLE];
      };
      const keysSeen = new Set();
      for (const l of mx.under.filter((x) => indentOf(x) === keyIndent)) {
        // A key is `name:` then a space or the line's end, as valueIn reads it; `name:x` is no key.
        const m = /^\s*([\w-]+):(?:\s.*)?$/.exec(l);
        if (!m || keysSeen.has(m[1])) { readable = false; continue; }
        keysSeen.add(m[1]);
        const v = valueIn(mx.under, m[1], keyIndent);
        if (m[1] === 'exclude') continue;
        if (m[1] === 'include') {
          if (uncomment(v.rest) !== '' || !v.under.length) { readable = false; continue; }
          const itemIndent = indentOf(v.under[0]);
          // An entry's keys sit two columns in, after "- "; anything deeper is a nested value.
          for (const x of v.under) {
            const item = indentOf(x) === itemIndent ? /^\s*-\s([\w-]+):(?:\s+(.*))?$/.exec(x) : null;
            const more = indentOf(x) === itemIndent + 2 ? /^\s*([\w-]+):(?:\s+(.*))?$/.exec(x) : null;
            const entry = include[include.length - 1];
            if (item && /^\s*- [^\s]/.test(x)) include.push({ [item[1]]: scalar(item[2] ?? '') });
            else if (more && entry && !(more[1] in entry)) entry[more[1]] = scalar(more[2] ?? '');
            else readable = false;
          }
          continue;
        }
        const vals = v.rest ? (v.rest.startsWith('[') ? flow(v.rest) : [UNREADABLE])
          : v.under.map((x) => (/^\s*-\s/.test(x) && indentOf(x) === indentOf(v.under[0]) ? scalar(x.replace(/^\s*-\s+/, '')) : UNREADABLE));
        if (!vals.length) readable = false;
        matrix[m[1]] = vals;
      }
    }
    const all = [matrix, ...include].flatMap(Object.values).flat();
    if (all.includes(UNREADABLE)) readable = false;
    // Every combination; a key defined somewhere in the matrix but not in a combination reads as
    // null there, as in Actions. An unreadable matrix is one empty combination, so any matrix key
    // a strict expression reads is unknown.
    let combos = [{}];
    // Actions refuses a matrix of more than 256 jobs, and every base combination is built below, so
    // the product is counted first: a few lines of values must not cost more time or memory than
    // that. An include entry may merge into a combination or add one, which is only known once
    // they are applied, so the entries are bounded on their own.
    if ((Object.keys(matrix).length ? Object.values(matrix).reduce((n, vs) => n * vs.length, 1) : 0) > MATRIX_MAX_JOBS || include.length > MATRIX_MAX_JOBS) readable = false;
    if (readable) {
      const keys = [...new Set([...Object.keys(matrix), ...include.flatMap(Object.keys)])];
      const hasBase = Object.keys(matrix).length > 0;
      const base = hasBase ? Object.entries(matrix).reduce((acc, [k, vs]) => acc.flatMap((c) => vs.map((v) => ({ ...c, [k]: v }))), [{}]) : include.length ? [] : [{}];
      // Whether an entry keeps a combination's original values. Two values that only a loose
      // comparison calls equal are a match this check cannot settle.
      const fits = (orig, inc) => Object.entries(inc).every(([k, v]) => {
        if (!(k in orig) || orig[k] === v) return true;
        if (String(orig[k]).toLowerCase() === String(v).toLowerCase() || (orig[k] !== null && v !== null && orig[k] !== '' && v !== '' && Number(orig[k]) === Number(v))) readable = false;
        return false;
      });
      const grown = base.map((orig) => ({ orig, cur: { ...orig } }));
      for (const inc of include) for (const g of grown) if (fits(g.orig, inc)) Object.assign(g.cur, inc);
      const raw = [...base, ...grown.map((g) => g.cur), ...include];
      const seen = new Set();
      combos = raw.map((c) => Object.fromEntries(keys.map((k) => [k, c[k] ?? null])))
        .filter((c) => { const s = JSON.stringify(c); return !seen.has(s) && seen.add(s); });
      if (!readable) combos = [{}];
    }
    return { id, cond, expr, labels, combos, hasRunsOn: ro !== null };
  });
}

/** How many runs-on keys a workflow has, anywhere: each must belong to a job jobsOf read. */
export function runsOnKeys(y) {
  return y.split('\n').filter((l) => !/^\s*#/.test(l) && /(^|[\s{,-])["']?runs-on["']?\s*:/.test(uncomment(l))).length;
}

/**
 * The triggers fleet-status.yml must have, exactly: each lane is computed on one of these events,
 * and workflow_run must be on completed, since a required check has its result only when its run
 * has finished. The workflows list is checked on its own.
 */
export const STATUS_TRIGGERS = [
  'on:',
  '  pull_request:',
  '    types: [ready_for_review, labeled, unlabeled]',
  '  pull_request_target:',
  '    types: [opened, reopened, closed, synchronize]',
  '  pull_request_review:',
  '    types: [submitted, edited, dismissed]',
  '  issue_comment:',
  '    types: [created, edited, deleted]',
  '  workflow_run:',
  '    workflows: <list>',
  '    types: [completed]',
];

/**
 * The triggers of a caller that has not moved yet: no pull_request_target, and a PR opening and
 * being pushed to on pull_request. Such a caller is held to the rules as they were, since the
 * rules above need the fleet-status script its next pin carries. It does not hear a fork PR open
 * or any PR close, so it may not ask for lanes per commit: its inputs are the earlier three, and
 * the script then computes each PR on its own. It goes once every caller has moved.
 */
export const EARLIER_TRIGGERS = [
  'on:',
  '  pull_request:',
  '    types: [opened, synchronize, reopened, ready_for_review, labeled, unlabeled]',
  ...STATUS_TRIGGERS.slice(5),
];

/** The status step's inputs, exactly, and the earlier caller's. */
export const STATUS_INPUTS = ['pr', 'head-repo', 'head-branch', 'per-commit', 'former-head'];
export const EARLIER_INPUTS = STATUS_INPUTS.slice(0, 3);
export const VERDICT_POST_NAME = 'Redline post';

/** The self-test's triggers, exactly: every PR that opens, updates or reopens with a workflow change. */
export const SELF_TEST_TRIGGERS = [
  'on:',
  '  pull_request:',
  '    types: [opened, synchronize, reopened, ready_for_review]',
  '    paths:',
  '      - .github/workflows/**',
];

/**
 * The self-test's triggers where it is a required check: the same events with no paths filter.
 * A required check that never reports holds the merge, and a paths filter means it never reports
 * on a PR that changes no workflow, so a repository that requires it runs it on every PR. The
 * check itself still runs in full every time: nothing in the job may skip it.
 */
export const SELF_TEST_TRIGGERS_EVERY_PR = SELF_TEST_TRIGGERS.slice(0, 3);

/**
 * A workflow's `on:` block as { trigger: [the lines under it, trimmed] }, read by structure: the
 * triggers are the keys at the indentation of the block's first line, whatever that width is, and
 * a trigger's lines are the deeper ones after it, or list items written flush with it, which YAML
 * reads as its value. Null when the block is not a mapping of bare `key:` lines (an inline or flow
 * form, a key with a value on its line, a line shallower than the first, a key twice).
 */
export function triggersOf(y) {
  if (!/^on:[ \t]*(#.*)?$/m.test(y)) return null;
  const lines = onBlock(y).split('\n').slice(1).map((l) => l.trimEnd()).filter((l) => l.trim() !== '');
  if (!lines.length) return null;
  const width = (l) => /^ */.exec(l)[0].length;
  const top = width(lines[0]);
  // No prototype: a trigger may be named anything, `__proto__` included, and is a key like any other.
  const out = Object.create(null);
  let key = null;
  for (const l of lines) {
    const w = width(l);
    const text = l.trim();
    if (w < top) return null;
    if (w === top && !text.startsWith('- ')) {
      const k = /^([\w-]+):$/.exec(text)?.[1];
      if (!k || Object.hasOwn(out, k)) return null;
      key = k;
      out[k] = [];
    } else {
      if (key === null) return null;
      out[key].push(text);
    }
  }
  return out;
}

/** The grants the status and backfill jobs hold, exactly: what the action reads, and statuses. */
export const STATUS_PERMISSIONS = ['contents: read', 'pull-requests: read', 'issues: read', 'checks: read', 'statuses: write'];

/** The grants under a workflow's first job-level `permissions:`, comments dropped. */
export function jobPermissions(y) {
  const m = /^ {4}permissions:\n((?: {6}.*\n?)*)/m.exec(y);
  return m ? m[1].split('\n').map((l) => uncomment(l)).filter(Boolean) : [];
}

/** A workflow's `on:` block as lines, comments and blank lines dropped and the workflows list elided. */
export function triggerLines(y) {
  const lines = y.split('\n');
  const start = lines.findIndex((l) => /^on:/.test(l));
  if (start < 0) return [];
  const out = [];
  for (let i = start; i < lines.length; i++) {
    const l = lines[i];
    if (i > start && /^\S/.test(l)) break;
    if (/^\s*(#.*)?$/.test(l)) continue;
    if (/^ {4}workflows:/.test(l)) {
      out.push('    workflows: <list>');
      while (i + 1 < lines.length && (/^ {5,}\S/.test(lines[i + 1]) || /^\s*(#.*)?$/.test(lines[i + 1]))) i++;
      continue;
    }
    out.push(/^ */.exec(l)[0] + uncomment(l));
  }
  return out;
}

/** `s` as a pattern that matches it literally: every character a RegExp reads as syntax is escaped. */
const reEscape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The keys of a job at two-space job indentation, in order, from its line to the next job or the end. */
export function jobKeysOf(y, id) {
  const m = new RegExp(`^ {2}${reEscape(id)}:\\n((?:(?! {2}\\S).*\\n?)*)`, 'm').exec(y);
  return m ? [...m[1].matchAll(/^ {4}([\w-]+):/gm)].map((k) => k[1]) : [];
}

/**
 * Whether a workflow's last job ends in a `steps:` block that is exactly one `- uses:` of `action`
 * at a full sha, whose only other key is `with:` holding exactly `inputs`, one line each.
 */
export function onlyStep(y, action, inputs) {
  const at = y.lastIndexOf('\n    steps:\n');
  if (at < 0) return false;
  const m = new RegExp(`^ {6}- uses: ${reEscape(action)}@[0-9a-f]{40}(?: #[^\\n]*)?\\n {8}with:\\n((?: {10}[\\w-]+: [^\\n]*\\n)+)\\s*$`)
    .exec(y.slice(at + '\n    steps:\n'.length));
  if (!m) return false;
  const keys = [...m[1].matchAll(/^ {10}([\w-]+):/gm)].map((k) => k[1]);
  return keys.length === inputs.length && inputs.every((k) => keys.includes(k));
}

/** The names in a workflow's `workflow_run: workflows: [...]`, or null when it has none. */
export function workflowRunList(y) {
  const m = /^  workflow_run:\s*\n\s+workflows:\s*\[([^\]]*)\]/m.exec(y);
  return m ? m[1].split(',').map((w) => w.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean) : null;
}

/** A workflow's `on:` block, comments dropped. */
export function onBlock(y) {
  const m = /^on:(.*)$/m.exec(y);
  if (!m) return '';
  const lines = [m[1]];
  for (const l of y.slice(m.index + m[0].length).split('\n').slice(1)) {
    if (/^[^\s#]/.test(l)) break;
    lines.push(l);
  }
  return lines.join('\n').replace(/#.*$/gm, '');
}

export const workflowName = (f, y) => (/^name:\s*(.+)$/m.exec(y)?.[1] ?? f).trim().replace(/^['"]|['"]$/g, '');

/** The workflows ([name, yaml]) that run on pull requests and that `list` does not name. */
export function misfits(list, workflows) {
  return workflows.filter(([name, y]) => /\bpull_request(_target)?\b/.test(onBlock(y)) && list !== null && !list.includes(name))
    .map(([name]) => name);
}

/** The job ids of a workflow. */
export const jobs = (y) => [...y.slice(Math.max(0, y.search(/^jobs:/m))).matchAll(/^  ([\w-]+):/gm)].map((m) => m[1]);

/** The `uses:` values of a workflow, in order. */
export const usesOf = (y) => [...y.matchAll(/^\s+(?:- )?uses:\s*(\S+)/gim)].map((m) => m[1]);

/** The block under the step that uses `action`, through its last more-indented line. */
function stepWith(y, action) {
  const at = new RegExp(`^(\\s+)(?:- )?uses: ${reEscape(action)}@[0-9a-f]{40}\\b.*\\n((?:\\1  .*\\n|\\s*\\n)*)`, 'm').exec(y);
  return at ? at[2] : null;
}

/** The status job's home repository and runner label, from its runs-on. */
export function homeOf(own) {
  const m = /^    runs-on: \$\{\{ github\.repository == '([\w.-]+\/[\w.-]+)' && fromJSON\('\["self-hosted","([\w.-]+)"\]'\) \|\| 'ubuntu-latest' \}\}$/m.exec(own);
  return m ? { home: m[1], label: m[2] } : null;
}

const readLf = (dir, f) => readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n');

/**
 * Every check on the workflows in `dir`, as [{ name, ok }].
 * @param {string} dir
 * @param {{ repoOnly?: string[], minOwn?: number }} [opts]
 */
export function checkCaller(dir, opts = {}) {
  const repoOnlyAllowed = opts.repoOnly ?? DEFAULT_REPO_ONLY;
  const minOwn = opts.minOwn ?? 1;
  const out = [];
  const check = (name, ok) => { out.push({ name, ok: Boolean(ok) }); };

  const files = readdirSync(dir).filter((x) => /\.ya?ml$/.test(x)).sort();
  if (!files.includes('fleet-status.yml')) {
    check('fleet-status.yml is here', false);
    return out;
  }
  // A workflow outside the YAML subset could be read here differently from how Actions reads it.
  for (const f of files) {
    const gaps = yamlGaps(readLf(dir, f));
    check(`${f}: is in the YAML subset this check reads${gaps.length ? ` (not line ${gaps.slice(0, 5).join(', ')})` : ''}`, gaps.length === 0);
  }
  const own = readLf(dir, 'fleet-status.yml');
  const beside = files.filter((f) => f !== 'fleet-status.yml').map((f) => { const y = readLf(dir, f); return { f, name: workflowName(f, y), y }; });
  const byName = (name) => beside.find((w) => w.name === name);

  // The refresh list and the triggers beside it.
  const list = workflowRunList(own);
  check('fleet-status.yml lists workflows to refresh on', (list ?? []).length > 0);
  // A caller is on the triggers above or, until its pin has moved, on the earlier ones; which it
  // is decides the rules below that differ.
  const triggers = triggerLines(own).join('\n');
  const earlier = triggers === EARLIER_TRIGGERS.join('\n');
  check('fleet-status.yml runs on exactly the events its lanes read, and on a listed run completing',
    earlier || triggers === STATUS_TRIGGERS.join('\n'));
  const missing = misfits(list, beside.map((w) => [w.name, w.y]));
  check(`the workflows that run on pull requests are all listed${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`, missing.length === 0);
  check('the status job accepts workflow_run events from pull_request and pull_request_target runs',
    /\["pull_request","pull_request_target"\]/.test(own));
  check('fleet-status.yml runs only the status job, on no dispatch', jobs(own).join() === 'status' && !/\bworkflow_dispatch\b/.test(onBlock(own)));

  // A burst of finishing workflows is one status run per PR branch, and no run is cancelled by a
  // newer one: a cancelled check run on the PR rolls up as a failure, and a workflow_run run need
  // not be cancelled either, since a superseded run is replaced while it waits for the group,
  // before it has a job, and a running one finishes; the waiting one corrects after it.
  const group = /\n  group: \$\{\{ (.+) \}\}\n/.exec(own)?.[1] ?? '';
  const cancel = uncomment(/\n  cancel-in-progress: (.+)\n/.exec(own)?.[1] ?? '').trim();
  const cancelExpr = /^\$\{\{ (.+) \}\}$/.exec(cancel)?.[1] ?? null;
  check('workflow_run runs share a group per PR branch and triggering event; every other run has its own', group === GROUP);
  let cancels;
  try {
    cancels = cancel === '' || cancel === 'false' ? false
      : cancelExpr === null ? true
        : ['pull_request', 'pull_request_target', 'pull_request_review', 'issue_comment', 'workflow_run'].some((event_name) => evalIf(cancelExpr, { github: { event_name } }));
  } catch { cancels = true; }
  check('no run is cancelled by a newer one (cancel-in-progress false, absent, or an expression false for every event)', !cancels);

  // Which events run the job, for a fork and for this repository.
  const where = homeOf(own);
  check('the status job runs on this repository\'s runners here and GitHub\'s in a fork repository', where !== null);
  const HOME = where?.home ?? 'askalf/unknown';
  const LABEL = `${HOME.split('/')[1]}-exec`;
  const statusLabel = where?.label ?? 'unknown';
  check(`the status job's runner label is the repository's own (${statusLabel}): ${LABEL} or ${STATUS_LABEL}`,
    statusLabel === LABEL || statusLabel === STATUS_LABEL);
  const FORKED = `contributor/${HOME.split('/')[1]}`;
  const cond = (/^    if: >-\n((?: {6}.*\n)+)/m.exec(own)?.[1] ?? '').split('\n').map((l) => l.trim()).join(' ').trim();
  check('the job has an if: to read', cond.length > 0);
  let readable = true;
  const runs = (github) => {
    try { return evalIf(cond, { github: { repository: HOME, ...github } }); } catch { readable = false; return false; }
  };
  const onPr = (event_name, headRepo) => runs({ event_name, event: { pull_request: { head: { repo: { full_name: headRepo } } } } });
  const onRun = (event, headRepo, prs) => runs({ event_name: 'workflow_run', event: { workflow_run: { event, head_repository: { full_name: headRepo }, pull_requests: prs } } });
  const onComment = (body, extra = {}) => runs({ event_name: 'issue_comment', event: { issue: { pull_request: { url: 'x' } }, comment: { body }, ...extra } });
  check('a fork\'s pull_request event does not run the job', !onPr('pull_request', FORKED));
  check('a fork\'s pull_request_review event does not run the job', !onPr('pull_request_review', FORKED));
  check('a same-repo pull_request and review run it', onPr('pull_request', HOME) && onPr('pull_request_review', HOME));
  // The lanes read one label, `verified` (fleet-status.mjs), so only that label changing runs the
  // job; every other label event is a status run that posts nothing new, and a Dependabot PR fires
  // two as it opens. A label the lanes come to read is added here and in the callers' if:.
  const onLabel = (action, name) => runs({ event_name: 'pull_request', event: { action, label: { name }, pull_request: { head: { repo: { full_name: HOME } } } } });
  check('the verified label added or removed runs it', onLabel('labeled', 'verified') && onLabel('unlabeled', 'verified'));
  check('any other label added or removed does not run it (the lanes read none)',
    !onLabel('labeled', 'dependencies') && !onLabel('unlabeled', 'dependencies') && !onLabel('labeled', ''));
  check('a verification comment on a PR runs it, fork or not; one on an issue does not',
    onComment('## Verification at abc1234\n\nPassed.')
    && !runs({ event_name: 'issue_comment', event: { issue: {}, comment: { body: '## Verification at abc1234' } } }));
  check('any other comment does not run it (a preview bot, a person)',
    !onComment('Deploying with Cloudflare Workers ... preview URL') && !onComment('lgtm') && !onComment(''));
  check('a comment edited away from a verification, or a deleted one, still runs it',
    onComment('never mind', { changes: { body: { from: '## Verification at abc1234' } } })
    && onComment('## Verification at abc1234', { action: 'deleted' }));
  check('a fork\'s CI finishing runs it, though the event lists no PR', onRun('pull_request', FORKED, []));
  check('a fork\'s pull_request_target run finishing runs it', onRun('pull_request_target', FORKED, []));
  if (earlier) {
    check('the review relay finishing on a fork runs it', onRun('pull_request_review', FORKED, []));
  } else {
    // GitHub files a fork PR's pull_request_review run under the base repository and lists no pull
    // request on it, so the fork cannot be told by the run's head repository: the empty list is
    // what marks it. The verdict post is a workflow_run run on the default branch, and lists none.
    check('the review relay finishing on a fork PR runs it: a run filed under this repository that lists no PR',
      onRun('pull_request_review', HOME, []));
    check('the verdict post finishing runs it: a workflow_run run that lists no PR', onRun('workflow_run', HOME, []));
    check('a dispatched run finishing does not', !onRun('workflow_dispatch', HOME, []));
    // The relay's run waits on an approval of an outside contributor's workflows; the verdict post
    // waits on none, so it is what moves a fork PR's review lane when the verdict is posted.
    check(`the verdict post, ${VERDICT_POST_NAME}, is here and listed`, Boolean(byName(VERDICT_POST_NAME)) && (list ?? []).includes(VERDICT_POST_NAME));
    // pull_request_target runs the default branch's workflow with a write token for every PR, a
    // fork's included, which the one pinned step makes safe. It is where a PR arriving at a head
    // (opened, reopened, pushed to) and leaving one (pushed to, closed) are heard: either changes
    // what the PRs at that head show, and a fork's own pull_request event cannot post.
    const onTarget = (action, headRepo) => runs({ event_name: 'pull_request_target', event: { action, pull_request: { head: { repo: { full_name: headRepo } } } } });
    check('a PR opening, reopening, being pushed to and closing run it, for a fork\'s PR and a same-repo PR',
      ['opened', 'reopened', 'closed', 'synchronize'].every((action) => onTarget(action, FORKED) && onTarget(action, HOME)));
  }
  check('the review relay finishing on a same-repo PR does not (its review event already ran)',
    !onRun('pull_request_review', HOME, [{ number: 7 }]));
  check('same-repo CI finishing runs it with a PR, not without',
    onRun('pull_request', HOME, [{ number: 7 }]) && !onRun('pull_request', HOME, []));
  check('a push or schedule run finishing does not', !onRun('push', HOME, []) && !onRun('schedule', FORKED, []));
  check('the if: is in the expression subset this check reads', readable);

  // The invariant that lets a fork run here: the job runs the pinned action and nothing else.
  const step = stepWith(own, STATUS_ACTION) ?? '';
  // The steps end the file and are exactly the one pinned step: a step-level if: could skip it,
  // and any other input could change what it posts (all-open ignores the PR it was given).
  // continue-on-error, strategy or a second if: at the job level could hide a failed post or skip it.
  check('the status job has only if, runs-on, timeout-minutes, permissions and steps',
    jobKeysOf(own, 'status').join() === 'if,runs-on,timeout-minutes,permissions,steps');
  // A token that cannot write statuses posts nothing; one that cannot read the PR, its comments or
  // its checks computes the lanes from nothing.
  check('the status token reads what the action reads and writes statuses, and nothing more',
    jobPermissions(own).join() === STATUS_PERMISSIONS.join() && /^permissions: \{\}$/m.test(own));
  const inputs = earlier ? EARLIER_INPUTS : STATUS_INPUTS;
  check(`the status job's one step is the pinned action with exactly ${inputs.join(', ')}, and no other key`,
    onlyStep(own, STATUS_ACTION, inputs));
  // The head a push moved the PR from is the event's own `before`; any other value would have the
  // script compute a head the event says nothing about.
  if (!earlier) {
    // Lanes per commit are right only where every arrival and departure is heard, which is what
    // the triggers above are; the two go together.
    check('the action computes lanes per commit', /^ {10}per-commit: 'true'$/m.test(step));
    check('the action gets the former head from the push event\'s before',
      /^ {10}former-head: \$\{\{ github\.event\.before \}\}$/m.test(step));
  }
  check(`the status job runs ${STATUS_ACTION} at a full commit sha, and no other action`,
    usesOf(own).length === 1 && new RegExp(`^${STATUS_ACTION}@[0-9a-f]{40}$`).test(usesOf(own)[0] ?? ''));
  check('the status job has no run step', !/^\s+(?:- )?run:/im.test(own));
  check('the fork path hands the action the head repo and branch',
    /^ {10}head-repo: \$\{\{ github\.event\.workflow_run\.head_repository\.full_name \}\}$/m.test(step)
    && /^ {10}head-branch: \$\{\{ github\.event\.workflow_run\.head_branch \}\}$/m.test(step));
  // Every other path needs the PR number: without it (and without a fork head) the script stops
  // with a usage error and posts nothing. The input is pinned to the one expression that reads it
  // from each event, since a constant or a lookalike would post one PR's lanes on another.
  check('the action gets the PR number from the pull_request, the comment\'s issue or the workflow_run',
    /^ {10}pr: \$\{\{ github\.event\.pull_request\.number \|\| github\.event\.issue\.number \|\| github\.event\.workflow_run\.pull_requests\[0\]\.number \}\}$/m.test(step));
  check('the status job posts: no dry-run', !/^\s+dry-run:/m.test(step));
  check('no step reads the PR head ref or sha', !/(pull_request\.head\.(ref|sha)|workflow_run\.head_sha)/.test(own));

  // The self-test.
  const self = byName(SELF_TEST_NAME);
  check('the self-test workflow is here', Boolean(self));
  check('the self-test workflow is listed', (list ?? []).includes(SELF_TEST_NAME));
  if (self) {
    const on = onBlock(self.y);
    check('the self-test runs on pull_request, and a dispatch, alone', /^\s+pull_request:/m.test(on)
      && !/\b(pull_request_target|pull_request_review|issue_comment|workflow_run|push|schedule)\b/.test(on));
    // Every PR that opens, updates or reopens with a workflow change runs it; no path is left out.
    // Dropping the paths filter runs it on every PR, which a required check needs.
    const selfTriggers = triggerLines(self.y).join('\n');
    check('the self-test runs on every PR that changes a workflow, or on every PR',
      selfTriggers === SELF_TEST_TRIGGERS.join('\n') || selfTriggers === SELF_TEST_TRIGGERS_EVERY_PR.join('\n'));
    check('the self-test job is named self-test', jobs(self.y).join() === 'self-test');
    check(`the self-test runs ${CHECK_ACTION} at a full commit sha`, usesOf(self.y).some((u) => new RegExp(`^${CHECK_ACTION}@[0-9a-f]{40}$`).test(u)));
    check('the self-test token reads contents alone', /^    permissions:\n      contents: read\n(?! {6})/m.test(self.y) && /^permissions: \{\}$/m.test(self.y));
    // Nothing may skip the check or swallow its failure: the job has no if: or continue-on-error
    // (its keys are exactly these), and its steps, which end the file, are exactly the checkout
    // and the pinned check, with no key but the inputs the check takes.
    check('the self-test job has only runs-on, timeout-minutes, permissions and steps', jobKeysOf(self.y, 'self-test').join() === 'runs-on,timeout-minutes,permissions,steps');
    const selfSteps = self.y.slice(self.y.lastIndexOf('\n    steps:\n') + '\n    steps:\n'.length);
    const pin = (a) => `${reEscape(a)}@[0-9a-f]{40}(?: #[^\\n]*)?\\n`;
    check('the self-test\'s steps are the checkout and the pinned check alone, with no if: or other key',
      self.y.includes('\n    steps:\n') && new RegExp(`^ {6}- uses: ${pin('askalf/ci/actions/checkout-with-retry')} {8}with:\\n {10}persist-credentials: false\\n\\n? {6}- uses: ${pin(CHECK_ACTION)}(?: {8}with:\\n(?: {10}(?:min-own-exprs: '?[0-9]+'?|repo-only: [^\\n]+)\\n){1,2})?\\s*$`).test(selfSteps));
  }

  // The backfill, where there is one.
  const backfill = beside.find((w) => w.f === 'fleet-status-backfill.yml');
  // Per commit there has to be one: it is the reconciliation, and a caller without it has nothing
  // to put a head right after an event that never arrived. Each PR on its own, it stays optional.
  if (!earlier) check('the backfill, fleet-status-backfill.yml, is here: a per-commit caller reconciles with it', Boolean(backfill));
  if (backfill) {
    const bstep = stepWith(backfill.y, STATUS_ACTION) ?? '';
    check('the backfill\'s token reads what the action reads and writes statuses, and nothing more',
      jobPermissions(backfill.y).join() === STATUS_PERMISSIONS.join());
    // Where the lanes are per commit, the backfill is also the reconciliation: GitHub does not
    // deliver every event (it can hold or drop a pull_request_target run), and a PR that arrived
    // at a head or left one unheard leaves the PRs there a status that is no longer theirs. A
    // scheduled run over every open PR is what attempts the repair, so the schedule asks for one
    // at least hourly: a list of minutes, every hour of every day. The two triggers may come in
    // either order. A per-commit backfill on a dispatch alone still passes, for the caller that
    // moved before this rule and whose pin has to reach it before it can add the schedule; that
    // allowance goes with EARLIER_TRIGGERS.
    // The block is read as structure, not as columns (triggersOf): a schedule written under
    // workflow_dispatch declares no scheduled event and is not taken for one, while any
    // indentation width, a cron list written flush with its key, and either quote are the same
    // workflow to GitHub and to this check.
    const btriggers = triggersOf(backfill.y);
    const dispatchAlone = btriggers !== null && Object.keys(btriggers).join() === 'workflow_dispatch' && btriggers.workflow_dispatch.length === 0;
    const scheduled = btriggers !== null && Object.keys(btriggers).sort().join() === 'schedule,workflow_dispatch'
      && btriggers.workflow_dispatch.length === 0 && btriggers.schedule.length === 1;
    const cronOf = scheduled ? /^- cron:[ \t]+(?:'([^']*)'|"([^"\\]*)")$/.exec(btriggers.schedule[0]) : null;
    const expr = cronOf ? cronOf[1] ?? cronOf[2] : null;
    if (earlier) {
      check('the backfill runs on a dispatch alone', dispatchAlone);
    } else {
      check('the backfill runs on a schedule, at least hourly, and on a dispatch, or on a dispatch alone, and on nothing else',
        dispatchAlone || (expr !== null && /^[0-5]?[0-9](?:,[0-5]?[0-9])* \* \* \* \*$/.test(expr)));
      // One writer on an older pin would ignore per-commit and compute each PR alone.
      check('the backfill and the status job pin the action at the same commit',
        usesOf(backfill.y).length === 1 && usesOf(backfill.y)[0] === usesOf(own)[0]);
    }
    check(`the backfill runs ${STATUS_ACTION} over every open PR, and nothing else`,
      usesOf(backfill.y).length === 1 && /^ {10}all-open: (?:'true'|"true"|true)$/m.test(bstep) && !/^\s+(?:- )?run:/im.test(backfill.y));
    check('the backfill is one job with only runs-on, timeout-minutes, permissions and steps',
      jobs(backfill.y).length === 1 && jobKeysOf(backfill.y, jobs(backfill.y)[0]).join() === 'runs-on,timeout-minutes,permissions,steps');
    // The backfill writes the same statuses the status job does, so it reports the same way: per
    // commit where the caller hears every arrival and departure, each PR on its own where it does
    // not. A backfill that computed each PR alone beside a per-commit status job would turn a head
    // an unapproved PR shares green, with no event to put it back.
    if (earlier) {
      check('the backfill\'s one step is the pinned action with all-open alone, and no other key',
        onlyStep(backfill.y, STATUS_ACTION, ['all-open']));
    } else {
      check('the backfill\'s one step is the pinned action with all-open and per-commit, and no other key',
        onlyStep(backfill.y, STATUS_ACTION, ['all-open', 'per-commit']));
      check('the backfill computes lanes per commit, as the status job does', /^ {10}per-commit: 'true'$/m.test(bstep));
    }
  }

  // runs-on: our own code on our runners, code nobody here wrote never, a fork repository never.
  // Each job's runs-on is read with that job's own if:, in every form a job can write it.
  const NAME = HOME.split('/')[1];
  const hostedLabel = (l) => /^(ubuntu|windows|macos)-[\w.-]+$/.test(l);
  const ourLabel = (l) => l.startsWith(`${NAME}-`);
  // The fleet status row runs the status and backfill jobs alone, whatever else a repository lists
  // as never running PR code: a release or deploy job keeps its exec row. It is read before the
  // name prefix, so a repository whose name is the label's first word gets no other way in.
  const allowed = (l, f) => (l === STATUS_LABEL ? DEFAULT_REPO_ONLY.includes(f)
    : hostedLabel(l) || l === 'self-hosted' || ourLabel(l));
  const ownExprs = [];
  const repoOnly = [];
  const literal = [];
  const foreign = [];
  // A fork's PR may come from any repository but this one and any author, maintainers included; a
  // fork repository is any repository but this one; a same-repo PR's author is anyone but Dependabot,
  // which has its own scenario.
  const FORK_REPO = new Other([HOME], { repo: true });
  const ANYONE = new Other();
  const NOT_DEPENDABOT = new Other(['dependabot[bot]']);
  // What a runs-on expression gives, as labels: a string is one, an array of strings is each;
  // anything else, or an expression that reads a context or matrix key this check does not
  // supply, is UNREADABLE.
  const labelsOf = (e, github, repository, matrix) => {
    let v;
    try { v = evalExpr(e, { github: { repository, ...github }, matrix }, { strict: true, trusted: TRUSTED_PR_PATHS }); } catch { return [UNREADABLE]; }
    if (typeof v === 'string' && v !== '') return [v];
    if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) return v;
    return [UNREADABLE];
  };
  // One hosted label is GitHub's runner by that name; anything else is ours (or unreadable).
  const runner = (e, github, repository = HOME, matrix = {}) => {
    const ls = labelsOf(e, github, repository, matrix);
    if (ls.includes(UNREADABLE)) return 'unreadable';
    return ls.length === 1 && hostedLabel(ls[0]) ? ls[0] : 'ours';
  };
  const prFrom = (event_name, headRepo, login = NOT_DEPENDABOT) =>
    ({ event_name, event: { pull_request: { head: { repo: { full_name: headRepo } }, user: { login } } } });
  const forkPr = (event_name) => prFrom(event_name, FORK_REPO, ANYONE);
  const EVENTS = ['push', 'schedule', 'workflow_dispatch'].map((event_name) => ({ event_name, event: {} }));
  // Every event an expression is read under, here and in a fork repository.
  const SCENARIOS = [
    ...EVENTS.map((g) => [g, HOME]), ...EVENTS.map((g) => [g, FORK_REPO]),
    ...['pull_request', 'pull_request_review', 'pull_request_target'].flatMap((ev) => [[prFrom(ev, HOME), HOME], [forkPr(ev), HOME]]),
    [prFrom('pull_request', HOME, 'dependabot[bot]'), HOME], [forkPr('pull_request'), FORK_REPO],
  ];
  for (const f of files) {
    const y = readLf(dir, f);
    // A called workflow runs on whatever event its caller ran on, pull requests included.
    const onPrs = /\bpull_request(_target|_review)?\b|\bworkflow_call\b/.test(onBlock(y));
    const js = jobsOf(y);
    // A runs-on this check did not read is a runner it cannot vouch for.
    check(`${f}: every runs-on is in a job this check reads`,
      !js.some((j) => j.id === UNREADABLE) && runsOnKeys(y) === js.filter((j) => j.hasRunsOn).length);
    for (const job of js) {
      if (!job.hasRunsOn) continue;
      const at = `${f} ${job.id}`;
      if (job.expr === null || job.expr === UNREADABLE) {
        const labels = job.expr === null ? job.labels : [UNREADABLE];
        for (const l of labels) if (!allowed(l, f)) foreign.push(`${at}: ${l}`);
        if (!labels.every(hostedLabel) && !labels.includes(UNREADABLE)) literal.push({ at, job, onPrs });
        continue;
      }
      // Each matrix combination is its own job to Actions, so each is held to the rules alone.
      const cs = job.combos;
      const per = cs.map((c) => [...new Set(SCENARIOS.flatMap(([g, repo]) => labelsOf(job.expr, g, repo, c)))]);
      for (const l of new Set(per.flat())) if (!allowed(l, f)) foreign.push(`${at}: ${l}`);
      if (per.flat().includes(UNREADABLE)) continue;
      const ours = cs.filter((_, i) => !per[i].every(hostedLabel));
      if (!ours.length) continue;
      const entry = { f, at, e: job.expr, cs: ours, all: cs };
      if (ours.every((c) => hostedLabel(runner(job.expr, forkPr('pull_request'), HOME, c)))) ownExprs.push(entry);
      else repoOnly.push(entry);
    }
  }
  check(`every runs-on names only GitHub's runners, self-hosted, or this repository's own${foreign.length ? ` (not: ${foreign.join('; ')})` : ''}`, foreign.length === 0);
  check(`the own-code runs-on expression is in use (at least ${minOwn})`, ownExprs.length >= minOwn);
  if (files.includes('codeql.yml')) {
    // CodeQL sizes itself to the machine, and every repository's exec runners share one host.
    const codeql = jobsOf(readLf(dir, 'codeql.yml')).filter((j) => j.hasRunsOn);
    check('CodeQL runs on GitHub\'s runners', codeql.length > 0 && codeql.every((j) => j.expr === null && j.labels.length > 0 && j.labels.every(hostedLabel)));
  }
  // `cs` is each combination that can land on our runners; every check holds for each of them.
  const hosted = (r) => hostedLabel(r);
  for (const { at: f, e, cs, all } of ownExprs) {
    const each = (fn) => cs.every(fn);
    check(`${f}: a fork's pull_request runs on GitHub's runners`, each((c) => hosted(runner(e, forkPr('pull_request'), HOME, c))));
    check(`${f}: a fork's pull_request_review runs on GitHub's runners`, each((c) => hosted(runner(e, forkPr('pull_request_review'), HOME, c))));
    check(`${f}: a fork's pull_request_target runs on GitHub's runners`, each((c) => hosted(runner(e, forkPr('pull_request_target'), HOME, c))));
    check(`${f}: a Dependabot PR runs on GitHub's runners`, each((c) => hosted(runner(e, prFrom('pull_request', HOME, 'dependabot[bot]'), HOME, c))));
    check(`${f}: a same-repo PR runs on ours`, each((c) => runner(e, prFrom('pull_request', HOME), HOME, c) === 'ours'));
    check(`${f}: a push, schedule or dispatch runs on ours`, each((c) => EVENTS.every((ev) => runner(e, ev, HOME, c) === 'ours')));
    check(`${f}: in a fork repository every event runs on GitHub's runners`,
      each((c) => [...EVENTS, forkPr('pull_request')].every((ev) => hosted(runner(e, ev, FORK_REPO, c)))));
    check(`${f}: the expression names exactly our label`, e.includes(`fromJSON('["self-hosted","${LABEL}"]')`));
    const other = all.filter((c) => /^(windows|macos)-/.test(c.os ?? ''));
    if (e.includes('matrix.os') && other.length) {
      check(`${f}: Windows and macOS entries keep their own runners, here and in a fork repository`,
        other.every((c) => runner(e, prFrom('pull_request', HOME), HOME, c) === c.os
          && runner(e, EVENTS[0], HOME, c) === c.os && runner(e, EVENTS[0], FORK_REPO, c) === c.os));
    }
  }
  for (const { f, at, e, cs } of repoOnly) {
    check(`${at}: every event here runs on ours`, cs.every((c) => [...EVENTS, forkPr('pull_request')].every((ev) => runner(e, ev, HOME, c) === 'ours')));
    check(`${at}: in a fork repository it runs on GitHub's runners`, cs.every((c) => EVENTS.every((ev) => hosted(runner(e, ev, FORK_REPO, c)))));
    check(`${at}: only a job that never runs PR code uses it`, repoOnlyAllowed.includes(f));
  }
  // A literal self-hosted runs-on has no fallback, so the job's own if: is what keeps code nobody
  // here wrote off our runners: on a workflow that runs on pull requests, a fork's PR and a
  // Dependabot PR must not run it; anywhere, a fork repository's pushes and schedules must not.
  for (const { at, job, onPrs } of literal) {
    let readable = true;
    const runsFor = (github, repository = HOME) => {
      // Runs unless its if: is false whatever the sender chose: UNKNOWN runs.
      try { return condOf(job.cond, { github: { repository, ...github } }) !== false; } catch { readable = false; return true; }
    };
    const kept = job.cond !== ''
      && (!onPrs || (!runsFor(forkPr('pull_request')) && !runsFor(forkPr('pull_request_review'))
        && !runsFor(forkPr('pull_request_target')) && !runsFor(prFrom('pull_request', HOME, 'dependabot[bot]'))))
      && ['push', 'schedule'].every((event_name) => !runsFor({ event_name, event: {} }, FORK_REPO));
    check(`${at}: a literal self-hosted job's if: keeps forks${onPrs ? ', fork PRs and Dependabot PRs' : ''} off our runners`, kept && readable);
  }

  // The review relay.
  const relay = beside.find((w) => w.f === 'fleet-review-relay.yml')?.y ?? '';
  check('the review relay is listed in workflow_run', /^name: Fleet review relay$/m.test(relay) && (list ?? []).includes(RELAY_NAME));
  // A relay that misses submitted, edited or dismissed leaves the review lane stale on that event.
  check('the review relay fires on every review submitted, edited or dismissed, and on nothing else',
    /^on:\n {2}pull_request_review:\n {4}types: \[submitted, edited, dismissed\]\n\npermissions: \{\}$/m.test(relay)
    && (relay.match(/^on:/gm) ?? []).length === 1);
  check('the review relay has no token and runs no action or checkout', /^permissions: \{\}$/m.test(relay) && !/\buses:/.test(relay));
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] ?? '.github/workflows';
  if (!existsSync(dir)) { console.error(`no ${dir}`); process.exit(2); }
  const repoOnly = process.env.FS_REPO_ONLY ? process.env.FS_REPO_ONLY.split(/\s+/).filter(Boolean) : undefined;
  const minOwn = process.env.FS_MIN_OWN ? Number(process.env.FS_MIN_OWN) : undefined;
  if (minOwn !== undefined && !Number.isInteger(minOwn)) { console.error(`FS_MIN_OWN is not a whole number: ${process.env.FS_MIN_OWN}`); process.exit(2); }
  const results = checkCaller(dir, { repoOnly, minOwn });
  for (const r of results) console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${r.name}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n  ${results.length - failed} pass, ${failed} fail`);
  if (failed) process.exit(1);
}
