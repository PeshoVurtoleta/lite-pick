/**
 * @zakkster/lite-pick -- TurboFan inline pin of the hot pick doors (unit IP). Untimed.
 *
 *     node --test test/PickInline.test.js
 *
 * Tier: DETERMINISTIC. No clock, no node_modules, no shell. The method is LiteBisect's
 * test/Bisect.inline.test.mjs: spawn test/inline/driver.mjs under --allow-natives-syntax
 * --no-concurrent-recompilation --trace-turbo-inlining, force ONE caller literal into TurboFan and read
 * V8's own `Inlining <callee> into <caller>` lines. Every expected value comes from
 * test/inline/expect.json (typed in from the IP-0 measurement), never from Pick.js.
 *
 * ROW    one child per caller of expect.json (13: one balancer class in one tie mode per process, so no
 *        call site ever sees a second class). The caller loops over the public pick door and nothing else.
 * EDGE   one pinned (callee, caller) pair with its EXACT line count; 0 pins an ABSENT edge (33 edges: 19
 *        present = 23 lines, 14 absent). V8 names the OUTERMOST function being compiled after `into`, so a
 *        nested inline (nextBelow inside _draw inside pick) is pinned through the caller literal.
 * VERDICT  ONE function, verdict(), judges every live edge and every control. It FAILS CLOSED. An edge
 *        passes only if the child exited 0 with an empty stderr, printed ONE MODULE line naming the module
 *        it was handed, ONE REF line that calibrates the TurboFan bits of %GetOptimizationStatus in that
 *        same process (a forced-TurboFan, a never-optimized and a forced-Maglev reference; no calibration
 *        = NO VERDICT = FAIL), ONE ROW line for this caller carrying those bits, ONE DONE line naming this
 *        caller / class / tie mode, AND the trace has EXACTLY the pinned number of lines for the edge.
 *        An absent edge with a `refused` pin also needs V8's `Cannot consider <callee> for inlining
 *        (reason: <text>)` line (reached and refused, not merely never called). An `Inlining` line into
 *        the caller with no pin is an extra FAILING row (an unpinned edge), never ignored; an `Inlining 0x`
 *        line the edge grammar cannot read (a callee or caller whose name is not \w+: `$helper`, `#private`,
 *        `get x`, a nameless closure) is NO VERDICT on every row, never dropped.
 * Pinned Node (IP-5): the trace is a V8-version fact, so every child-backed test runs on Node v26.8.2
 *        only; on any other Node, and on win32 (the flags and the trace are not shown to behave the same
 *        there), it is a VISIBLE skip naming the running version -- never a pass. The census and the
 *        verdict unit rows need no child and run everywhere.
 * Seam (IP-6): the driver imports the Pick.js named by LITE_PICK_MODULE (an absolute path or file: URL;
 *        default the repo's Pick.js), and this file hands its own LITE_PICK_MODULE on to the live rows, so
 *        the pin runs on a frozen and on an edited build. The seam test runs the pin on a byte-identical
 *        temp copy and requires identical edge counts.
 * CI tie (CI-1, every Node and OS, no child, no skip): the pin only runs on Node v26.8.2, so a hosted leg
 *        must RUN that Node: job `pins-node26` of .github/workflows/ci.yml. One row reads ci.yml, isolates
 *        that job (its header to the next top-level job key) and FAILS unless its ONE setup-node
 *        node-version is PIN_NODE without the "v", it runs `npm test`, a `node --test` line (the "pins
 *        ran, 0 skipped" step) names this file, and a `grep` line on `skipped 0$` checks that none was
 *        skipped. A missing ci.yml or job is a FAIL, never a skip. A Node bump re-measures and re-pins
 *        expect.json, PIN_NODE and that job in the same commit.
 *
 * MUST-FAIL controls (each its own test, each judged by the same verdict()):
 *   (a) NEVEROPT  a caller that never reaches TurboFan (driver --never-opt).
 *   (b) PADBIG    a callee too big to inline: a temp copy with 128 `void this._cap;` in
 *                 RoundRobinBalancer#pick (same picks, over V8's single-inline limit). Twin PAD1: one
 *                 statement still inlines.
 *   (c) a deleted (and a doubled) trace line.
 *   (d) a wrong callee name, trace side and expect side; a wrong caller name.
 *   (e) a broken calibration (no REF, two REF, on == off, Maglev carrying the mask).
 *   (f) a deleted refusal line behind an absent edge.
 *   (g) two REAL children the spawn helper must report as they are: one that exits 2 (driver --bogus), one
 *       that exits 0 with the whole trace and one line on stderr (a temp copy ending in process.stderr.write).
 *   (h) CI-1: a typed workflow text through the same ciTie(): the job on another Node version, the job
 *       absent, no `npm test`, this file not named, no 0-skipped check -> a named FAIL each (no child,
 *       every Node).
 *   plus verdict unit rows over a typed trace (no child, every Node).
 *
 * Temp copies are `.mjs` files in an mkdtemp dir (removed after the run); the suite never writes the repo.
 * 59 tests; on the pinned Node 31 children (13 live, 13 on the copy, 5 control children), at most CAP at a
 * time, each with its own SIGKILL timeout.
 *
 * MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as PICK from '../Pick.js';

const T = { timeout: 120000 };
const CHILD_MS = 60000;
const CAP = 8;
const PIN_NODE = 'v26.8.2';
const PINNED = process.version === PIN_NODE;
const SKIP = process.platform === 'win32'
    ? 'NO VERDICT (a skip, not a pass): win32 is not shown to print the same --trace-turbo-inlining lines; this is win32 ' + process.version
    : PINNED ? false : 'NO VERDICT (a skip, not a pass): the inline pins are cut on Node ' + PIN_NODE + '; this is ' + process.version;
const OPT = SKIP === false ? T : { timeout: T.timeout, skip: SKIP };

const DRIVER = fileURLToPath(new URL('./inline/driver.mjs', import.meta.url));
const EXPECT = JSON.parse(readFileSync(new URL('./inline/expect.json', import.meta.url), 'utf8'));
const FLAGS = ['--allow-natives-syntax', '--no-concurrent-recompilation', '--trace-turbo-inlining'];

// The trace grammar, verbatim from node v26.8.2 (the Inlining line is LiteBisect's INLINE_RE):
//   Inlining 0x79bad368c8 {0x1e879e2e1e21 <SharedFunctionInfo pick>} into 0x79bad36b90 {0x1e879e2e8a59 <SharedFunctionInfo call_P2cBalancer>}
//   Cannot consider 0x79bad368c8 {0x1e879e2e1e21 <SharedFunctionInfo _pickAt>} for inlining (reason: exceeds bytecode limit)
// `Inlining small function(s) at call site #45:JSCall` is NOT an edge line (no SharedFunctionInfo).
const INLINE_RE = /^Inlining 0x[0-9a-f]+ \{0x[0-9a-f]+ <SharedFunctionInfo (\w+)>\} into 0x[0-9a-f]+ \{0x[0-9a-f]+ <SharedFunctionInfo (\w+)>\}/;
const REFUSE_RE = /^Cannot consider 0x[0-9a-f]+ \{0x[0-9a-f]+ <SharedFunctionInfo (\w+)>\} for inlining \(reason: ([^)]*)\)$/;

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// ---- expect.json -> specs (throws on a malformed file: no silent default) ---------------------------
function specsOf(x) {
    if (x === null || typeof x !== 'object' || !Array.isArray(x.callers) || x.callers.length === 0) {
        throw new Error('expect.json: no callers');
    }
    const specs = [];
    for (const c of x.callers) {
        if (c === null || typeof c !== 'object' || typeof c.caller !== 'string' || typeof c.cls !== 'string' || typeof c.ties !== 'string') {
            throw new Error('expect.json: a caller row is not {caller, cls, ties, edges}');
        }
        if (c.edges === null || typeof c.edges !== 'object' || Array.isArray(c.edges)) throw new Error('expect.json: bad edges of ' + c.caller);
        const refused = own(c, 'refused') ? c.refused : {};
        if (refused === null || typeof refused !== 'object' || Array.isArray(refused)) throw new Error('expect.json: bad refused of ' + c.caller);
        const edges = [];
        for (const callee of Object.keys(c.edges)) {
            const count = c.edges[callee];
            if (!/^\w+$/.test(callee) || !Number.isInteger(count) || count < 0) {
                throw new Error('expect.json: edge ' + c.caller + ' <- ' + callee + ' is not a name -> count');
            }
            const why = own(refused, callee) ? refused[callee] : null;
            if (why !== null && (typeof why !== 'string' || why === '' || count !== 0)) {
                throw new Error('expect.json: refused pin of ' + c.caller + ' <- ' + callee + ' needs a reason and a 0 count');
            }
            edges.push({ id: c.caller + ' <- ' + callee, callee, count, refused: why });
        }
        for (const k of Object.keys(refused)) {
            if (!own(c.edges, k)) throw new Error('expect.json: refused pin of ' + c.caller + ' <- ' + k + ' has no edge');
        }
        if (edges.length === 0) throw new Error('expect.json: ' + c.caller + ' has no edge');
        specs.push({ caller: c.caller, cls: c.cls, ties: c.ties, edges });
    }
    return specs;
}
const SPECS = specsOf(EXPECT);
function specOf(caller) {
    const s = SPECS.find((x) => x.caller === caller);
    assert.ok(s !== undefined, 'expect.json has no caller ' + caller);
    return s;
}

// ---- the verdict: pure over (spec, child result, module URL the child was handed) --------------------
/**
 * { rows, noVerdict, mask, status, acc, counts, refusals }. rows: one per pinned edge of `spec`, then one
 * FAILING row per unpinned edge traced into the caller; row = { id, callee, n, ok, reason }.
 */
