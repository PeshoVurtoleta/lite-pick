/**
 * @zakkster/lite-pick -- exact work counts of `ties: 'random'` against the default 'rotate' (unit B1c).
 *
 *     node --test test/TiesCount.test.js
 *
 * Tier: DETERMINISTIC. Nothing here is timed: no clock, no Math.random, no node_modules, no shell. Per cell
 * (cap 64, static in-flight, one fixed seed, N picks) the file pins the EXACT work each tie mode does. Each
 * counter is defined by what is READ or DRAWN:
 *   steps      index reads of the caller-owned `eligible` array made by pick(): one for every pool position a
 *              pass looks at (up or down), plus one for every NQ fast-path probe that found 0 in flight (the
 *              probe reads the in-flight count first and asks "is it up" only at 0).
 *   scans      picks that read EVERY ONE of the cap `eligible` slots: a complete pass over the pool, whatever
 *              ends it (an NQ 'rotate' pick whose idle node is the last position it looks at is a scan too).
 *   tries      NQ never-queue fast-path draws (one uniform draw over [0, cap) each).
 *   reservoir  reservoir draws (one xorshift32 step each, drawn lazily at a tie with the running minimum).
 * The REPORTED timing of unit B1 cites these counts ("full scan on X of N half-idle picks").
 *
 * Where each number comes from:
 *   1. READS  steps and scans are OBSERVED ON THE ENGINE. The engine is handed `eligible` as a read-counting
 *             Proxy over the caller-owned Uint8Array (tapReads: a `get` trap that counts every index read and
 *             returns the array's own value); the counter is reset after construction (the constructor reads
 *             the length and counts the live nodes: not pick work). Per pick the test takes the number of
 *             index reads and the number of DISTINCT slots read; a pick with cap distinct slots is a scan.
 *   2. MODEL  an oracle written here from the documented algorithm (the doc comments above each pick() /
 *             _pickRandom in Pick.js), with its own xorshift32 state and EXACT rational scores (cross
 *             multiplication, where the engine divides). It is not the engine's code and never calls it. It
 *             counts all four counters; it reads the plain arrays, never the Proxy.
 *   3. T2(a)  the engine's pick sequence equals the model's, index by index (public pick() only).
 *   4. T2(b)  the engine's PRNG advanced by EXACTLY tries + reservoir steps: `b._rng._s` after the N picks
 *             equals a fresh `new Prng(seed)` stepped that many times (a read of the underscore field, as
 *             test/LeastConn.test.js does; never a write). xorshift32 has period 2^32 - 1, so the state names
 *             the step count exactly. Under 'rotate' it is the seed state: 0 draws. The SUM tries + reservoir
 *             is therefore engine-observed; the SPLIT between the two is the model's (the reservoir draw is
 *             an inline xorshift: the engine has no call to count), bound by 3 and 4.
 *   5. AGREE  the model's own steps and scans must equal the engine's reads (kind 'reads'): two sources.
 *   6. PINS   the judged counters -- tries and reservoir from the bound model, steps and scans from the
 *             engine's reads -- are compared with LITERALS typed into PINS (from a measurement run; the test
 *             never computes a pin), and, where a total is exact by reasoning, with a formula of N.
 * ONE function, verdict(), judges every cell and every control. It FAILS CLOSED: N = 0, an empty pin or cell
 * table, a row with 0 picks, a malformed row or pin row, a non-integer counter, a row observed twice, a pinned
 * row nobody observed, a pin row the table does not list, or a cell that repeats another cell is a NAMED
 * failure -- never a pass, never a throw.
 *
 * Cells: 16, listed at CELLS with what each adds. Against the round-1 table: lc-down-min replaces
 * lc-half-eligible (it does NOT copy PerfGate's half-eligible layout any more: there every down node sat above
 * the minimum, so an engine that ignored `eligible` picked the same nodes); sed-w2-tie8 and sed-w0-tie63 replace
 * the 4-way and 64-way SED ties (which repeated lc-tie4 and lc-tie64 pick for pick); the three -restart cells
 * put a tie run ABOVE the final minimum with candidates still behind it; nq-idle-down has idle-but-down and
 * idle-but-weight-0 nodes. No two cells are equal in every pinned counter and in their pick sequence.
 *
 * MUST-FAIL controls (each its own test; each asserts the failure KIND and the ROW names, not just "not ok"):
 *   (1) a temp copy of Pick.js with NQ_IDLE_TRIES 4 -> 2: the documented model no longer binds to it and the
 *       engine's reads leave the pins; a model told "2" binds and shows the pinned tries flipped. Positive
 *       twin: the unpatched temp copy passes every pin.
 *   (2) another seed moves every seed-dependent 'random' pin and no 'rotate' pin.
 *   (3) zero rows / N = 0 / an empty table / a dead cell / a broken counter / a malformed row or pin row /
 *       a row observed twice / two absent PRNG states / a repeated cell fail closed, by name.
 *   (4) a model that counts every reservoir draw twice is caught by T2(b) alone, even against pins measured
 *       from that same wrong model (the case T2(a) cannot see).
 *   (E) engine mutants, each a count-checked edit (exactly one match) of a temp copy of Pick.js, each naming
 *       the rows it must flip: the reservoir skip kept, or the tie count kept, across a strictly lower score
 *       (LeastConn / SED / NQ); the NQ fast path without its eligible / weight checks; LeastConn 'random'
 *       ignoring `eligible`; NQ 'rotate' doing a full pass on every pick with the SAME picks (only the
 *       engine's reads can see that one).
 *
 * MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as LIVE from '../Pick.js';

const CAP = 64;
const N = 512;
const SEED = 0x2545f491;         // the pinned seed (not the default: a ctor that ignored `seed` fails T2(b))
const OTHER_SEED = 0x6c078965;   // control (2)
const DOC_IDLE_TRIES = 4;        // the documented NQ fast-path budget ("up to NQ_IDLE_TRIES uniform draws")
const TWO32 = 4294967296;
const MODES = ['rotate', 'random'];
const COUNTERS = ['tries', 'scans', 'reservoir', 'steps'];
const READ_COUNTERS = ['scans', 'steps'];   // the two the engine's own reads give

// ---- pins: cell/mode -> the exact work over PINS.n picks at seed PINS.seed -------------------------------
// LITERALS, typed in from a measurement run (2026-12-07, node v26.8.2, Pick.js at 99308c2, sha256 66302491...;
// re-measured unchanged 2026-12-08 on sha256 226e16aa (unit TS);
// the counts are integers of the algorithm: they do not depend on the Node version or the host); never computed
// at test time. That run printed each row from both sources -- steps and scans from the engine's reads, all four
// counters from the model -- and they agreed on all 32 rows. A row changes only with a deliberate algorithm
// change in Pick.js. N is 512, not thousands: every `eligible` read goes through a Proxy trap, and the file
// has to stay well under a second.
// Same seed + same tie pattern = the same draw stream, so lc-tie4 and sed-mixed (4 minima each) share their
// reservoir total. lc-tie64 and sed-w0-tie63 (64 and 63 tied nodes) share one as well at this N; their picks
// differ. nq-busy has the sed-mixed pool, but its 4 fast-path draws a pick shift the stream.
const PINS = {
    n: 512,
    seed: 0x2545f491,
    rows: {
        'lc-no-tie/rotate': { tries: 0, scans: 512, reservoir: 0, steps: 32768 },
        'lc-no-tie/random': { tries: 0, scans: 512, reservoir: 0, steps: 32768 },
        'lc-tie4/rotate': { tries: 0, scans: 512, reservoir: 0, steps: 32768 },
        'lc-tie4/random': { tries: 0, scans: 512, reservoir: 962, steps: 32768 },
        'lc-tie64/rotate': { tries: 0, scans: 512, reservoir: 0, steps: 32768 },
        'lc-tie64/random': { tries: 0, scans: 512, reservoir: 2460, steps: 32768 },
        'lc-down-min/rotate': { tries: 0, scans: 512, reservoir: 0, steps: 32768 },
        'lc-down-min/random': { tries: 0, scans: 512, reservoir: 1178, steps: 32768 },
        'lc-restart/rotate': { tries: 0, scans: 512, reservoir: 0, steps: 32768 },
        'lc-restart/random': { tries: 0, scans: 512, reservoir: 4104, steps: 32768 },
        'sed-mixed/rotate': { tries: 0, scans: 512, reservoir: 0, steps: 32768 },
        'sed-mixed/random': { tries: 0, scans: 512, reservoir: 962, steps: 32768 },
        'sed-w2-tie8/rotate': { tries: 0, scans: 512, reservoir: 0, steps: 32768 },
        'sed-w2-tie8/random': { tries: 0, scans: 512, reservoir: 1349, steps: 32768 },
        'sed-w0-tie63/rotate': { tries: 0, scans: 512, reservoir: 0, steps: 32768 },
        'sed-w0-tie63/random': { tries: 0, scans: 512, reservoir: 2460, steps: 32768 },
        'sed-restart/rotate': { tries: 0, scans: 512, reservoir: 0, steps: 32768 },
        'sed-restart/random': { tries: 0, scans: 512, reservoir: 4098, steps: 32768 },
        'nq-busy/rotate': { tries: 0, scans: 512, reservoir: 0, steps: 32768 },
        'nq-busy/random': { tries: 2048, scans: 512, reservoir: 966, steps: 32768 },
        'nq-all-idle/rotate': { tries: 0, scans: 0, reservoir: 0, steps: 512 },
        'nq-all-idle/random': { tries: 512, scans: 0, reservoir: 0, steps: 512 },
        'nq-half-alt/rotate': { tries: 0, scans: 0, reservoir: 0, steps: 1024 },
        'nq-half-alt/random': { tries: 962, scans: 30, reservoir: 110, steps: 2402 },
        'nq-half-block/rotate': { tries: 0, scans: 0, reservoir: 0, steps: 992 },
        'nq-half-block/random': { tries: 943, scans: 24, reservoir: 96, steps: 2024 },
        'nq-one-idle/rotate': { tries: 0, scans: 512, reservoir: 0, steps: 32768 },
        'nq-one-idle/random': { tries: 1992, scans: 474, reservoir: 865, steps: 30374 },
        'nq-restart/rotate': { tries: 0, scans: 0, reservoir: 0, steps: 8192 },
        'nq-restart/random': { tries: 1864, scans: 392, reservoir: 2474, steps: 25208 },
        'nq-idle-down/rotate': { tries: 0, scans: 0, reservoir: 0, steps: 2030 },
        'nq-idle-down/random': { tries: 1360, scans: 157, reservoir: 549, steps: 11059 },
    },
};

// ---- cells (T3, R2-2, R2-3), cap 64, i = endpoint index; every node is up unless the line says otherwise -----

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

const CELLS = [
    // LeastConn (score = in-flight)
    // one minimum (node 0): never a tie, so 'random' must draw nothing
    { name: 'lc-no-tie', make: () => mkPool('lc', UP, (i) => i) },
    // 4 minima (0, 16, 32, 48), the first node of the scan among them
    { name: 'lc-tie4', make: () => mkPool('lc', UP, BUSY_INF) },
    // every node ties
    { name: 'lc-tie64', make: () => mkPool('lc', UP, () => 3) },
    // eligibility: the even nodes are DOWN and hold the lowest loads -- 0, 20, 40, 60 hold 1 (below every up
    // node) and 12, 24, 36, 48 tie the 6 up minima (1, 13, 25, 37, 49, 61 at load 2)
    { name: 'lc-down-min', make: () => mkPool('lc', (i) => i & 1, (i) => (i % 20 === 0 ? 1 : 2 + ((i >> 1) % 6))) },
    // reservoir restart: a 24-way tie run at load 2, THEN the minimum -- 40 nodes at load 1
    { name: 'lc-restart', make: () => mkPool('lc', UP, (i) => (i < 24 ? 2 : 1)) },

    // SED (score = (in-flight + 1) / weight)
    // mixed weights: 4 minima (7, 23, 39, 55) reached down a strictly falling run
    { name: 'sed-mixed', make: () => mkPool('sed', UP, BUSY_INF, MIXED_W) },
    // equal weights: 8 minima (0, 8, ..., 56)
    { name: 'sed-w2-tie8', make: () => mkPool('sed', UP, (i) => i & 7, () => 2) },
    // weights: node 0 has weight 0 (not a candidate, and the first node of the scan); the other 63 tie
    { name: 'sed-w0-tie63', make: () => mkPool('sed', UP, () => 3, (i) => (i === 0 ? 0 : 2)) },
    // reservoir restart: a 40-way tie run at score 2 (2/1 and 4/2), THEN the minimum -- 24 nodes at 1 (1/1, 2/2)
    { name: 'sed-restart', make: () => mkPool('sed', UP, (i) => (i < 40 ? 1 + 2 * (i & 1) : (i & 1)), (i) => 1 + (i & 1)) },

    // NQ (an idle node at once, else SED)
    // no idle node: the sed-mixed pool, so 'rotate' is SED and 'random' pays 4 missed tries a pick
    { name: 'nq-busy', make: () => mkPool('nq', UP, BUSY_INF, MIXED_W) },
    // every node idle: the first try always hits
    { name: 'nq-all-idle', make: () => mkPool('nq', UP, () => 0, MIXED_W) },
    // half idle, interleaved (the odd nodes)
    { name: 'nq-half-alt', make: () => mkPool('nq', UP, (i) => ((i & 1) !== 0 ? 0 : BUSY_INF(i)), MIXED_W) },
    // half idle, one block (nodes 0..31)
    { name: 'nq-half-block', make: () => mkPool('nq', UP, (i) => (i < 32 ? 0 : BUSY_INF(i)), MIXED_W) },
    // one idle node, the LAST one (63): 'rotate' looks at all 64 before it finds it
    { name: 'nq-one-idle', make: () => mkPool('nq', UP, (i) => (i === 63 ? 0 : BUSY_INF(i)), MIXED_W) },
    // reservoir restart: a 60-way tie run of busy nodes (score 2), THEN 4 idle nodes (60..63, score 0)
    { name: 'nq-restart', make: () => mkPool('nq', UP, (i) => (i < 60 ? 1 : 0), () => 1) },
    // eligibility and weights: nodes 0..47 have 0 in flight, but i % 3 === 1 is DOWN and i % 3 === 2 has
    // weight 0, so only 16 of them (i % 3 === 0) are idle candidates; nodes 48..63 are busy
    {
        name: 'nq-idle-down',
        make: () => mkPool('nq', (i) => (i < 48 && i % 3 === 1 ? 0 : 1), (i) => (i < 48 ? 0 : BUSY_INF(i)),
            (i) => (i < 48 && i % 3 === 2 ? 0 : MIXED_W(i))),
    },
];
const LC_CELLS = CELLS.filter((c) => c.name.startsWith('lc-'));
const SED_CELLS = CELLS.filter((c) => c.name.startsWith('sed-'));
const NQ_CELLS = CELLS.filter((c) => c.name.startsWith('nq-'));
/** Control (3): a pool with nothing eligible, so every pick is PICK_NONE and the row observes 0 picks. */
const DEAD_CELL = { name: 'dead', make: () => mkPool('lc', () => 0, BUSY_INF) };

