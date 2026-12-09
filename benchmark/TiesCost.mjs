/**
 * @zakkster/lite-pick -- what the opt-in `ties: 'random'` costs against the default `ties: 'rotate'`
 * (`npm run bench:ties`). Tier: REPORTED. It gates nothing, it is not part of `npm test`, and a number
 * from it is a measurement with provenance, never a law.
 *
 *   node ~/.claude/hooks/quiet-lock.mjs run --strict "lite-pick ties-cost" -- \
 *       node benchmark/TiesCost.mjs --out benchmark/out/ties-cost-<date>.log
 *   node benchmark/TiesCost.mjs --smoke          # the whole pipeline at a small N: never a verdict
 *   node benchmark/TiesCost.mjs --cells          # the pool layouts as JSON lines (no timing, no child)
 *
 *   [--frozen <Pick.js path>]  the build under test (default: ../Pick.js next to this folder). Its sha256 must
 *                              equal the Pick.js pin in benchmark/soak/parity.json, else exit 1 ...
 *   [--allow-unpinned]         ... unless this is given: the run goes on, says UNPINNED, and is never VALID
 *   [--k <rounds>]             rounds, 1..100 (default 10; 1 under --smoke)
 *   [--out <log file>]         everything printed is also written there; an existing file is refused
 *
 * WHAT IT MEASURES. ns per pick() of LeastConnBalancer / SedBalancer / NqBalancer at cap 64, 'random' over
 * 'rotate', on 24 rows: the 16 pools of test/TiesCount.test.js (same names, same layouts, copied by value --
 * `--cells` prints them so the two can be diffed; each timing row therefore has an exact work-count twin
 * there) at TiesCount's pinned seed 0x2545f491, plus the four NQ pools whose 'random' work depends most on
 * the draw stream (nq-half-alt, nq-half-block, nq-one-idle, nq-idle-down) at 0x6c078965 and 0x9e3779b9
 * (rows `<cell>@<seed hex>`).
 *
 * HOW. One child process per (row, mode, arm) -- this same file with --child -- so every process holds ONE
 * balancer and its ONE pick() call site never sees a second receiver. A child imports the build by file URL,
 * warms up, then times R = 7 reps of N picks with process.hrtime.bigint() and prints one JSON line. Every
 * pick result is folded into an int32 accumulator (keeps the work live); the parent requires the same
 * (cell, seed, mode, picks per op) to give the same accumulator in every child (determinism). A
 * PerformanceObserver counts 'gc' entries PER TIMED REP: the entries arrive on a later tick, so the child
 * waits two immediates after each rep and drains, then counts for a rep the entries whose
 * [startTime, startTime + duration] overlaps that rep's performance.now() window. Entries outside every
 * window (start-up, warm-up, between reps) are reported apart and drop nothing: such an entry is common,
 * and counting by drain order alone would charge it to a rep. Children get a minimal env (no
 * NODE_OPTIONS; NODE_V8_COVERAGE set empty, so the parent's is not inherited) and run one at a time.
 *
 * STATISTIC. K rounds; in each, every row runs A B B A (A = 'rotate', B = 'random'). The round's ratio is
 * (B1 + B2) / (A1 + A2) on the children's median ns/op. A round in which any of the row's four children saw
 * a gc entry in a timed rep is DROPPED for that row. The row statistic is the median of the kept ratios,
 * printed with min, max, IQR (linear-interpolated quartiles) and kept / K; shown with two decimals when
 * IQR <= 0.03, else as "~" + one decimal. Family ranges (LeastConn / SED / NQ) are min-max over the row
 * medians, one decimal; the NQ range includes the eight seed rows.
 *
 * CONTROLS, each an A B B A row measured in every round with the same statistic:
 *   AA-nq-busy, AA-lc-tie4   'rotate' against 'rotate'; band [0.97, 1.03]
 *   X2-nq-busy               arm B does TWO picks per timed op (the same loop, twice the trips); [1.85, 2.15]
 * A control is first required to be OBSERVED (kept rounds > 0, statistic finite and > 0): "not observed" is
 * its own failure, never a pass. judgeControls() is the one pure judge. Under --smoke the bands are the
 * loose [0.67, 1.5] and [1.3, 3.0].
 * Startup self-tests, before any measured child (each failing = exit 1): (s1) the judge rejects a planted
 * A/A of 2.0, a planted X2 of 1.0 and a not-observed control; (s2) hostDrift fires on a planted 1.25x step
 * and stays quiet on the flat vector; (s3) a child told to allocate garbage reports gc entries in every rep,
 * and a normal child reports none.
 * Must-fail knob: env TIES_COST_PLANT=aa-double makes arm B of AA-nq-busy do two picks per op; the run must
 * then exit 1 naming AA-nq-busy (also under --smoke). Any other value of the variable is exit 1.
 *
 * HOST DRIFT. A probe child (nq-busy, 'rotate', the same N) runs 4 times per round at fixed positions --
 * before the first row and after each of the first three quarters of the round's 27 rows -- giving a
 * time-ordered series of 4 * K medians. hostDrift() (the LiteLogLogN witness design, written inline here)
 * divides the series by its median, clamps each value to [2/3, 1.5] and feeds it to a two-sided
 * Page-Hinkley test (delta 0.01, latch off; the arithmetic of @zakkster/lite-adaptive 1.11.0
 * DriftDetector(DRIFT_PH)). It fails closed on fewer than 8 values or a non-finite one; fewer than 8 probes
 * (K = 1) is "drift NOT JUDGED".
 * Threshold 1.2 -- NOMINAL, calibrated 2026-12-08 for a series of 40 (K = 10) on fixed vectors from
 * mulberry32(0xC0FFEE): v[i] = 100 * (1 + a * (2u - 1)); the spike and the steps are applied to the 3% vector.
 * Largest threshold at which each vector still fires, at delta 0.01:
 *   must stay quiet:  flat 3% 0.018   flat 5% 0.050   flat 10% 0.154   one 2x spike at i = 20 0.469
 *                     (a larger spike reads the same: the clamp)
 *   must fire:        1.25x step at 20 2.852 (fires at i = 26)   0.8x step at 20 2.812 (i = 27)
 *                     1.15x step at 20 1.720 (i = 32)
 *   margins:          1.2 is 2.6x over the spike and 7.8x over 10% noise; 1.43x under the 1.15x step, 2.3x
 *                     under the 0.8x step and 2.4x under the 1.25x step
 *   other seeds:      over seeds 1..2000 the flat 10% vector peaks at 0.948 and the 1.15x step never falls
 *                     below 1.441, so 1.2 separated every one of them. A 1.10x step is BELOW the floor
 *                     (fixed vector 1.115: quiet; 12% of the 2000 seeds fire).
 * Another K gives another series length: the threshold is not calibrated for it (the run says so).
 *
 * VERDICT (the last line printed) and exit code:
 *   1  INVALID  a startup self-test, a control out of band or not observed, a row with every round dropped
 *               (not observed), an arm or seed not observed, a child failure, the build unreadable or its
 *               sha256 changing during the run, a determinism mismatch, a spawn-count mismatch, a bad flag,
 *               an unknown TIES_COST_PLANT value, an unpinned build without --allow-unpinned, an --out file
 *               that exists or cannot be opened
 *   2  PENDING  it ran, no verdict: drift fired or was not judged; a row or control with more than 2 (but
 *               not all) of its K rounds dropped, or fewer than 8 kept (the same rule at K = 10; any K < 8 is
 *               PENDING);
 *               quiet-lock's host label is not `quiet` (or the run was not under quiet-lock); UNPINNED
 *   0  VALID    none of the above. `--smoke` prints "SMOKE: no verdict" and exits 0 when everything ran and
 *               the controls sat in the loose bands; it never says VALID.
 * The harness applies no load threshold of its own: the host label comes only from quiet-lock
 * (env QUIET_LOCK_HOST / QUIET_LOCK_WHY).
 *
 * LIMITS. In-flight counts are STATIC (no ++ / -- around a pick), so the 'rotate' cursor does not behave as
 * it does under live load and no row is a throughput number. Fixed seeds. Cap 64 only. One call site, one
 * balancer per process: the cost of mixing both modes at one call site (two hidden classes) is not measured.
 *
 * MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, realpathSync, writeSync } from 'node:fs';
import { cpus, hostname, loadavg } from 'node:os';
import { dirname, resolve } from 'node:path';
import { performance, PerformanceObserver } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
const DEFAULT_FROZEN = resolve(HERE, '../Pick.js');
const PARITY = resolve(HERE, 'soak/parity.json');

const CAP = 64;
const SEED = 0x2545f491;                       // TiesCount's pinned seed: every row
const EXTRA_SEEDS = [0x6c078965, 0x9e3779b9];  // the stream-dependent NQ rows run with these as well
const SEED_CELLS = ['nq-half-alt', 'nq-half-block', 'nq-one-idle', 'nq-idle-down'];

const REPS = 7;
const WARM_CHUNKS = 8;      // the warm-up is this many calls of the timed loop; the tier it leaves is not verified
const FULL_N = 5e6;
const SMOKE_N = 1e5;        // PRELIMINARY 2026-12-08: at 1e4 behind a 2e5 warm-up 1 smoke in 20 read an A/A of 0.56
const WARM = 2e6;           // picks, under --smoke too
const DEFAULT_K = 10;
const MAX_K = 100;
const MAX_DROPPED = 2;      // PENDING: a row with more than this many of its K rounds dropped ...
const MIN_KEPT = 8;         // ... or with fewer than this many kept
const PROBES_PER_ROUND = 4;
const SELFTEST_CHILDREN = 2;
const GARBAGE_N = 4e5;      // x one 32-slot array per trip: > 100 MB a rep, several scavenges
const GARBAGE_REPS = 3;
const CHILD_TIMEOUT_MS = 600000;

const BANDS_FULL = Object.freeze({ AA: [0.97, 1.03], X2: [1.85, 2.15] });
const BANDS_SMOKE = Object.freeze({ AA: [0.67, 1.5], X2: [1.3, 3.0] });

export const DRIFT_DELTA = 0.01;
export const DRIFT_THRESHOLD = 1.2;   // NOMINAL: see the table in the header
export const DRIFT_CLAMP_LO = 2 / 3;
export const DRIFT_CLAMP_HI = 1.5;
export const DRIFT_MIN_VALUES = 8;
const DRIFT_CAL_LEN = 40;             // the series length the threshold was calibrated for (K = 10)
const DRIFT_CAL_SEED = 0xC0FFEE;

const PLANT_ENV = 'TIES_COST_PLANT';
const PLANT_AA_DOUBLE = 'aa-double';

const USAGE = 'usage: node benchmark/TiesCost.mjs [--frozen <Pick.js path>] [--k <rounds 1..' + MAX_K +
    '>] [--out <log file>] [--smoke] [--allow-unpinned] [--cells]';

// ---- cells: the 16 pools of test/TiesCount.test.js, copied by value (cap 64; every node up unless noted) ----

const UP = () => 1;
const BUSY_INF = (i) => 1 + (i & 15);
const MIXED_W = (i) => 1 + (i & 7);

function mkPool(kind, elOf, infOf, wtOf) {
    const el = new Uint8Array(CAP), inf = new Uint32Array(CAP);
    const wt = kind === 'lc' ? null : new Uint32Array(CAP);
    for (let i = 0; i < CAP; i++) {
        el[i] = elOf(i);
        inf[i] = infOf(i);
        if (wt !== null) wt[i] = wtOf(i);
    }
    return { kind, cap: CAP, el, inf, wt };
}

export const CELLS = [
    // LeastConn (score = in-flight)
    { name: 'lc-no-tie', make: () => mkPool('lc', UP, (i) => i) },
    { name: 'lc-tie4', make: () => mkPool('lc', UP, BUSY_INF) },
    { name: 'lc-tie64', make: () => mkPool('lc', UP, () => 3) },
    { name: 'lc-down-min', make: () => mkPool('lc', (i) => i & 1, (i) => (i % 20 === 0 ? 1 : 2 + ((i >> 1) % 6))) },
    { name: 'lc-restart', make: () => mkPool('lc', UP, (i) => (i < 24 ? 2 : 1)) },
    // SED (score = (in-flight + 1) / weight)
    { name: 'sed-mixed', make: () => mkPool('sed', UP, BUSY_INF, MIXED_W) },
    { name: 'sed-w2-tie8', make: () => mkPool('sed', UP, (i) => i & 7, () => 2) },
    { name: 'sed-w0-tie63', make: () => mkPool('sed', UP, () => 3, (i) => (i === 0 ? 0 : 2)) },
    { name: 'sed-restart', make: () => mkPool('sed', UP, (i) => (i < 40 ? 1 + 2 * (i & 1) : (i & 1)), (i) => 1 + (i & 1)) },
    // NQ (an idle node at once, else SED)
    { name: 'nq-busy', make: () => mkPool('nq', UP, BUSY_INF, MIXED_W) },
    { name: 'nq-all-idle', make: () => mkPool('nq', UP, () => 0, MIXED_W) },
    { name: 'nq-half-alt', make: () => mkPool('nq', UP, (i) => ((i & 1) !== 0 ? 0 : BUSY_INF(i)), MIXED_W) },
    { name: 'nq-half-block', make: () => mkPool('nq', UP, (i) => (i < 32 ? 0 : BUSY_INF(i)), MIXED_W) },
    { name: 'nq-one-idle', make: () => mkPool('nq', UP, (i) => (i === 63 ? 0 : BUSY_INF(i)), MIXED_W) },
    { name: 'nq-restart', make: () => mkPool('nq', UP, (i) => (i < 60 ? 1 : 0), () => 1) },
    {
        name: 'nq-idle-down',
        make: () => mkPool('nq', (i) => (i < 48 && i % 3 === 1 ? 0 : 1), (i) => (i < 48 ? 0 : BUSY_INF(i)),
            (i) => (i < 48 && i % 3 === 2 ? 0 : MIXED_W(i))),
    },
];

/** The balancer for a pool and a tie mode: the construction test/TiesCount.test.js uses (`build`). */
function build(mod, pool, mode, seed) {
    const opts = { ties: mode, seed };
    if (pool.kind === 'lc') return new mod.LeastConnBalancer(pool.cap, pool.el, pool.inf, opts);
    if (pool.kind === 'sed') return new mod.SedBalancer(pool.cap, pool.el, pool.inf, pool.wt, opts);
    return new mod.NqBalancer(pool.cap, pool.el, pool.inf, pool.wt, opts);
}