function verdict(spec, res, moduleUrl) {
    let nv = null;
    let text = '';
    if (res === null || typeof res !== 'object') nv = 'NO VERDICT: no child result';
    else if (res.error !== null) nv = 'NO VERDICT: child failed: ' + res.error;
    else if (res.stderr !== '') nv = 'NO VERDICT: child wrote to stderr: ' + String(res.stderr).slice(0, 512);
    else text = String(res.stdout).replace(/\r\n/g, '\n');
    const inl = new Map();
    const refusals = [];
    const refs = [];
    const rowLines = [];
    const dones = [];
    const modules = [];
    const halts = [];
    const strays = [];
    for (const line of text.split('\n')) {
        let m = INLINE_RE.exec(line);
        if (m) { if (m[2] === spec.caller) inl.set(m[1], (inl.get(m[1]) || 0) + 1); continue; }
        if (line.startsWith('Inlining 0x')) { strays.push(line); continue; }
        m = REFUSE_RE.exec(line);
        if (m) { refusals.push(m[1] + ': ' + m[2]); continue; }
        m = /^REF on=(\d+) off=(\d+) maglev=(\d+)$/.exec(line);
        if (m) { refs.push({ on: Number(m[1]), off: Number(m[2]), maglev: Number(m[3]) }); continue; }
        m = /^ROW (\w+) status=(\d+)$/.exec(line);
        if (m) { rowLines.push({ caller: m[1], status: Number(m[2]) }); continue; }
        m = /^DONE rows=(\d+) caller=(\w+) cls=(\w+) ties=(\w+) acc=(\d+)$/.exec(line);
        if (m) { dones.push({ rows: Number(m[1]), caller: m[2], cls: m[3], ties: m[4], acc: Number(m[5]) }); continue; }
        m = /^MODULE (\S+)$/.exec(line);
        if (m) { modules.push(m[1]); continue; }
        m = /^NOVERDICT (.*)$/.exec(line);
        if (m) halts.push(m[1]);
    }
    let mask = 0;
    if (nv === null && halts.length !== 0) nv = 'NO VERDICT: the driver refused: ' + halts[0];
    if (nv === null && strays.length !== 0) nv = 'NO VERDICT: unparsed Inlining line: ' + strays[0].slice(0, 200);
    if (nv === null && modules.length !== 1) nv = 'NO VERDICT: ' + modules.length + ' MODULE lines';
    if (nv === null && modules[0] !== moduleUrl) nv = 'NO VERDICT: MODULE line names ' + modules[0] + ', not ' + moduleUrl;
    if (nv === null && refs.length !== 1) nv = 'NO VERDICT: ' + refs.length + ' REF lines';
    if (nv === null) {
        mask = refs[0].on & ~refs[0].off & ~1;
        if (mask === 0) nv = 'NO VERDICT: TurboFan bits not calibrated (on=' + refs[0].on + ' off=' + refs[0].off + ')';
        else if ((refs[0].maglev & mask) === mask) nv = 'NO VERDICT: Maglev ref carries the TurboFan mask ' + mask;
    }
    if (nv === null && rowLines.length !== 1) nv = 'NO VERDICT: ' + rowLines.length + ' ROW lines';
    if (nv === null && rowLines[0].caller !== spec.caller) nv = 'NO VERDICT: ROW line names ' + rowLines[0].caller + ', not ' + spec.caller;
    if (nv === null && dones.length !== 1) nv = 'NO VERDICT: ' + dones.length + ' DONE lines';
    if (nv === null && (dones[0].rows !== 1 || dones[0].caller !== spec.caller || dones[0].cls !== spec.cls || dones[0].ties !== spec.ties)) {
        nv = 'NO VERDICT: DONE line names rows=' + dones[0].rows + ' ' + dones[0].caller + ' / ' + dones[0].cls + ' / ' + dones[0].ties;
    }
    const status = rowLines.length === 1 ? rowLines[0].status : NaN;
    const rows = spec.edges.map((e) => {
        const n = inl.get(e.callee) || 0;
        let reason = null;
        if (nv !== null) reason = nv;
        else if ((status & mask) !== mask) reason = 'caller not TurboFan (status ' + status + ', mask ' + mask + ')';
        else if (n !== e.count) reason = n + ' Inlining lines, expected ' + e.count;
        else if (e.refused !== null && !refusals.includes(e.callee + ': ' + e.refused)) {
            reason = 'no `Cannot consider ' + e.callee + ' for inlining (reason: ' + e.refused + ')` line';
        }
        return { id: e.id, callee: e.callee, n, ok: reason === null, reason };
    });
    const pinned = new Set(spec.edges.map((e) => e.callee));
    for (const [callee, n] of inl) {
        if (pinned.has(callee)) continue;
        rows.push({
            id: spec.caller + ' <- ' + callee + ' (unpinned)', callee, n, ok: false,
            reason: nv !== null ? nv : n + ' Inlining lines, no pin (unpinned edge)',
        });
    }
    const counts = {};
    for (const r of rows) counts[r.callee] = r.n;
    return { rows, noVerdict: nv, mask, status, acc: dones.length === 1 ? dones[0].acc : NaN, counts, refusals };
}