// Row sets the controls expect, as literals (sorted before comparing).
/** 'random' rows whose counts depend on the PRNG stream: all but lc-no-tie (never a tie) and nq-all-idle (try 1 hits). */
const SEED_ROWS = [
    'lc-tie4/random', 'lc-tie64/random', 'lc-down-min/random', 'lc-restart/random',
    'sed-mixed/random', 'sed-w2-tie8/random', 'sed-w0-tie63/random', 'sed-restart/random',
    'nq-busy/random', 'nq-half-alt/random', 'nq-half-block/random', 'nq-one-idle/random',
    'nq-restart/random', 'nq-idle-down/random',
];
/** NQ 'random' rows whose counts depend on the fast-path budget: all but nq-all-idle (the FIRST try always hits). */
const TRIES_ROWS = [
    'nq-busy/random', 'nq-half-alt/random', 'nq-half-block/random', 'nq-one-idle/random',
    'nq-restart/random', 'nq-idle-down/random',
];
/** Of those, the rows where the budget also changes what the ENGINE READS: nq-busy scans on every pick either way. */
const TRIES_READ_ROWS = [
    'nq-half-alt/random', 'nq-half-block/random', 'nq-one-idle/random', 'nq-restart/random', 'nq-idle-down/random',
];

// ---- engine mutants (control E): count-checked edits of a temp copy of Pick.js ------------------------------
// Every `from` must match the copy EXACTLY ONCE (importCopy fails the control otherwise). `rows` are the rows
// the mutant must flip (any kind), `seqRows` the rows whose PICK SEQUENCE must change, `kinds` the failure
// kinds it must produce -- all literals. `cells` x `modes` is what the control observes.

