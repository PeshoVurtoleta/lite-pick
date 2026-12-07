// test/inline/driver.mjs -- unit IP TurboFan inline pin driver (@zakkster/lite-pick).
// Spawned by test/PickInline.test.js, never imported. Run as:
//   node --allow-natives-syntax --no-concurrent-recompilation --trace-turbo-inlining \
//        test/inline/driver.mjs --caller <call_...> [--never-opt]
// ONE caller per process: one balancer class in one tie mode, so no call site in the caller or in
// Pick.js ever sees a second class (no megamorphic site, no feedback shared between rows). Each
// caller is a LITERAL (no factory, no shared call site) that loops over the public pick door and
// does nothing else: `for (i < n) o[i] = b.pick(...)`. The dispatch feedback (inflight += 1,
// BoundedLoad note, PeakEWMA recordRtt) is applied by the driver BETWEEN caller invocations, so the
// caller's inlining budget is spent on the pick path only.
// The caller is warmed in the interpreter (WARM invocations x B picks), then forced into TurboFan
// with %PrepareFunctionForOptimization / %OptimizeFunctionOnNextCall; with
// --no-concurrent-recompilation the compile (and its --trace-turbo-inlining lines) happens inside
// that one call, on the main thread. The driver prints facts only; the verdict is the test's:
//   MODULE <file: URL of the Pick.js that was imported>
//   REF on=<forced TurboFan ref status> off=<never-optimized ref> maglev=<forced Maglev ref>
//   ROW <caller> status=<%GetOptimizationStatus>
//   DONE rows=1 caller=<caller> cls=<class> ties=<none|rotate|random> acc=<uint32 pick checksum>
// A refusal is `NOVERDICT <why>` and exit 2 (never a silent default).
// Markers go through fs.writeSync(1); V8's trace lines go through C stdio. The test matches trace
// lines by NAME (callee and caller SharedFunctionInfo names), never by position.
// Module seam (IP-6): the Pick.js under test is the repo's ../../Pick.js, or the ABSOLUTE path (or
// file: URL) in LITE_PICK_MODULE, so the same pin runs on a frozen and on an edited build.
// Control: --never-opt plants a caller that never reaches TurboFan (%NeverOptimizeFunction, and
// neither %PrepareFunctionForOptimization nor %OptimizeFunctionOnNextCall; same warm loop, same
// final call).
//
// MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>

import { writeSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

const out = (s) => { writeSync(1, s + '\n'); };
const stop = (why) => { out('NOVERDICT ' + why); process.exit(2); };

const REQUIRED_FLAGS = ['--allow-natives-syntax', '--no-concurrent-recompilation', '--trace-turbo-inlining'];
for (const f of REQUIRED_FLAGS) {
    if (!process.execArgv.includes(f)) stop('missing node flag ' + f);
}

// ---- argv -----------------------------------------------------------------------------------
let callerName = null;
let neverOpt = false;
for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg === '--caller' && callerName === null && i + 1 < process.argv.length) callerName = process.argv[++i];
    else if (arg === '--never-opt' && !neverOpt) neverOpt = true;
    else stop('bad argument ' + arg);
}
if (callerName === null) stop('no --caller');

// ---- the module under test (IP-6 seam) ---------------------------------------------------------
const ENV_MODULE = process.env.LITE_PICK_MODULE;
let MODULE;
if (ENV_MODULE === undefined) MODULE = new URL('../../Pick.js', import.meta.url).href;
else if (ENV_MODULE.startsWith('file:')) MODULE = ENV_MODULE;
else if (isAbsolute(ENV_MODULE)) MODULE = pathToFileURL(ENV_MODULE).href;
else stop('LITE_PICK_MODULE is not an absolute path or a file: URL');
const P = await import(MODULE);
out('MODULE ' + MODULE);