const failing = (v) => v.rows.filter((r) => !r.ok).map((r) => r.id).sort();
const fmt = (v) => v.rows.filter((r) => !r.ok).map((r) => r.id + ': ' + r.reason).join('\n');

// ---- pure helpers for the controls -----------------------------------------------------------------
/** The child result with its stdout rewritten by fn; asserts the rewrite changed something. */
function edit(res, fn) {
    const before = String(res.stdout);
    const now = fn(before);
    assert.notEqual(now, before, 'the mutation did not apply');
    return { error: res.error, stderr: res.stderr, stdout: now };
}
function edgeLineAt(lines, callee, caller) {
    return lines.findIndex((l) => { const m = INLINE_RE.exec(l); return m !== null && m[1] === callee && m[2] === caller; });
}
/** Remove (delta -1) or double (delta +1) the first `Inlining <callee> into <caller>` line. */
function shiftEdge(callee, caller, delta) {
    return (text) => {
        const lines = text.split('\n');
        const i = edgeLineAt(lines, callee, caller);
        if (i < 0) return text;
        if (delta < 0) lines.splice(i, 1);
        else lines.splice(i, 0, lines[i]);
        return lines.join('\n');
    };
}
/** [start, end) of `export class <cls> ` up to the next `export class` (or EOF); null if missing or doubled. */
function spanOf(text, cls) {
    const marker = '\nexport class ' + cls + ' ';
    const a = text.indexOf(marker);
    if (a < 0 || text.indexOf(marker, a + 1) >= 0) return null;
    const b = text.indexOf('\nexport class ', a + 1);
    return [a + 1, b < 0 ? text.length : b + 1];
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
/** The file: URL the driver reports for a LITE_PICK_MODULE value (the driver's own rule); null if refused. */
function moduleUrlOf(value) {
    if (value === undefined) return new URL('../Pick.js', import.meta.url).href;
    if (value.startsWith('file:')) return value;
    if (isAbsolute(value)) return pathToFileURL(value).href;
    return null;
}

// ---- children ---------------------------------------------------------------------------------------
let running = 0;
const queue = [];
/** One driver child. modulePath: the LITE_PICK_MODULE it gets (undefined = unset = the repo's Pick.js). */
function drive(caller, modulePath, extra) {
    const env = { ...process.env };
    if (modulePath === undefined) delete env.LITE_PICK_MODULE;
    else env.LITE_PICK_MODULE = modulePath;
    const args = [...FLAGS, DRIVER, '--caller', caller, ...extra];
    return new Promise((resolve) => {
        const go = () => {
            running++;
            execFile(process.execPath, args, {
                encoding: 'utf8', timeout: CHILD_MS, killSignal: 'SIGKILL', maxBuffer: 1 << 26, env,
            }, (err, stdout, stderr) => {
                running--;
                const next = queue.shift();
                if (next !== undefined) next();
                resolve({
                    error: err ? String(err.message).slice(0, 1024) + (err.signal ? ' signal ' + err.signal : '') +
                        ' | stdout: ' + String(stdout).slice(0, 512) : null,
                    stdout: String(stdout),
                    stderr: String(stderr),
                });
            }).stdin.end();
        };
        if (running < CAP) go();
        else queue.push(go);
    });
}

// The module under test: this process's LITE_PICK_MODULE is handed on to the live rows as it is.
const ENV_MODULE = process.env.LITE_PICK_MODULE;
const MODULE_URL = moduleUrlOf(ENV_MODULE);
let SRC = null;
if (MODULE_URL !== null) {
    try { SRC = readFileSync(fileURLToPath(MODULE_URL)); } catch { SRC = null; }
}

const NEVER_CALLER = 'call_P2cBalancer';
const PAD_CALLER = 'call_RoundRobinBalancer';
const PAD_CLASS = 'RoundRobinBalancer';
const PAD_ANCHOR = '\n    pick() {';
const PAD_STMT = ' void this._cap;';
const PAD_BIG_N = 128;
const STDERR_LINE = 'pick-inline stderr control';

let TMP = null;
let COPY_PATH = null;
let PAD1_PATH = null;
let PADBIG_PATH = null;
let STDERR_PATH = null;
const LIVE = new Map();
const COPY = new Map();
let NEVER_JOB = null;
let PAD1_JOB = null;
let PADBIG_JOB = null;
let BOGUS_JOB = null;
let STDERR_JOB = null;
if (SKIP === false) {
    for (const s of SPECS) LIVE.set(s.caller, drive(s.caller, ENV_MODULE, []));
    NEVER_JOB = drive(NEVER_CALLER, ENV_MODULE, ['--never-opt']);
    BOGUS_JOB = drive(PAD_CALLER, ENV_MODULE, ['--bogus']);
    if (SRC !== null) {
        TMP = mkdtempSync(join(tmpdir(), 'pick-inline-'));
        COPY_PATH = join(TMP, 'Pick.copy.mjs');
        writeFileSync(COPY_PATH, SRC);
        for (const s of SPECS) COPY.set(s.caller, drive(s.caller, COPY_PATH, []));
        const text = SRC.toString('utf8');
        STDERR_PATH = join(TMP, 'Pick.stderr.mjs');
        writeFileSync(STDERR_PATH, text + '\nprocess.stderr.write(' + JSON.stringify(STDERR_LINE + '\n') + ');\n');
        STDERR_JOB = drive(PAD_CALLER, STDERR_PATH, []);
        const pad1 = insertIn(text, PAD_CLASS, PAD_ANCHOR, PAD_STMT);
        const padBig = insertIn(text, PAD_CLASS, PAD_ANCHOR, PAD_STMT.repeat(PAD_BIG_N));
        if (pad1 !== null && padBig !== null) {
            PAD1_PATH = join(TMP, 'Pick.pad1.mjs');
            PADBIG_PATH = join(TMP, 'Pick.padbig.mjs');
            writeFileSync(PAD1_PATH, pad1);
            writeFileSync(PADBIG_PATH, padBig);
            PAD1_JOB = drive(PAD_CALLER, PAD1_PATH, []);
            PADBIG_JOB = drive(PAD_CALLER, PADBIG_PATH, []);
        }
    }
}
const CONTROL_JOBS = () => [NEVER_JOB, PAD1_JOB, PADBIG_JOB, BOGUS_JOB, STDERR_JOB].filter((j) => j !== null);
const CHILDREN = LIVE.size + COPY.size + CONTROL_JOBS().length;

after(async () => {
    await Promise.allSettled([...LIVE.values(), ...COPY.values(), ...CONTROL_JOBS()]);
    if (TMP !== null) rmSync(TMP, { recursive: true, force: true });
});

/** The live child result of a caller (asserts it was spawned). */
async function liveOf(caller) {
    const job = LIVE.get(caller);
    assert.ok(job !== undefined, 'no live child for ' + caller);
    return job;
}
/** The live verdict of a caller; asserts it is clean, so a control starts from a passing twin. */
async function cleanLive(caller) {
    const spec = specOf(caller);
    const v = verdict(spec, await liveOf(caller), MODULE_URL);
    assert.deepEqual(failing(v), [], 'the live twin of the control must pass:\n' + fmt(v));
    return v;
}

// ---- census + verdict unit rows: no child, every Node ------------------------------------------------
const TIE_CLASSES = ['LeastConnBalancer', 'NqBalancer', 'SedBalancer'];
const KEYED_CLASSES = ['BoundedLoadBalancer', 'ConsistentHashBalancer', 'PeakEwmaBalancer'];

test('IP-2 census: expect.json callers == the hot classes of Pick.js x their tie modes (13), one driver literal each, 33 edges', T, (t) => {
    t.diagnostic('node ' + process.version + ' V8 ' + process.versions.v8 + ' ' + process.platform + '; module under test: ' +
        (MODULE_URL === null ? 'INVALID LITE_PICK_MODULE' : MODULE_URL) + '; children: ' + CHILDREN);
    assert.ok(MODULE_URL !== null, 'LITE_PICK_MODULE is not an absolute path or a file: URL');
    assert.ok(SRC !== null, 'the module under test is not readable: ' + MODULE_URL);
    assert.equal(EXPECT.pinned.node, PIN_NODE, 'expect.json pin != the literal skip predicate');
    const hot = Object.keys(PICK).filter((k) => typeof PICK[k] === 'function' && PICK[k].prototype instanceof PICK.BalancerBase).sort();
    assert.equal(hot.length, 10, 'the public roster has 10 strategies');
    const want = [];
    for (const cls of hot) {
        if (TIE_CLASSES.includes(cls)) want.push('call_' + cls + '_rotate|' + cls + '|rotate', 'call_' + cls + '_random|' + cls + '|random');
        else want.push('call_' + cls + '|' + cls + '|none');
    }
    assert.deepEqual(SPECS.map((s) => s.caller + '|' + s.cls + '|' + s.ties).sort(), want.sort());
    assert.equal(SPECS.length, 13);
    assert.equal(new Set(SPECS.map((s) => s.caller)).size, 13);
    let edges = 0, present = 0, lines = 0, refused = 0;
    for (const s of SPECS) {
        assert.ok(s.edges.some((e) => e.count > 0), s.caller + ' pins no present edge (nothing would prove its trace alive)');
        assert.equal(new Set(s.edges.map((e) => e.callee)).size, s.edges.length, s.caller + ': duplicate callee');
        for (const e of s.edges) {
            edges++;
            lines += e.count;
            if (e.count > 0) present++;
            if (e.refused !== null) refused++;
        }
    }
    assert.equal(edges, 33, 'pinned edges');
    assert.equal(present, 19, 'present edges');
    assert.equal(lines, 23, 'pinned Inlining lines');
    assert.equal(refused, 1, 'one refused pin');
    assert.equal(specOf('call_PeakEwmaBalancer').edges.find((e) => e.callee === '_pickAt').refused, 'exceeds bytecode limit');
    // the driver: exactly one literal per caller, of the one shape, and one table row naming its class + tie mode
    const dsrc = readFileSync(DRIVER, 'utf8');
    const cnt = (needle) => dsrc.split(needle).length - 1;
    const literals = [];
    const re = /^function (call_\w+)\(/gm;
    let m;
    while ((m = re.exec(dsrc)) !== null) literals.push(m[1]);
    assert.deepEqual(literals.slice().sort(), SPECS.map((s) => s.caller).sort(), 'driver caller literals != expect.json callers');
    for (const s of SPECS) {
        const body = KEYED_CLASSES.includes(s.cls)
            ? '(b, o, n, k) { for (let i = 0; i < n; i++) o[i] = b.pick(k[i]); return n; }'
            : '(b, o, n) { for (let i = 0; i < n; i++) o[i] = b.pick(); return n; }';
        assert.equal(cnt('\nfunction ' + s.caller + body + '\n'), 1, s.caller + ': the literal is not the one pick-door loop');
        assert.equal(cnt('\n    [' + s.caller + ", '" + s.cls + "', '" + s.ties + "'],\n"), 1, s.caller + ': no table row for ' + s.cls + ' / ' + s.ties);
    }
    for (const f of FLAGS) assert.equal(cnt("'" + f + "'"), 1, 'the driver does not require ' + f);
});

test('IP-3 control: verdict() fails closed on every defect of a typed trace (unit rows, no child)', T, () => {
    const URL_A = 'file:///x/Pick.js';
    const edge = (callee, caller) => 'Inlining 0x79bad368c8 {0x1e879e2e1e21 <SharedFunctionInfo ' + callee +
        '>} into 0x79bad36b90 {0x1e879e2e8a59 <SharedFunctionInfo ' + caller + '>}';
    const refuse = (callee, why) => 'Cannot consider 0x79bad368c8 {0x1e879e2e1e21 <SharedFunctionInfo ' + callee +
        '>} for inlining (reason: ' + why + ')';
    const spec = {
        caller: 'call_X', cls: 'X', ties: 'none',
        edges: [
            { id: 'call_X <- pick', callee: 'pick', count: 1, refused: null },
            { id: 'call_X <- _draw', callee: '_draw', count: 2, refused: null },
            { id: 'call_X <- _big', callee: '_big', count: 0, refused: 'exceeds bytecode limit' },
            { id: 'call_X <- _cold', callee: '_cold', count: 0, refused: null },
        ],
    };
    const ALL = spec.edges.map((e) => e.id).sort();
    const GOOD = [
        'MODULE ' + URL_A,
        'REF on=41 off=65 maglev=25',
        'Considering 0x79bad368c8 {0x1e879e2e1e21 <SharedFunctionInfo pick>} for inlining with 0x79bad37c18 {0x1e879e2e7c91 <FeedbackVector[15]>}',
        'Inlining small function(s) at call site #45:JSCall',
        edge('pick', 'call_X'),
        edge('_draw', 'call_X'),
        edge('_draw', 'call_X'),
        edge('_cold', 'pick'),
        refuse('_big', 'exceeds bytecode limit'),
        'ROW call_X status=41',
        'DONE rows=1 caller=call_X cls=X ties=none acc=7',
        '',
    ].join('\n');
    const ok = (out) => ({ error: null, stderr: '', stdout: out });
    const v0 = verdict(spec, ok(GOOD), URL_A);
    assert.deepEqual(failing(v0), [], fmt(v0));
    assert.equal(v0.noVerdict, null);
    assert.equal(v0.mask, 40, 'on 41 & ~off 65 & ~1');
    assert.equal(v0.status, 41);
    assert.equal(v0.acc, 7);
    assert.deepEqual(v0.counts, { pick: 1, _draw: 2, _big: 0, _cold: 0 }, 'a line into another caller is not counted');
    assert.deepEqual(failing(verdict(spec, ok(GOOD.replace(/\n/g, '\r\n')), URL_A)), [], 'CRLF child output');
    // every NO VERDICT fails EVERY row, the absent ones too
    const nv = (res, want, url) => {
        const v = verdict(spec, res, url === undefined ? URL_A : url);
        assert.match(String(v.noVerdict), want);
        assert.deepEqual(failing(v), ALL, 'a NO VERDICT must fail every row');
        for (const r of v.rows) assert.match(r.reason, /^NO VERDICT: /);
    };
    nv(null, /no child result/);
    nv({ error: 'exit 2', stderr: '', stdout: GOOD }, /child failed: exit 2/);
    nv({ error: null, stderr: 'warning', stdout: GOOD }, /child wrote to stderr: warning/);
    nv({ error: null, stdout: GOOD }, /child wrote to stderr/, undefined);
    nv(ok(GOOD + 'NOVERDICT missing node flag --x\n'), /the driver refused: missing node flag --x/);
    // an edge line whose callee (or caller) name is not \w+ cannot be attributed: NO VERDICT, never dropped
    const raw = (callee, caller) => 'Inlining 0x79bad368c8 {0x1e879e2e1e21 <SharedFunctionInfo' + callee +
        '>} into 0x79bad36b90 {0x1e879e2e8a59 <SharedFunctionInfo' + caller + '>}';
    assert.equal(raw(' pick', ' call_X'), edge('pick', 'call_X'), 'raw() is the edge grammar');
    nv(ok(GOOD + raw(' $h', ' call_X') + '\n'), /^NO VERDICT: unparsed Inlining line: Inlining 0x79bad368c8 \{0x1e879e2e1e21 <SharedFunctionInfo \$h>\} into /);
    nv(ok(GOOD + raw(' #p', ' call_X') + '\n'), /unparsed Inlining line: .*<SharedFunctionInfo #p>\} into /);
    nv(ok(GOOD + raw(' get g', ' call_X') + '\n'), /unparsed Inlining line: .*<SharedFunctionInfo get g>\} into /);
    nv(ok(GOOD + raw('', ' call_X') + '\n'), /unparsed Inlining line: .*<SharedFunctionInfo>\} into /);
    nv(ok(GOOD + raw(' pick', ' $caller') + '\n'), /unparsed Inlining line: .*<SharedFunctionInfo \$caller>\}$/);
    nv(ok(GOOD + raw(' pick', '') + '\n'), /unparsed Inlining line: /);
    nv(ok(raw(' $h', ' call_X') + '\n' + GOOD), /unparsed Inlining line: /);
    assert.equal(verdict(spec, ok(GOOD + raw(' $h', ' call_X') + 'x'.repeat(400) + '\n'), URL_A).noVerdict.length,
        'NO VERDICT: unparsed Inlining line: '.length + 200, 'the quoted line is cut at 200 chars');
    nv(ok(GOOD.replace('MODULE ' + URL_A + '\n', '')), /0 MODULE lines/);
    nv(ok('MODULE ' + URL_A + '\n' + GOOD), /2 MODULE lines/);
    nv(ok(GOOD), /MODULE line names file:\/\/\/x\/Pick\.js, not file:\/\/\/y\/Pick\.js/, 'file:///y/Pick.js');
    nv(ok(GOOD.replace('REF on=41 off=65 maglev=25\n', '')), /0 REF lines/);
    nv(ok(GOOD.replace('REF on=41 off=65 maglev=25\n', 'REF on=41 off=65 maglev=25\nREF on=41 off=65 maglev=25\n')), /2 REF lines/);
    nv(ok(GOOD.replace('REF on=41 off=65', 'REF on=41 off=41')), /TurboFan bits not calibrated \(on=41 off=41\)/);
    nv(ok(GOOD.replace('REF on=41 off=65', 'REF on=65 off=65')), /TurboFan bits not calibrated/);
    nv(ok(GOOD.replace('REF on=41 off=65', 'REF on=1 off=0')), /TurboFan bits not calibrated/, undefined);
    nv(ok(GOOD.replace('maglev=25', 'maglev=41')), /Maglev ref carries the TurboFan mask 40/);
    nv(ok(GOOD.replace('REF on=41', ' REF on=41')), /0 REF lines/);
    nv(ok(GOOD.replace('ROW call_X status=41\n', '')), /0 ROW lines/);
    nv(ok(GOOD.replace('ROW call_X status=41\n', 'ROW call_X status=41\nROW call_Y status=41\n')), /2 ROW lines/);
    nv(ok(GOOD.replace('ROW call_X status', 'ROW call_Y status')), /ROW line names call_Y, not call_X/);
    nv(ok(GOOD.replace('ROW call_X status=41', 'ROW call_X status=x')), /0 ROW lines/);
    nv(ok(GOOD.replace(/DONE .*\n/, '')), /0 DONE lines/);
    nv(ok(GOOD.replace('DONE rows=1', 'DONE rows=2')), /DONE line names rows=2/);
    nv(ok(GOOD.replace('caller=call_X cls', 'caller=call_Y cls')), /DONE line names rows=1 call_Y \/ X \/ none/);
    nv(ok(GOOD.replace('cls=X ties', 'cls=Y ties')), /DONE line names rows=1 call_X \/ Y \/ none/);
    nv(ok(GOOD.replace('ties=none', 'ties=random')), /DONE line names rows=1 call_X \/ X \/ random/);
    nv(ok(''), /0 MODULE lines/);
    // the tier: a caller without the calibrated bits fails every row, the absent ones too
    for (const st of [65, 16385, 25, 1, 8, 32]) {
        const v = verdict(spec, ok(GOOD.replace('ROW call_X status=41', 'ROW call_X status=' + st)), URL_A);
        assert.equal(v.noVerdict, null);
        assert.deepEqual(failing(v), ALL, 'status ' + st);
        for (const r of v.rows) assert.equal(r.reason, 'caller not TurboFan (status ' + st + ', mask 40)');
    }
    assert.deepEqual(failing(verdict(spec, ok(GOOD.replace('ROW call_X status=41', 'ROW call_X status=105')), URL_A)), [], 'extra bits are fine');
    // the count: exact, per edge
    const one = (out, id, want) => {
        const v = verdict(spec, ok(out), URL_A);
        assert.equal(v.noVerdict, null);
        assert.deepEqual(failing(v), [id]);
        assert.equal(v.rows.find((r) => r.id === id).reason, want);
    };
    one(GOOD.replace(edge('pick', 'call_X') + '\n', ''), 'call_X <- pick', '0 Inlining lines, expected 1');
    one(GOOD.replace(edge('pick', 'call_X') + '\n', edge('pick', 'call_X') + '\n' + edge('pick', 'call_X') + '\n'),
        'call_X <- pick', '2 Inlining lines, expected 1');
    one(GOOD.replace(edge('_draw', 'call_X') + '\n', ''), 'call_X <- _draw', '1 Inlining lines, expected 2');
    one(GOOD + edge('_draw', 'call_X') + '\n', 'call_X <- _draw', '3 Inlining lines, expected 2');
    one(GOOD + edge('_cold', 'call_X') + '\n', 'call_X <- _cold', '1 Inlining lines, expected 0');
    one(GOOD + edge('_big', 'call_X') + '\n', 'call_X <- _big', '1 Inlining lines, expected 0');
    one(GOOD.replace(refuse('_big', 'exceeds bytecode limit') + '\n', ''), 'call_X <- _big',
        'no `Cannot consider _big for inlining (reason: exceeds bytecode limit)` line');
    one(GOOD.replace(refuse('_big', 'exceeds bytecode limit'), refuse('_big', 'no feedback vector')), 'call_X <- _big',
        'no `Cannot consider _big for inlining (reason: exceeds bytecode limit)` line');
    one(GOOD.replace(refuse('_big', 'exceeds bytecode limit'), refuse('_cold', 'exceeds bytecode limit')), 'call_X <- _big',
        'no `Cannot consider _big for inlining (reason: exceeds bytecode limit)` line');
    one(GOOD.replace(edge('pick', 'call_X'), ' ' + edge('pick', 'call_X')), 'call_X <- pick', '0 Inlining lines, expected 1');
    // an unpinned edge is an extra FAILING row
    one(GOOD + edge('_new', 'call_X') + '\n', 'call_X <- _new (unpinned)', '1 Inlining lines, no pin (unpinned edge)');
    const renamed = verdict(spec, ok(GOOD.replace(edge('pick', 'call_X'), edge('pickX', 'call_X'))), URL_A);
    assert.deepEqual(failing(renamed), ['call_X <- pick', 'call_X <- pickX (unpinned)']);
    assert.deepEqual(renamed.counts, { pick: 0, _draw: 2, _big: 0, _cold: 0, pickX: 1 });
    // specsOf: a malformed expect.json throws
    const row = (o) => ({ callers: [{ caller: 'call_X', cls: 'X', ties: 'none', edges: { pick: 1 }, ...o }] });
    assert.deepEqual(specsOf(row({})), [{ caller: 'call_X', cls: 'X', ties: 'none', edges: [{ id: 'call_X <- pick', callee: 'pick', count: 1, refused: null }] }]);
    assert.deepEqual(specsOf(row({ edges: { a: 0 }, refused: { a: 'why' } }))[0].edges, [{ id: 'call_X <- a', callee: 'a', count: 0, refused: 'why' }]);
    assert.throws(() => specsOf(null), /no callers/);
    assert.throws(() => specsOf({ callers: [] }), /no callers/);
    assert.throws(() => specsOf({ callers: [null] }), /not \{caller, cls, ties, edges\}/);
    assert.throws(() => specsOf(row({ ties: 0 })), /not \{caller, cls, ties, edges\}/);
    assert.throws(() => specsOf(row({ edges: null })), /bad edges/);
    assert.throws(() => specsOf(row({ edges: [1] })), /bad edges/);
    assert.throws(() => specsOf(row({ edges: {} })), /has no edge/);
    assert.throws(() => specsOf(row({ edges: { pick: -1 } })), /not a name -> count/);
    assert.throws(() => specsOf(row({ edges: { pick: 1.5 } })), /not a name -> count/);
    assert.throws(() => specsOf(row({ edges: { pick: '1' } })), /not a name -> count/);
    assert.throws(() => specsOf(row({ edges: { 'a b': 1 } })), /not a name -> count/);
    assert.throws(() => specsOf(row({ refused: null })), /bad refused/);
    assert.throws(() => specsOf(row({ refused: { pick: 'why' } })), /needs a reason and a 0 count/);
    assert.throws(() => specsOf(row({ edges: { a: 0 }, refused: { a: '' } })), /needs a reason and a 0 count/);
    assert.throws(() => specsOf(row({ refused: { other: 'why' } })), /has no edge/);
    // the helpers of the controls
    const two = edge('a', 'c') + '\n' + edge('b', 'c') + '\n';
    assert.equal(shiftEdge('a', 'c', -1)(two), edge('b', 'c') + '\n');
    assert.equal(shiftEdge('b', 'c', 1)(two), edge('a', 'c') + '\n' + edge('b', 'c') + '\n' + edge('b', 'c') + '\n');
    assert.equal(shiftEdge('z', 'c', -1)(two), two, 'no such line: unchanged (edit() then refuses it)');
    assert.throws(() => edit(ok(two), (s) => s), /the mutation did not apply/);
    const text = 'x\nexport class A extends Z {\n    pick() {}\n}\nexport class B extends Z {\n    pick() {}\n}\n';
    assert.equal(insertIn(text, 'A', '\n    pick() {', ' void 0;'), text.replace('pick() {', 'pick() { void 0;'));
    assert.equal(insertIn(text, 'C', '\n    pick() {', ' void 0;'), null, 'no such class');
    assert.equal(insertIn(text.replace('export class B extends Z {\n', ''), 'A', '\n    pick() {', ' void 0;'), null, 'doubled in the class');
    assert.equal(spanOf(text + text, 'A'), null, 'doubled class');
    assert.equal(moduleUrlOf(undefined), new URL('../Pick.js', import.meta.url).href);
    assert.equal(moduleUrlOf('file:///a/Pick.js'), 'file:///a/Pick.js');
    assert.equal(moduleUrlOf('relative/Pick.js'), null);
    assert.equal(moduleUrlOf(''), null, 'an empty value is refused, not the default');
});