const PAD12 = '\n' + ' '.repeat(12);
const PAD16 = '\n' + ' '.repeat(16);
const PAD20 = '\n' + ' '.repeat(20);
const LC_LOWER = '{ best = i; bestLoad = v; c = 1; r = 0; }';
const SED_SCORE = 'const score = (inf[i] + 1) / w;' + PAD20;
const NQ_SCORE = 'const score = inf[i] === 0 ? 0 : (inf[i] + 1) / w;' + PAD20;
const LOWER = 'if (score < bestScore) { bestScore = score; best = i; c = 1; r = 0; }';
const LOWER_SKIP_KEPT = 'if (score < bestScore) { bestScore = score; best = i; c = 1; }';
const LOWER_COUNT_KEPT = 'if (score < bestScore) { bestScore = score; best = i; if (c === 0) c = 1; r = 0; }';
const NQ_BODY = PAD12 + 'if (el[i]) {' + PAD16 + 'const w = wt[i];' + PAD16 + 'if (w > 0) {' + PAD20;
const NQ_EXIT = 'if (inf[i] === 0) { this._cur = i + 1; return i; }';
const NQ_STAY = 'if (inf[i] === 0) { if (0 < bestScore) { bestScore = 0; best = i; } continue; }';
const NQ_LOOP_1 = 'for (let i = cur; i < cap; i++) {' + NQ_BODY;
const NQ_LOOP_2 = 'for (let i = 0; i < cur; i++) {' + NQ_BODY;
const BIND_KINDS = ['prng-state', 'sequence'];
// NQ also spends the stream on its fast path, so a wrong draw count moves the later tries: its scans and steps leave
// the pins and the model too.
const NQ_BIND_KINDS = ['pin', 'prng-state', 'reads', 'sequence'];

const TRIES_EDIT = { from: 'const NQ_IDLE_TRIES = 4;', to: 'const NQ_IDLE_TRIES = 2;' };

const MUTANTS = [
    {
        id: 'E04', what: "LeastConn 'random' keeps the pending skip across a strictly lower load",
        edits: [{ from: LC_LOWER, to: '{ best = i; bestLoad = v; c = 1; }' }],
        cells: LC_CELLS, modes: ['random'],
        rows: ['lc-restart/random'], seqRows: ['lc-restart/random'], kinds: BIND_KINDS,
    },
    {
        id: 'E05', what: "SED 'random' keeps the pending skip across a strictly lower score",
        edits: [{ from: SED_SCORE + LOWER, to: SED_SCORE + LOWER_SKIP_KEPT }],
        cells: SED_CELLS, modes: ['random'],
        rows: ['sed-restart/random'], seqRows: ['sed-restart/random'], kinds: BIND_KINDS,
    },
    {
        id: 'E06', what: "NQ 'random' keeps the pending skip across a strictly lower score",
        edits: [{ from: NQ_SCORE + LOWER, to: NQ_SCORE + LOWER_SKIP_KEPT }],
        cells: NQ_CELLS, modes: ['random'],
        rows: ['nq-restart/random'], seqRows: ['nq-restart/random'], kinds: NQ_BIND_KINDS,
    },
    {
        id: 'E07', what: "LeastConn 'random' does not restart the tie count at a strictly lower load",
        edits: [{ from: LC_LOWER, to: '{ best = i; bestLoad = v; if (c === 0) c = 1; r = 0; }' }],
        cells: LC_CELLS, modes: ['random'],
        rows: ['lc-restart/random'], seqRows: ['lc-restart/random'], kinds: BIND_KINDS,
    },
    {
        id: 'E08', what: "SED 'random' does not restart the tie count at a strictly lower score",
        edits: [{ from: SED_SCORE + LOWER, to: SED_SCORE + LOWER_COUNT_KEPT }],
        cells: SED_CELLS, modes: ['random'],
        rows: ['sed-restart/random'], seqRows: ['sed-restart/random'], kinds: BIND_KINDS,
    },
    {
        id: 'E09', what: "NQ 'random' does not restart the tie count at a strictly lower score",
        edits: [{ from: NQ_SCORE + LOWER, to: NQ_SCORE + LOWER_COUNT_KEPT }],
        cells: NQ_CELLS, modes: ['random'],
        rows: ['nq-restart/random'], seqRows: ['nq-restart/random'], kinds: NQ_BIND_KINDS,
    },
    {
        // The probe no longer reads `eligible` at all, so the READS see it in every row with a 0-in-flight
        // node; the PICKS see it where such a node is down or has weight 0.
        id: 'E17', what: 'the NQ fast path takes a 0-in-flight node without its eligible and weight checks',
        edits: [{ from: 'if (inf[j] === 0 && el[j] && wt[j] > 0) return j;', to: 'if (inf[j] === 0) return j;' }],
        cells: NQ_CELLS, modes: ['random'],
        rows: ['nq-all-idle/random', 'nq-half-alt/random', 'nq-half-block/random', 'nq-one-idle/random',
            'nq-restart/random', 'nq-idle-down/random'],
        seqRows: ['nq-idle-down/random'], kinds: ['formula', 'pin', 'prng-state', 'reads', 'sequence'],
    },
    {
        // The scan no longer reads `eligible`, so the READS see it in every LeastConn row; the PICKS see it
        // only where a down node holds or ties the minimum.
        id: 'E20', what: "LeastConn 'random' ignores eligibility",
        edits: [{ from: 'if (el[i]) {' + PAD16 + 'const v = inf[i];', to: 'if (true) {' + PAD16 + 'const v = inf[i];' }],
        cells: LC_CELLS, modes: ['random'],
        rows: ['lc-no-tie/random', 'lc-tie4/random', 'lc-tie64/random', 'lc-down-min/random', 'lc-restart/random'],
        seqRows: ['lc-down-min/random'], kinds: ['formula', 'pin', 'prng-state', 'reads', 'sequence'],
    },
    {
        // Same picks, same cursor, no draw: only the engine's own reads can see the lost early exit.
        id: 'E21', what: "NQ 'rotate' scores an idle node 0 and keeps scanning (same picks, a full pass on every pick)",
        edits: [{ from: NQ_LOOP_1 + NQ_EXIT, to: NQ_LOOP_1 + NQ_STAY }, { from: NQ_LOOP_2 + NQ_EXIT, to: NQ_LOOP_2 + NQ_STAY }],
        cells: NQ_CELLS, modes: ['rotate'],
        rows: ['nq-all-idle/rotate', 'nq-half-alt/rotate', 'nq-half-block/rotate', 'nq-restart/rotate',
            'nq-idle-down/rotate'],
        seqRows: [], kinds: ['formula', 'pin', 'reads'],
    },
];

// ---- the engine's own reads (R2-1) --------------------------------------------------------------------------

/**
 * A read-counting view of a caller-owned array, for the ENGINE to hold instead of the array: a Proxy whose
 * `get` trap counts every index read (and, per pick, every DISTINCT index: `stamp[i]` is the last pick that
 * read slot i) and returns the array's own value. Anything else (`length`) passes through uncounted. The
 * Proxy keeps the array's prototype chain, so the constructors' `instanceof Uint8Array` check holds.
 */
function tapReads(arr) {
    const st = { reads: 0, pick: -1, distinct: 0 };
    const stamp = new Int32Array(arr.length).fill(-1);
    const view = new Proxy(arr, {
        get(target, key) {
            if (typeof key === 'string') {
                const i = +key;                                 // an index arrives as its decimal string
                if (i >= 0 && i < stamp.length) {               // 'length' is NaN: neither
                    st.reads++;
                    if (stamp[i] !== st.pick) { stamp[i] = st.pick; st.distinct++; }
                    return target[i];
                }
            }
            return target[key];
        },
    });
    return { view, st };
}

// ---- the oracle model (T1): written from the documented algorithm, with its own PRNG state -----------------

/** One xorshift32 (13, 17, 5) step on a uint32 state. */
function xs32(s) {
    s = (s ^ (s << 13)) >>> 0;
    s = (s ^ (s >>> 17)) >>> 0;
    return (s ^ (s << 5)) >>> 0;
}

