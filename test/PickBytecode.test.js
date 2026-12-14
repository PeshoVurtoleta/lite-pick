/**
 * @zakkster/lite-pick -- bytecode size of the 16 pick / _pick* bodies listed in TABLE (unit BC). NOT gated here: the
 * pickFrom doors, the helpers a pick calls (_draw, Prng#nextBelow) and WeightedRandom's cold _sparsePick.
 *
 *     node --test test/PickBytecode.test.js
 *
 * Tier: DETERMINISTIC. Nothing here is timed: no clock, no node_modules, no shell. The method is the
 * lite-loglogn XftBytecode / RoaringBytecode one: V8 prints `Bytecode length` for a function when it
 * compiles it, and it compiles lazily, so a body is printed only if the driver calls it.
 *
 * PROBE  one child per row of TABLE: `node --print-bytecode --print-bytecode-filter=<method>` on DRIVER
 *        (`--input-type=module -e`), which imports the Pick.js it is handed, constructs exactly ONE balancer
 *        class in ONE tie mode, makes 256 picks with dispatch feedback and prints a done marker. Method names
 *        collide (`pick` on every class, `_pickRandom` on three, `_pickSlot` on two), so a printed header is
 *        attributed by its first source position: it must lie inside the span of the row's OWNER class, from
 *        `export class <Owner> ` to the next `export class` (or EOF).
 * VERDICT  ONE function, judge(), reads every probe, live row or control. It FAILS CLOSED: a row is measured
 *        only with exit 0, the done marker (naming the class and tie mode asked for), EXACTLY ONE bytecode
 *        header, carrying that method name, a length that parses, and a first source position inside the
 *        owner's span. Missing / ambiguous / out of span / no marker / no class marker = FAIL, never a skip.
 *        A header prints its function's name twice, `<name> (0x... <SharedFunctionInfo <name>>)]`, and V8 has
 *        printed two shapes of it: both names (node v26.8.2, V8 14.6), and an EMPTY leading name with the
 *        name only in the tail (node v18.20.8, V8 10.2: the ten `pick` rows of TABLE; its six `_pick*` rows
 *        print both names, why is not known). So the name judged is the tail's; a non-empty leading name
 *        that differs from it, or a header with no `<SharedFunctionInfo ...>` tail, makes the whole listing
 *        unreadable = FAIL. The shape decides, never the Node version.
 *
 * Assertion 1 (BC-2, every Node): each body <= V8's `--max-inlined-bytecode-size`, parsed from this Node's
 *        `node --v8-options` (no parse = FAIL). PeakEwmaBalancer#_pickAt is the ONE listed exception: it
 *        must be OVER the limit (the docs say it is not TurboFan-inlinable; a flip must update them).
 * Assertion 2 (BC-3, Node v26.8.2 only): each length equals its literal in TABLE (cut 2026-11-03 on
 *        node v26.8.2, Pick.js sha256 66302491; re-measured unchanged 2026-12-08 on sha256 226e16aa
 *        (unit TS); BoundedLoadBalancer#_pickSlot re-pinned 275 -> 306 on 2026-12-14, Pick.js sha256 1d08d385
 *        (the displaced count moved to the exits), the other 15 unchanged). Growth or shrink = FAIL: re-pin
 *        deliberately. On any other Node it is a VISIBLE skip naming the running version (bytecode is a
 *        V8-version fact); assertion 1 still runs there.
 * Platform (BC-5): one child, awaited first, asks this Node to print the bytecode of a function of its own. If it
 *        runs to its marker and prints none, every child-backed test is a VISIBLE skip with that reason
 *        (never a pass); if that child fails, they FAIL.
 * CI tie (CI-1, every Node and OS, no child, no skip): the pins of assertion 2 only assert on Node v26.8.2,
 *        so a hosted leg must RUN that Node: job `pins-node26` of .github/workflows/ci.yml. One row reads
 *        ci.yml, isolates that job (its header to the next top-level job key) and FAILS unless its ONE
 *        setup-node node-version is PIN_NODE without the "v", it runs `npm test`, a `node --test` line (the
 *        "pins ran, 0 skipped" step) names this file, and a `grep` line on `skipped 0$` checks that none
 *        was skipped. A missing ci.yml or job is a FAIL, never a skip. A Node bump re-measures and re-pins
 *        TABLE, PIN_NODE and that job in the same commit.
 *
 * MUST-FAIL controls (each its own test, each judged by the same judge() / limitVerdict() / pinVerdict()):
 *   (1a) PAD1    a temp copy of Pick.js with ONE `void this._cap;` in NqBalancer#_pickRandom: same picks,
 *                within the limit, off its pin.
 *   (1b) PADBIG  the same with 128 of them: same picks, over the limit.
 *   (2) NOMARKER a copy that still loads and still prints the body, but without `export class NqBalancer `:
 *                no span to attribute it to -> FAIL (no vacuous pass).
 *   (3) WRONGNAME a method name the driven class never compiles -> no header -> FAIL.
 *   (4) NODONE   a driver that prints the body but not the done marker -> FAIL.
 *   (5) SPAN     SedBalancer#_pickRandom offered as LeastConnBalancer's -> out of span -> FAIL.
 *   (6) BOTH     a driver that also runs a second class -> two headers -> ambiguous -> FAIL.
 *   (7) CI-1     a typed workflow text through the same ciTie(): the job on another Node version, the job
 *                absent, no `npm test`, this file not named, no 0-skipped check -> a named FAIL each (no child).
 *   plus parser / verdict unit rows (no child).
 *
 * Temp copies are `.mjs` files in an mkdtemp dir (removed after the run); the suite never writes the repo.
 * Children run at most CAP at a time, each with its own SIGKILL timeout.
 *
 * MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const T = { timeout: 120000 };
const CHILD_MS = 60000;
const CAP = 8;
const PIN_NODE = 'v26.8.2';
const PINNED = process.version === PIN_NODE;
const SRC_PATH = fileURLToPath(new URL('../Pick.js', import.meta.url));
const SRC_URL = pathToFileURL(SRC_PATH).href;
const SRC = readFileSync(SRC_PATH, 'utf8');
const HEAD = '[generated bytecode for function: ';
const OVER_MSG = 'the docs say _pickAt is not TurboFan-inlinable; update them if this flips';

// [class the driver constructs, tie mode, method, pinned length in B on PIN_NODE, owner class]. The owner is
// the class whose text holds the body: it differs from the constructed class only for an inherited body
// (BoundedLoadBalancer inherits ConsistentHashBalancer's pick(keyHash) and overrides _pickSlot).
const TABLE = [
    ['RoundRobinBalancer', 'none', 'pick', 89, 'RoundRobinBalancer'],
    ['SmoothWRRBalancer', 'none', 'pick', 141, 'SmoothWRRBalancer'],
    ['P2cBalancer', 'none', 'pick', 138, 'P2cBalancer'],
    ['LeastConnBalancer', 'rotate', 'pick', 184, 'LeastConnBalancer'],
    ['LeastConnBalancer', 'random', '_pickRandom', 225, 'LeastConnBalancer'],
    ['SedBalancer', 'rotate', 'pick', 234, 'SedBalancer'],
    ['SedBalancer', 'random', '_pickRandom', 248, 'SedBalancer'],
    ['NqBalancer', 'rotate', 'pick', 284, 'NqBalancer'],
    ['NqBalancer', 'random', '_pickRandom', 336, 'NqBalancer'],
    ['WeightedRandomBalancer', 'none', 'pick', 177, 'WeightedRandomBalancer'],
    ['ConsistentHashBalancer', 'none', 'pick', 25, 'ConsistentHashBalancer'],
    ['ConsistentHashBalancer', 'none', '_pickSlot', 144, 'ConsistentHashBalancer'],
    ['BoundedLoadBalancer', 'none', 'pick', 25, 'ConsistentHashBalancer'],
    ['BoundedLoadBalancer', 'none', '_pickSlot', 306, 'BoundedLoadBalancer'],
    ['PeakEwmaBalancer', 'none', 'pick', 27, 'PeakEwmaBalancer'],
    ['PeakEwmaBalancer', 'none', '_pickAt', 576, 'PeakEwmaBalancer'],
];
// The ONE body documented OVER the inlining limit (BC-2).
const OVER_ID = 'PeakEwmaBalancer#_pickAt';
// Declared in an exported class but not a hot body: the abstract base throws.
const NOT_HOT = ['BalancerBase#pick'];

function mkRow(cls, ties, method, pin, owner) {
    return { cls, ties, method, pin, owner, id: cls + '#' + method + (ties === 'none' ? '' : ' [' + ties + ']') };
}
const ROWS = TABLE.map((r) => mkRow(r[0], r[1], r[2], r[3], r[4]));
const NQ_RANDOM = ROWS.findIndex((r) => r.id === 'NqBalancer#_pickRandom [random]');
const RR_PICK = ROWS.findIndex((r) => r.id === 'RoundRobinBalancer#pick');

const DONE = /^pick-bytecode-driver done cls=(\w+) ties=(\w+) own=([01]) acc=(\d+)$/m;
const CAPABILITY_DONE = /^pick-bytecode-capability done$/m;
const CAPABILITY_FN = 'pickBytecodeCapability';
const CAPABILITY_SRC = 'function ' + CAPABILITY_FN + '(a) { return a + 1; }\n' +
    'if (' + CAPABILITY_FN + '(1) !== 2) throw new Error("capability");\n' +
    'process.stdout.write("pick-bytecode-capability done\\n");\n';

// The child workload. argv: [1] module URL, [2] class, [3] tie mode ('none' for a class without one),
// [4] '-' | 'nodone' (no done marker) | 'also:<Class>:<ties>' (a second class: the ambiguity control).
const DRIVER = `
const P = await import(process.argv[1]);
const N = 16;
function run(name, mode) {
    const el = new Uint8Array(N).fill(1), inf = new Uint32Array(N), wt = new Uint32Array(N);
    for (let i = 0; i < N; i++) wt[i] = 1 + (i & 1);
    const tie = name === 'LeastConnBalancer' || name === 'SedBalancer' || name === 'NqBalancer';
    if (tie !== (mode === 'rotate' || mode === 'random')) throw new Error('driver: ties ' + mode + ' does not apply to ' + name);
    const o = { ties: mode, seed: 7 };
    let b;
    if (name === 'RoundRobinBalancer') b = new P.RoundRobinBalancer(N, el);
    else if (name === 'SmoothWRRBalancer') b = new P.SmoothWRRBalancer(N, el, wt);
    else if (name === 'P2cBalancer') b = new P.P2cBalancer(N, el, inf);
    else if (name === 'LeastConnBalancer') b = new P.LeastConnBalancer(N, el, inf, o);
    else if (name === 'SedBalancer') b = new P.SedBalancer(N, el, inf, wt, o);
    else if (name === 'NqBalancer') b = new P.NqBalancer(N, el, inf, wt, o);
    else if (name === 'WeightedRandomBalancer') b = new P.WeightedRandomBalancer(N, el, wt);
    else if (name === 'ConsistentHashBalancer') b = new P.ConsistentHashBalancer(N, el, null, 251);
    else if (name === 'BoundedLoadBalancer') b = new P.BoundedLoadBalancer(N, el, inf, 0.25, null, 251);
    else if (name === 'PeakEwmaBalancer') b = new P.PeakEwmaBalancer(N, el, inf, 1e9);
    else throw new Error('driver: unknown class ' + name);
    let acc = 0;
    for (let i = 0; i < 256; i++) {
        // the one argument: a nanosecond clock for PeakEWMA, a key hash for the two keyed classes, ignored by the rest
        const k = name === 'PeakEwmaBalancer' ? 1000000 + i * 1000 : Math.imul(i, 0x9e3779b1) >>> 0;
        const j = b.pick(k);
        if (!(Number.isInteger(j) && j >= 0 && j < N)) throw new Error('driver: ' + name + ' pick ' + i + ' returned ' + j);
        inf[j] += 1;
        if (name === 'BoundedLoadBalancer') b.note(j, 1);
        if (name === 'PeakEwmaBalancer') b.recordRtt(j, 1000 + (i & 7) * 100, k);
        acc = (Math.imul(acc, 31) + j) | 0;
    }
    return { own: Object.prototype.hasOwnProperty.call(b, 'pick') ? 1 : 0, acc: acc >>> 0 };
}
const r = run(process.argv[2], process.argv[3]);
const extra = process.argv[4];
if (extra.startsWith('also:')) run(extra.split(':')[1], extra.split(':')[2]);
else if (extra !== '-' && extra !== 'nodone') throw new Error('driver: unknown extra ' + extra);
if (extra !== 'nodone') {
    process.stdout.write('pick-bytecode-driver done cls=' + process.argv[2] + ' ties=' + process.argv[3] +
        ' own=' + r.own + ' acc=' + r.acc + '\\n');
}
`;

// --- helpers (pure; unit-tested below) ------------------------------------------

/** [start, end) of `export class <cls> ` up to the next `export class` (or EOF); null if missing or doubled. */
function spanOf(text, cls) {
    const marker = '\nexport class ' + cls + ' ';
    const a = text.indexOf(marker);
    if (a < 0 || text.indexOf(marker, a + 1) >= 0) return null;
    const b = text.indexOf('\nexport class ', a + 1);
    return [a + 1, b < 0 ? text.length : b + 1];
}