// ---- the gate: the pinned Node only ---------------------------------------------------------------------
test('IP-5 the pinned Node carries the pinned V8', OPT, () => {
    assert.ok(process.versions.v8.startsWith(EXPECT.pinned.v8Prefix), 'V8 ' + process.versions.v8 + ' is not ' + EXPECT.pinned.v8Prefix);
});

for (const spec of SPECS) {
    test('IP-3 ' + spec.caller + ': calibrated, in TurboFan, every edge at its pin, no unpinned edge', OPT, async (t) => {
        const v = verdict(spec, await liveOf(spec.caller), MODULE_URL);
        t.diagnostic(spec.caller + ' status=' + v.status + ' mask=' + v.mask + ' ' + JSON.stringify(v.counts));
        assert.equal(v.noVerdict, null, String(v.noVerdict));
        assert.ok(v.mask !== 0);
        assert.deepEqual(failing(v), [], fmt(v));
        assert.equal(v.rows.length, spec.edges.length);
    });
    for (const e of spec.edges) {
        const what = e.count === 0 ? 'ABSENT (0 lines)' + (e.refused === null ? '' : ', refused: ' + e.refused) : 'x' + e.count;
        test('IP-3 edge ' + e.id + ' ' + what, OPT, async () => {
            const v = verdict(spec, await liveOf(spec.caller), MODULE_URL);
            const r = v.rows.find((x) => x.id === e.id);
            assert.ok(r !== undefined, 'no row for ' + e.id);
            assert.ok(r.ok, r.id + ': ' + r.reason);
            assert.equal(r.n, e.count);
        });
    }
}