/**
 * What the model knows about a pool: per endpoint, is it a CANDIDATE (eligible; and weight > 0 for SED / NQ),
 * is it IDLE (NQ only: a candidate with 0 in flight), does it have ZERO in flight (candidate or not), and its
 * score as an exact rational num / den -- LeastConn: inflight / 1; SED: (inflight + 1) / weight; NQ: 0 when
 * idle, else as SED. In-flight is static in every cell, so the view is built once per row.
 */
function modelView(pool) {
    const cap = pool.cap;
    const cand = new Uint8Array(cap), idle = new Uint8Array(cap), zero = new Uint8Array(cap);
    const num = new Float64Array(cap), den = new Float64Array(cap);
    let live = 0;
    for (let i = 0; i < cap; i++) {
        if (pool.el[i] !== 0) live++;
        if (pool.inf[i] === 0) zero[i] = 1;
        den[i] = 1;
        if (pool.el[i] === 0) continue;
        if (pool.kind === 'lc') { cand[i] = 1; num[i] = pool.inf[i]; continue; }
        if (!(pool.wt[i] > 0)) continue;                        // weight 0: not a candidate
        cand[i] = 1;
        if (pool.kind === 'nq' && pool.inf[i] === 0) { idle[i] = 1; continue; }   // idle: score 0 / 1
        num[i] = pool.inf[i] + 1;
        den[i] = pool.wt[i];
    }
    return { kind: pool.kind, cap, live, cand, idle, zero, num, den };
}

function modelState(seed, idleTries) {
    const s = seed >>> 0;
    return { s: s === 0 ? 0x9e3779b9 : s, cur: 0, idleTries, tries: 0, scans: 0, reservoir: 0, steps: 0 };
}

/**
 * 'rotate': look at the pool once from the cursor, wrapping. NQ takes the first idle candidate at once (never
 * queue). Otherwise the FIRST candidate with the lowest score in that order wins. The cursor moves past the
 * pick. Every position looked at is one step; a pass that looked at all of them is a scan.
 */
function modelRotate(v, m) {
    if (v.live === 0) return -1;                                // whole pool down: fail closed
    const cap = v.cap, cand = v.cand, idle = v.idle, num = v.num, den = v.den;
    const start = m.cur < cap ? m.cur : 0;
    let best = -1;
    for (let k = 0; k < cap; k++) {
        const i = start + k < cap ? start + k : start + k - cap;
        m.steps++;
        if (cand[i] === 0) continue;
        if (idle[i] === 1) {
            if (k + 1 === cap) m.scans++;                       // the idle node was the last position
            m.cur = i + 1;
            return i;
        }
        if (best < 0 || num[i] * den[best] < num[best] * den[i]) best = i;
    }
    m.scans++;
    if (best >= 0) m.cur = best + 1;
    return best;
}

/**
 * 'random'. NQ first: up to `idleTries` uniform draws over [0, cap) (floor(r / 2^32 x cap)); the first that
 * lands on an idle candidate wins (a probe that finds 0 in flight asks "is it up": one step). Then ONE
 * [0, cap) scan with a skip-based size-1 reservoir: a strictly lower score restarts the tie count and clears
 * the skip; at an equal score an unset skip is drawn as floor(count / u) + 1 with u = r / 2^32, and the tie
 * whose number reaches the skip replaces (and clears it).
 */
function modelRandom(v, m) {
    if (v.live === 0) return -1;                                // whole pool down: fail closed
    const cap = v.cap, cand = v.cand, idle = v.idle, zero = v.zero, num = v.num, den = v.den;
    let s = m.s;
    if (v.kind === 'nq') {
        for (let t = 0; t < m.idleTries; t++) {
            s = xs32(s);
            m.tries++;
            const j = Math.floor((s / TWO32) * cap);
            if (zero[j] === 1) m.steps++;
            if (idle[j] === 1) { m.s = s; return j; }
        }
    }
    m.scans++;
    m.steps += cap;
    let best = -1, ties = 0, replaceAt = 0;
    for (let i = 0; i < cap; i++) {
        if (cand[i] === 0) continue;
        const d = best < 0 ? -1 : num[i] * den[best] - num[best] * den[i];
        if (d < 0) { best = i; ties = 1; replaceAt = 0; }
        else if (d === 0) {
            if (replaceAt === 0) {
                s = xs32(s);
                m.reservoir++;
                replaceAt = Math.floor(ties / (s / TWO32)) + 1;
            }
            ties++;
            if (ties === replaceAt) { best = i; replaceAt = 0; }
        }
    }
    m.s = s;
    return best;
}

function modelPick(v, m, mode) {
    return mode === 'random' ? modelRandom(v, m) : modelRotate(v, m);
}

/** Control (4): the reference model with ONE planted bug -- every reservoir draw is counted twice. */
function driftModelPick(v, m, mode) {
    const before = m.reservoir;
    const idx = modelPick(v, m, mode);
    m.reservoir += m.reservoir - before;
    return idx;
}

// ---- observation (T2, R2-1): the engine next to the model, row by row ---------------------------------------

function build(mod, pool, eligible, mode, seed) {
    const opts = { ties: mode, seed };
    if (pool.kind === 'lc') return new mod.LeastConnBalancer(pool.cap, eligible, pool.inf, opts);
    if (pool.kind === 'sed') return new mod.SedBalancer(pool.cap, eligible, pool.inf, pool.wt, opts);
    return new mod.NqBalancer(pool.cap, eligible, pool.inf, pool.wt, opts);
}

/**
 * Run o.n picks of every o.cells x o.modes (default: both modes) on `mod`'s engine and on the model, side by
 * side. Judges nothing: each row carries what verdict() needs -- picks observed, the engine's pick sequence,
 * the first pick where engine and model disagree (-1: none), the engine's PRNG state, the state of a fresh
 * mod.Prng stepped tries + reservoir times, the engine's reads (`reads`) and the model's counters (`model`).
 */
function observe(mod, o) {
    const rows = [];
    const modes = o.modes === undefined ? MODES : o.modes;
    for (const cell of o.cells) {
        for (const mode of modes) {
            const pool = cell.make();
            const tap = tapReads(pool.el);                      // the engine sees `eligible` only through the tap
            const b = build(mod, pool, tap.view, mode, o.seed);
            tap.st.reads = 0;                                   // the ctor's reads are not pick work
            const v = modelView(pool);                          // the model reads the plain arrays
            const m = modelState(o.seed, o.idleTries);
            const seq = new Int16Array(o.n).fill(-1);
            let picks = 0, firstDiff = -1, scans = 0;
            for (let k = 0; k < o.n; k++) {
                tap.st.pick = k;
                tap.st.distinct = 0;
                const got = b.pick();
                if (tap.st.distinct === pool.cap) scans++;
                const want = o.model(v, m, mode);
                if (Number.isInteger(got) && got >= 0 && got < pool.cap) { picks++; seq[k] = got; }
                if (got !== want && firstDiff < 0) firstDiff = k;
            }
            const draws = m.tries + m.reservoir;
            let steppedState = NaN;                             // NaN never equals a state: fail closed
            if (Number.isInteger(draws) && draws >= 0 && draws <= (o.n + 1) * CAP * 4) {
                const ref = new mod.Prng(o.seed);
                for (let k = 0; k < draws; k++) ref.next();
                steppedState = ref._s;
            }
            rows.push({
                cell: cell.name, mode, picks, firstDiff, seq,
                engineState: b._rng._s, steppedState,
                reads: { scans, steps: tap.st.reads },
                model: { tries: m.tries, scans: m.scans, reservoir: m.reservoir, steps: m.steps },
            });
        }
    }
    return { n: o.n, rows };
}

// ---- the verdict (T5): one function for every cell and every control ---------------------------------------

/**
 * Totals that are exact by reasoning, as formulas of n (T4) -- a second source next to the pinned literal.
 * Returns only the counters it can derive for that row.
 */