function hex(seed) {
    return (seed >>> 0).toString(16).padStart(8, '0');
}

/** The 27 measured items of a round, in run order: 24 rows with one control after each third. */
function buildItems(plant) {
    const rows = [];
    for (const c of CELLS) {
        rows.push({ name: c.name, kind: 'row', cell: c.name, seed: SEED, modeB: 'random', perB: 1 });
        if (SEED_CELLS.includes(c.name)) {
            for (const s of EXTRA_SEEDS) {
                rows.push({ name: c.name + '@' + hex(s), kind: 'row', cell: c.name, seed: s, modeB: 'random', perB: 1 });
            }
        }
    }
    const controls = [
        { name: 'AA-nq-busy', kind: 'AA', cell: 'nq-busy', seed: SEED, modeB: 'rotate', perB: plant === PLANT_AA_DOUBLE ? 2 : 1 },
        { name: 'AA-lc-tie4', kind: 'AA', cell: 'lc-tie4', seed: SEED, modeB: 'rotate', perB: 1 },
        { name: 'X2-nq-busy', kind: 'X2', cell: 'nq-busy', seed: SEED, modeB: 'rotate', perB: 2 },
    ];
    const third = rows.length / controls.length;
    const items = [];
    for (let i = 0; i < rows.length; i++) {
        items.push(rows[i]);
        if ((i + 1) % third === 0) items.push(controls[(i + 1) / third - 1]);
    }
    return items;
}