test('IP-6 seam: a byte-identical temp copy of Pick.js through LITE_PICK_MODULE gets identical edge counts', OPT, async (t) => {
    assert.ok(SRC !== null && COPY_PATH !== null, 'no copy was made');
    assert.equal(Buffer.compare(readFileSync(COPY_PATH), SRC), 0, 'the copy is not byte-identical');
    const copyUrl = pathToFileURL(COPY_PATH).href;
    assert.notEqual(copyUrl, MODULE_URL);
    let edges = 0;
    for (const spec of SPECS) {
        const live = verdict(spec, await liveOf(spec.caller), MODULE_URL);
        const res = COPY.get(spec.caller);
        assert.ok(res !== undefined, 'no copy child for ' + spec.caller);
        const copy = verdict(spec, await res, copyUrl);
        assert.equal(copy.noVerdict, null, String(copy.noVerdict));
        assert.deepEqual(failing(copy), [], fmt(copy));
        assert.deepEqual(copy.counts, live.counts, spec.caller + ': edge counts differ on the copy');
        assert.equal(copy.acc, live.acc, spec.caller + ': the copy made other picks');
        edges += copy.rows.length;
        // teeth: the copy's output judged as the live module's is NO VERDICT (the seam is really read)
        const cross = verdict(spec, await res, MODULE_URL);
        assert.match(String(cross.noVerdict), /^NO VERDICT: MODULE line names /);
        assert.equal(failing(cross).length, spec.edges.length);
    }
    assert.equal(edges, 33);
    t.diagnostic('copy ' + copyUrl + ': 33 edges identical over ' + SPECS.length + ' callers');
});