/**
 * Every header as { name, len, pos }; null (unreadable) if ANY header lacks a length, a first source position
 * or its `<SharedFunctionInfo NAME>` tail, or prints two different names. A header carries its name twice,
 * `<leading> (0x... <SharedFunctionInfo <tail>>)]`: `name` is the tail, and a non-empty leading token must
 * equal it. An empty leading token with a named tail is the shape V8 10.2 printed for the ten `pick` rows;
 * both empty (the tail prints as `<SharedFunctionInfo>`) is an anonymous function: name ''.
 */
function parseHeaders(text) {
    const blocks = text.split(HEAD);
    const out = [];
    for (let i = 1; i < blocks.length; i++) {
        const h = /^(\S*) ([^\]\n]*)\]\s*\nBytecode length: (\d+)\n/.exec(blocks[i]);
        const p = /^\s*(\d+) S> /m.exec(blocks[i]);
        if (h === null || p === null) return null;
        const s = /^\(\S+ <SharedFunctionInfo(?: ([^ >]+))?>\)$/.exec(h[2]);
        if (s === null) return null;
        const tail = s[1] === undefined ? '' : s[1];
        if (h[1] !== '' && h[1] !== tail) return null;
        out.push({ name: tail, len: Number(h[3]), pos: Number(p[1]) });
    }
    return out;
}

/**
 * The verdict of ONE probe: { ok, why, len, pos, acc }. `res` is a child result { error, stdout }, `row` the
 * probed row, `text` the source the child loaded. ok only as the file header says; else len is NaN and `why`
 * names the first defect.
 */