// ---- callers: one literal per class x tie mode --------------------------------------------------
function call_RoundRobinBalancer(b, o, n) { for (let i = 0; i < n; i++) o[i] = b.pick(); return n; }
function call_SmoothWRRBalancer(b, o, n) { for (let i = 0; i < n; i++) o[i] = b.pick(); return n; }
function call_P2cBalancer(b, o, n) { for (let i = 0; i < n; i++) o[i] = b.pick(); return n; }
function call_LeastConnBalancer_rotate(b, o, n) { for (let i = 0; i < n; i++) o[i] = b.pick(); return n; }
function call_LeastConnBalancer_random(b, o, n) { for (let i = 0; i < n; i++) o[i] = b.pick(); return n; }
function call_SedBalancer_rotate(b, o, n) { for (let i = 0; i < n; i++) o[i] = b.pick(); return n; }
function call_SedBalancer_random(b, o, n) { for (let i = 0; i < n; i++) o[i] = b.pick(); return n; }
function call_NqBalancer_rotate(b, o, n) { for (let i = 0; i < n; i++) o[i] = b.pick(); return n; }
function call_NqBalancer_random(b, o, n) { for (let i = 0; i < n; i++) o[i] = b.pick(); return n; }
function call_WeightedRandomBalancer(b, o, n) { for (let i = 0; i < n; i++) o[i] = b.pick(); return n; }
function call_ConsistentHashBalancer(b, o, n, k) { for (let i = 0; i < n; i++) o[i] = b.pick(k[i]); return n; }
function call_BoundedLoadBalancer(b, o, n, k) { for (let i = 0; i < n; i++) o[i] = b.pick(k[i]); return n; }
function call_PeakEwmaBalancer(b, o, n, k) { for (let i = 0; i < n; i++) o[i] = b.pick(k[i]); return n; }

// [caller literal, class it is fed, tie mode ('none' for a class without one)]
const CALLERS = [
    [call_RoundRobinBalancer, 'RoundRobinBalancer', 'none'],
    [call_SmoothWRRBalancer, 'SmoothWRRBalancer', 'none'],
    [call_P2cBalancer, 'P2cBalancer', 'none'],
    [call_LeastConnBalancer_rotate, 'LeastConnBalancer', 'rotate'],
    [call_LeastConnBalancer_random, 'LeastConnBalancer', 'random'],
    [call_SedBalancer_rotate, 'SedBalancer', 'rotate'],
    [call_SedBalancer_random, 'SedBalancer', 'random'],
    [call_NqBalancer_rotate, 'NqBalancer', 'rotate'],
    [call_NqBalancer_random, 'NqBalancer', 'random'],
    [call_WeightedRandomBalancer, 'WeightedRandomBalancer', 'none'],
    [call_ConsistentHashBalancer, 'ConsistentHashBalancer', 'none'],
    [call_BoundedLoadBalancer, 'BoundedLoadBalancer', 'none'],
    [call_PeakEwmaBalancer, 'PeakEwmaBalancer', 'none'],
];

// ---- pool: N backends, all eligible, weights 1 / 2 alternating -----------------------------------
const N = 16;       // pool size
const B = 16;       // picks per caller invocation
const WARM = 12;    // caller invocations in the interpreter before the forced compile (192 picks)
const EL = new Uint8Array(N).fill(1);
const INF = new Uint32Array(N);
const WT = new Uint32Array(N);
for (let i = 0; i < N; i++) WT[i] = 1 + (i & 1);
const OUT = new Int32Array(B);
const KEYS = new Uint32Array(B);     // key hashes (ConsistentHash, BoundedLoad)
const NOW = new Float64Array(B);     // a nanosecond clock (PeakEWMA)

function make(cls, ties) {
    if (typeof P[cls] !== 'function') stop('the module has no class ' + cls);
    const tie = cls === 'LeastConnBalancer' || cls === 'SedBalancer' || cls === 'NqBalancer';
    if (tie !== (ties === 'rotate' || ties === 'random')) stop('ties ' + ties + ' does not apply to ' + cls);
    const o = { ties, seed: 7 };
    if (cls === 'RoundRobinBalancer') return new P.RoundRobinBalancer(N, EL);
    if (cls === 'SmoothWRRBalancer') return new P.SmoothWRRBalancer(N, EL, WT);
    if (cls === 'P2cBalancer') return new P.P2cBalancer(N, EL, INF);
    if (cls === 'LeastConnBalancer') return new P.LeastConnBalancer(N, EL, INF, o);
    if (cls === 'SedBalancer') return new P.SedBalancer(N, EL, INF, WT, o);
    if (cls === 'NqBalancer') return new P.NqBalancer(N, EL, INF, WT, o);
    if (cls === 'WeightedRandomBalancer') return new P.WeightedRandomBalancer(N, EL, WT);
    if (cls === 'ConsistentHashBalancer') return new P.ConsistentHashBalancer(N, EL, null, 251);
    if (cls === 'BoundedLoadBalancer') return new P.BoundedLoadBalancer(N, EL, INF, 0.25, null, 251);
    if (cls === 'PeakEwmaBalancer') return new P.PeakEwmaBalancer(N, EL, INF, 1e9);
    return stop('unknown class ' + cls);
}