// ---- pure statistics ----------------------------------------------------------------------------------------

function sortedCopy(values) {
    return Float64Array.from(values).sort();
}

function quantile(sorted, q) {
    const p = (sorted.length - 1) * q;
    const lo = Math.floor(p), hi = Math.ceil(p);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (p - lo);
}

function medianOf(values) {
    return values.length === 0 ? NaN : quantile(sortedCopy(values), 0.5);
}

/** { kept, median, min, max, iqr } of the kept per-round ratios; every number is NaN when nothing was kept. */
function summarize(ratios) {
    const kept = ratios.length;
    if (kept === 0) return { kept, median: NaN, min: NaN, max: NaN, iqr: NaN };
    const s = sortedCopy(ratios);
    return { kept, median: quantile(s, 0.5), min: s[0], max: s[kept - 1], iqr: quantile(s, 0.75) - quantile(s, 0.25) };
}

/**
 * The one judge of the controls. Pure: numbers in, verdict strings out (one per control, in order). A string
 * that starts with 'ok ' is a pass; every other one starts with 'FAIL ' and names the control and the reason
 * (NOT OBSERVED before OUT OF BAND). No controls at all is a failure too.
 * @param {{ name: string, kind: 'AA' | 'X2', kept: number, stat: number }[]} controls
 * @param {{ AA: number[], X2: number[] }} bands  inclusive [lo, hi] per kind
 * @returns {string[]}
 */
export function judgeControls(controls, bands) {
    if (!Array.isArray(controls) || controls.length === 0) return ['FAIL controls NOT OBSERVED (none measured)'];
    const out = [];
    for (const c of controls) {
        const band = bands[c.kind];
        if (!Array.isArray(band)) { out.push('FAIL ' + c.name + ' UNKNOWN CONTROL KIND ' + c.kind); continue; }
        if (!(c.kept > 0) || !Number.isFinite(c.stat) || !(c.stat > 0)) {
            out.push('FAIL ' + c.name + ' NOT OBSERVED (kept ' + c.kept + ', statistic ' + c.stat + ')');
            continue;
        }
        const range = '[' + band[0] + ', ' + band[1] + ']';
        if (!(c.stat >= band[0] && c.stat <= band[1])) {
            out.push('FAIL ' + c.name + ' OUT OF BAND ' + c.stat.toFixed(3) + ' not in ' + range + ' (kept ' + c.kept + ')');
            continue;
        }
        out.push('ok   ' + c.name + ' ' + c.stat.toFixed(3) + ' in ' + range + ' (kept ' + c.kept + ')');
    }
    return out;
}

/**
 * Page-Hinkley drift over a time-ordered series of probe timings: each value divided by the series median,
 * clamped to [DRIFT_CLAMP_LO, DRIFT_CLAMP_HI], then a two-sided Page-Hinkley test against the online running
 * mean (delta DRIFT_DELTA, latch off: the first fire ends it). Throws on a non-array, on fewer than
 * DRIFT_MIN_VALUES values, and on a value that is not a finite number > 0.
 * @param {ArrayLike<number>} series
 * @param {number} [threshold]
 * @returns {{ drift: boolean, index: number }}
 */