function judge(res, row, text) {
    const bad = (why) => ({ ok: false, why: row.id + ': ' + why, len: NaN, pos: NaN, acc: NaN });
    const span = spanOf(text, row.owner);
    if (span === null) return bad('class marker `export class ' + row.owner + ' ` missing or doubled in the source');
    if (res === null || typeof res !== 'object') return bad('no child result');
    if (res.error !== null) return bad('child failed: ' + res.error);
    const out = String(res.stdout).replace(/\r\n/g, '\n');
    const d = DONE.exec(out);
    if (d === null) return bad('the driver did not print its done marker');
    if (d[1] !== row.cls || d[2] !== row.ties) return bad('the done marker names ' + d[1] + ' / ' + d[2]);
    if (Number(d[3]) !== (row.ties === 'random' ? 1 : 0)) return bad('own-pick flag ' + d[3] + ' does not fit ties ' + row.ties);
    const heads = parseHeaders(out);
    if (heads === null) {
        return bad('a bytecode header without a length or a first source position, without its <SharedFunctionInfo NAME> tail, ' +
            'or with two different names');
    }
    if (heads.length === 0) return bad('no bytecode header for ' + row.method + ' (never compiled, or no such method)');
    if (heads.length !== 1) return bad('ambiguous: ' + heads.length + ' bytecode headers for ' + row.method);
    const h = heads[0];
    if (h.name !== row.method) return bad('the header names ' + h.name + ', not ' + row.method);
    if (!(Number.isInteger(h.len) && h.len > 0 && Number.isInteger(h.pos))) return bad('the length does not parse');
    if (!(h.pos >= span[0] && h.pos < span[1])) {
        return bad('out of span: source position ' + h.pos + ' is outside ' + row.owner + ' [' + span[0] + ', ' + span[1] + ')');
    }
    return { ok: true, why: '', len: h.len, pos: h.pos, acc: Number(d[4]) };
}

/** Assertion 1 for one body: '' when it holds, else the failure message (fail closed on NaN). */
function limitVerdict(id, len, limit) {
    if (!(Number.isInteger(limit) && limit > 0)) return id + ': V8 --max-inlined-bytecode-size did not parse';
    if (!(Number.isInteger(len) && len > 0)) return id + ': no measured length';
    if (id === OVER_ID) return len > limit ? '' : id + ' is ' + len + ' B, within the limit ' + limit + ' B: ' + OVER_MSG;
    return len <= limit ? '' : id + ' is ' + len + ' B, over V8 --max-inlined-bytecode-size ' + limit + ' B';
}

/** Assertion 2 for one body: '' when len is the pin, else the failure message (fail closed on NaN). */
function pinVerdict(id, len, pin) {
    if (!(Number.isInteger(pin) && pin > 0)) return id + ': no pin';
    if (!(Number.isInteger(len) && len > 0)) return id + ': no measured length (pinned ' + pin + ' B): re-pin deliberately';
    if (len === pin) return '';
    return id + ' is ' + len + ' B, pinned ' + pin + ' B (' + (len > pin ? 'growth' : 'shrink') + ' of ' +
        Math.abs(len - pin) + ' B): re-pin deliberately';
}

/**
 * The default of --max-inlined-bytecode-size in a `node --v8-options` dump (both spellings V8 has printed:
 * `default: --max-inlined-bytecode-size=460` and `default: 460`); NaN unless EXACTLY ONE such flag block.
 */
function parseLimit(text) {
    const re = /^[ \t]*--max-inlined-bytecode-size \([^\n]*\)[ \t]*\n[ \t]*type: int[ \t]+default: (?:--max-inlined-bytecode-size=)?(\d+)[ \t]*$/gm;
    const lf = String(text).replace(/\r\n/g, '\n');
    const hits = [];
    let m;
    while ((m = re.exec(lf)) !== null) hits.push(Number(m[1]));
    return hits.length === 1 && Number.isInteger(hits[0]) && hits[0] > 0 ? hits[0] : NaN;
}

/** The capability child's verdict: { state: 'yes' | 'no' | 'broken', why }. */
function capability(res) {
    if (res === null || typeof res !== 'object' || res.error !== null) {
        return { state: 'broken', why: 'the --print-bytecode capability child failed: ' + (res && res.error) };
    }
    const out = String(res.stdout).replace(/\r\n/g, '\n');
    if (!CAPABILITY_DONE.test(out)) return { state: 'broken', why: 'the --print-bytecode capability child did not reach its marker' };
    const heads = parseHeaders(out);
    if (heads !== null && heads.length === 1 && heads[0].name === CAPABILITY_FN && heads[0].len > 0) return { state: 'yes', why: '' };
    if (heads !== null && heads.length === 0) {
        return { state: 'no', why: '--print-bytecode printed no bytecode on ' + process.platform + ' ' + process.version +
            ': nothing was measured (a skip, not a pass)' };
    }
    return { state: 'broken', why: 'the --print-bytecode capability child printed an unreadable listing' };
}

/** `text` with `insert` placed right after the ONE `anchor` inside class `cls`; null unless exactly one. */
function insertIn(text, cls, anchor, insert) {
    const span = spanOf(text, cls);
    if (span === null) return null;
    const a = text.indexOf(anchor, span[0]);
    if (a < 0 || a >= span[1]) return null;
    const b = text.indexOf(anchor, a + 1);
    if (b >= 0 && b < span[1]) return null;
    return text.slice(0, a + anchor.length) + insert + text.slice(a + anchor.length);
}

/** The text with `from` replaced by `to`, or null unless `from` occurs exactly once. */
function mutate(text, from, to) {
    if (text.split(from).length - 1 !== 1) return null;
    return text.replace(from, () => to);
}