function exactFor(cell, mode, n) {
    const ex = {};
    if (mode === 'rotate') { ex.tries = 0; ex.reservoir = 0; }                 // 'rotate' never draws
    if (cell.startsWith('lc-') || cell.startsWith('sed-')) {                   // no fast path: one full pass a pick
        ex.tries = 0; ex.scans = n; ex.steps = CAP * n;
    }
    if (mode === 'random') {
        if (cell === 'lc-no-tie') ex.reservoir = 0;                            // loads all differ: never a tie
        // no 0-in-flight node: 4 misses that never ask "is it up", then the scan
        if (cell === 'nq-busy') { ex.tries = DOC_IDLE_TRIES * n; ex.scans = n; ex.steps = CAP * n; }
        // try 1 hits: one draw and one "is it up" a pick
        if (cell === 'nq-all-idle') { ex.tries = n; ex.scans = 0; ex.reservoir = 0; ex.steps = n; }
    } else {
        if (cell === 'nq-busy') { ex.scans = n; ex.steps = CAP * n; }          // no idle node: a full pass a pick
        if (cell === 'nq-all-idle') { ex.scans = 0; ex.steps = n; }            // the node at the cursor is idle
        if (cell === 'nq-half-alt') { ex.scans = 0; ex.steps = 2 * n; }        // one busy node, then the idle one
        // the cursor walks the idle block 0..31 at 1 step a pick; every 32nd pick (from pick #33 on) it stands
        // at 32 and crosses the 32 busy nodes first
        if (cell === 'nq-half-block') { ex.scans = 0; ex.steps = n + 32 * Math.floor((n - 1) / 32); }
        // 63 busy nodes, then node 63: all 64 slots are read on every pick
        if (cell === 'nq-one-idle') { ex.scans = n; ex.steps = CAP * n; }
        // picks #1, #5, #9, ... start at node 0 and cross the 60 busy nodes; the other three take 1 step
        if (cell === 'nq-restart') { ex.scans = 0; ex.steps = n + 60 * Math.floor((n + 3) / 4); }
        // 3 steps a pick (a down node, a weight-0 node, the idle one), 1 for the very first pick; every 16th
        // pick (from pick #17 on) also crosses the 16 busy nodes 48..63
        if (cell === 'nq-idle-down') { ex.scans = 0; ex.steps = 3 * n - 2 + 16 * Math.floor((n - 1) / 16); }
    }
    return ex;
}

const isObj = (x) => typeof x === 'object' && x !== null;
const isCount = (x) => Number.isInteger(x) && x >= 0;
const isU32 = (x) => Number.isInteger(x) && x >= 0 && x <= 0xFFFFFFFF;
const fmtCounters = (c) => '{ tries: ' + c.tries + ', scans: ' + c.scans + ', reservoir: ' + c.reservoir + ', steps: ' + c.steps + ' }';

/** The four judged counters of a sound row: tries and reservoir from the model, scans and steps from the engine's reads. */
function judgedCounters(row) {
    return { tries: row.model.tries, scans: row.reads.scans, reservoir: row.model.reservoir, steps: row.reads.steps };
}

/** Two rows are the same when they agree in every judged counter AND in every pick. */
function sameRow(a, b) {
    for (const name of COUNTERS) if (a.c[name] !== b.c[name]) return false;
    if (a.seq.length !== b.seq.length) return false;
    for (let k = 0; k < a.seq.length; k++) if (a.seq[k] !== b.seq[k]) return false;
    return true;
}

/**
 * R2-3: the pairs of cells that add nothing over each other -- observed in the same modes, and the same row
 * (sameRow) in each of them. `sound` is [{ cell, mode, c, seq }]. Returns ['cellA=cellB', ...].
 */
function twinCells(sound) {
    const byCell = new Map();
    for (const r of sound) {
        if (!byCell.has(r.cell)) byCell.set(r.cell, []);
        byCell.get(r.cell).push(r);
    }
    const names = [...byCell.keys()], twins = [];
    for (let a = 0; a < names.length; a++) {
        for (let b = a + 1; b < names.length; b++) {
            const ra = byCell.get(names[a]), rb = byCell.get(names[b]);
            if (ra.length !== rb.length) continue;
            let same = true;
            for (const x of ra) {
                const y = rb.find((r) => r.mode === x.mode);
                if (y === undefined || !sameRow(x, y)) { same = false; break; }
            }
            if (same) twins.push(names[a] + '=' + names[b]);
        }
    }
    return twins;
}

/**
 * Judge an observation against a pin table. Returns { ok, judged, failures: [{ cell, kind, detail }] } where
 * `cell` is the row key 'cell/mode' ('*' for a whole-run failure, '#i' for a row that has no usable name,
 * 'cellA=cellB' for a repeated cell). Fails closed, by name and never by a throw: see the file header.
 */
function verdict(obs, pins) {
    const failures = [];
    const fail = (cell, kind, detail) => { failures.push({ cell, kind, detail }); };
    const n = isObj(obs) ? obs.n : undefined;
    const rows = isObj(obs) && Array.isArray(obs.rows) ? obs.rows : [];
    const pinRows = isObj(pins) && isObj(pins.rows) ? pins.rows : {};
    const pinKeys = Object.keys(pinRows);
    if (!(Number.isInteger(n) && n > 0)) fail('*', 'no-picks', 'N must be a positive integer, got ' + String(n));
    if (pinKeys.length === 0) fail('*', 'no-pins', 'the pin table is empty');
    if (rows.length === 0) fail('*', 'no-rows', 'zero rows observed');
    if (!isObj(pins) || pins.n !== n) fail('*', 'n-mismatch', 'observed N = ' + String(n) + ', pinned N = ' + String(isObj(pins) ? pins.n : pins));
    const seen = new Set();
    const sound = [];
    let judged = 0;
    for (let at = 0; at < rows.length; at++) {
        const row = rows[at];
        if (!isObj(row) || typeof row.cell !== 'string' || row.cell === '' || MODES.indexOf(row.mode) < 0) {
            fail('#' + at, 'bad-row', 'row ' + at + ' is not a row with a cell name and a known mode');
            continue;
        }
        const key = row.cell + '/' + row.mode;
        if (seen.has(key)) { fail(key, 'duplicate-row', 'observed twice'); continue; }
        seen.add(key);
        if (!(Number.isInteger(row.picks) && row.picks > 0)) { fail(key, 'no-picks', 'observed ' + String(row.picks) + ' picks'); continue; }
        if (row.picks !== n) { fail(key, 'short-row', 'observed ' + row.picks + ' picks of ' + String(n)); continue; }
        if (!(row.seq instanceof Int16Array && row.seq.length === n)) { fail(key, 'bad-row', 'no pick sequence of ' + n + ' picks'); continue; }
        const model = isObj(row.model) ? row.model : {}, reads = isObj(row.reads) ? row.reads : {};
        let sane = true;
        for (const name of COUNTERS) {
            if (!isCount(model[name])) { fail(key, 'bad-counter', 'model ' + name + ' = ' + String(model[name])); sane = false; }
        }
        for (const name of READ_COUNTERS) {
            if (!isCount(reads[name])) { fail(key, 'bad-counter', 'engine ' + name + ' = ' + String(reads[name])); sane = false; }
        }
        if (!sane) continue;
        judged++;
        const c = judgedCounters(row);
        sound.push({ cell: row.cell, mode: row.mode, c, seq: row.seq });
        // T2(a): the same pick sequence
        if (row.firstDiff !== -1) fail(key, 'sequence', 'engine pick != model pick, first at pick #' + String(row.firstDiff));
        // T2(b): the engine's PRNG advanced by exactly tries + reservoir steps
        if (!(isU32(row.engineState) && row.engineState === row.steppedState)) {
            fail(key, 'prng-state', 'engine _rng._s = ' + String(row.engineState) + ', a fresh Prng stepped ' +
                (model.tries + model.reservoir) + ' times = ' + String(row.steppedState));
        }
        // R2-1: the model's steps and scans agree with the engine's own reads
        for (const name of READ_COUNTERS) {
            if (reads[name] !== model[name]) fail(key, 'reads', name + ': the engine read ' + reads[name] + ', the model says ' + model[name]);
        }
        // T4: the pinned literals
        if (!Object.prototype.hasOwnProperty.call(pinRows, key)) fail(key, 'no-pin', 'observed ' + fmtCounters(c));
        else if (!isObj(pinRows[key])) fail(key, 'bad-pin', 'the pinned row is ' + String(pinRows[key]));
        else {
            for (const name of COUNTERS) {
                if (c[name] !== pinRows[key][name]) fail(key, 'pin', name + ': observed ' + c[name] + ', pinned ' + String(pinRows[key][name]));
            }
        }
        // T4: the totals that are exact by reasoning
        const ex = exactFor(row.cell, row.mode, n);
        for (const name of Object.keys(ex)) {
            if (c[name] !== ex[name]) fail(key, 'formula', name + ': observed ' + c[name] + ', exact ' + ex[name]);
        }
    }
    for (const key of pinKeys) {
        if (!seen.has(key)) fail(key, 'missing-row', 'pinned but not observed');
    }
    // R2-3: no cell repeats another
    for (const pair of twinCells(sound)) fail(pair, 'twin-cell', 'equal in every pinned counter and in the pick sequence');
    // Every row that was not judged, or not pinned, already has its own failure above. What is left is a pin
    // row the table carries but does not LIST (a non-enumerable one): it would be compared and never counted.
    if (failures.length === 0 && judged !== pinKeys.length) fail('*', 'row-count', 'judged ' + judged + ' rows against ' + pinKeys.length + ' pinned rows');
    return { ok: failures.length === 0, judged, failures };
}