export function hostDrift(series, threshold = DRIFT_THRESHOLD) {
    const isArr = Array.isArray(series) || (ArrayBuffer.isView(series) && !(series instanceof DataView));
    if (!isArr) throw new TypeError('hostDrift: series must be an array or a typed array');
    if (typeof threshold !== 'number' || !(threshold > 0)) throw new RangeError('hostDrift: threshold must be > 0');
    const len = series.length;
    if (!(len >= DRIFT_MIN_VALUES)) throw new RangeError('hostDrift: series needs >= ' + DRIFT_MIN_VALUES + ' values, got ' + len);
    const buf = new Float64Array(len);
    for (let i = 0; i < len; i++) {
        const v = series[i];
        if (typeof v !== 'number') throw new TypeError('hostDrift: series[' + i + '] must be a number');
        if (!(v > 0) || !Number.isFinite(v)) throw new RangeError('hostDrift: series[' + i + '] must be finite and > 0');
        buf[i] = v;
    }
    const sorted = buf.slice().sort();
    const med = (len & 1) === 1 ? sorted[len >>> 1] : (sorted[len / 2 - 1] + sorted[len / 2]) / 2;
    let n = 0, mean = 0, gP = 0, gN = 0, mMin = 0, mMax = 0;
    for (let i = 0; i < len; i++) {
        const y = buf[i] / med;
        const x = y < DRIFT_CLAMP_LO ? DRIFT_CLAMP_LO : y > DRIFT_CLAMP_HI ? DRIFT_CLAMP_HI : y;
        n++;
        mean = mean + (x - mean) / n;           // Welford running mean: the Page-Hinkley reference
        const dev = x - mean;
        gP = gP + (dev - DRIFT_DELTA);          // upward cumulative deviation
        gN = gN + (dev + DRIFT_DELTA);          // downward cumulative deviation
        if (gP < mMin) mMin = gP;
        if (gN > mMax) mMax = gN;
        if (gP - mMin > threshold || mMax - gN > threshold) return { drift: true, index: i };
    }
    return { drift: false, index: -1 };
}

/** The seeded generator of the drift calibration vectors (uniform in [0, 1)). */
export function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A calibration vector: 100 * (1 + amp * (2u - 1)), then x `factor` from index `at` on (`only`: that index alone). */
export function driftVector(len, seed, amp, factor, at, only) {
    const rnd = mulberry32(seed);
    const v = new Float64Array(len);
    for (let i = 0; i < len; i++) {
        v[i] = 100 * (1 + amp * (2 * rnd() - 1));
        if (only ? i === at : i >= at) v[i] *= factor;
    }
    return v;
}

// ---- child mode: one (row, mode, arm) per process ----------------------------------------------------------

/** The ONE timed loop of a child, and its one pick() call site. Zero allocation. */
function loopPicks(b, n, acc) {
    for (let i = 0; i < n; i++) acc = ((acc << 5) - acc + b.pick()) | 0;
    return acc;
}

let garbageSink = null;

/** Self-test (s3) only: the same loop with one escaping array per trip, so the gc counter has to see it. */
function loopGarbage(b, n, acc) {
    for (let i = 0; i < n; i++) {
        garbageSink = new Array(32);
        acc = ((acc << 5) - acc + b.pick()) | 0;
    }
    return acc;
}

function immediate() {
    return new Promise((res) => setImmediate(res));
}

function childFail(msg) {
    process.stderr.write('TiesCost child: ' + msg + '\n');
    process.exit(1);
}

async function childMain(json) {
    let spec = null;
    try { spec = JSON.parse(json); } catch { childFail('--child needs a JSON spec'); }
    if (spec === null || typeof spec !== 'object') childFail('--child needs a JSON object');
    const cell = CELLS.find((c) => c.name === spec.cell);
    if (cell === undefined) childFail('unknown cell ' + spec.cell);
    for (const key of ['n', 'warm', 'reps', 'per']) {
        if (!Number.isInteger(spec[key]) || spec[key] < 1) childFail('spec.' + key + ' must be an integer >= 1');
    }
    if (spec.mode !== 'rotate' && spec.mode !== 'random') childFail('unknown mode ' + spec.mode);

    const mod = await import(pathToFileURL(spec.frozen).href);
    const pool = cell.make();
    const b = build(mod, pool, spec.mode, spec.seed);
    const loop = spec.garbage === true ? loopGarbage : loopPicks;   // one of the two per process, never both

    // 'gc' entries are delivered on a later tick: keep them from the callback AND drain what is still queued.
    const gcSpans = [];                         // start, end, start, end, ... on the performance.now() clock
    const keep = (entries) => {
        for (const e of entries) gcSpans.push(e.startTime, e.startTime + e.duration);
    };
    const obs = new PerformanceObserver((list) => keep(list.getEntries()));
    obs.observe({ entryTypes: ['gc'] });

    const first = loop(b, 1, 0);                // acc 0 -> the pick itself, through the timed call site
    if (!(first >= 0 && first < pool.cap)) childFail('the first pick of ' + spec.cell + ' is ' + first + ', not an endpoint');

    const iters = spec.n * spec.per;            // `per` picks per timed op: the same loop, more trips
    const chunk = Math.ceil(spec.warm / WARM_CHUNKS);
    let acc = 0;
    for (let w = 0; w < WARM_CHUNKS; w++) acc = loop(b, chunk, acc);
    await immediate();
    await immediate();
    keep(obs.takeRecords());

    acc = 0;
    const repsNs = [];
    const win = new Float64Array(2 * spec.reps);   // each rep's window: just outside the two hrtime reads
    for (let r = 0; r < spec.reps; r++) {
        win[2 * r] = performance.now();
        const t0 = process.hrtime.bigint();
        acc = loop(b, iters, acc);
        const t1 = process.hrtime.bigint();
        win[2 * r + 1] = performance.now();
        repsNs.push(Number(t1 - t0) / spec.n);
        await immediate();
        await immediate();
        keep(obs.takeRecords());
    }
    obs.disconnect();
    garbageSink = null;
    const gcPerRep = [];
    let inside = 0;
    for (let r = 0; r < spec.reps; r++) {
        let hits = 0;
        for (let g = 0; g < gcSpans.length; g += 2) {
            if (gcSpans[g] < win[2 * r + 1] && gcSpans[g + 1] > win[2 * r]) hits++;
        }
        gcPerRep.push(hits);
        inside += hits;
    }
    process.stdout.write(JSON.stringify({
        row: spec.row, mode: spec.mode, arm: spec.arm, medianNs: medianOf(repsNs), repsNs, gcPerRep, acc,
        picks: iters * spec.reps, gcOutside: gcSpans.length / 2 - inside,
    }) + '\n');
}