// ---- must-fail controls --------------------------------------------------------------------------------
test('IP-4 control (a) NEVEROPT: a caller that never reaches TurboFan fails every row, the absent ones too', OPT, async (t) => {
    const spec = specOf(NEVER_CALLER);
    const live = await cleanLive(NEVER_CALLER);
    const v = verdict(spec, await NEVER_JOB, MODULE_URL);
    t.diagnostic('NEVEROPT ' + NEVER_CALLER + ' status=' + v.status + ' mask=' + v.mask);
    // the ONLY defect is the tier: the child ran, calibrated, and made the same picks
    assert.equal(v.noVerdict, null, String(v.noVerdict));
    assert.equal(v.mask, live.mask);
    assert.equal(v.acc, live.acc, 'the planted caller made other picks');
    assert.deepEqual(failing(v), spec.edges.map((e) => e.id).sort());
    for (const r of v.rows) assert.match(r.reason, /^caller not TurboFan \(status \d+, mask \d+\)$/);
    // and the live trace (every Inlining line present) under the planted status still fails every row
    const spliced = edit(await liveOf(NEVER_CALLER), (s) => s.replace(/^ROW (\w+) status=\d+$/m, (_, c) => 'ROW ' + c + ' status=' + v.status));
    const w = verdict(spec, spliced, MODULE_URL);
    assert.equal(w.noVerdict, null);
    assert.deepEqual(w.counts, live.counts);
    assert.deepEqual(failing(w), spec.edges.map((e) => e.id).sort());
    for (const r of w.rows) assert.match(r.reason, /^caller not TurboFan /);
});