// ---- helpers --------------------------------------------------------------------------------------------

const REF = Object.freeze({ n: N, seed: SEED, cells: CELLS, model: modelPick, idleTries: DOC_IDLE_TRIES });
const ROW_COUNT = 32;   // 16 cells x 2 modes

const sorted = (a) => a.slice().sort();
const cellsOf = (v) => [...new Set(v.failures.map((f) => f.cell))].sort();
const kindsOf = (v) => [...new Set(v.failures.map((f) => f.kind))].sort();
const rowsOfKind = (v, kind) => [...new Set(v.failures.filter((f) => f.kind === kind).map((f) => f.cell))].sort();
const listOf = (v) => v.failures.map((f) => f.cell + ' ' + f.kind);
const show = (v) => v.failures.map((f) => f.cell + ' [' + f.kind + '] ' + f.detail).join('\n') ||
    '(no failure listed; judged ' + v.judged + ' rows)';
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function clonePins(pins) {
    const rows = {};
    for (const key of Object.keys(pins.rows)) rows[key] = Object.assign({}, pins.rows[key]);
    return { n: pins.n, seed: pins.seed, rows };
}

/** The pin rows of `cells` x `modes`, by name. A row that is not pinned stays undefined: verdict() names it. */
function subPins(pins, cells, modes) {
    const rows = {};
    for (const cell of cells) {
        for (const mode of modes) rows[cell.name + '/' + mode] = pins.rows[cell.name + '/' + mode];
    }
    return { n: pins.n, seed: pins.seed, rows };
}

function cloneRow(r) {
    return Object.assign({}, r, { reads: Object.assign({}, r.reads), model: Object.assign({}, r.model) });
}

function cloneObs(obs) {
    return { n: obs.n, rows: obs.rows.map(cloneRow) };
}

/** The rows of `cells` x `modes` out of an observation (clones). */
function subObs(obs, cells, modes) {
    const names = new Set(cells.map((c) => c.name));
    return { n: obs.n, rows: obs.rows.filter((r) => names.has(r.cell) && modes.indexOf(r.mode) >= 0).map(cloneRow) };
}

/** Rows of two DIFFERENT cells, in the same mode, that are the same row: ['a/mode=b/mode', ...]. */
function sharedRows(obs) {
    const out = [];
    for (const mode of MODES) {
        const rows = obs.rows.filter((r) => r.mode === mode).map((r) => ({ cell: r.cell, c: judgedCounters(r), seq: r.seq }));
        for (let a = 0; a < rows.length; a++) {
            for (let b = a + 1; b < rows.length; b++) {
                if (sameRow(rows[a], rows[b])) out.push(rows[a].cell + '/' + mode + '=' + rows[b].cell + '/' + mode);
            }
        }
    }
    return out;
}

let liveObs = null;
/** The reference observation of the live ../Pick.js, made once and never mutated (the controls clone it). */
function live() {
    if (liveObs === null) liveObs = observe(LIVE, REF);
    return liveObs;
}

const temps = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const PICK_PATH = fileURLToPath(new URL('../Pick.js', import.meta.url));

/**
 * Copy ../Pick.js into a fresh temp dir that carries its own {"type":"module"} package.json, apply `edits`
 * ([{ from, to }], each of which must match EXACTLY ONCE: anything else fails the control), and import the
 * copy by file URL. Returns the module plus the sha256 of the source and of the bytes re-read from the temp
 * file right before the import. No edits: the copy is byte-identical.
 */
async function importCopy(edits) {
    const dir = mkdtempSync(join(tmpdir(), 'lite-pick-ties-count-'));
    temps.push(dir);
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
    const src = readFileSync(PICK_PATH);
    const file = join(dir, 'Pick.js');
    if (edits.length === 0) writeFileSync(file, src);
    else {
        let text = src.toString('utf8').split('\r\n').join('\n');
        for (const edit of edits) {
            const parts = text.split(edit.from);
            assert.equal(parts.length - 1, 1, 'a control edit must match exactly once: ' + JSON.stringify(edit.from));
            text = parts.join(edit.to);
        }
        writeFileSync(file, text);
    }
    const copySha = sha256(readFileSync(file));
    const mod = await import(pathToFileURL(file).href);
    return { mod, srcSha: sha256(src), copySha };
}

// ---- tests: the pinned table ------------------------------------------------------------------------------

test('pins: every cell does exactly its pinned work in both tie modes', () => {
    assert.equal(CELLS.length * MODES.length, ROW_COUNT);
    assert.equal(new Set(CELLS.map((c) => c.name)).size, CELLS.length, 'cell names are unique');
    assert.equal(LC_CELLS.length + SED_CELLS.length + NQ_CELLS.length, CELLS.length, 'every cell belongs to one class');
    assert.equal(PINS.n, N);
    assert.equal(PINS.seed, SEED);
    const v = verdict(live(), PINS);
    assert.equal(v.ok, true, show(v));
    assert.equal(v.judged, ROW_COUNT);
    assert.deepEqual(sorted(Object.keys(PINS.rows)), sorted(live().rows.map((r) => r.cell + '/' + r.mode)));
});

test("NQ half-idle: the pinned full-scan counts under 'random' (diagnostic: the fraction; (1/2)^4 = 6.25% only in the limit)", (t) => {
    for (const cell of ['nq-half-alt', 'nq-half-block']) {
        const pin = PINS.rows[cell + '/random'];
        assert.ok(pin, cell + '/random is not pinned');
        assert.ok(Number.isInteger(pin.scans) && pin.scans > 0 && pin.scans < PINS.n, cell + ' scans = ' + String(pin.scans));
        t.diagnostic(cell + " ties 'random': full scan on " + pin.scans + ' of ' + PINS.n + ' picks = ' +
            (100 * pin.scans / PINS.n).toFixed(3) + '% (limit (1/2)^4 = 6.25%)');
    }
});

test("cells: the only row two different cells share is the 'rotate' row of sed-mixed and nq-busy (NQ with no idle node IS SED)", () => {
    // verdict() already fails a CELL that repeats another in both modes (kind 'twin-cell'). Row by row, one
    // coincidence is left, and it is the point of nq-busy: the same pool as sed-mixed, so 'rotate' does the
    // same work and 'random' differs by exactly the 4 missed tries a pick.
    assert.deepEqual(sharedRows(live()), ['sed-mixed/rotate=nq-busy/rotate']);
});

test('teeth: any pinned literal off by one fails exactly its own row', () => {
    const obs = live();
    let checked = 0;
    for (const key of Object.keys(PINS.rows)) {
        for (const name of COUNTERS) {
            for (const d of [1, -1]) {
                const pins = clonePins(PINS);
                pins.rows[key][name] += d;
                const v = verdict(obs, pins);
                assert.equal(v.ok, false, key + ' ' + name + ' ' + d);
                assert.deepEqual(listOf(v), [key + ' pin'], show(v));
                checked++;
            }
        }
    }
    assert.equal(checked, ROW_COUNT * COUNTERS.length * 2);
});

// ---- must-fail controls (T6) --------------------------------------------------------------------------------

test('control (1) positive twin: an UNPATCHED temp copy of Pick.js passes every pin', async () => {
    const c = await importCopy([]);
    assert.equal(c.copySha, c.srcSha, 'the temp copy is byte-identical to ../Pick.js');
    assert.notEqual(c.mod.NqBalancer, LIVE.NqBalancer, 'the copy is its own module instance');
    const v = verdict(observe(c.mod, REF), PINS);
    assert.equal(v.ok, true, show(v));
    assert.equal(v.judged, ROW_COUNT);
});