// ---- parent ---------------------------------------------------------------------------------------------------

/** Thrown for everything that makes the run INVALID (exit 1); the message goes on the VERDICT line. */
class Invalid extends Error {}

function parseArgs(argv) {
    const o = { frozen: DEFAULT_FROZEN, k: 0, out: '', smoke: false, allowUnpinned: false, cells: false, child: null, bad: '' };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--smoke') o.smoke = true;
        else if (a === '--allow-unpinned') o.allowUnpinned = true;
        else if (a === '--cells') o.cells = true;
        else if (a === '--frozen' || a === '--k' || a === '--out' || a === '--child') {
            const v = argv[++i];
            if (v === undefined || v === '' || (a !== '--child' && v.startsWith('--'))) { o.bad = a + ' needs a value'; break; }
            if (a === '--frozen') o.frozen = resolve(v);
            else if (a === '--out') o.out = resolve(v);
            else if (a === '--child') o.child = v;
            else if (/^[1-9][0-9]{0,2}$/.test(v) && Number(v) <= MAX_K) o.k = Number(v);
            else { o.bad = '--k must be an integer in 1..' + MAX_K + ', got ' + v; break; }
        } else { o.bad = 'unknown flag ' + a; break; }
    }
    return o;
}

function sha256File(path) {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function readPin() {
    try {
        const pin = JSON.parse(readFileSync(PARITY, 'utf8')).files['Pick.js'];
        return typeof pin === 'string' && /^[0-9a-f]{64}$/.test(pin) ? pin : '';
    } catch { return ''; }
}

function busyNodes() {
    const r = spawnSync('ps', ['-Ao', 'pid=,pcpu=,comm='], { encoding: 'utf8' });
    if (r.status !== 0 || typeof r.stdout !== 'string') return 'ps failed';
    const hits = [];
    for (const line of r.stdout.split('\n')) {
        const m = /^\s*(\d+)\s+([\d.]+)\s+(.+)$/.exec(line);
        if (m === null) continue;
        const pid = Number(m[1]), pct = Number(m[2]);
        if (m[3].trim().split('/').pop() !== 'node' || pid === process.pid || !(pct >= 5)) continue;
        hits.push('pid ' + pid + ' ' + pct + '%');
    }
    return hits.length === 0 ? 'none' : hits.join(', ');
}

function loadText() {
    return loadavg().map((v) => v.toFixed(2)).join(' ');
}

function num(v, digits) {
    return Number.isFinite(v) ? v.toFixed(digits) : 'n/a';
}

/** A row's ratio as the docs may quote it: two decimals when its IQR is <= 0.03, else "~" + one decimal. */
function shown(s) {
    if (!Number.isFinite(s.median)) return 'n/a';
    return s.iqr <= 0.03 ? s.median.toFixed(2) : '~' + s.median.toFixed(1);
}

function parentMain(o) {
    let outFd = -1;
    const say = (line) => {
        process.stdout.write(line + '\n');
        if (outFd >= 0) writeSync(outFd, line + '\n');
    };
    const finish = (code, verdict) => {
        say('VERDICT: ' + verdict);
        if (outFd >= 0) closeSync(outFd);
        process.exit(code);
    };

    if (o.bad !== '') {
        say(o.bad);
        say(USAGE);
        finish(1, 'INVALID -- bad flag: ' + o.bad);
    }
    const plant = process.env[PLANT_ENV] === undefined ? '' : process.env[PLANT_ENV];
    if (plant !== '' && plant !== PLANT_AA_DOUBLE) {
        finish(1, 'INVALID -- unknown ' + PLANT_ENV + ' value "' + plant + '" (the only plant is ' + PLANT_AA_DOUBLE + ')');
    }
    if (o.out !== '') {
        try { outFd = openSync(o.out, 'wx'); } catch (e) {
            finish(1, 'INVALID -- --out ' + o.out + ': ' + (e.code === 'EEXIST' ? 'the file exists (never overwritten)' : e.message));
        }
    }

    const K = o.k > 0 ? o.k : (o.smoke ? 1 : DEFAULT_K);
    const N = o.smoke ? SMOKE_N : FULL_N;
    const bands = o.smoke ? BANDS_SMOKE : BANDS_FULL;
    const items = buildItems(plant);
    const expected = items.length * 4 * K + PROBES_PER_ROUND * K + SELFTEST_CHILDREN;
    const hostEnv = process.env.QUIET_LOCK_HOST;
    const hostLabel = hostEnv === undefined ? 'UNLOCKED (not run under quiet-lock)' : hostEnv;
    const hostWhy = process.env.QUIET_LOCK_WHY === undefined ? '' : ' -- ' + process.env.QUIET_LOCK_WHY;
    const t0 = Date.now();

    let sha = '', pinned = false, spawned = 0;
    try {
        // ---- provenance header ------------------------------------------------------------------------
        try { sha = sha256File(o.frozen); } catch (e) { throw new Invalid('cannot read the build under test ' + o.frozen + ': ' + e.message); }
        const pin = readPin();
        pinned = pin !== '' && sha === pin;
        const cpu = cpus();
        say('@zakkster/lite-pick ties-cost -- ties: \'random\' over \'rotate\', ns per pick, cap ' + CAP + ' (REPORTED tier)');
        say('  date (UTC)       ' + new Date(t0).toISOString());
        say('  host             ' + hostname() + ', ' + (cpu.length > 0 ? cpu[0].model.trim() : 'unknown CPU') + ' x ' + cpu.length);
        say('  load before      ' + loadText());
        say('  node >= 5% CPU   before: ' + busyNodes());
        say('  node             ' + process.version);
        say('  build under test ' + o.frozen);
        say('  build sha256     ' + sha + ' ' + (pinned ? 'PINNED' : 'UNPINNED') + ' (benchmark/soak/parity.json Pick.js: ' +
            (pin === '' ? 'no readable pin' : pin) + ')');
        say('  harness sha256   ' + sha256File(SELF));
        say('  seeds            0x' + hex(SEED) + ' (every row); ' + EXTRA_SEEDS.map((s) => '0x' + hex(s)).join(', ') +
            ' (' + SEED_CELLS.join(', ') + ')');
        say('  K / N / R / warm ' + K + ' / ' + N + ' / ' + REPS + ' / ' + WARM + (o.smoke ? '  (SMOKE: loose control bands, no verdict)' : ''));
        say('  quiet-lock host  ' + hostLabel + hostWhy);
        say('  plant            ' + (plant === '' ? 'none' : plant + ' (MUST-FAIL knob: this run has to exit 1 naming AA-nq-busy)'));
        if (!pinned && !o.allowUnpinned) {
            throw new Invalid('the build under test is UNPINNED (sha256 is not the Pick.js pin; --allow-unpinned runs it without a verdict)');
        }

        // ---- children -----------------------------------------------------------------------------------
        const childEnv = { NODE_V8_COVERAGE: '' };   // an own empty key: node copies the parent's value into a child env that lacks it
        for (const key of ['PATH', 'HOME', 'TMPDIR']) {
            if (process.env[key] !== undefined) childEnv[key] = process.env[key];
        }
        const accByWork = new Map();
        let gcOutside = 0, gcOutsideChildren = 0;
        const runChild = (spec) => {
            const id = spec.row + '/' + spec.mode + '/' + spec.arm;
            spawned++;
            const r = spawnSync(process.execPath, [SELF, '--child', JSON.stringify(spec)],
                { encoding: 'utf8', env: childEnv, timeout: CHILD_TIMEOUT_MS });
            if (r.error) throw new Invalid('child ' + id + ' did not run: ' + r.error.message);
            if (r.status !== 0) {
                throw new Invalid('child ' + id + ' exited ' + r.status + (r.signal ? ' (' + r.signal + ')' : '') + ': ' +
                    String(r.stderr).trim().split('\n').slice(-3).join(' | '));
            }
            const lines = r.stdout.split('\n').filter((l) => l.length > 0);
            if (lines.length !== 1) throw new Invalid('child ' + id + ' printed ' + lines.length + ' lines, not one');
            let d = null;
            try { d = JSON.parse(lines[0]); } catch { throw new Invalid('child ' + id + ' printed an unparsable line'); }
            const okShape = d !== null && typeof d === 'object' && d.row === spec.row && d.mode === spec.mode && d.arm === spec.arm &&
                Number.isFinite(d.medianNs) && d.medianNs > 0 &&
                Array.isArray(d.repsNs) && d.repsNs.length === spec.reps && d.repsNs.every((v) => Number.isFinite(v) && v > 0) &&
                Array.isArray(d.gcPerRep) && d.gcPerRep.length === spec.reps && d.gcPerRep.every((v) => Number.isInteger(v) && v >= 0) &&
                Number.isInteger(d.acc) && d.picks === spec.n * spec.per * spec.reps && Number.isInteger(d.gcOutside) && d.gcOutside >= 0;
            if (!okShape) throw new Invalid('child ' + id + ' reported a malformed result: ' + lines[0].slice(0, 200));
            if (spec.garbage !== true) {
                const work = [spec.cell, hex(spec.seed), spec.mode, spec.per, spec.n, spec.warm, spec.reps].join('|');
                const before = accByWork.get(work);
                if (before === undefined) accByWork.set(work, d.acc);
                else if (before !== d.acc) {
                    throw new Invalid('determinism: child ' + id + ' folded its picks to ' + d.acc + ', an earlier child of the same work (' +
                        work + ') to ' + before);
                }
            }
            d.gc = d.gcPerRep.reduce((a, v) => a + v, 0);
            if (d.gcOutside > 0) { gcOutside += d.gcOutside; gcOutsideChildren++; }
            return d;
        };
        const specOf = (row, arm, cell, seed, mode, per) =>
            ({ frozen: o.frozen, row, arm, cell, seed, mode, per, n: N, warm: WARM, reps: REPS });

        // ---- startup self-tests ---------------------------------------------------------------------------
        const planted = [
            { name: 'planted-AA', kind: 'AA', kept: K, stat: 2.0 },
            { name: 'planted-X2', kind: 'X2', kept: K, stat: 1.0 },
            { name: 'planted-unseen', kind: 'AA', kept: 0, stat: NaN },
            { name: 'planted-zero', kind: 'X2', kept: K, stat: 0 },
        ];
        const want = ['OUT OF BAND', 'OUT OF BAND', 'NOT OBSERVED', 'NOT OBSERVED'];
        for (const b of [BANDS_FULL, BANDS_SMOKE]) {
            const got = judgeControls(planted, b);
            for (let i = 0; i < planted.length; i++) {
                if (got.length !== planted.length || !got[i].startsWith('FAIL ' + planted[i].name + ' ' + want[i])) {
                    throw new Invalid('self-test s1: the control judge did not reject ' + planted[i].name + ' as ' + want[i] + ' (' + got[i] + ')');
                }
            }
            const good = judgeControls([{ name: 'good-AA', kind: 'AA', kept: K, stat: 1.0 }, { name: 'good-X2', kind: 'X2', kept: K, stat: 2.0 }], b);
            if (good.length !== 2 || !good[0].startsWith('ok ') || !good[1].startsWith('ok ')) {
                throw new Invalid('self-test s1: the control judge rejected an in-band control (' + good.join('; ') + ')');
            }
        }
        if (!judgeControls([], BANDS_FULL)[0].startsWith('FAIL ')) throw new Invalid('self-test s1: the control judge passed an empty control list');
        say('self-test s1 ok  the control judge rejects a planted A/A 2.0, a planted X2 1.0 and a not-observed control');

        const flat = driftVector(DRIFT_CAL_LEN, DRIFT_CAL_SEED, 0.03, 1, 0, false);
        const step = driftVector(DRIFT_CAL_LEN, DRIFT_CAL_SEED, 0.03, 1.25, DRIFT_CAL_LEN / 2, false);
        const stepHit = hostDrift(step), flatHit = hostDrift(flat);
        if (!stepHit.drift || !(stepHit.index >= DRIFT_CAL_LEN / 2)) {
            throw new Invalid('self-test s2: hostDrift did not fire after the planted 1.25x step (drift ' + stepHit.drift + ', index ' + stepHit.index + ')');
        }
        if (flatHit.drift) throw new Invalid('self-test s2: hostDrift fired on the flat vector at index ' + flatHit.index);
        let shortThrew = false;
        try { hostDrift(flat.subarray(0, DRIFT_MIN_VALUES - 1)); } catch { shortThrew = true; }
        if (!shortThrew) throw new Invalid('self-test s2: hostDrift judged a series of ' + (DRIFT_MIN_VALUES - 1) + ' values');
        say('self-test s2 ok  hostDrift fires on the planted 1.25x step (index ' + stepHit.index + '), stays quiet on the flat vector, refuses ' +
            (DRIFT_MIN_VALUES - 1) + ' values');

        const garbage = runChild(Object.assign(specOf('selftest-garbage', 'S', 'nq-busy', SEED, 'rotate', 1),
            { n: GARBAGE_N, warm: WARM_CHUNKS, reps: GARBAGE_REPS, garbage: true }));
        if (!garbage.gcPerRep.every((v) => v > 0)) {
            throw new Invalid('self-test s3: the garbage child did not report a gc entry in every rep (' + garbage.gcPerRep.join(' ') +
                '): the gc counter has no teeth');
        }
        const clean = runChild(Object.assign(specOf('selftest-clean', 'S', 'nq-busy', SEED, 'rotate', 1), { n: SMOKE_N }));
        if (clean.gc !== 0) throw new Invalid('self-test s3: a normal child reported gc entries in its timed reps (' + clean.gcPerRep.join(' ') + ')');
        say('self-test s3 ok  the garbage child saw gc entries in every rep (' + garbage.gcPerRep.join(' ') + '), a normal child none (' +
            clean.gcPerRep.join(' ') + ')');

        // ---- rounds: A B B A per item, 4 probes at fixed positions ----------------------------------------
        const probeAt = new Set();
        for (let q = 0; q < PROBES_PER_ROUND; q++) probeAt.add(Math.ceil(items.length * q / PROBES_PER_ROUND));
        const probes = [];
        let probesWithGc = 0;
        const stats = items.map(() => ({ ratios: [], nsA: [], nsB: [], dropped: 0 }));
        for (let k = 0; k < K; k++) {
            const tRound = Date.now();
            for (let i = 0; i < items.length; i++) {
                if (probeAt.has(i)) {
                    const p = runChild(specOf('probe', 'P', 'nq-busy', SEED, 'rotate', 1));
                    probes.push(p.medianNs);
                    if (p.gc > 0) probesWithGc++;
                }
                const it = items[i];
                const a1 = runChild(specOf(it.name, 'A1', it.cell, it.seed, 'rotate', 1));
                const b1 = runChild(specOf(it.name, 'B1', it.cell, it.seed, it.modeB, it.perB));
                const b2 = runChild(specOf(it.name, 'B2', it.cell, it.seed, it.modeB, it.perB));
                const a2 = runChild(specOf(it.name, 'A2', it.cell, it.seed, 'rotate', 1));
                if (a1.gc + b1.gc + b2.gc + a2.gc > 0) { stats[i].dropped++; continue; }
                stats[i].ratios.push((b1.medianNs + b2.medianNs) / (a1.medianNs + a2.medianNs));
                stats[i].nsA.push((a1.medianNs + a2.medianNs) / 2);
                stats[i].nsB.push((b1.medianNs + b2.medianNs) / 2);
            }
            say('round ' + (k + 1) + '/' + K + ' done in ' + ((Date.now() - tRound) / 1000).toFixed(1) + ' s');
        }

        const shaAfter = sha256File(o.frozen);
        if (shaAfter !== sha) throw new Invalid('the build under test changed during the run (sha256 ' + sha + ' -> ' + shaAfter + ')');

        // ---- the arms were OBSERVED: a child that ignored `mode` or `seed` would time 'rotate' against itself.
        // On one all-tie pool per family the two modes must fold to different accumulators; on the pools whose
        // 'random' PICKS depend on the stream, each seed must fold to its own (nq-one-idle always picks its one
        // idle node, in both modes and at every seed, so it cannot witness either).
        const accOf = (cell, seed, mode) => accByWork.get([cell, hex(seed), mode, 1, N, WARM, REPS].join('|'));
        for (const c of ['lc-tie64', 'sed-w0-tie63', 'nq-all-idle']) {
            if (accOf(c, SEED, 'random') === accOf(c, SEED, 'rotate')) {
                throw new Invalid('arm B NOT OBSERVED: ' + c + ' folds to the same accumulator under \'random\' and \'rotate\'');
            }
        }
        for (const c of SEED_CELLS) {
            if (c === 'nq-one-idle') continue;
            const seen = new Set([SEED, ...EXTRA_SEEDS].map((s) => accOf(c, s, 'random')));
            if (seen.has(undefined) || seen.size !== 1 + EXTRA_SEEDS.length) {
                throw new Invalid('seed NOT OBSERVED: ' + c + ' folds to ' + seen.size + ' distinct \'random\' accumulators over ' +
                    (1 + EXTRA_SEEDS.length) + ' seeds');
            }
        }

        // ---- tables -----------------------------------------------------------------------------------------
        const sums = stats.map((s) => summarize(s.ratios));
        say('');
        say('  ' + 'row'.padEnd(24) + 'kept'.padStart(7) + 'median'.padStart(9) + 'min'.padStart(9) + 'max'.padStart(9) +
            'IQR'.padStart(8) + 'A ns/op'.padStart(10) + 'B ns/op'.padStart(10) + '  shown');
        const line = (i) => '  ' + items[i].name.padEnd(24) + (sums[i].kept + '/' + K).padStart(7) + num(sums[i].median, 3).padStart(9) +
            num(sums[i].min, 3).padStart(9) + num(sums[i].max, 3).padStart(9) + num(sums[i].iqr, 3).padStart(8) +
            num(medianOf(stats[i].nsA), 2).padStart(10) + num(medianOf(stats[i].nsB), 2).padStart(10) + '  ' + shown(sums[i]);
        for (let i = 0; i < items.length; i++) if (items[i].kind === 'row') say(line(i));
        say('  controls (A = \'rotate\'; B = \'rotate\' again, or two picks per op for X2' + (plant === '' ? '' : '; PLANTED: ' + plant) + ')');
        for (let i = 0; i < items.length; i++) if (items[i].kind !== 'row') say(line(i));
        say('');

        const invalid = [], pending = [];
        const families = [['LeastConn', 'lc-'], ['SED', 'sed-'], ['NQ', 'nq-']];
        const ranges = [];
        for (const [label, prefix] of families) {
            let lo = Infinity, hi = -Infinity, count = 0, missing = '';
            for (let i = 0; i < items.length; i++) {
                if (items[i].kind !== 'row' || !items[i].name.startsWith(prefix)) continue;
                count++;
                const m = sums[i].median;
                if (!Number.isFinite(m)) { missing = items[i].name; continue; }
                if (m < lo) lo = m;
                if (m > hi) hi = m;
            }
            ranges.push(label + ' ' + (missing !== '' ? 'n/a (' + missing + ' not observed)' : lo.toFixed(1) + '-' + hi.toFixed(1) + 'x') +
                ' (' + count + ' rows)');
        }
        say('family ranges, \'random\' / \'rotate\' (min-max over the row medians): ' + ranges.join('; '));
        const idle = items.findIndex((it) => it.name === 'nq-all-idle');
        say('nq-all-idle absolute (median over its kept rounds of the two arm medians): rotate ' + num(medianOf(stats[idle].nsA), 2) +
            ' ns/pick, random ' + num(medianOf(stats[idle].nsB), 2) + ' ns/pick');

        // ---- controls -----------------------------------------------------------------------------------------
        const controls = [];
        for (let i = 0; i < items.length; i++) {
            if (items[i].kind !== 'row') controls.push({ name: items[i].name, kind: items[i].kind, kept: sums[i].kept, stat: sums[i].median });
        }
        const judged = judgeControls(controls, bands);
        for (const j of judged) {
            say('control ' + j);
            if (!j.startsWith('ok ')) invalid.push('control ' + j.slice(5));
        }
        if (plant === PLANT_AA_DOUBLE && !judged.some((j) => j.startsWith('FAIL AA-nq-busy '))) {
            invalid.push('plant ' + plant + ' did not push AA-nq-busy out of band: the control has no teeth');
        }

        // ---- dropped rounds -----------------------------------------------------------------------------------
        for (let i = 0; i < items.length; i++) {
            const s = stats[i];
            if (s.dropped === 0) continue;
            say('dropped ' + items[i].name + ': ' + s.dropped + ' of ' + K + ' rounds (a gc entry in a timed rep)');
            if (items[i].kind === 'row' && sums[i].kept === 0) invalid.push('row ' + items[i].name + ' NOT OBSERVED (every round dropped)');
        }
        const thin = [];
        for (let i = 0; i < items.length; i++) {
            if (stats[i].dropped > MAX_DROPPED || sums[i].kept < MIN_KEPT) thin.push(items[i].name + ' ' + sums[i].kept + '/' + K);
        }
        if (K < MIN_KEPT) pending.push('K ' + K + ': fewer than ' + MIN_KEPT + ' rounds');
        else if (thin.length > 0) {
            pending.push(thin.length + ' row(s) with more than ' + MAX_DROPPED + ' rounds dropped or fewer than ' + MIN_KEPT + ' kept (' +
                thin.slice(0, 3).join(', ') + (thin.length > 3 ? ', ...' : '') + ')');
        }

        // ---- host drift -----------------------------------------------------------------------------------------
        const sortedProbes = sortedCopy(probes);
        say('drift probes (nq-busy rotate, ns/pick, in time order): ' + probes.map((v) => v.toFixed(2)).join(' '));
        say('drift probes: ' + probes.length + ' values, median ' + num(medianOf(probes), 2) + ', max / min ' +
            num(sortedProbes[sortedProbes.length - 1] / sortedProbes[0], 3) + ', with a gc entry ' + probesWithGc);
        if (probes.length < DRIFT_MIN_VALUES) {
            say('drift NOT JUDGED (' + probes.length + ' probe values, ' + DRIFT_MIN_VALUES + ' needed)');
            pending.push('drift NOT JUDGED');
        } else {
            const hit = hostDrift(probes);
            const note = probes.length === DRIFT_CAL_LEN ? '' : '; the threshold is calibrated for ' + DRIFT_CAL_LEN + ' values, not ' + probes.length;
            say('drift ' + (hit.drift ? 'FIRED at probe ' + hit.index : 'quiet') + ' (Page-Hinkley, delta ' + DRIFT_DELTA + ', threshold ' +
                DRIFT_THRESHOLD + ' NOMINAL' + note + ')');
            if (hit.drift) pending.push('drift FIRED at probe ' + hit.index + ' of ' + probes.length);
        }

        // ---- retention, provenance after ----------------------------------------------------------------------
        say('children spawned ' + spawned + ', expected ' + expected + ' ((' + items.length + ' rows and controls x 4 + ' +
            PROBES_PER_ROUND + ' probes) x ' + K + ' + ' + SELFTEST_CHILDREN + ' self-test)');
        if (spawned !== expected) invalid.push('children spawned ' + spawned + ', expected ' + expected);
        say('gc entries outside the timed reps (start-up, warm-up, between reps; they drop nothing): ' + gcOutside + ' in ' +
            gcOutsideChildren + ' of ' + spawned + ' children');
        say('  load after       ' + loadText());
        say('  node >= 5% CPU   after: ' + busyNodes());
        say('  wall time        ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');

        // ---- verdict --------------------------------------------------------------------------------------------
        if (hostEnv !== 'quiet') pending.push('host ' + hostLabel);
        if (!pinned) pending.push('UNPINNED');
        if (invalid.length > 0) finish(1, 'INVALID -- ' + invalid.join('; ') + (pinned ? '' : ' [UNPINNED]'));
        if (o.smoke) finish(0, 'SMOKE: no verdict (everything ran; notes: ' + pending.join('; ') + ')');
        if (pending.length > 0) finish(2, 'PENDING -- ' + pending.join('; '));
        finish(0, 'VALID (K ' + K + ', every control in band, drift quiet, host quiet, PINNED)');
    } catch (e) {
        if (!(e instanceof Invalid)) throw e;
        say('children spawned ' + spawned + ' before the stop');
        finish(1, 'INVALID -- ' + e.message + (sha !== '' && !pinned ? ' [UNPINNED]' : ''));
    }
}

function printCells() {
    for (const c of CELLS) {
        const p = c.make();
        process.stdout.write(JSON.stringify({ name: c.name, kind: p.kind, el: Array.from(p.el), inf: Array.from(p.inf),
            wt: p.wt === null ? null : Array.from(p.wt) }) + '\n');
    }
}

function isMain() {
    if (typeof process.argv[1] !== 'string') return false;
    try { return realpathSync(process.argv[1]) === realpathSync(SELF); } catch { return false; }
}

if (isMain()) {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.bad === '' && opts.child !== null) await childMain(opts.child);
    else if (opts.bad === '' && opts.cells) printCells();
    else parentMain(opts);
}