test('IP-4 control (b) PADBIG: a callee too big to inline fails its edge (128 no-op statements in RoundRobinBalancer#pick); PAD1 still inlines', OPT, async (t) => {
    const spec = specOf(PAD_CALLER);
    const live = await cleanLive(PAD_CALLER);
    assert.ok(PAD1_JOB !== null && PADBIG_JOB !== null, 'PAD: anchor not matched exactly once in ' + PAD_CLASS);
    const small = verdict(spec, await PAD1_JOB, pathToFileURL(PAD1_PATH).href);
    assert.deepEqual(failing(small), [], 'PAD1 (one statement) must still inline:\n' + fmt(small));
    assert.equal(small.acc, live.acc);
    const v = verdict(spec, await PADBIG_JOB, pathToFileURL(PADBIG_PATH).href);
    t.diagnostic('PADBIG ' + fmt(v) + ' | ' + v.refusals.join(', '));
    // the ONLY defect is the size: same picks, calibrated, the caller in TurboFan, V8 names the reason
    assert.equal(v.noVerdict, null, String(v.noVerdict));
    assert.equal(v.acc, live.acc, 'behaviour unchanged: the padded copy makes the same picks');
    assert.equal(v.status & v.mask, v.mask, 'the caller is in TurboFan');
    assert.ok(v.refusals.includes('pick: exceeds bytecode limit'), 'V8 did not name the size as its reason: ' + v.refusals.join(', '));
    assert.deepEqual(failing(v), [PAD_CALLER + ' <- pick']);
    assert.equal(v.rows[0].reason, '0 Inlining lines, expected 1');
});

test('IP-4 control (c): one deleted trace line fails that row only; one doubled line too', OPT, async () => {
    const p2c = specOf('call_P2cBalancer');
    await cleanLive('call_P2cBalancer');
    const res = await liveOf('call_P2cBalancer');
    for (const [callee, delta, want] of [['_draw', -1, '2 Inlining lines, expected 3'], ['_draw', 1, '4 Inlining lines, expected 3'],
        ['nextBelow', -1, '2 Inlining lines, expected 3'], ['pick', -1, '0 Inlining lines, expected 1'], ['pick', 1, '2 Inlining lines, expected 1']]) {
        const v = verdict(p2c, edit(res, shiftEdge(callee, 'call_P2cBalancer', delta)), MODULE_URL);
        assert.equal(v.noVerdict, null);
        assert.deepEqual(failing(v), ['call_P2cBalancer <- ' + callee]);
        assert.equal(v.rows.find((r) => !r.ok).reason, want);
    }
    for (const spec of SPECS) {
        const first = spec.edges.find((e) => e.count > 0);
        await cleanLive(spec.caller);
        const v = verdict(spec, edit(await liveOf(spec.caller), shiftEdge(first.callee, spec.caller, -1)), MODULE_URL);
        assert.deepEqual(failing(v), [first.id], spec.caller);
        assert.equal(v.rows.find((r) => !r.ok).reason, (first.count - 1) + ' Inlining lines, expected ' + first.count);
    }
});