/** `Owner#method` of every `pick` / `_pick*` method declared in an exported class of `text`. */
function declaredPicks(text) {
    const out = [];
    const reClass = /\nexport class (\w+) /g;
    let c;
    while ((c = reClass.exec(text)) !== null) {
        const span = spanOf(text, c[1]);
        if (span === null) return null;
        const reMethod = /\n {4}(pick|_pick\w*)\(/g;
        const body = text.slice(span[0], span[1]);
        let m;
        while ((m = reMethod.exec(body)) !== null) out.push(c[1] + '#' + m[1]);
    }
    return out.sort();
}

let running = 0;
const queue = [];
function runChild(args) {
    return new Promise((resolve) => {
        const go = () => {
            running++;
            execFile(process.execPath, args, {
                encoding: 'utf8', timeout: CHILD_MS, killSignal: 'SIGKILL', maxBuffer: 1 << 26,
            }, (err, stdout, stderr) => {
                running--;
                const next = queue.shift();
                if (next !== undefined) next();
                resolve({
                    error: err ? String(err.message) + (err.signal ? ' signal ' + err.signal : '') +
                        ' | stderr: ' + String(stderr).slice(0, 2048) : null,
                    stdout,
                });
            }).stdin.end();
        };
        if (running < CAP) go();
        else queue.push(go);
    });
}

function probe(row, url, extra) {
    return runChild(['--print-bytecode', '--print-bytecode-filter=' + row.method, '--input-type=module',
        '-e', DRIVER, url, row.cls, row.ties, extra]);
}

// --- mutated copies (mkdtemp) + all children start now -----------------------------

const TMP = mkdtempSync(join(tmpdir(), 'pick-bytecode-'));
function copyOf(tag, text) {
    if (text === null) return null;
    const p = join(TMP, 'Pick.' + tag + '.mjs');
    writeFileSync(p, text);
    return pathToFileURL(p).href;
}
const PAD_ANCHOR = '\n    _pickRandom() {';
const PAD_STMT = ' void this._cap;';
const PAD_BIG_N = 128;
const PAD1 = insertIn(SRC, 'NqBalancer', PAD_ANCHOR, PAD_STMT);
const PADBIG = insertIn(SRC, 'NqBalancer', PAD_ANCHOR, PAD_STMT.repeat(PAD_BIG_N));
const NOMARKER_CUT = mutate(SRC, '\nexport class NqBalancer ', '\nclass NqBalancer ');
const NOMARKER = NOMARKER_CUT === null ? null : NOMARKER_CUT + '\nexport { NqBalancer };\n';
const PAD1_URL = copyOf('pad1', PAD1);
const PADBIG_URL = copyOf('padbig', PADBIG);
const NOMARKER_URL = copyOf('nomarker', NOMARKER);

const WRONGNAME_ROW = mkRow('RoundRobinBalancer', 'none', '_pickRandom', 0, 'RoundRobinBalancer');
const SPAN_ROW = mkRow('SedBalancer', 'random', '_pickRandom', 0, 'LeastConnBalancer');
const SPAN_TWIN = mkRow('SedBalancer', 'random', '_pickRandom', 0, 'SedBalancer');

const CAPABILITY_JOB = runChild(['--print-bytecode', '--print-bytecode-filter=' + CAPABILITY_FN, '-e', CAPABILITY_SRC]);
const V8_OPTS_JOB = runChild(['--v8-options']);
const LIVE = ROWS.map((row) => probe(row, SRC_URL, '-'));
const PAD1_JOB = PAD1_URL === null ? null : probe(ROWS[NQ_RANDOM], PAD1_URL, '-');
const PADBIG_JOB = PADBIG_URL === null ? null : probe(ROWS[NQ_RANDOM], PADBIG_URL, '-');
const NOMARKER_JOB = NOMARKER_URL === null ? null : probe(ROWS[NQ_RANDOM], NOMARKER_URL, '-');
const WRONGNAME_JOB = probe(WRONGNAME_ROW, SRC_URL, '-');
const NODONE_JOB = probe(ROWS[RR_PICK], SRC_URL, 'nodone');
const SPAN_JOB = probe(SPAN_ROW, SRC_URL, '-');
const BOTH_JOB = probe(ROWS[NQ_RANDOM], SRC_URL, 'also:SedBalancer:random');
const ALL = [CAPABILITY_JOB, V8_OPTS_JOB, ...LIVE, PAD1_JOB, PADBIG_JOB, NOMARKER_JOB, WRONGNAME_JOB, NODONE_JOB,
    SPAN_JOB, BOTH_JOB];

after(async () => {
    await Promise.allSettled(ALL.filter((j) => j !== null));
    rmSync(TMP, { recursive: true, force: true });
});

/** True when the test was SKIPPED because this Node prints no bytecode; a broken capability child FAILS. */
async function noBytecode(t) {
    const c = capability(await CAPABILITY_JOB);
    assert.notEqual(c.state, 'broken', c.why);
    if (c.state === 'yes') return false;
    t.skip(c.why);
    return true;
}

/** The parsed inlining limit of this Node (asserts: no parse = FAIL). */
async function limitOf() {
    const r = await V8_OPTS_JOB;
    assert.equal(r.error, null, '--v8-options child: ' + r.error);
    const limit = parseLimit(r.stdout);
    assert.ok(Number.isInteger(limit) && limit > 0, 'could not parse the default of --max-inlined-bytecode-size from node --v8-options');
    return limit;
}

/** The measured live length of ROWS[i] (asserts the verdict: fail closed). */
async function liveOf(i) {
    const v = judge(await LIVE[i], ROWS[i], SRC);
    assert.ok(v.ok, v.why);
    return v;
}

/** A control's verdict on a mutated copy (asserts the copy exists: its anchor matched exactly once). */
async function controlOf(job, row, text, label) {
    assert.ok(job !== null && text !== null, label + ': anchor not matched exactly once in Pick.js');
    return judge(await job, row, text);
}

// --- gate ------------------------------------------------------------------------

test('BC-2 V8 --max-inlined-bytecode-size parses from node --v8-options (no parse = FAIL)', T, async (t) => {
    const limit = await limitOf();
    t.diagnostic('node ' + process.version + ' V8 ' + process.versions.v8 + ' --max-inlined-bytecode-size=' + limit);
});

test('BC-1 coverage: 16 rows, unique, and every pick / _pick* body of an exported class has one', T, () => {
    assert.equal(ROWS.length, 16, 'the table of unit BC has 16 (class, method) rows');
    assert.equal(new Set(ROWS.map((r) => r.id)).size, ROWS.length, 'row ids are unique');
    assert.equal(ROWS.filter((r) => r.id === OVER_ID).length, 1, 'the one over-the-limit exception is a row');
    assert.ok(NQ_RANDOM >= 0 && RR_PICK >= 0, 'the rows the controls reuse exist');
    for (const r of ROWS) assert.ok(Number.isInteger(r.pin) && r.pin > 0, r.id + ': pin literal');
    const owned = [...new Set(ROWS.map((r) => r.owner + '#' + r.method))].concat(NOT_HOT).sort();
    assert.deepEqual(declaredPicks(SRC), owned, 'a pick / _pick* body in Pick.js has no row (or a row has no body)');
});

for (let i = 0; i < ROWS.length; i++) {
    const row = ROWS[i];
    const what = row.id === OVER_ID ? 'is OVER the inlining limit (documented exception)' : 'is within the inlining limit';
    test('BC-2 limit: ' + row.id + ' ' + what, T, async (t) => {
        if (await noBytecode(t)) return;
        const limit = await limitOf();
        const v = await liveOf(i);
        t.diagnostic(row.id + ' = ' + v.len + ' B (limit ' + limit + ' B, source position ' + v.pos + ')');
        assert.equal(limitVerdict(row.id, v.len, limit), '');
    });
}

for (let i = 0; i < ROWS.length; i++) {
    const row = ROWS[i];
    test('BC-3 pin: ' + row.id + ' is exactly ' + row.pin + ' B on Node ' + PIN_NODE, T, async (t) => {
        if (await noBytecode(t)) return;
        if (!PINNED) {
            t.skip('the exact pins are cut on Node ' + PIN_NODE + '; this is ' + process.version + ' (the BC-2 limit rows still ran)');
            return;
        }
        const v = await liveOf(i);
        assert.equal(pinVerdict(row.id, v.len, row.pin), '');
    });
}

// --- must-fail controls ----------------------------------------------------------

test('BC-4 control PAD1: one no-op statement in NqBalancer#_pickRandom keeps the picks, stays in the limit, fails the pin', T, async (t) => {
    if (await noBytecode(t)) return;
    const row = ROWS[NQ_RANDOM];
    const limit = await limitOf();
    const live = await liveOf(NQ_RANDOM);
    const v = await controlOf(PAD1_JOB, row, PAD1, 'PAD1');
    assert.ok(v.ok, 'the padded body must be measured like a live row: ' + v.why);
    t.diagnostic('PAD1 ' + row.id + ' = ' + v.len + ' B (live ' + live.len + ' B, limit ' + limit + ' B)');
    assert.equal(v.acc, live.acc, 'behaviour unchanged: the padded copy makes the same 256 picks');
    assert.ok(v.len > live.len, 'the padding reached the body');
    assert.equal(limitVerdict(row.id, v.len, limit), '', 'PAD1 is within the limit: only the pin can catch it');
    assert.match(pinVerdict(row.id, v.len, PINNED ? row.pin : live.len), /growth of \d+ B\): re-pin deliberately$/);
});

test('BC-4 control PADBIG: 128 no-op statements keep the picks and fail the limit', T, async (t) => {
    if (await noBytecode(t)) return;
    const row = ROWS[NQ_RANDOM];
    const limit = await limitOf();
    const live = await liveOf(NQ_RANDOM);
    const v = await controlOf(PADBIG_JOB, row, PADBIG, 'PADBIG');
    assert.ok(v.ok, 'the padded body must be measured like a live row: ' + v.why);
    t.diagnostic('PADBIG ' + row.id + ' = ' + v.len + ' B (live ' + live.len + ' B, limit ' + limit + ' B)');
    assert.equal(v.acc, live.acc, 'behaviour unchanged: the padded copy makes the same 256 picks');
    assert.match(limitVerdict(row.id, v.len, limit), /over V8 --max-inlined-bytecode-size \d+ B$/);
    assert.match(pinVerdict(row.id, v.len, PINNED ? row.pin : live.len), /re-pin deliberately$/);
});