test("control (1) MUST FAIL: NQ_IDLE_TRIES 4 -> 2 in a temp copy of Pick.js flips the NQ 'random' rows", async () => {
    const c = await importCopy([TRIES_EDIT]);
    assert.notEqual(c.copySha, c.srcSha, 'the patched copy differs from ../Pick.js');
    const modes = ['random'];
    const pins = subPins(PINS, NQ_CELLS, modes);
    const o = Object.assign({}, REF, { cells: NQ_CELLS, modes });
    assert.equal(verdict(subObs(live(), NQ_CELLS, modes), pins).ok, true, 'the same rows pass on the unpatched engine');
    // (i) the documented model (4 tries) no longer binds to the patched engine: T2(b) names every row whose
    //     work depends on the budget, and the engine's own reads leave the pins wherever the budget changes
    //     how often a pick scans (nq-busy scans on every pick either way).
    const unbound = verdict(observe(c.mod, o), pins);
    assert.equal(unbound.judged, NQ_CELLS.length, 'every row was observed before it was judged');
    assert.equal(unbound.ok, false);
    assert.deepEqual(cellsOf(unbound), sorted(TRIES_ROWS), show(unbound));
    assert.deepEqual(rowsOfKind(unbound, 'prng-state'), sorted(TRIES_ROWS), show(unbound));
    assert.deepEqual(rowsOfKind(unbound, 'reads'), sorted(TRIES_READ_ROWS), show(unbound));
    assert.deepEqual(rowsOfKind(unbound, 'pin'), sorted(TRIES_READ_ROWS), show(unbound));
    // (ii) a model told "2 tries" binds to it (T2 and the reads hold), so the counts are the patched engine's
    //      real work: the pinned literals (and the 4N formula) mismatch. nq-all-idle stays: try 1 always hits.
    const flipped = verdict(observe(c.mod, Object.assign({}, o, { idleTries: 2 })), pins);
    assert.equal(flipped.judged, NQ_CELLS.length, 'every row was observed before it was judged');
    assert.equal(flipped.ok, false);
    assert.deepEqual(kindsOf(flipped), ['formula', 'pin'], show(flipped));
    assert.deepEqual(cellsOf(flipped), sorted(TRIES_ROWS), show(flipped));
    for (const key of TRIES_ROWS) {
        assert.ok(flipped.failures.some((f) => f.cell === key && f.kind === 'pin' && f.detail.startsWith('tries: ')),
            key + ' must mismatch its pinned tries\n' + show(flipped));
    }
});

test("control (2) MUST FAIL: another seed moves every seed-dependent 'random' pin and no 'rotate' pin", () => {
    assert.notEqual(OTHER_SEED, SEED);
    const v = verdict(observe(LIVE, Object.assign({}, REF, { seed: OTHER_SEED })), PINS);
    assert.equal(v.judged, ROW_COUNT, 'every row was observed before it was judged');
    assert.equal(v.ok, false);
    assert.deepEqual(kindsOf(v), ['pin'], show(v));
    assert.deepEqual(cellsOf(v), sorted(SEED_ROWS), show(v));
    assert.equal(v.failures.filter((f) => f.cell.endsWith('/rotate')).length, 0, show(v));
});

test('control (3) MUST FAIL: zero rows, N = 0, an empty cell table and an empty pin table fail closed', () => {
    const good = live();
    assert.equal(verdict(good, PINS).ok, true, 'the baseline this control starts from passes');
    const pinned = sorted(Object.keys(PINS.rows));
    assert.equal(pinned.length, ROW_COUNT);

    const zeroRows = verdict({ n: N, rows: [] }, PINS);
    assert.equal(zeroRows.ok, false);
    assert.equal(zeroRows.judged, 0);
    assert.deepEqual(kindsOf(zeroRows), ['missing-row', 'no-rows'], show(zeroRows));
    assert.deepEqual(cellsOf(zeroRows), sorted(['*'].concat(pinned)), 'every pinned row is named as missing');

    const noCells = verdict(observe(LIVE, Object.assign({}, REF, { cells: [] })), PINS);
    assert.equal(noCells.ok, false);
    assert.deepEqual(kindsOf(noCells), ['missing-row', 'no-rows'], show(noCells));
    assert.deepEqual(cellsOf(noCells), sorted(['*'].concat(pinned)));

    const noModes = verdict(observe(LIVE, Object.assign({}, REF, { modes: [] })), PINS);
    assert.equal(noModes.ok, false);
    assert.deepEqual(kindsOf(noModes), ['missing-row', 'no-rows'], show(noModes));

    const zeroN = verdict(observe(LIVE, Object.assign({}, REF, { n: 0 })), PINS);
    assert.equal(zeroN.ok, false);
    assert.equal(zeroN.judged, 0);
    assert.deepEqual(kindsOf(zeroN), ['n-mismatch', 'no-picks'], show(zeroN));
    assert.deepEqual(cellsOf(zeroN), sorted(['*'].concat(pinned)), 'every row is named as having observed 0 picks');

    const noPins = verdict(good, { n: N, seed: SEED, rows: {} });
    assert.equal(noPins.ok, false);
    assert.deepEqual(kindsOf(noPins), ['no-pin', 'no-pins'], show(noPins));
    assert.deepEqual(cellsOf(noPins), sorted(['*'].concat(pinned)));

    for (const nothing of [undefined, null, {}, { n: N }, { n: N, rows: 'x' }, 7, 'x']) {
        assert.equal(verdict(nothing, PINS).ok, false, 'no observation: ' + JSON.stringify(nothing));
        assert.equal(verdict(good, nothing).ok, false, 'no pin table: ' + JSON.stringify(nothing));
    }
});

test('control (3) MUST FAIL: a cell that observed 0 picks, a short row and a broken counter fail closed, by name', () => {
    const good = live();
    assert.equal(verdict(good, PINS).ok, true, 'the baseline this control starts from passes');

    // a real dead pool: every engine pick is PICK_NONE, so both rows observe 0 picks
    const deadObs = observe(LIVE, Object.assign({}, REF, { cells: [DEAD_CELL] }));
    assert.deepEqual(deadObs.rows.map((r) => r.picks), [0, 0]);
    const zero = { tries: 0, scans: 0, reservoir: 0, steps: 0 };
    const dead = verdict(deadObs, { n: N, seed: SEED, rows: { 'dead/rotate': zero, 'dead/random': zero } });
    assert.equal(dead.ok, false);
    assert.deepEqual(listOf(dead), ['dead/rotate no-picks', 'dead/random no-picks']);

    const target = 'nq-half-alt/random';
    const at = good.rows.findIndex((r) => r.cell + '/' + r.mode === target);
    assert.ok(at >= 0, target + ' was observed');

    for (const picks of [0, N - 1, N + 1, NaN, undefined, String(N)]) {
        const obs = cloneObs(good);
        obs.rows[at].picks = picks;
        const v = verdict(obs, PINS);
        assert.equal(v.ok, false, 'picks = ' + String(picks));
        assert.deepEqual(cellsOf(v), [target], show(v));
        assert.deepEqual(kindsOf(v), [Number.isInteger(picks) && picks > 0 ? 'short-row' : 'no-picks'], show(v));
    }

    let checked = 0;
    for (const [group, names] of [['model', COUNTERS], ['reads', READ_COUNTERS]]) {
        for (const name of names) {
            for (const bad of [NaN, Infinity, -Infinity, 1.5, -1, '7', null, undefined]) {
                const obs = cloneObs(good);
                obs.rows[at][group][name] = bad;
                const v = verdict(obs, PINS);
                assert.equal(v.ok, false, group + '.' + name + ' = ' + String(bad));
                assert.deepEqual(listOf(v), [target + ' bad-counter'], show(v));
                checked++;
            }
        }
    }
    assert.equal(checked, (COUNTERS.length + READ_COUNTERS.length) * 8);

    // a field that is absent is a failure too, never "no mismatch seen"
    const absent = [
        ['firstDiff', 'sequence'], ['engineState', 'prng-state'], ['steppedState', 'prng-state'],
        ['seq', 'bad-row'], ['reads', 'bad-counter'], ['model', 'bad-counter'],
    ];
    for (const [field, kind] of absent) {
        const obs = cloneObs(good);
        delete obs.rows[at][field];
        const v = verdict(obs, PINS);
        assert.equal(v.ok, false, field + ' absent');
        assert.deepEqual(cellsOf(v), [target], show(v));
        assert.deepEqual(kindsOf(v), [kind], show(v));
    }
});