test('IP-4 control (d): a wrong callee name fails that row (trace side and expect side); a wrong caller name fails every row', OPT, async () => {
    const spec = specOf('call_ConsistentHashBalancer');
    await cleanLive('call_ConsistentHashBalancer');
    const res = await liveOf('call_ConsistentHashBalancer');
    // trace side: the line names another callee -> the pinned row loses its line, the stranger is unpinned
    const t1 = edit(res, (s) => s.replace(/<SharedFunctionInfo _pickSlot>\} into /, '<SharedFunctionInfo _pickSlat>} into '));
    const v1 = verdict(spec, t1, MODULE_URL);
    assert.deepEqual(failing(v1), ['call_ConsistentHashBalancer <- _pickSlat (unpinned)', 'call_ConsistentHashBalancer <- _pickSlot']);
    assert.equal(v1.rows.find((r) => r.callee === '_pickSlot').reason, '0 Inlining lines, expected 1');
    assert.equal(v1.rows.find((r) => r.callee === '_pickSlat').reason, '1 Inlining lines, no pin (unpinned edge)');
    // expect side: the pin names a callee the trace never shows
    const wrong = { ...spec, edges: spec.edges.map((e) => (e.callee === '_pickSlot' ? { ...e, id: spec.caller + ' <- _pickSlat', callee: '_pickSlat' } : e)) };
    const v2 = verdict(wrong, res, MODULE_URL);
    assert.deepEqual(failing(v2), ['call_ConsistentHashBalancer <- _pickSlat', 'call_ConsistentHashBalancer <- _pickSlot (unpinned)']);
    assert.equal(v2.rows.find((r) => r.callee === '_pickSlat').reason, '0 Inlining lines, expected 1');
    // an absent edge pinned under the name of a present one
    const swapped = { ...spec, edges: spec.edges.map((e) => (e.callee === '_sweep' ? { ...e, count: 1 } : e)) };
    assert.deepEqual(failing(verdict(swapped, res, MODULE_URL)), ['call_ConsistentHashBalancer <- _sweep']);
    // a wrong caller: this process ran another caller -> NO VERDICT on every row
    const other = { ...spec, caller: 'call_BoundedLoadBalancer' };
    const v3 = verdict(other, res, MODULE_URL);
    assert.match(String(v3.noVerdict), /^NO VERDICT: ROW line names call_ConsistentHashBalancer, not call_BoundedLoadBalancer$/);
    assert.equal(failing(v3).length, spec.edges.length);
    const t4 = edit(res, (s) => s.replace(/<SharedFunctionInfo call_ConsistentHashBalancer>\}/g, '<SharedFunctionInfo call_Other>}'));
    assert.deepEqual(failing(verdict(spec, t4, MODULE_URL)), ['call_ConsistentHashBalancer <- _pickSlot', 'call_ConsistentHashBalancer <- pick']);
});

test('IP-4 control (e): a broken TurboFan calibration is NO VERDICT on every row of every caller', OPT, async () => {
    let rows = 0;
    for (const spec of SPECS) {
        await cleanLive(spec.caller);
        const res = await liveOf(spec.caller);
        const all = spec.edges.map((e) => e.id).sort();
        const same = verdict(spec, edit(res, (s) => s.replace(/^REF on=(\d+) off=(\d+)/m, (_, on) => 'REF on=' + on + ' off=' + on)), MODULE_URL);
        assert.match(String(same.noVerdict), /^NO VERDICT: TurboFan bits not calibrated/);
        assert.deepEqual(failing(same), all);
        for (const r of same.rows) assert.match(r.reason, /^NO VERDICT: TurboFan bits not calibrated/);
        const none = verdict(spec, edit(res, (s) => s.replace(/^REF .*\n/m, '')), MODULE_URL);
        assert.match(String(none.noVerdict), /^NO VERDICT: 0 REF lines$/);
        assert.deepEqual(failing(none), all);
        const twice = verdict(spec, edit(res, (s) => s.replace(/^(REF .*\n)/m, '$1$1')), MODULE_URL);
        assert.match(String(twice.noVerdict), /^NO VERDICT: 2 REF lines$/);
        assert.deepEqual(failing(twice), all);
        const mag = verdict(spec, edit(res, (s) => s.replace(/^REF on=(\d+) off=(\d+) maglev=\d+$/m, (_, on, off) => 'REF on=' + on + ' off=' + off + ' maglev=' + on)), MODULE_URL);
        assert.match(String(mag.noVerdict), /^NO VERDICT: Maglev ref carries the TurboFan mask \d+$/);
        assert.deepEqual(failing(mag), all);
        rows += all.length;
    }
    assert.equal(rows, 33);
});

test('IP-4 control (f): the absent PeakEWMA _pickAt edge fails without V8\'s refusal line, and when it is pinned as present', OPT, async () => {
    const spec = specOf('call_PeakEwmaBalancer');
    const live = await cleanLive('call_PeakEwmaBalancer');
    assert.ok(live.refusals.includes('_pickAt: exceeds bytecode limit'));
    const res = await liveOf('call_PeakEwmaBalancer');
    const cut = edit(res, (s) => s.split('\n').filter((l) => { const m = REFUSE_RE.exec(l); return m === null || m[1] !== '_pickAt'; }).join('\n'));
    const v = verdict(spec, cut, MODULE_URL);
    assert.deepEqual(failing(v), ['call_PeakEwmaBalancer <- _pickAt']);
    assert.equal(v.rows.find((r) => !r.ok).reason, 'no `Cannot consider _pickAt for inlining (reason: exceeds bytecode limit)` line');
    const present = { ...spec, edges: spec.edges.map((e) => (e.callee === '_pickAt' ? { ...e, count: 1, refused: null } : e)) };
    const p = verdict(present, res, MODULE_URL);
    assert.deepEqual(failing(p), ['call_PeakEwmaBalancer <- _pickAt']);
    assert.equal(p.rows.find((r) => !r.ok).reason, '0 Inlining lines, expected 1');
});

test('IP-4 control (g): a REAL child that exits 2, and one that exits 0 with a line on stderr, are NO VERDICT on every row', OPT, async (t) => {
    const spec = specOf(PAD_CALLER);
    const live = await cleanLive(PAD_CALLER);
    const all = spec.edges.map((e) => e.id).sort();
    // (1) the driver refuses an unknown argument: exit 2, and the spawn helper must carry that error
    assert.ok(BOGUS_JOB !== null, 'no --bogus child');
    const bogus = await BOGUS_JOB;
    assert.ok(bogus.error !== null, 'the --bogus child exited 2: its result must carry the error');
    assert.match(bogus.stdout, /^NOVERDICT bad argument --bogus$/m);
    const v1 = verdict(spec, bogus, MODULE_URL);
    assert.match(String(v1.noVerdict), /^NO VERDICT: child failed: /);
    assert.deepEqual(failing(v1), all);
    // (2) exit 0 and the whole trace, but one line on stderr: the spawn helper must carry that line
    assert.ok(STDERR_JOB !== null && STDERR_PATH !== null, 'no stderr copy was made');
    const url = pathToFileURL(STDERR_PATH).href;
    const noisy = await STDERR_JOB;
    assert.equal(noisy.error, null, 'the stderr child must exit 0');
    const v2 = verdict(spec, noisy, url);
    assert.match(String(v2.noVerdict), /^NO VERDICT: child wrote to stderr: /);
    assert.ok(String(v2.noVerdict).includes(STDERR_LINE), String(v2.noVerdict));
    assert.deepEqual(failing(v2), all);
    // the ONLY defect is that line: the same stdout with an empty stderr is clean and made the same picks
    const quiet = verdict(spec, { error: noisy.error, stdout: noisy.stdout, stderr: '' }, url);
    assert.deepEqual(failing(quiet), [], fmt(quiet));
    assert.equal(quiet.acc, live.acc);
    t.diagnostic('BOGUS ' + v1.noVerdict.slice(0, 120).replace(/\n/g, ' ') + ' | STDERR ' + v2.noVerdict.replace(/\n/g, ' '));
});

// ---- CI-1: the hosted leg that RUNS these pins (.github/workflows/ci.yml job `pins-node26`) --------------
// No child, no skip, every Node and every OS. A missing ci.yml or a missing job is a FAILURE (fail closed).

const CI_YML = fileURLToPath(new URL('../.github/workflows/ci.yml', import.meta.url));
const CI_JOB = 'pins-node26';
const CI_SELF = 'test/PickInline.test.js';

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