test('BC-4 control NOMARKER: a printed body with no `export class NqBalancer ` marker is a FAIL, not a pass', T, async (t) => {
    if (await noBytecode(t)) return;
    const row = ROWS[NQ_RANDOM];
    const v = await controlOf(NOMARKER_JOB, row, NOMARKER, 'NOMARKER');
    const r = await NOMARKER_JOB;
    const heads = parseHeaders(String(r.stdout).replace(/\r\n/g, '\n'));
    // the ONLY defect: the child ran to its marker and printed exactly one _pickRandom body
    assert.equal(r.error, null, 'NOMARKER child: ' + r.error);
    assert.ok(DONE.test(String(r.stdout).replace(/\r\n/g, '\n')), 'NOMARKER child reached its done marker');
    assert.ok(heads !== null && heads.length === 1 && heads[0].name === '_pickRandom', 'NOMARKER child printed the body');
    t.diagnostic('NOMARKER: ' + v.why);
    assert.equal(v.ok, false);
    assert.match(v.why, /class marker `export class NqBalancer ` missing or doubled/);
    assert.ok(Number.isNaN(v.len));
});

test('BC-4 control WRONGNAME: a method the driven class never compiles prints no header -> FAIL', T, async (t) => {
    if (await noBytecode(t)) return;
    const v = judge(await WRONGNAME_JOB, WRONGNAME_ROW, SRC);
    t.diagnostic('WRONGNAME: ' + v.why);
    assert.equal(v.ok, false);
    assert.match(v.why, /no bytecode header for _pickRandom/);
});

test('BC-4 control NODONE: a driver that prints the body but not its done marker -> FAIL', T, async (t) => {
    if (await noBytecode(t)) return;
    const row = ROWS[RR_PICK];
    const r = await NODONE_JOB;
    const heads = parseHeaders(String(r.stdout).replace(/\r\n/g, '\n'));
    // the ONLY defect: exit 0 and exactly one pick body, of the live length
    assert.equal(r.error, null, 'NODONE child: ' + r.error);
    assert.ok(heads !== null && heads.length === 1 && heads[0].name === 'pick', 'NODONE child printed the body');
    assert.equal(heads[0].len, (await liveOf(RR_PICK)).len, 'NODONE body is the live body');
    const v = judge(r, row, SRC);
    t.diagnostic('NODONE: ' + v.why);
    assert.equal(v.ok, false);
    assert.match(v.why, /did not print its done marker/);
});

test('BC-4 control SPAN: SedBalancer#_pickRandom offered as LeastConnBalancer\'s is out of span -> FAIL', T, async (t) => {
    if (await noBytecode(t)) return;
    const r = await SPAN_JOB;
    const twin = judge(r, SPAN_TWIN, SRC);
    assert.ok(twin.ok, 'the ONLY defect is the owner: judged as SedBalancer\'s it is measured: ' + twin.why);
    const v = judge(r, SPAN_ROW, SRC);
    t.diagnostic('SPAN: ' + v.why);
    assert.equal(v.ok, false);
    assert.match(v.why, /out of span: source position \d+ is outside LeastConnBalancer/);
});

test('BC-4 control BOTH: a driver that also runs SedBalancer random prints two _pickRandom bodies -> FAIL', T, async (t) => {
    if (await noBytecode(t)) return;
    const v = judge(await BOTH_JOB, ROWS[NQ_RANDOM], SRC);
    t.diagnostic('BOTH: ' + v.why);
    assert.equal(v.ok, false);
    assert.match(v.why, /ambiguous: 2 bytecode headers for _pickRandom/);
});