// ---- TurboFan-bit calibration -----------------------------------------------------------------
// %GetOptimizationStatus is a bit set whose layout changes across V8 versions, so the driver
// hard-codes no bit: it prints three reference statuses and the test derives the TurboFan mask as
// on & ~off, then requires the Maglev reference NOT to carry the whole mask (TurboFan
// distinguishable from Maglev) -- else NO VERDICT.
function refOn(x) { return x * 3 + 1; }
function refOff(x) { return x * 3 + 1; }
function refMaglev(x) { return x * 3 + 1; }
%NeverOptimizeFunction(refOff);
%PrepareFunctionForOptimization(refOn);
%PrepareFunctionForOptimization(refMaglev);
for (let i = 0; i < 64; i++) { refOn(i); refOff(i); refMaglev(i); }
%OptimizeFunctionOnNextCall(refOn);
%OptimizeMaglevOnNextCall(refMaglev);
refOn(1);
refOff(1);
refMaglev(1);
out('REF on=' + %GetOptimizationStatus(refOn) + ' off=' + %GetOptimizationStatus(refOff) +
    ' maglev=' + %GetOptimizationStatus(refMaglev));

// ---- the row ----------------------------------------------------------------------------------
let acc = 0;

/** Load the arguments of picks [first, first + n) into KEYS / NOW and poison OUT. */
function arm(first, n) {
    for (let i = 0; i < B; i++) OUT[i] = -1;
    for (let i = 0; i < n; i++) {
        KEYS[i] = Math.imul(first + i, 0x9e3779b1) >>> 0;
        NOW[i] = 1000000 + (first + i) * 1000;
    }
}

/** Validate the n picks the caller wrote and apply the dispatch feedback; round w settles a quarter. */
function settle(b, cls, n, w) {
    for (let i = 0; i < n; i++) {
        const j = OUT[i];
        if (!(j >= 0 && j < N)) stop(cls + ' pick returned ' + j);
        INF[j] += 1;
        if (cls === 'BoundedLoadBalancer') b.note(j, 1);
        if (cls === 'PeakEwmaBalancer') b.recordRtt(j, 1000 + (i & 7) * 100, NOW[i]);
        acc = (Math.imul(acc, 31) + j) | 0;
    }
    for (let k = 0; k < N; k++) {
        if (((k + w) & 3) === 0 && INF[k] > 0) {
            INF[k] -= 1;
            if (cls === 'BoundedLoadBalancer') b.note(k, -1);
        }
    }
}

function runRow(row) {
    const fn = row[0];
    const cls = row[1];
    const ties = row[2];
    const b = make(cls, ties);
    const own = Object.prototype.hasOwnProperty.call(b, 'pick');
    if (own !== (ties === 'random')) stop('own-pick flag ' + own + ' does not fit ties ' + ties);
    const arg = cls === 'PeakEwmaBalancer' ? NOW : KEYS;
    if (neverOpt) %NeverOptimizeFunction(fn);
    if (!neverOpt) %PrepareFunctionForOptimization(fn);
    for (let w = 0; w < WARM; w++) {
        arm(w * B, B);
        if (fn(b, OUT, B, arg) !== B) stop(fn.name + ' did not run');
        settle(b, cls, B, w);
    }
    if (!neverOpt) %OptimizeFunctionOnNextCall(fn);
    arm(WARM * B, 1);
    if (fn(b, OUT, 1, arg) !== 1) stop(fn.name + ' did not run');
    const status = %GetOptimizationStatus(fn);
    settle(b, cls, 1, WARM);
    out('ROW ' + fn.name + ' status=' + status);
    return 'caller=' + fn.name + ' cls=' + cls + ' ties=' + ties;
}

const ROW = CALLERS.find((r) => r[0].name === callerName);
if (ROW === undefined) stop('unknown caller ' + callerName);
const DONE = runRow(ROW);
out('DONE rows=1 ' + DONE + ' acc=' + (acc >>> 0));