test('control (3) MUST FAIL: a malformed row or pin row is a NAMED failure, never a TypeError', () => {
    const good = live();
    const target = 'sed-restart/random';
    const at = good.rows.findIndex((r) => r.cell + '/' + r.mode === target);
    assert.ok(at >= 0, target + ' was observed');

    const badRows = [
        ['undefined', (rows) => { rows[at] = undefined; }],
        ['null', (rows) => { rows[at] = null; }],
        ['a number', (rows) => { rows[at] = 7; }],
        ['a string', (rows) => { rows[at] = 'sed-restart/random'; }],
        ['no cell', (rows) => { delete rows[at].cell; }],
        ['an empty cell name', (rows) => { rows[at].cell = ''; }],
        ['a cell name that is not a string', (rows) => { rows[at].cell = 7; }],
        ['no mode', (rows) => { delete rows[at].mode; }],
        ['an unknown mode', (rows) => { rows[at].mode = 'both'; }],
    ];
    for (const [label, breakIt] of badRows) {
        const obs = cloneObs(good);
        breakIt(obs.rows);
        const v = verdict(obs, PINS);                           // returns: it must not throw
        assert.equal(v.ok, false, 'row is ' + label);
        assert.deepEqual(listOf(v), ['#' + at + ' bad-row', target + ' missing-row'], 'row is ' + label + '\n' + show(v));
        assert.equal(v.judged, ROW_COUNT - 1);
    }

    for (const badPin of [null, undefined, 7, 'x', true]) {
        const pins = clonePins(PINS);
        pins.rows[target] = badPin;
        const v = verdict(good, pins);                          // returns: it must not throw
        assert.equal(v.ok, false, 'pin row is ' + String(badPin));
        assert.deepEqual(listOf(v), [target + ' bad-pin'], 'pin row is ' + String(badPin) + '\n' + show(v));
    }

    // an empty pin row is a row of four wrong literals
    const emptyPin = clonePins(PINS);
    emptyPin.rows[target] = {};
    const e = verdict(good, emptyPin);
    assert.deepEqual(listOf(e), [target + ' pin', target + ' pin', target + ' pin', target + ' pin'], show(e));

    // a pin row the table does not list (non-enumerable) is not a pinned row: the row count names it
    const hidden = clonePins(PINS);
    Object.defineProperty(hidden.rows, target, { value: hidden.rows[target], enumerable: false });
    assert.equal(Object.keys(hidden.rows).length, ROW_COUNT - 1);
    const h = verdict(good, hidden);
    assert.equal(h.ok, false);
    assert.equal(h.judged, ROW_COUNT);
    assert.deepEqual(listOf(h), ['* row-count'], show(h));
});

test('control (3) MUST FAIL: a row observed twice is named, whether it is extra or stands in for another row', () => {
    const good = live();
    const target = 'lc-tie4/random', other = 'nq-busy/rotate';
    const at = good.rows.findIndex((r) => r.cell + '/' + r.mode === target);
    const otherAt = good.rows.findIndex((r) => r.cell + '/' + r.mode === other);
    assert.ok(at >= 0 && otherAt >= 0 && at !== otherAt);

    const extra = cloneObs(good);
    extra.rows.push(cloneRow(good.rows[at]));
    const a = verdict(extra, PINS);
    assert.equal(a.ok, false);
    assert.deepEqual(listOf(a), [target + ' duplicate-row'], show(a));
    assert.equal(a.judged, ROW_COUNT, 'the second copy is not judged');

    const standIn = cloneObs(good);
    standIn.rows[otherAt] = cloneRow(good.rows[at]);
    const b = verdict(standIn, PINS);
    assert.equal(b.ok, false);
    assert.deepEqual(sorted(listOf(b)), sorted([target + ' duplicate-row', other + ' missing-row']), show(b));
});

test('control (3) MUST FAIL: two PRNG states that are absent, or equal but not a uint32, never match', () => {
    const good = live();
    const target = 'sed-mixed/random';
    const at = good.rows.findIndex((r) => r.cell + '/' + r.mode === target);
    assert.ok(at >= 0, target + ' was observed');
    assert.ok(Number.isInteger(good.rows[at].engineState), 'the row carries a real state to start from');

    const absent = cloneObs(good);
    delete absent.rows[at].engineState;
    delete absent.rows[at].steppedState;
    const a = verdict(absent, PINS);
    assert.equal(a.ok, false, 'both states absent');
    assert.deepEqual(listOf(a), [target + ' prng-state'], show(a));

    for (const same of [undefined, null, NaN, -1, TWO32, 1.5, '7', true]) {
        const obs = cloneObs(good);
        obs.rows[at].engineState = same;
        obs.rows[at].steppedState = same;
        const v = verdict(obs, PINS);
        assert.equal(v.ok, false, 'both states = ' + String(same));
        assert.deepEqual(listOf(v), [target + ' prng-state'], 'both states = ' + String(same) + '\n' + show(v));
    }
});

test('control (3) MUST FAIL: a cell that repeats another cell -- same counters, same picks, both modes -- is named', () => {
    const good = live();
    const from = 'lc-tie4', copy = 'lc-copy';
    const mk = () => {
        const obs = cloneObs(good), pins = clonePins(PINS);
        for (const mode of MODES) {
            const src = good.rows.find((r) => r.cell === from && r.mode === mode);
            assert.ok(src, from + '/' + mode + ' was observed');
            obs.rows.push(Object.assign(cloneRow(src), { cell: copy }));
            pins.rows[copy + '/' + mode] = Object.assign({}, PINS.rows[from + '/' + mode]);
        }
        return { obs, pins };
    };

    const twin = mk();
    const v = verdict(twin.obs, twin.pins);
    assert.equal(v.judged, ROW_COUNT + 2, 'both copies were judged');
    assert.equal(v.ok, false);
    assert.deepEqual(listOf(v), [from + '=' + copy + ' twin-cell'], show(v));

    // one different pick in one mode is enough to be another cell
    const near = mk();
    const row = near.obs.rows.find((r) => r.cell === copy && r.mode === 'random');
    row.seq = row.seq.slice();
    row.seq[0] = row.seq[0] === 0 ? 16 : 0;
    const w = verdict(near.obs, near.pins);
    assert.equal(w.ok, true, show(w));
    assert.equal(w.judged, ROW_COUNT + 2);
});

test('control (4) MUST FAIL: a model that counts each reservoir draw twice fails T2(b), even against its own pins', () => {
    const modes = ['random'];
    const obs = observe(LIVE, Object.assign({}, REF, { model: driftModelPick, modes }));
    // Pins as they would have been MEASURED from the drifted model: T2(a), the reads and the pin compare all
    // pass on them, so only the engine-side PRNG state (T2(b)) can tell that the draw total is wrong.
    const driftPins = subPins(clonePins(PINS), CELLS, modes);
    const drawing = [];
    for (const key of Object.keys(driftPins.rows)) {
        if (driftPins.rows[key].reservoir > 0) drawing.push(key);
        driftPins.rows[key].reservoir *= 2;
    }
    assert.deepEqual(sorted(drawing), sorted(SEED_ROWS), 'the rows that draw from the reservoir');
    const v = verdict(obs, driftPins);
    assert.equal(v.judged, CELLS.length, 'every row was observed before it was judged');
    assert.equal(v.ok, false);
    assert.deepEqual(kindsOf(v), ['prng-state'], show(v));
    assert.deepEqual(cellsOf(v), sorted(SEED_ROWS), show(v));
});

// ---- must-fail controls (E): engine mutants ---------------------------------------------------------------

for (const m of MUTANTS) {
    test('control (E) MUST FAIL, ' + m.id + ': ' + m.what, async () => {
        const c = await importCopy(m.edits);
        assert.notEqual(c.copySha, c.srcSha, 'the patched copy differs from ../Pick.js');
        assert.ok(m.cells.length > 0 && m.modes.length > 0 && m.rows.length > 0, 'the control names what it observes and flips');
        const pins = subPins(PINS, m.cells, m.modes);
        const base = verdict(subObs(live(), m.cells, m.modes), pins);
        assert.equal(base.ok, true, 'the same rows pass on the unpatched engine\n' + show(base));
        const v = verdict(observe(c.mod, Object.assign({}, REF, { cells: m.cells, modes: m.modes })), pins);
        assert.equal(v.judged, m.cells.length * m.modes.length, 'every row was observed before it was judged');
        assert.equal(v.ok, false, 'the mutant must not pass');
        assert.deepEqual(cellsOf(v), sorted(m.rows), show(v));
        assert.deepEqual(rowsOfKind(v, 'sequence'), sorted(m.seqRows), show(v));
        assert.deepEqual(kindsOf(v), sorted(m.kinds), show(v));
    });
}