test('BC-1 control: parser, verdict, limit, pin, span and capability fail closed (unit rows, no child)', T, () => {
    const head = (name, len, pos) => HEAD + name + ' (0x1 <SharedFunctionInfo ' + name + '>)]\n' +
        'Bytecode length: ' + len + '\nParameter count 1\n  ' + pos + ' S> 0x1 @    0 : 0b 03             Ldar a0\n';
    const mark = (cls, ties, own) => 'pick-bytecode-driver done cls=' + cls + ' ties=' + ties + ' own=' + own + ' acc=5\n';
    const text = 'x\nexport class A extends Z {\n    pick() {}\n}\nexport class B extends Z {\n    pick() {}\n    _pickRandom() {}\n}\n';
    const sa = spanOf(text, 'A'), sb = spanOf(text, 'B');
    assert.deepEqual(sa, [2, text.indexOf('export class B ')]);
    assert.deepEqual(sb, [text.indexOf('export class B '), text.length], 'the last class runs to EOF');
    assert.equal(spanOf(text, 'C'), null, 'missing class');
    assert.equal(spanOf(text + text, 'A'), null, 'doubled class');
    assert.equal(spanOf('\nexport class AB {', 'A'), null, 'a longer class name is not this class');
    const rowA = mkRow('A', 'none', 'pick', 9, 'A');
    const ok = (out) => ({ error: null, stdout: out });
    const good = head('pick', 9, sa[0] + 30) + mark('A', 'none', 0);
    assert.deepEqual(judge(ok(good), rowA, text), { ok: true, why: '', len: 9, pos: sa[0] + 30, acc: 5 });
    assert.equal(judge(ok(good.replace(/\n/g, '\r\n')), rowA, text).len, 9, 'CRLF child output');
    const why = (res, row, src) => { const v = judge(res, row, src); assert.equal(v.ok, false); assert.ok(Number.isNaN(v.len)); return v.why; };
    assert.match(why(ok(good), mkRow('A', 'none', 'pick', 9, 'C'), text), /class marker/);
    assert.match(why(null, rowA, text), /no child result/);
    assert.match(why({ error: 'exit 1', stdout: good }, rowA, text), /child failed: exit 1/);
    assert.match(why(ok(head('pick', 9, sa[0] + 30)), rowA, text), /done marker/);
    assert.match(why(ok(good.replace('pick-bytecode-driver done', 'xpick-bytecode-driver done')), rowA, text), /done marker/,
        'the marker must be a whole line');
    assert.match(why(ok(head('pick', 9, sa[0] + 30) + mark('B', 'none', 0)), rowA, text), /names B \/ none/);
    assert.match(why(ok(head('pick', 9, sa[0] + 30) + mark('A', 'random', 0)), rowA, text), /names A \/ random/);
    assert.match(why(ok(head('pick', 9, sa[0] + 30) + mark('A', 'none', 1)), rowA, text), /own-pick flag/);
    assert.match(why(ok(head('_pickRandom', 9, sb[0] + 30) + mark('B', 'random', 0)), mkRow('B', 'random', '_pickRandom', 9, 'B'), text),
        /own-pick flag/, 'a random row needs an own pick');
    assert.match(why(ok(mark('A', 'none', 0)), rowA, text), /no bytecode header for pick/);
    assert.match(why(ok(head('pick', 9, sa[0] + 30) + good), rowA, text), /ambiguous: 2/);
    assert.match(why(ok(head('pick', 9, sa[0] + 30) + head('other', 9, sa[0] + 31) + mark('A', 'none', 0)), rowA, text), /ambiguous: 2/);
    assert.match(why(ok(head('other', 9, sa[0] + 30) + mark('A', 'none', 0)), rowA, text), /names other, not pick/);
    assert.match(why(ok(good.replace('Bytecode length: 9\n', '')), rowA, text), /without a length/);
    assert.match(why(ok(good.replace('Bytecode length: 9', 'Bytecode length: NaN')), rowA, text), /without a length/);
    assert.match(why(ok(good.replace(' S> ', ' E> ')), rowA, text), /without a length or a first source position/);
    assert.match(why(ok(head('pick', 0, sa[0] + 30) + mark('A', 'none', 0)), rowA, text), /length does not parse/);
    assert.match(why(ok(head('pick', 9, sa[0] - 1) + mark('A', 'none', 0)), rowA, text), /out of span/, 'below the span');
    assert.match(why(ok(head('pick', 9, sa[1]) + mark('A', 'none', 0)), rowA, text), /out of span/, 'the span end is exclusive');
    assert.match(why(ok(head('pick', 9, sb[0] + 30) + mark('A', 'none', 0)), rowA, text), /out of span/, 'another class\'s pick');
    assert.equal(judge(ok(head('pick', 9, sa[0]) + mark('A', 'none', 0)), rowA, text).len, 9, 'the span start is inclusive');
    assert.deepEqual(parseHeaders(''), []);

    // header shapes: a header names its function twice (leading token + <SharedFunctionInfo NAME> tail). The two
    // fixtures are the RoundRobinBalancer#pick header lines as printed by node v26.8.2 and by node v18.20.8.
    const H_BOTH = '[generated bytecode for function: pick (0x214f6d560371 <SharedFunctionInfo pick>)]';
    const H_TAIL = '[generated bytecode for function:  (0x2424c5461b61 <SharedFunctionInfo pick>)]';
    assert.ok(H_BOTH.startsWith(HEAD) && H_TAIL.startsWith(HEAD), 'the fixtures are bytecode headers');
    const shape = (line, len, pos) => line + '\nBytecode length: ' + len + '\nParameter count 1\n  ' + pos +
        ' S> 0x1 @    0 : 0b 03             Ldar a0\n';
    const swap = (line, from, to) => {
        assert.equal(line.split(from).length - 1, 1, 'the shape anchor is not unique: ' + from);
        return line.replace(from, () => to);
    };
    const at = sa[0] + 30;
    const TAILWHY = /without its <SharedFunctionInfo NAME> tail, or with two different names$/;
    // (1) leading === tail: measured
    assert.deepEqual(parseHeaders(shape(H_BOTH, 89, at)), [{ name: 'pick', len: 89, pos: at }]);
    assert.deepEqual(judge(ok(shape(H_BOTH, 89, at) + mark('A', 'none', 0)), rowA, text), { ok: true, why: '', len: 89, pos: at, acc: 5 });
    // (2) empty leading, named tail (the shape V8 10.2 printed for the ten `pick` rows): measured, by the tail name
    assert.deepEqual(parseHeaders(shape(H_TAIL, 85, at)), [{ name: 'pick', len: 85, pos: at }]);
    assert.deepEqual(judge(ok(shape(H_TAIL, 85, at) + mark('A', 'none', 0)), rowA, text), { ok: true, why: '', len: 85, pos: at, acc: 5 });
    assert.match(why(ok(shape(swap(H_TAIL, 'Info pick>', 'Info other>'), 85, at) + mark('A', 'none', 0)), rowA, text), /names other, not pick/,
        'the tail of an empty-leading header is the name judged');
    // (3) leading non-empty, tail different: the whole listing is unreadable
    for (const line of [swap(H_BOTH, 'Info pick>', 'Info other>'), swap(H_BOTH, ': pick (', ': other ('),
        swap(H_BOTH, 'Info pick>', 'Info>'), swap(H_BOTH, 'Info pick>', 'Info pickX>'), swap(H_BOTH, ': pick (', ': pic ('),
        swap(H_BOTH, ': pick (', ': Pick (')]) {
        assert.equal(parseHeaders(shape(line, 89, at)), null, 'two different names: ' + line);
        assert.match(why(ok(shape(line, 89, at) + mark('A', 'none', 0)), rowA, text), TAILWHY, line);
        assert.equal(parseHeaders(shape(H_BOTH, 89, at) + shape(line, 89, at)), null, 'one unreadable header voids the listing');
    }
    // (4) both empty: an anonymous function is read, and is never the method
    const H_ANON = swap(H_TAIL, 'Info pick>', 'Info>');
    assert.deepEqual(parseHeaders(shape(H_ANON, 85, at)), [{ name: '', len: 85, pos: at }]);
    assert.match(why(ok(shape(H_ANON, 85, at) + mark('A', 'none', 0)), rowA, text), /the header names , not pick$/);
    // (5) no well-formed <SharedFunctionInfo ...> tail: unreadable, whatever the leading token says
    for (const line of [swap(H_BOTH, ' <SharedFunctionInfo pick>', ''), swap(H_TAIL, ' <SharedFunctionInfo pick>', ''),
        swap(H_BOTH, ' (0x214f6d560371 <SharedFunctionInfo pick>)', ' '), swap(H_BOTH, '<SharedFunctionInfo pick>', '<JSFunction pick>'),
        swap(H_BOTH, '<SharedFunctionInfo pick>', 'SharedFunctionInfo pick'), swap(H_BOTH, 'Info pick>', 'Info pick'),
        swap(H_BOTH, ' (0x', ' x (0x'), swap(H_BOTH, '>)]', '>) x]'), swap(H_TAIL, 'Info pick>', 'Info get pick>'),
        swap(H_BOTH, '(0x214f6d560371 ', '(0x214f6d560371 x '), swap(H_BOTH, '>)]', '>]'), swap(H_BOTH, ' (0x', ' 0x'),
        swap(H_BOTH, '(0x214f6d560371 ', '('), swap(H_BOTH, 'Info pick>', 'InfoX pick>')]) {
        assert.equal(parseHeaders(shape(line, 89, at)), null, 'no well-formed tail: ' + line);
        assert.match(why(ok(shape(line, 89, at) + mark('A', 'none', 0)), rowA, text), TAILWHY, line);
    }
    assert.equal(capability(ok(shape(swap(H_TAIL, 'Info pick>', 'Info ' + CAPABILITY_FN + '>'), 5, 1) + 'pick-bytecode-capability done\n')).state,
        'yes', 'the capability child is read by the tail too');
    assert.equal(capability(ok(shape(swap(H_BOTH, 'Info pick>', 'Info ' + CAPABILITY_FN + '>'), 5, 1) + 'pick-bytecode-capability done\n')).state,
        'broken', 'two different names in the capability listing: FAIL, not a skip');

    assert.equal(limitVerdict('A#pick', 460, 460), '');
    assert.match(limitVerdict('A#pick', 461, 460), /A#pick is 461 B, over V8 --max-inlined-bytecode-size 460 B$/);
    assert.match(limitVerdict('A#pick', NaN, 460), /no measured length/);
    assert.match(limitVerdict('A#pick', 9, NaN), /did not parse/);
    assert.match(limitVerdict(OVER_ID, 9, NaN), /did not parse/);
    assert.equal(limitVerdict(OVER_ID, 461, 460), '');
    assert.equal(limitVerdict(OVER_ID, 460, 460), OVER_ID + ' is 460 B, within the limit 460 B: ' + OVER_MSG);
    assert.match(limitVerdict(OVER_ID, NaN, 460), /no measured length/);

    assert.equal(pinVerdict('A#pick', 9, 9), '');
    assert.equal(pinVerdict('A#pick', 10, 9), 'A#pick is 10 B, pinned 9 B (growth of 1 B): re-pin deliberately');
    assert.equal(pinVerdict('A#pick', 7, 9), 'A#pick is 7 B, pinned 9 B (shrink of 2 B): re-pin deliberately');
    assert.match(pinVerdict('A#pick', NaN, 9), /no measured length \(pinned 9 B\): re-pin deliberately$/);
    assert.match(pinVerdict('A#pick', 9, NaN), /no pin/);
    assert.match(pinVerdict('A#pick', 9, 0), /no pin/);

    const flag = (name, dflt) => '  ' + name + ' (some help text)\n        type: int  default: ' + dflt + '\n';
    const MAX = '--max-inlined-bytecode-size';
    assert.equal(parseLimit(flag(MAX, MAX + '=460')), 460, 'the current spelling');
    assert.equal(parseLimit(flag(MAX, '500')), 500, 'the older spelling');
    assert.equal(parseLimit(flag(MAX + '-cumulative', MAX + '-cumulative=920') + flag(MAX, MAX + '=460') +
        flag(MAX + '-small', MAX + '-small=27')), 460, 'among its sibling flags');
    assert.equal(parseLimit(flag(MAX, MAX + '=460').replace(/\n/g, '\r\n')), 460, 'CRLF');
    assert.ok(Number.isNaN(parseLimit(flag(MAX + '-cumulative', MAX + '-cumulative=920'))), 'only a sibling flag');
    assert.ok(Number.isNaN(parseLimit(flag('--max-maglev-inlined-bytecode-size', '--max-maglev-inlined-bytecode-size=100'))), 'the Maglev flag');
    assert.ok(Number.isNaN(parseLimit('')), 'no line');
    assert.ok(Number.isNaN(parseLimit(flag(MAX, 'x'))), 'non-numeric default');
    assert.ok(Number.isNaN(parseLimit(flag(MAX, '0'))), 'a zero limit');
    assert.ok(Number.isNaN(parseLimit(flag(MAX, '460') + flag(MAX, '461'))), 'two blocks');

    const capOut = head(CAPABILITY_FN, 5, 1) + 'pick-bytecode-capability done\n';
    assert.equal(capability(ok(capOut)).state, 'yes');
    assert.equal(capability(ok('pick-bytecode-capability done\n')).state, 'no', 'ran to its marker, printed no bytecode');
    assert.match(capability(ok('pick-bytecode-capability done\n')).why, /printed no bytecode on .* \(a skip, not a pass\)$/);
    assert.equal(capability(ok(head(CAPABILITY_FN, 5, 1))).state, 'broken', 'no marker');
    assert.equal(capability({ error: 'bad option', stdout: '' }).state, 'broken', 'a failed child is not a skip');
    assert.equal(capability(null).state, 'broken');
    assert.equal(capability(ok(capOut + capOut)).state, 'broken', 'two listings');
    assert.equal(capability(ok(head('other', 5, 1) + 'pick-bytecode-capability done\n')).state, 'broken', 'another function');
    assert.equal(capability(ok(capOut.replace('Bytecode length: 5\n', ''))).state, 'broken', 'a listing with no length is unreadable: FAIL, not a skip');
    assert.equal(capability(ok(capOut.replace(' S> ', ' E> '))).state, 'broken', 'a listing with no source position is unreadable: FAIL, not a skip');

    assert.equal(insertIn(text, 'B', '\n    _pickRandom() {', ' void 0;'),
        text.replace('_pickRandom() {', '_pickRandom() { void 0;'));
    assert.equal(insertIn(text, 'A', '\n    _pickRandom() {', ' void 0;'), null, 'the anchor is in another class');
    assert.equal(insertIn(text, 'C', '\n    pick() {', ' void 0;'), null, 'no such class');
    assert.equal(insertIn(text.replace('    _pickRandom() {}', '    pick() {}'), 'B', '\n    pick() {', ' void 0;'), null, 'doubled in the class');
    assert.equal(mutate('a b a', 'a', 'c'), null, 'doubled anchor');
    assert.equal(mutate('b', 'a', 'c'), null, 'missing anchor');
    assert.equal(mutate('a$&b', '$&', 'x'), 'axb', 'replacement taken literally');
    assert.deepEqual(declaredPicks(text), ['A#pick', 'B#_pickRandom', 'B#pick']);
    assert.deepEqual(declaredPicks(text.replace('    pick() {}\n}\nexport class B', '    pickFrom(b, i) {}\n    _sparsePick() {}\n}\nexport class B')),
        ['B#_pickRandom', 'B#pick'], 'pickFrom / _sparsePick are not gated names');
});

// ---- CI-1: the hosted leg that RUNS these pins (.github/workflows/ci.yml job `pins-node26`) --------------
// No child, no skip, every Node and every OS. A missing ci.yml or a missing job is a FAILURE (fail closed).

const CI_YML = fileURLToPath(new URL('../.github/workflows/ci.yml', import.meta.url));
const CI_JOB = 'pins-node26';
const CI_SELF = 'test/PickBytecode.test.js';

/**
 * The non-comment lines of job `job` in a workflow text, from its header to the next top-level key (a job
 * key at 2 spaces, or a key at column 0); null unless the header `  <job>:` occurs EXACTLY once.
 */
function ciJobLines(yml, job) {
    const lf = '\n' + String(yml).replace(/\r\n/g, '\n');
    const head = '\n  ' + job + ':\n';
    const a = lf.indexOf(head);
    if (a < 0 || lf.indexOf(head, a + 1) >= 0) return null;
    const rest = lf.slice(a + head.length);
    const b = rest.search(/^(?: {2})?[A-Za-z_][\w-]*:/m);
    return (b < 0 ? rest : rest.slice(0, b)).split('\n').filter((l) => !/^\s*#/.test(l));
}

/**
 * '' when job `pins-node26` of the workflow text `yml` runs the pins of `self` on `pinNode`: ONE setup-node
 * node-version equal to pinNode without its "v", a `run: npm test` step, a `node --test` line naming `self`
 * (the "pins ran, 0 skipped" step) and a `grep` line on `skipped 0$` (the check that none was skipped). Else
 * the named failure; `yml` not a string = unreadable = FAIL.
 */
function ciTie(yml, pinNode, self) {
    if (typeof yml !== 'string') return 'ci.yml is not readable (' + CI_YML + '): the pins of ' + self + ' run on no hosted leg';
    if (typeof pinNode !== 'string' || !/^v\d+\.\d+\.\d+$/.test(pinNode)) return 'PIN_NODE ' + pinNode + ' is not an exact vX.Y.Z';
    const lines = ciJobLines(yml, CI_JOB);
    if (lines === null) return 'ci.yml has no `' + CI_JOB + ':` job (missing or doubled): the pins of ' + self + ' run on no hosted leg';
    const at = 'ci.yml job ' + CI_JOB + ': ';
    if (!lines.some((l) => /^\s*-\s+uses:\s*actions\/setup-node@\S+(?:\s+#.*)?\s*$/.test(l))) return at + 'no actions/setup-node step';
    const versions = [];
    for (const l of lines) {
        const m = /^\s*node-version:\s*(.*?)\s*$/.exec(l);
        if (m !== null) versions.push(m[1].replace(/\s+#.*$/, '').replace(/^(['"])(.*)\1$/, '$2'));
    }
    if (versions.length !== 1) return at + versions.length + ' node-version lines, expected exactly 1';
    if (versions[0] !== pinNode.slice(1)) {
        return at + 'node-version is ' + versions[0] + ', not ' + pinNode.slice(1) + ' (PIN_NODE of ' + self +
            '): a Node bump re-measures and re-pins in the same commit';
    }
    if (!lines.some((l) => /^\s*-\s+run:\s*npm test\s*$/.test(l))) return at + 'no `run: npm test` step';
    const cmds = lines.map((l) => l.trim().replace(/^(?:-\s+)?run:\s*/, ''));
    const named = cmds.some((c) => { const w = c.split(/\s+/); return w[0] === 'node' && w[1] === '--test' && w.includes(self); });
    if (!named) return at + 'no `node --test` line names ' + self + ' (the "pins ran, 0 skipped" step)';
    const checked = cmds.some((c) => c.split(/\s+/)[0] === 'grep' && c.includes('skipped 0$'));
    if (!checked) return at + 'no `grep` line on `skipped 0$`: nothing proves the pins ran (0 skipped)';
    return '';
}

test('CI-1 tie: ci.yml job ' + CI_JOB + ' runs `npm test` and this file on Node ' + PIN_NODE + ', and checks 0 skipped (no child, no skip)', T, () => {
    let yml = null;
    try { yml = readFileSync(CI_YML, 'utf8'); } catch { yml = null; }
    assert.equal(ciTie(yml, PIN_NODE, CI_SELF), '');
});

test('CI-1 control: another Node version, an absent job, no `npm test`, another file, no 0-skipped check -> a named FAIL of the same ciTie()', T, () => {
    const pin = PIN_NODE.slice(1);
    const other = pin.replace(/\d+$/, (d) => String(Number(d) + 1));
    // a neighbour job that has EVERYTHING the tie asks for: nothing of it may count for pins-node26
    const leg = (name) => '  ' + name + ':\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: "' + pin +
        '"\n      - run: npm test\n      - run: node --test ' + CI_SELF + "\n      - run: grep -Eq 'skipped 0$' log\n\n";
    const USES = '      - uses: actions/setup-node@v4   # the one setup\n';
    const V = "          node-version: '" + pin + "'   # the pin\n";
    const RUN = '      - run: npm test\n      - name: the pins ran\n';
    const RAN = '          node --test test/PickBytecode.test.js test/PickInline.test.js | tee log\n';
    const GREP = "          grep -Eq 'skipped 0$' log\n";
    const JOB = '  # a comment proves nothing: node-version: ' + other + '\n  ' + CI_JOB + ':\n    steps:\n' + USES + '        with:\n' + V + RUN +
        '        shell: bash\n        run: |\n' + RAN + GREP + '\n';
    const PRE = 'name: CI\n\njobs:\n';
    const GOOD = PRE + leg('before-leg') + JOB + leg('after-leg');
    const tie = (text) => ciTie(text, PIN_NODE, CI_SELF);
    const cut = (from, to) => {
        assert.equal(GOOD.split(from).length - 1, 1, 'the control anchor is not unique: ' + from);
        return GOOD.replace(from, () => to);
    };
    const AT = 'ci.yml job pins-node26: ';
    assert.equal(tie(GOOD), '', 'the clean twin: every text below differs from it in ONE place');
    assert.equal(tie(GOOD.replace(/\n/g, '\r\n')), '', 'a CRLF checkout');
    assert.equal(tie(cut(V, '          node-version: ' + pin + '\n')), '', 'an unquoted version');
    // (1) the job pins another Node
    assert.equal(tie(cut(V, "          node-version: '" + other + "'\n")), AT + 'node-version is ' + other + ', not ' + pin +
        ' (PIN_NODE of ' + CI_SELF + '): a Node bump re-measures and re-pins in the same commit');
    assert.equal(tie(cut(V, '          node-version: ' + pin.replace(/\.\d+\.\d+$/, '') + '\n')).indexOf(AT + 'node-version is ' +
        pin.replace(/\.\d+\.\d+$/, '') + ', not ' + pin + ' '), 0, 'a major is not the exact pin');
    assert.equal(tie(cut(V, '          node-version: ${{ matrix.node }}\n')).indexOf(AT + 'node-version is ${{ matrix.node }}, not '), 0);
    assert.equal(tie(cut(V, '          # node-version: ' + pin + '\n')), AT + '0 node-version lines, expected exactly 1',
        'a comment is not a pin, and a neighbour\'s version is not this job\'s');
    assert.equal(tie(cut(V, V + V)), AT + '2 node-version lines, expected exactly 1');
    assert.equal(tie(cut(USES, '      - uses: actions/setup-python@v5\n')), AT + 'no actions/setup-node step');
    // (2) the job is absent (or doubled): the neighbours pin and run everything, and it is still a FAIL
    const NOJOB = 'ci.yml has no `pins-node26:` job (missing or doubled): the pins of ' + CI_SELF + ' run on no hosted leg';
    assert.equal(tie(PRE + leg('before-leg') + leg('after-leg')), NOJOB, 'absent');
    assert.equal(tie(cut('  ' + CI_JOB + ':\n', '  pins-node27:\n')), NOJOB, 'renamed');
    assert.equal(tie(cut('  ' + CI_JOB + ':\n', '    ' + CI_JOB + ':\n')), NOJOB, 'not a top-level job key');
    assert.equal(tie(PRE + leg('before-leg') + JOB + JOB + leg('after-leg')), NOJOB, 'doubled');
    assert.equal(tie(''), NOJOB, 'an empty file');
    assert.equal(tie(null).indexOf('ci.yml is not readable ('), 0, 'an unreadable file is a FAIL, not a skip');
    assert.equal(tie(undefined).indexOf('ci.yml is not readable ('), 0);
    // (3) the job does not run the suite, or its "pins ran" line does not name this file
    assert.equal(tie(cut(RUN, '      - name: the pins ran\n')), AT + 'no `run: npm test` step');
    assert.equal(tie(cut(RUN, '      - run: npm run test:types\n      - name: the pins ran\n')), AT + 'no `run: npm test` step');
    const NOFILE = AT + 'no `node --test` line names ' + CI_SELF + ' (the "pins ran, 0 skipped" step)';
    assert.equal(tie(cut(RAN, RAN.replace(' ' + CI_SELF, ''))), NOFILE, 'the line names the other file only');
    assert.equal(tie(cut(RAN, '          echo ' + CI_SELF + '\n')), NOFILE, 'named, but not run');
    assert.equal(tie(cut(RAN, '          # ' + RAN.trim() + '\n')), NOFILE, 'a comment is not a run');
    // (4) the job does not check that nothing was skipped: `npm test` is green on skipped pins
    const NOGREP = AT + 'no `grep` line on `skipped 0$`: nothing proves the pins ran (0 skipped)';
    assert.equal(tie(cut(GREP, '')), NOGREP, 'the check is gone, and a neighbour\'s check is not this job\'s');
    assert.equal(tie(cut(GREP, '          # ' + GREP.trim() + '\n')), NOGREP, 'a comment is not a check');
    assert.equal(tie(cut(GREP, "          echo 'skipped 0$'\n")), NOGREP, 'named, but not checked');
    assert.equal(tie(cut(GREP, "          grep -Eq 'skipped [0-9]+$' log\n")), NOGREP, 'any skip count is not 0 skipped');
    assert.equal(tie(cut(RUN, '      - run: npm test || true\n      - name: the pins ran\n')), AT + 'no `run: npm test` step', 'a masked exit status is not the suite');
    assert.equal(tie(cut(RAN, RAN.replace('node --test ', 'node '))), NOFILE, 'without --test node runs the FIRST file only');
    assert.equal(tie(cut(RAN + GREP, '      - run: node --test ' + CI_SELF + "\n      - run: grep -Eq 'skipped 0$' log\n")), '', 'the inline `- run:` form');
    // the pin literal itself, and the block isolation
    assert.equal(ciTie(GOOD, pin, CI_SELF), 'PIN_NODE ' + pin + ' is not an exact vX.Y.Z');
    assert.equal(ciTie(GOOD, 'v' + pin.replace(/\.\d+$/, ''), CI_SELF), 'PIN_NODE v' + pin.replace(/\.\d+$/, '') + ' is not an exact vX.Y.Z');
    assert.equal(ciJobLines(GOOD, 'nope'), null);
    assert.deepEqual(ciJobLines(GOOD + 'env:\n    X: npm test\n', 'after-leg'), leg('after-leg').split('\n').slice(1), 'a key at column 0 ends the last job');
    assert.deepEqual(ciJobLines(GOOD, 'before-leg'), leg('before-leg').split('\n').slice(1), 'the next job (and the comment above it) is not this job');
});
