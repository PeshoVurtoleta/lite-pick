/**
 * @zakkster/lite-pick -- tree-shake gate (unit SH): what esbuild keeps per export, pinned to the RULED build (R1-Bs + R2-B).
 *
 *     node --test test/TreeShake.test.js
 *
 * Tier: DETERMINISTIC. It gates bundle CONTENT (the top-level declarations of an esbuild bundle), never bundle
 * size, no clock. ESBUILD-ONLY CLAIM: the devDependency esbuild (^0.28.2; 0.28.2 when the pins were measured) is
 * the only bundler tested; rollup / webpack / terser and `minify: true` are NOT covered.
 *
 * What it pins (rulings 2026-12-07 / 2026-12-08: shapes R1-Bs + R2-B; probe: esbuild 0.28.2,
 * node v26.8.2, darwin arm64; ruled-build rows measured from the reference files, HEAD 77ba67b + the two ruled diffs;
 * the cold validators `_vWeight` / `_vSeed` added to the rows that reach them 2026-12-14, Pick.js sha256 1d08d385):
 *   S1  for EVERY export K of Pick.js (21) and Pool.js (6), the bundle of
 *       `import { K } from '<file>'; globalThis.__keep = [K];` declares at top level EXACTLY
 *       K + CLOSURE[K] + RESIDUE[K] -- the literal ROWS table below, typed in from the probe, never derived from
 *       the bundle or from Pick.js at run time. Exact both ways: a new name is red ("new residue"), and a row
 *       that gets CLEANER is red too ("cleaner than pinned": the engine fix must re-pin in the same commit).
 *   S2  all 27 rows are CLEAN (residue pinned as [] everywhere): the two frozen-build roots are gone --
 *         R1  class BalancerBase kept unused because of its computed member key `[_INSPECT](...)` (frozen: Pick.js:338);
 *         R2  the module-level property reads `_ch.dispatch` / `.settle` (frozen: Pool.js:66-67).
 *       The README badge reads "tree-shakeable | strategies"; the true statement here is wider: 27 / 27 rows (every
 *       export, not only the strategies) are clean on the ruled build (esbuild-only claim).
 *       One row measures the census from the bundles: 27 clean, 0 with residue. The R1 / R2 blocks, the `r1` / `r2`
 *       fields and the "cleaner than pinned" verdict stay: a residue name that comes back is "new residue" (red).
 *   S3  a bare `import '<file>'` bundles to nothing AND esbuild reports `ignored-bare-import` (package.json
 *       `"sideEffects": false` is read and honoured); the all-exports entry defines every export (the "esbuild
 *       emitted nothing" guard). Neither all-exports bundle carries residue.
 *   S4  ONE verdict function, shakeProblems(input) -> string[] ([] = pass), judges every row AND every control.
 *       Each verdict line carries a `[V-...]` tag; every tag has a control that goes red without it.
 *       The collision rename is pinned as ABSENT: on the frozen build Pool.js's `_err` was emitted as `function _err2(`
 *       next to Pick.js's `_err` (R1 residue); with R1 gone no row has `_err2` (ERR2_ROWS = []).
 *       ROOT MUTANTS (controls c9-M0, c9-M1 .. c9-M6 incl. M4a / M5a, c9-M1 rename): no bundle of the ruled build carries any
 *       residue, so each control puts ONE ruled site back with a count-checked text replacement (exactly one match,
 *       else it fails) on a temp copy of both files; the verdict must name the exact, typed residue against the
 *       CLEAN pins. M1 = `[_INSPECT]() {}` back in the class; M2 = annotation off `_scratch(BalancerBase)`; M4 / M5
 *       = `_chOf(_ch, false | true)` back to the bare `_ch.dispatch` / `.settle` read; M6 = annotation off
 *       `_channels()`. M4a / M5a = annotation-only drop on each `_chOf(_ch, false | true)` call (the bare call stays).
 *       Seven must-be-red mutants (M1, M2, M4, M4a, M5, M5a, M6) + one pinned-clean (M3). M1 also brings `_err2` back (the live control of KIND._err2 and nodeOf's `_err2` branch).
 *       M3 (c9-M3) is PINNED CLEAN (ruling 2026-12-08): dropping the annotation on `Symbol.for(` (`_INSPECT`) leaves
 *       the judged rows clean -- esbuild treats `Symbol.for('<literal>')` as pure by itself, so that annotation is
 *       defensive, not load-bearing. RED there = a bundler change made it load-bearing: re-pin deliberately and
 *       update the docs.
 *   S5  install handling as test/LiteUtils.test.js: esbuild is loaded with a dynamic import, so this file loads
 *       without it. NO node_modules next to package.json (the Node 18 no-install CI leg) -> every esbuild row
 *       is a NAMED skip. node_modules present but esbuild missing -> FAILURE, never a skip.
 *   S6  seam for review: LITE_PICK_SHAKE_DIR=<ABSOLUTE dir holding Pick.js, Pool.js, package.json> replaces the
 *       files under test; a relative path or a missing file throws at load.
 *
 * Matcher (minify off, so names are not mangled; shapes as esbuild 0.28.2 prints them). A top-level line is:
 *   '' ; an indented line (a body) ; a `// <path>` module comment ; a closer `}` / `};` / `});` ;
 *   the entry `globalThis.__keep = ...` (exactly one) ; or a declaration --
 *     `var K = class {` / `var K = class extends B {` / `class K`   -> class
 *     `function K(`                                                 -> function
 *     `var K = ...`                                                 -> var
 *   ANY other top-level line is "top-level residue" (a call, an assignment, an export, a helper).
 * Names and kinds only: a changed initializer or class body under a name already pinned in every row is not seen.
 * The source rows (no esbuild needed) cross-check the literals against the source text: the export lists (text,
 * and the imported namespaces), the module-level declarations with their kinds, and CLOSURE[K] == the reference
 * closure of K in the source.
 * Entries are written to a mkdtemp dir (removed in after() and on process exit); import specifiers use forward
 * slashes through JSON.stringify, so no raw backslash path reaches an import. node: built-ins + esbuild only.
 *
 * MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FILES = ['Pick.js', 'Pool.js'];

// ---- S6: the seam ------------------------------------------------------------------------------------------
const ENV_DIR = process.env.LITE_PICK_SHAKE_DIR;
if (ENV_DIR !== undefined && !isAbsolute(ENV_DIR)) {
    throw new Error('LITE_PICK_SHAKE_DIR must be an ABSOLUTE directory, got: ' + JSON.stringify(ENV_DIR));
}
const SRC_DIR = ENV_DIR === undefined ? ROOT : ENV_DIR;
for (const f of ['Pick.js', 'Pool.js', 'package.json']) {
    if (!existsSync(join(SRC_DIR, f))) throw new Error('TreeShake: file under test does not exist: ' + join(SRC_DIR, f));
}
const SRC_TEXT = { 'Pick.js': readFileSync(join(SRC_DIR, 'Pick.js'), 'utf8'), 'Pool.js': readFileSync(join(SRC_DIR, 'Pool.js'), 'utf8') };

// ---- S5: install handling ----------------------------------------------------------------------------------
const SKIP_REASON = 'esbuild is a devDependency and nothing is installed (no node_modules next to package.json: ' +
    'the Node 18 no-install CI leg); the tree-shake rows need `npm ci`';
// false = run; a string = skip with that reason. Pure. Anything but a boolean throws (neither run nor skip).
function shakeInstallSkip(hasNodeModules) {
    if (typeof hasNodeModules !== 'boolean') throw new TypeError('shakeInstallSkip needs a boolean, got ' + String(hasNodeModules));
    if (hasNodeModules === true) return false;   // [H-run]
    return SKIP_REASON;                          // [H-skip]
}
const NODE_MODULES = join(ROOT, 'node_modules');
const INSTALL_SKIP = shakeInstallSkip(existsSync(NODE_MODULES));
let esbuild = null;
let esbuildLoadError = null;
if (INSTALL_SKIP === false) {
    try {
        const m = await import('esbuild');
        esbuild = typeof m.buildSync === 'function' ? m : m.default;
    } catch (e) {
        esbuildLoadError = e;
    }
}
const ESBUILD_OK = esbuild !== null && esbuild !== undefined && typeof esbuild.buildSync === 'function';
const ESBUILD_VERSION = ESBUILD_OK ? String(esbuild.version) : 'not loaded';

// ---- the pins (literals; typed in from the TASK 0 probe table, never computed from a bundle) ----------------
const EXPORTS = {
    'Pick.js': ['BalancerBase', 'BoundedLoadBalancer', 'CH_DEFAULT_M', 'CH_PROBE_LIMIT', 'CODES',
        'ConsistentHashBalancer', 'LeastConnBalancer', 'NqBalancer', 'P2cBalancer', 'PICK_NONE', 'PeakEwmaBalancer',
        'Prng', 'RoundRobinBalancer', 'STAT_COUNT', 'STAT_DISPLACED', 'STAT_FALLBACK_SCANS', 'STAT_REBUILDS',
        'SedBalancer', 'SmoothWRRBalancer', 'VERSION', 'WeightedRandomBalancer'],
    'Pool.js': ['CODES', 'POOL_CHANNEL_DISPATCH', 'POOL_CHANNEL_SETTLE', 'Pool', 'VERSION', 'liteQueryFetcher'],
};
// Pool.js re-exports these two from Pick.js (`export { VERSION, CODES };`) and imports these three.
const POOL_REEXPORTS = ['CODES', 'VERSION'];
const POOL_IMPORTS = ['CODES', 'PICK_NONE', 'VERSION'];

// Every module-level (column 0) declaration, in source order, with the kind the bundle must print it as.
const PICK_DECLS = {
    VERSION: 'var', PICK_NONE: 'var', STAT_FALLBACK_SCANS: 'var', STAT_REBUILDS: 'var', STAT_DISPLACED: 'var',
    STAT_COUNT: 'var', CODES: 'var', _INSPECT: 'var', _STATS_SCRATCH: 'var', _scratch: 'function', _err: 'function', _sum: 'function',
    _kthEligible: 'function', _vWeight: 'function', _vSeed: 'function', Prng: 'class', _vIdx: 'function',
    BalancerBase: 'class', RoundRobinBalancer: 'class',
    SmoothWRRBalancer: 'class', P2cBalancer: 'class', _TIE_MODES: 'var', _TIE_KEYS: 'var', _lev: 'function',
    _tieOpts: 'function', LeastConnBalancer: 'class', SedBalancer: 'class', NQ_IDLE_TRIES: 'var', NqBalancer: 'class',
    PeakEwmaBalancer: 'class', CH_DEFAULT_M: 'var', CH_PROBE_LIMIT: 'var', chMix32: 'function', chIsPrime: 'function',
    ConsistentHashBalancer: 'class', BoundedLoadBalancer: 'class', WeightedRandomBalancer: 'class',
};
const POOL_DECLS = {
    POOL_CHANNEL_DISPATCH: 'var', POOL_CHANNEL_SETTLE: 'var', _channels: 'function', _chOf: 'function', _ch: 'var', _chDispatch: 'var',
    _chSettle: 'var', _dMsg: 'var', _sMsg: 'var', _dDepth: 'var', _sDepth: 'var', _pubDispatch: 'function',
    _pubSettle: 'function', _pubSettleOk: 'function', _pubSettleErr: 'function', _pubSettleAbort: 'function',
    REPICK_LIMIT: 'var', _chooseUntried: 'function', _err: 'function', _clockInvalid: 'function',
    _attachFeedback: 'function', Pool: 'class', liteQueryFetcher: 'function',
};
// Bundle name -> kind. `_err2` is Pool.js's `_err` renamed by esbuild when Pick.js's `_err` is in the same bundle:
// no pinned row has it on the ruled build; the entry stays for the controls (it names the frozen-build residue).
const KIND = Object.assign({}, PICK_DECLS, POOL_DECLS, { _err2: 'function' });

const ROOTS = {
    r1: { id: 'R1', what: 'class BalancerBase kept unused: computed member key `[_INSPECT](...)` (frozen build: Pick.js:338; gone on the ruled build)' },
    r2: { id: 'R2', what: 'module-level property reads `_ch.dispatch` / `_ch.settle` (frozen build: Pool.js:66-67; gone on the ruled build)' },
};
const BADGE_NOTE = 'README badge "tree-shakeable | strategies" (the claim measured is wider): 27 / 27 rows, every export and not only the strategies, are clean on the ruled build (esbuild ' + ESBUILD_VERSION + ' only)';
// The two residue blocks OF THE FROZEN BUILD (no row carries them now; the controls and the membership checks still use them).
const R1_BLOCK = ['STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_STATS_SCRATCH', '_INSPECT',
    '_err', '_vIdx', 'BalancerBase'];
const R2_BLOCK = ['POOL_CHANNEL_DISPATCH', 'POOL_CHANNEL_SETTLE', '_channels', '_ch', '_chDispatch', '_chSettle'];

// S1: one row per export. closure = what K really uses; r1 / r2 = KNOWN RESIDUE by root (all [] on the ruled build).
const ROWS = [
    {
        entry: 'Pick.js', k: 'BalancerBase',
        closure: ['STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT', '_err', '_vIdx',
            '_scratch', '_STATS_SCRATCH'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'BoundedLoadBalancer',
        closure: ['PICK_NONE', 'STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
            '_err', '_sum', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH', 'CH_DEFAULT_M', 'CH_PROBE_LIMIT',
            'chMix32', 'chIsPrime', 'ConsistentHashBalancer',
            '_vWeight', '_vSeed'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'CH_DEFAULT_M',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'CH_PROBE_LIMIT',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'CODES',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'ConsistentHashBalancer',
        closure: ['PICK_NONE', 'STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
            '_err', '_sum', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH', 'CH_DEFAULT_M', 'CH_PROBE_LIMIT',
            'chMix32', 'chIsPrime',
            '_vWeight', '_vSeed'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'LeastConnBalancer',
        closure: ['PICK_NONE', 'STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
            '_err', '_sum', 'Prng', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH', '_TIE_MODES', '_TIE_KEYS',
            '_lev', '_tieOpts',
            '_vSeed'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'NqBalancer',
        closure: ['PICK_NONE', 'STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
            '_err', '_sum', 'Prng', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH', '_TIE_MODES', '_TIE_KEYS',
            '_lev', '_tieOpts', 'NQ_IDLE_TRIES',
            '_vSeed'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'P2cBalancer',
        closure: ['PICK_NONE', 'STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
            '_err', '_sum', '_kthEligible', 'Prng', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH',
            '_vSeed'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'PICK_NONE',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'PeakEwmaBalancer',
        closure: ['PICK_NONE', 'STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
            '_err', '_sum', '_kthEligible', 'Prng', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH',
            'P2cBalancer',
            '_vSeed'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'Prng',
        closure: ['_err', '_vSeed'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'RoundRobinBalancer',
        closure: ['PICK_NONE', 'STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
            '_err', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'STAT_COUNT',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'STAT_DISPLACED',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'STAT_FALLBACK_SCANS',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'STAT_REBUILDS',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'SedBalancer',
        closure: ['PICK_NONE', 'STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
            '_err', '_sum', 'Prng', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH', '_TIE_MODES', '_TIE_KEYS',
            '_lev', '_tieOpts',
            '_vSeed'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'SmoothWRRBalancer',
        closure: ['PICK_NONE', 'STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
            '_err', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH',
            '_vWeight'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'VERSION',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pick.js', k: 'WeightedRandomBalancer',
        closure: ['PICK_NONE', 'STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
            '_err', 'Prng', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH',
            '_vWeight', '_vSeed'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pool.js', k: 'CODES',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pool.js', k: 'POOL_CHANNEL_DISPATCH',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pool.js', k: 'POOL_CHANNEL_SETTLE',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pool.js', k: 'Pool',
        closure: ['PICK_NONE', 'POOL_CHANNEL_DISPATCH', 'POOL_CHANNEL_SETTLE', '_channels', '_chOf', '_ch',
            '_chDispatch', '_chSettle', '_dMsg', '_sMsg', '_dDepth', '_sDepth', '_pubDispatch', '_pubSettle',
            '_pubSettleOk', '_pubSettleErr', '_pubSettleAbort', 'REPICK_LIMIT', '_chooseUntried', '_err',
            '_clockInvalid', '_attachFeedback'],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pool.js', k: 'VERSION',
        closure: [],
        r1: [],
        r2: [],
    },
    {
        entry: 'Pool.js', k: 'liteQueryFetcher',
        closure: ['PICK_NONE', 'POOL_CHANNEL_DISPATCH', 'POOL_CHANNEL_SETTLE', '_channels', '_chOf', '_ch',
            '_chDispatch', '_chSettle', '_dMsg', '_sMsg', '_dDepth', '_sDepth', '_pubDispatch', '_pubSettle',
            '_pubSettleOk', '_pubSettleErr', '_pubSettleAbort', 'REPICK_LIMIT', '_chooseUntried', '_err',
            '_clockInvalid', '_attachFeedback', 'Pool'],
        r1: [],
        r2: [],
    },
];

// S3: the all-exports bundles. k = every export of the entry; closure = the module-level names they use.
const ALL = {
    'Pick.js': {
        closure: ['_scratch', '_STATS_SCRATCH', '_INSPECT', '_err', '_sum', '_kthEligible', '_vIdx', '_TIE_MODES',
            '_TIE_KEYS', '_lev', '_tieOpts', 'NQ_IDLE_TRIES', 'chMix32', 'chIsPrime', '_vWeight', '_vSeed'],
        r1: [],
        r2: [],
    },
    'Pool.js': {
        closure: ['PICK_NONE', '_channels', '_chOf', '_ch', '_chDispatch', '_chSettle', '_dMsg', '_sMsg', '_dDepth',
            '_sDepth', '_pubDispatch', '_pubSettle', '_pubSettleOk', '_pubSettleErr', '_pubSettleAbort', 'REPICK_LIMIT',
            '_chooseUntried', '_err', '_clockInvalid', '_attachFeedback'],
        r1: [],
        r2: [],
    },
};

// S2: the census, typed separately from ROWS (the census row measures it from the bundles).
const CENSUS_CLEAN = ['Pick.js BalancerBase', 'Pick.js BoundedLoadBalancer', 'Pick.js CH_DEFAULT_M',
    'Pick.js CH_PROBE_LIMIT', 'Pick.js CODES', 'Pick.js ConsistentHashBalancer', 'Pick.js LeastConnBalancer',
    'Pick.js NqBalancer', 'Pick.js P2cBalancer', 'Pick.js PICK_NONE', 'Pick.js PeakEwmaBalancer', 'Pick.js Prng',
    'Pick.js RoundRobinBalancer', 'Pick.js STAT_COUNT', 'Pick.js STAT_DISPLACED', 'Pick.js STAT_FALLBACK_SCANS',
    'Pick.js STAT_REBUILDS', 'Pick.js SedBalancer', 'Pick.js SmoothWRRBalancer', 'Pick.js VERSION',
    'Pick.js WeightedRandomBalancer', 'Pool.js CODES', 'Pool.js POOL_CHANNEL_DISPATCH', 'Pool.js POOL_CHANNEL_SETTLE',
    'Pool.js Pool', 'Pool.js VERSION', 'Pool.js liteQueryFetcher'];
const CENSUS_RESIDUE = {};   // ruled build (R1-Bs + R2-B): no export carries residue
// S4 (collision rename): empty. Pick.js's `_err` is no longer in any Pool.js bundle, so Pool.js's `_err` keeps its name.
const ERR2_ROWS = [];

const rowKey = (row) => row.entry + ' ' + row.k;
function rootsOf(row) {
    const ids = [];
    if (row.r1.length > 0) ids.push('R1');
    if (row.r2.length > 0) ids.push('R2');
    return ids.join('+');
}
function findRow(key) {
    const row = ROWS.find((r) => rowKey(r) === key);
    if (row === undefined) throw new Error('no pinned row ' + key);
    return row;
}
const wantOf = (row) => ({ k: [row.k], closure: row.closure, r1: row.r1, r2: row.r2 });
function cleanerMsg(name, r) {
    return 'cleaner than pinned: known residue ' + name + ' (root ' + ROOTS[r].id + ') is gone from the bundle -- ' +
        'the engine fix must re-pin this row in the same commit';
}
function rowMessage(label, roots, probs) {
    let s = label;
    if (roots !== '') {
        s += ' [KNOWN RESIDUE ' + roots + ': ' +
            roots.split('+').map((id) => id + ' = ' + (id === 'R1' ? ROOTS.r1.what : ROOTS.r2.what)).join('; ') +
            '. ' + BADGE_NOTE + ']';
    }
    return s + '\n' + probs.join('\n');
}

// ---- the matcher + the ONE verdict function ----------------------------------------------------------------
const CLOSERS = ['}', '};', '});'];
function parseTop(text) {
    const decls = [];
    const stray = [];
    let entries = 0;
    for (const line of text.split('\n')) {
        if (line === '' || line[0] === ' ' || line.startsWith('// ') || CLOSERS.includes(line)) continue;
        if (line.startsWith('globalThis.__keep = ')) { entries++; continue; }
        let m;
        if ((m = /^var ([A-Za-z_$][\w$]*) = class(?: extends [A-Za-z_$][\w$]*)? \{$/.exec(line)) !== null) decls.push({ name: m[1], kind: 'class' });
        else if ((m = /^class ([A-Za-z_$][\w$]*)[ {]/.exec(line)) !== null) decls.push({ name: m[1], kind: 'class' });
        else if ((m = /^function ([A-Za-z_$][\w$]*)\(/.exec(line)) !== null) decls.push({ name: m[1], kind: 'function' });
        else if ((m = /^var ([A-Za-z_$][\w$]*) = /.exec(line)) !== null) decls.push({ name: m[1], kind: 'var' });
        else stray.push(line);
    }
    return { decls, stray, entries };
}
function bareIgnored(built, srcBase) {
    const ws = Array.isArray(built.warnings) ? built.warnings : [];
    return ws.some((w) => w.id === 'ignored-bare-import' && String(w.text).includes(srcBase));
}

// input = { built: { text, error, warnings }, want: { k: [], closure: [], r1: [], r2: [] },
//           expectBareIgnored: true -> esbuild must report ignored-bare-import naming srcBase }
function shakeProblems(input) {
    const p = [];
    const b = input.built;
    if (b === null || typeof b !== 'object') return ['no build result'];
    if (b.error) p.push('esbuild failed: ' + String((b.error && b.error.message) || b.error).split('\n')[0]);   // [V-error]
    const text = typeof b.text === 'string' ? b.text : '';
    if (text.length === 0) { p.push('empty bundle text'); return p; }   // [V-empty]
    const top = parseTop(text);
    const want = input.want;
    const count = new Map();
    for (const d of top.decls) count.set(d.name, (count.get(d.name) || 0) + 1);
    const wanted = new Set([...want.k, ...want.closure, ...want.r1, ...want.r2]);
    if (top.entries !== 1) p.push('entry marker: ' + top.entries + ' `globalThis.__keep = ` lines, want 1');   // [V-entry]
    for (const s of top.stray) p.push('top-level residue: ' + s.slice(0, 60));   // [V-stray]
    for (const n of want.k) if (!count.has(n)) p.push('kept ' + n + ': declared 0x, want 1');   // [V-kept]
    for (const n of want.closure) if (!count.has(n)) p.push('missing closure: ' + n + ' (pinned as CLOSURE, absent from the bundle)');   // [V-closure]
    for (const r of ['r1', 'r2']) for (const n of want[r]) if (!count.has(n)) p.push(cleanerMsg(n, r));   // [V-cleaner]
    for (const [n, c] of count) if (c !== 1) p.push('declared ' + c + 'x: ' + n + ' (want 1)');   // [V-dup]
    for (const n of count.keys()) if (!wanted.has(n)) p.push('new residue: unexpected top-level declaration ' + n);   // [V-extra]
    for (const d of top.decls) if (wanted.has(d.name) && KIND[d.name] !== d.kind) p.push('kind: ' + d.name + ' is emitted as a ' + d.kind + ', pinned ' + KIND[d.name]);   // [V-kind]
    if (input.expectBareIgnored === true && !bareIgnored(b, input.srcBase)) p.push('no ignored-bare-import warning for ' + input.srcBase + ' (sideEffects not honoured)');   // [V-bare]
    return p;
}

// ---- building ----------------------------------------------------------------------------------------------
let dir = '';
let seq = 0;
function cleanup() { if (dir !== '') { rmSync(dir, { recursive: true, force: true }); dir = ''; } }
after(cleanup);
process.on('exit', cleanup);
function tempDir() {
    if (dir === '') dir = mkdtempSync(join(tmpdir(), 'lite-pick-shake-'));
    return dir;
}
function build(entryText) {
    if (!ESBUILD_OK) return { text: '', error: new Error('esbuild not loaded: ' + String(esbuildLoadError && esbuildLoadError.message)), warnings: [] };
    const d = tempDir();
    const entry = join(d, 'entry-' + (seq++) + '.mjs');
    writeFileSync(entry, entryText);
    try {
        const r = esbuild.buildSync({
            entryPoints: [entry], absWorkingDir: d, bundle: true, format: 'esm', minify: false, treeShaking: true,
            write: false, platform: 'neutral', logLevel: 'silent',
        });
        if (r.outputFiles.length !== 1) return { text: '', error: new Error(r.outputFiles.length + ' output files'), warnings: r.warnings };
        return { text: r.outputFiles[0].text, error: null, warnings: r.warnings };
    } catch (e) {
        return { text: '', error: e, warnings: [] };
    }
}
// Windows-safe import specifier: forward slashes, then JSON.stringify (no raw backslash in the entry text).
const spec = (abs) => JSON.stringify(abs.split(sep).join('/'));
const namedEntry = (abs, ks) => 'import { ' + ks.join(', ') + ' } from ' + spec(abs) + ';\nglobalThis.__keep = [' + ks.join(', ') + '];\n';
const bareEntry = (abs) => 'import ' + spec(abs) + ';\nglobalThis.__keep = 1;\n';
// A scratch package: <temp>/<name>/{package.json, files...}; returns its directory.
function fixture(name, files, sideEffects) {
    const fx = join(tempDir(), name);
    mkdirSync(fx);
    writeFileSync(join(fx, 'package.json'), JSON.stringify({ type: 'module', sideEffects }) + '\n');
    for (const f of Object.keys(files)) writeFileSync(join(fx, f), files[f]);
    return fx;
}
const srcFile = (f) => join(SRC_DIR, f);

// ---- source-text helpers (static rows; no esbuild) -----------------------------------------------------------
const escapeRe = (s) => s.replace(/[$]/g, '\\$');
function sourceExports(text) {
    const out = [];
    for (const line of text.split('\n')) {
        let m = /^export\s+(?:async\s+)?(?:class|function\*?|const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(line);
        if (m !== null) { out.push(m[1]); continue; }
        m = /^export\s*\{([^}]*)\}\s*;?\s*$/.exec(line);
        if (m !== null) {
            for (const part of m[1].split(',')) if (part.trim() !== '') out.push(part.trim().split(/\s+as\s+/).pop());
            continue;
        }
        if (/^export\b/.test(line)) out.push('(unparsed export line: ' + line.slice(0, 40) + ')');
    }
    return out.sort();
}
// The declarations a column-0 source line makes: [{ name, kind }] ([] for any other line).
function declsOfLine(line) {
    const m = /^(?:export\s+)?(?:async\s+)?(class|function\*?|const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(line);
    if (m === null) return [];
    const kind = m[1] === 'class' ? 'class' : (m[1].startsWith('function') ? 'function' : 'var');
    const out = [{ name: m[2], kind }];
    if (kind === 'var' && /^(?:let|const|var) [\w$]+ = [^,(){}[\]]+(?:, [\w$]+ = [^,(){}[\]]+)+;\s*$/.test(line)) {
        const re = /, ([A-Za-z_$][\w$]*) = /g;
        let mm;
        while ((mm = re.exec(line)) !== null) out.push({ name: mm[1], kind: 'var' });
    }
    return out;
}
function sourceDecls(text) {
    const out = {};
    let inBlock = false;
    for (const line of text.split('\n')) {
        if (!inBlock) for (const d of declsOfLine(line)) out[d.name] = d.kind;
        inBlock = blockStateAfter(line, inBlock);
    }
    return out;
}
// Comment / string stripping, line by line (block comments may span lines). Returns [codeText, inBlockAfter].
function stripLine(line, inBlock) {
    let t = line;
    if (inBlock) {
        const e = t.indexOf('*/');
        if (e < 0) return ['', true];
        t = t.slice(e + 2);
    }
    t = t.replace(/\/\*.*?\*\//g, '');
    let still = false;
    const b = t.indexOf('/*');
    if (b >= 0) { t = t.slice(0, b); still = true; }
    t = t.replace(/\/\/.*$/, '');
    t = t.replace(/'(?:[^'\\]|\\.)*'/g, '""').replace(/"(?:[^"\\]|\\.)*"/g, '""');
    return [t, still];
}
const blockStateAfter = (line, inBlock) => stripLine(line, inBlock)[1];
// node id = '<file>#<source name>'. Edges: a declaration -> every module-level name its text refers to.
function sourceGraph() {
    const g = new Map();
    const scopes = [
        ['Pick.js', PICK_DECLS, []],
        ['Pool.js', POOL_DECLS, POOL_IMPORTS],
    ];
    for (const [file, decls, imported] of scopes) {
        const names = Object.keys(decls).map((n) => [n, file + '#' + n]).concat(imported.map((n) => [n, 'Pick.js#' + n]));
        for (const n of Object.keys(decls)) g.set(file + '#' + n, new Set());
        let owner = [];
        let inBlock = false;
        for (const line of SRC_TEXT[file].split('\n')) {
            if (!inBlock) {
                const ds = declsOfLine(line).map((d) => d.name).filter((n) => g.has(file + '#' + n));
                if (ds.length > 0) owner = ds;
            }
            const [code, still] = stripLine(line, inBlock);
            inBlock = still;
            if (owner.length === 0 || code === '') continue;
            for (const [n, id] of names) {
                if (id.startsWith(file + '#') && owner.includes(n)) continue;
                if (new RegExp('(?<![\\w$.])' + escapeRe(n) + '(?![\\w$])').test(code)) for (const o of owner) g.get(file + '#' + o).add(id);
            }
        }
    }
    return g;
}
function sourceClosure(g, start) {
    const seen = new Set([start]);
    const q = [start];
    for (let i = 0; i < q.length; i++) for (const t of (g.get(q[i]) || [])) if (!seen.has(t)) { seen.add(t); q.push(t); }
    seen.delete(start);
    return [...seen].sort();
}
// A pinned bundle name of a row -> its source node. In a Pool.js bundle `_err2` is Pool.js's `_err`; a plain
// `_err` is Pick.js's while a row pins it as r1, Pool.js's otherwise (always, on the ruled build).
function nodeOf(row, name) {
    if (row.entry === 'Pick.js') return 'Pick.js#' + name;
    if (name === '_err2') return 'Pool.js#_err';
    if (name === '_err') return row.r1.includes('_err') ? 'Pick.js#_err' : 'Pool.js#_err';
    return (name in POOL_DECLS ? 'Pool.js#' : 'Pick.js#') + name;
}

// ---- static rows (run with or without an install) ------------------------------------------------------------
describe('TreeShake pins and source (no esbuild needed) -- ' + SRC_DIR, () => {
    test('pins: 27 rows = 21 Pick.js + 6 Pool.js exports, well-formed, and their residue split equals the census', () => {
        assert.equal(ROWS.length, 27);
        for (const f of FILES) {
            assert.deepEqual(ROWS.filter((r) => r.entry === f).map((r) => r.k).sort(), EXPORTS[f].slice().sort(), f + ' rows');
        }
        assert.equal(EXPORTS['Pick.js'].length, 21);
        assert.equal(EXPORTS['Pool.js'].length, 6);
        for (const row of ROWS.concat(FILES.map((f) => Object.assign({ entry: f, k: '(all)' }, ALL[f])))) {
            const all = (row.k === '(all)' ? EXPORTS[row.entry] : [row.k]).concat(row.closure, row.r1, row.r2);
            assert.equal(new Set(all).size, all.length, rowKey(row) + ': a name is pinned twice');
            for (const n of all) assert.ok(typeof KIND[n] === 'string', rowKey(row) + ': ' + n + ' has no KIND');
            for (const n of row.r1) assert.ok(R1_BLOCK.includes(n), rowKey(row) + ': r1 name ' + n + ' is not in the R1 block');
            for (const n of row.r2) assert.ok(R2_BLOCK.includes(n), rowKey(row) + ': r2 name ' + n + ' is not in the R2 block');
            if (row.r1.length > 0) assert.ok(row.r1.includes('BalancerBase'), rowKey(row) + ': an R1 row pins the root BalancerBase');
            if (row.r2.length > 0) assert.ok(row.r2.includes('_chDispatch') && row.r2.includes('_chSettle'), rowKey(row) + ': an R2 row pins both roots');
        }
        const clean = ROWS.filter((r) => rootsOf(r) === '').map(rowKey).sort();
        const residue = {};
        for (const r of ROWS) if (rootsOf(r) !== '') residue[rowKey(r)] = rootsOf(r);
        assert.deepEqual(clean, CENSUS_CLEAN.slice().sort());
        assert.deepEqual(residue, CENSUS_RESIDUE);
        assert.equal(clean.length, 27);
        assert.equal(Object.keys(residue).length, 0);
    });

    test('pins: no `_err2` collision rename on the ruled build (ERR2_ROWS is empty; Pool.js `_err` is CLOSURE under its own name)', () => {
        const withErr2 = ROWS.filter((r) => r.closure.concat(r.r1, r.r2, [r.k]).includes('_err2')).map(rowKey).sort();
        assert.deepEqual(withErr2, ERR2_ROWS.slice().sort());
        for (const key of ERR2_ROWS) {
            const row = findRow(key);
            assert.ok(row.closure.includes('_err2'), key + ': _err2 (Pool.js _err) is CLOSURE');
            assert.ok(row.r1.includes('_err'), key + ': _err (Pick.js _err) is R1 residue');
            assert.ok(!row.closure.includes('_err'), key + ': plain _err is not CLOSURE here');
        }
        assert.deepEqual(ERR2_ROWS, []);
        assert.ok(findRow('Pool.js Pool').closure.includes('_err') && !findRow('Pool.js Pool').closure.includes('_err2'));
        assert.ok(ALL['Pool.js'].closure.includes('_err') && !ALL['Pool.js'].closure.includes('_err2') && ALL['Pool.js'].r1.length === 0);
        assert.equal(KIND._err2, 'function');
    });

    test('source: the export lists of Pick.js and Pool.js equal the pinned lists', () => {
        for (const f of FILES) assert.deepEqual(sourceExports(SRC_TEXT[f]), EXPORTS[f].slice().sort(), f);
        assert.ok(/^export \{ VERSION, CODES \};$/m.test(SRC_TEXT['Pool.js']), 'Pool.js re-exports VERSION, CODES');
        assert.ok(/^import \{ VERSION, PICK_NONE, CODES \} from '\.\/Pick\.js';$/m.test(SRC_TEXT['Pool.js']), 'Pool.js imports VERSION, PICK_NONE, CODES');
        assert.deepEqual(POOL_REEXPORTS, ['CODES', 'VERSION']);
        assert.deepEqual(POOL_IMPORTS, ['CODES', 'PICK_NONE', 'VERSION']);
    });

    test('source: the LIVE export namespaces (import, not text) equal the pinned lists', async () => {
        for (const f of FILES) {
            const ns = await import(pathToFileURL(srcFile(f)).href);
            assert.deepEqual(Object.keys(ns).sort(), EXPORTS[f].slice().sort(), f + ': live exports');
        }
    });

    test('source: every module-level declaration is pinned with its kind, and nothing else (37 + 23)', () => {
        assert.deepEqual(sourceDecls(SRC_TEXT['Pick.js']), PICK_DECLS);
        assert.deepEqual(sourceDecls(SRC_TEXT['Pool.js']), POOL_DECLS);
        assert.equal(Object.keys(PICK_DECLS).length, 37);
        assert.equal(Object.keys(POOL_DECLS).length, 23);
    });

    test('source: CLOSURE[K] of every row equals the reference closure of K in the source text', () => {
        const g = sourceGraph();
        let n = 0;
        for (const row of ROWS) {
            const start = row.entry === 'Pool.js' && POOL_REEXPORTS.includes(row.k) ? 'Pick.js#' + row.k : row.entry + '#' + row.k;
            assert.ok(g.has(start), rowKey(row) + ': ' + start + ' is not a module-level declaration');
            assert.deepEqual(row.closure.map((x) => nodeOf(row, x)).sort(), sourceClosure(g, start), 'CLOSURE of ' + rowKey(row));
            n++;
        }
        assert.equal(n, 27);
    });
});

describe('TreeShake install handling (S5)', () => {
    test('shakeInstallSkip(true) === false (runs); shakeInstallSkip(false) is the named skip', () => {
        assert.equal(shakeInstallSkip(true), false);
        assert.equal(shakeInstallSkip(false), SKIP_REASON);
        assert.match(SKIP_REASON, /^esbuild is a devDependency and nothing is installed \(no node_modules/);
    });
    test('shakeInstallSkip: anything but a boolean throws (neither a run nor a skip)', () => {
        for (const v of [undefined, null, 0, 1, 'true', '', {}]) {
            assert.throws(() => shakeInstallSkip(v), TypeError, 'shakeInstallSkip(' + String(v) + ')');
        }
    });
    test('control: install present -> rows RUN and esbuild is loaded (missing esbuild = FAILURE); absent -> named skip', () => {
        // the expectation comes from this row's own look at the disk, not from the helper
        if (existsSync(join(ROOT, 'node_modules'))) {
            assert.equal(INSTALL_SKIP, false, 'node_modules exists: the esbuild rows must not be skipped');
            assert.equal(esbuildLoadError, null, 'node_modules exists but esbuild did not load -- a FAILURE, never a skip: ' +
                String(esbuildLoadError && esbuildLoadError.message));
            assert.ok(ESBUILD_OK, 'esbuild.buildSync is not a function');
            assert.match(ESBUILD_VERSION, /^\d+\.\d+\.\d+/);
        } else {
            assert.equal(INSTALL_SKIP, SKIP_REASON);
            assert.equal(esbuild, null);
        }
    });
    test('control (c5): an empty output and a missing build result are problems, never []', () => {
        const none = { k: [], closure: [], r1: [], r2: [] };
        assert.deepEqual(shakeProblems({ built: { text: '', error: null, warnings: [] }, want: none }), ['empty bundle text']);
        assert.deepEqual(shakeProblems({ built: null, want: none }), ['no build result']);
    });
});

// ---- esbuild rows --------------------------------------------------------------------------------------------
describe('TreeShake rows: esbuild ' + ESBUILD_VERSION + ' (esbuild-only claim) on ' + SRC_DIR, () => {
    for (const row of ROWS) {
        const roots = rootsOf(row);
        const title = roots === ''
            ? 'row ' + rowKey(row) + ': CLEAN -- exactly K + its closure (' + row.closure.length + ')'
            : 'row ' + rowKey(row) + ': KNOWN RESIDUE ' + roots + ' -- exactly K + closure (' + row.closure.length +
                ') + residue (' + (row.r1.length + row.r2.length) + ')';
        test(title, { skip: INSTALL_SKIP }, () => {
            const probs = shakeProblems({ built: build(namedEntry(srcFile(row.entry), [row.k])), want: wantOf(row) });
            assert.deepEqual(probs, [], rowMessage('row ' + rowKey(row), roots, probs));
        });
    }

    test('census (S2): measured from the bundles -- all 27 exports are clean, none carries residue', { skip: INSTALL_SKIP }, () => {
        const clean = [];
        const residue = {};
        for (const row of ROWS) {
            // judged as a CLEAN row: every "new residue" problem is a residue name esbuild really emitted
            const probs = shakeProblems({ built: build(namedEntry(srcFile(row.entry), [row.k])), want: { k: [row.k], closure: row.closure, r1: [], r2: [] } });
            const extra = probs.filter((s) => s.startsWith('new residue: unexpected top-level declaration ')).map((s) => s.split(' ').pop());
            assert.deepEqual(probs.filter((s) => !s.startsWith('new residue: ')), [], rowKey(row));
            if (extra.length === 0) { clean.push(rowKey(row)); continue; }
            const ids = [];
            if (extra.includes('BalancerBase')) ids.push('R1');
            if (extra.includes('_chDispatch') || extra.includes('_chSettle')) ids.push('R2');
            residue[rowKey(row)] = ids.length > 0 ? ids.join('+') : 'UNKNOWN ROOT (' + extra.join(',') + ')';
        }
        assert.deepEqual(clean.sort(), CENSUS_CLEAN.slice().sort(), 'the CLEAN rows');
        assert.deepEqual(residue, CENSUS_RESIDUE, 'the KNOWN RESIDUE rows and their roots. ' + BADGE_NOTE);
        assert.equal(clean.length + Object.keys(residue).length, 27);
    });

    for (const f of FILES) {
        test('bare import of ' + f + ' bundles to nothing, and esbuild reports ignored-bare-import ("sideEffects": false honoured)', { skip: INSTALL_SKIP }, () => {
            const built = build(bareEntry(srcFile(f)));
            const probs = shakeProblems({ built, want: { k: [], closure: [], r1: [], r2: [] }, expectBareIgnored: true, srcBase: f });
            assert.deepEqual(probs, [], 'bare ' + f + '\n' + probs.join('\n'));
        });
    }

    test('all 21 Pick.js exports imported -> all 21 defined, exactly their closure, no residue', { skip: INSTALL_SKIP }, () => {
        const want = Object.assign({ k: EXPORTS['Pick.js'] }, ALL['Pick.js']);
        const probs = shakeProblems({ built: build(namedEntry(srcFile('Pick.js'), EXPORTS['Pick.js'])), want });
        assert.deepEqual(probs, [], rowMessage('all-exports Pick.js', '', probs));
    });

    test('all 6 Pool.js exports imported -> all 6 defined, exactly their closure, no residue', { skip: INSTALL_SKIP }, () => {
        const want = Object.assign({ k: EXPORTS['Pool.js'] }, ALL['Pool.js']);
        const probs = shakeProblems({ built: build(namedEntry(srcFile('Pool.js'), EXPORTS['Pool.js'])), want });
        assert.deepEqual(probs, [], rowMessage('all-exports Pool.js', '', probs));
    });

    test('collision rename in the bundle: `function _err2(` appears in no row (ERR2_ROWS is empty on the ruled build)', { skip: INSTALL_SKIP }, () => {
        const seen = [];
        for (const row of ROWS) {
            const built = build(namedEntry(srcFile(row.entry), [row.k]));
            const names = parseTop(built.text).decls.map((d) => d.name);
            if (names.includes('_err2')) {
                seen.push(rowKey(row));
                assert.equal(built.text.split('\nfunction _err2(').length - 1, 1, rowKey(row) + ': one `function _err2(`');
                assert.equal(built.text.split('\nfunction _err(').length - 1, 1, rowKey(row) + ': one `function _err(`');
            }
        }
        assert.deepEqual(seen.sort(), ERR2_ROWS.slice().sort());
    });
});

// ---- controls: every one returns a NAMED problem through shakeProblems -----------------------------------------
describe('TreeShake controls (must-fail inputs through the same verdict)', () => {
    const RR = 'Pick.js RoundRobinBalancer';   // a CLEAN row
    const realRR = () => build(namedEntry(srcFile('Pick.js'), ['RoundRobinBalancer']));
    const judgeRR = (text) => shakeProblems({ built: { text, error: null, warnings: [] }, want: wantOf(findRow(RR)) });

    test('control (c0): the real RoundRobinBalancer bundle passes its pin (the baseline the controls mutate)', { skip: INSTALL_SKIP }, () => {
        assert.deepEqual(shakeProblems({ built: realRR(), want: wantOf(findRow(RR)) }), []);
    });

    test('control (c1): a planted top-level side effect naming an export -> top-level residue + new residue', { skip: INSTALL_SKIP }, () => {
        const fx = fixture('fx-c1', { 'Pick.js': SRC_TEXT['Pick.js'] + '\nglobalThis.__x = Prng;\n' }, false);
        const probs = shakeProblems({ built: build(namedEntry(join(fx, 'Pick.js'), ['RoundRobinBalancer'])), want: wantOf(findRow(RR)) });
        // Prng brings its own closure with it: `_vSeed` is new to this bundle, `_err` is already in the row's closure
        assert.deepEqual(probs, ['top-level residue: globalThis.__x = Prng;', 'new residue: unexpected top-level declaration _vSeed',
            'new residue: unexpected top-level declaration Prng']);
    });

    test('control (c2): a planted top-level side effect naming no export -> top-level residue', { skip: INSTALL_SKIP }, () => {
        const fx = fixture('fx-c2', { 'Pick.js': SRC_TEXT['Pick.js'] + '\nconsole.log(1);\n' }, false);
        const probs = shakeProblems({ built: build(namedEntry(join(fx, 'Pick.js'), ['RoundRobinBalancer'])), want: wantOf(findRow(RR)) });
        assert.deepEqual(probs, ['top-level residue: console.log(1);']);
    });

    test('control (c3): a copy under "sideEffects": true gets no ignored-bare-import -> named problem', { skip: INSTALL_SKIP }, () => {
        const fx = fixture('fx-c3', { 'Pick.js': SRC_TEXT['Pick.js'] }, true);
        const probs = shakeProblems({
            built: build(bareEntry(join(fx, 'Pick.js'))), want: { k: [], closure: [], r1: [], r2: [] }, expectBareIgnored: true, srcBase: 'Pick.js',
        });
        assert.ok(probs.includes('no ignored-bare-import warning for Pick.js (sideEffects not honoured)'), probs.join('\n'));
    });

    test('control (c4): esbuild throwing (an import of a missing export) -> esbuild failed', { skip: INSTALL_SKIP }, () => {
        const probs = shakeProblems({ built: build(namedEntry(srcFile('Pick.js'), ['noSuchExport'])), want: { k: ['noSuchExport'], closure: [], r1: [], r2: [] } });
        assert.ok(probs.some((s) => s.startsWith('esbuild failed: ')), probs.join('\n'));
    });

    test('control (c6): a planted extra declaration -> new residue', { skip: INSTALL_SKIP }, () => {
        assert.deepEqual(judgeRR(realRR().text + '\nfunction _extra(a) {\n  return a;\n}\n'), ['new residue: unexpected top-level declaration _extra']);
    });

    test('control (c7): a renamed kept declaration -> kept 0x + new residue', { skip: INSTALL_SKIP }, () => {
        const text = realRR().text;
        const renamed = text.replace('\nvar RoundRobinBalancer = class', '\nvar RoundRobinBalancer2 = class');
        assert.notEqual(renamed, text);
        assert.deepEqual(judgeRR(renamed), ['kept RoundRobinBalancer: declared 0x, want 1', 'new residue: unexpected top-level declaration RoundRobinBalancer2']);
    });

    test('control (c8): a duplicated declaration -> declared 2x', { skip: INSTALL_SKIP }, () => {
        assert.deepEqual(judgeRR(realRR().text + '\nvar PICK_NONE = -2;\n'), ['declared 2x: PICK_NONE (want 1)']);
    });

    // ---- c9: the ROOT MUTANTS ----------------------------------------------------------------------------------
    // No bundle of the ruled build carries residue, so the residue input is MADE: each mutant puts ONE ruled site
    // back (`search` -> `replace`, exactly one match in the file, else the control fails) on a temp copy of both
    // files, and every row named in `red` must come back with exactly that residue when judged against its CLEAN
    // pin. The lists are typed in from a measured run (esbuild 0.28.2, node v26.8.2, 2026-12-08), in the order the
    // bundle declares the names. Why these rows: `<file> VERSION` needs nothing, so every name in its bundle is the
    // root's own residue (`Pool.js VERSION` is a re-export from Pick.js: no Pool.js name belongs in it). M1 adds
    // the two rows that use Pool.js's `_err`: Pick.js's `_err` comes back with the class and renames it `_err2`.
    const PURE = '/* @__PURE__ */ ';
    const ROOT_MUTANTS = [
        {
            id: 'M1', file: 'Pick.js', root: 'r1', what: 'a computed member `[_INSPECT]() {}` back in class BalancerBase',
            search: 'export class BalancerBase {', replace: 'export class BalancerBase { [_INSPECT]() {}',
            red: {
                'Pick.js VERSION': ['STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
                    '_err', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH'],
                'Pool.js Pool': ['STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
                    '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH', '_err2'],
                'Pool.js liteQueryFetcher': ['STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT',
                    '_INSPECT', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH', '_err2'],
            },
        },
        {
            id: 'M2', file: 'Pick.js', root: 'r1', what: 'the pure annotation dropped on `_scratch(BalancerBase)`',
            search: PURE + '_scratch(BalancerBase)', replace: '_scratch(BalancerBase)',
            red: {
                'Pick.js VERSION': ['STAT_FALLBACK_SCANS', 'STAT_REBUILDS', 'STAT_DISPLACED', 'STAT_COUNT', '_INSPECT',
                    '_err', '_vIdx', 'BalancerBase', '_scratch', '_STATS_SCRATCH'],
            },
        },
        {
            id: 'M4', file: 'Pool.js', root: 'r2', what: '`_chOf(_ch, false)` back to the bare read `_ch.dispatch`',
            search: PURE + '_chOf(_ch, false)', replace: '_ch !== null ? _ch.dispatch : null',
            red: {
                'Pool.js VERSION': ['POOL_CHANNEL_DISPATCH', 'POOL_CHANNEL_SETTLE', '_channels', '_ch', '_chDispatch'],
            },
        },
        {
            id: 'M4a', file: 'Pool.js', root: 'r2', what: 'the pure annotation dropped on `_chOf(_ch, false)`',
            search: PURE + '_chOf(_ch, false)', replace: '_chOf(_ch, false)',
            red: {
                'Pool.js VERSION': ['POOL_CHANNEL_DISPATCH', 'POOL_CHANNEL_SETTLE', '_channels', '_chOf', '_ch', '_chDispatch'],
            },
        },
        {
            id: 'M5', file: 'Pool.js', root: 'r2', what: '`_chOf(_ch, true)` back to the bare read `_ch.settle`',
            search: PURE + '_chOf(_ch, true)', replace: '_ch !== null ? _ch.settle : null',
            red: {
                'Pool.js VERSION': ['POOL_CHANNEL_DISPATCH', 'POOL_CHANNEL_SETTLE', '_channels', '_ch', '_chSettle'],
            },
        },
        {
            id: 'M5a', file: 'Pool.js', root: 'r2', what: 'the pure annotation dropped on `_chOf(_ch, true)`',
            search: PURE + '_chOf(_ch, true)', replace: '_chOf(_ch, true)',
            red: {
                'Pool.js VERSION': ['POOL_CHANNEL_DISPATCH', 'POOL_CHANNEL_SETTLE', '_channels', '_chOf', '_ch', '_chSettle'],
            },
        },
        {
            id: 'M6', file: 'Pool.js', root: 'r2', what: 'the pure annotation dropped on `_channels()`',
            search: PURE + '_channels()', replace: '_channels()',
            red: {
                'Pool.js VERSION': ['POOL_CHANNEL_DISPATCH', 'POOL_CHANNEL_SETTLE', '_channels', '_ch'],
            },
        },
    ];
    // The temp copy of both files with ONE mutant applied. Count-checked: a search text that does not match the
    // file exactly once fails the control (never a silent no-op).
    function mutantDir(mu, name) {
        const n = SRC_TEXT[mu.file].split(mu.search).length - 1;
        assert.equal(n, 1, 'c9-' + mu.id + ': the search text must match ' + mu.file + ' exactly once, it matches ' + n + 'x: ' + JSON.stringify(mu.search));
        const files = Object.assign({}, SRC_TEXT);
        files[mu.file] = SRC_TEXT[mu.file].replace(mu.search, () => mu.replace);
        return fixture(name, files, false);
    }

    test('control (c9-M0): the UNMUTATED temp copy passes every row the root mutants judge (the baseline they mutate)', { skip: INSTALL_SKIP }, () => {
        const keys = [...new Set(ROOT_MUTANTS.flatMap((mu) => Object.keys(mu.red)))].sort();
        assert.deepEqual(keys, ['Pick.js VERSION', 'Pool.js Pool', 'Pool.js VERSION', 'Pool.js liteQueryFetcher']);
        const fx = fixture('fx-c9-M0', SRC_TEXT, false);
        for (const key of keys) {
            const row = findRow(key);
            const probs = shakeProblems({ built: build(namedEntry(join(fx, row.entry), [row.k])), want: wantOf(row) });
            assert.deepEqual(probs, [], 'c9-M0 ' + key + '\n' + probs.join('\n'));
        }
    });

    for (const mu of ROOT_MUTANTS) {
        const keys = Object.keys(mu.red);
        test('control (c9-' + mu.id + '): ROOT MUTANT of ' + ROOTS[mu.root].id + ' -- ' + mu.what + ' (' + mu.file + ') -> ' +
            keys.join(', ') + ' RED with the exact residue', { skip: INSTALL_SKIP }, () => {
            assert.ok(keys.length > 0, 'c9-' + mu.id + ': a root mutant judges at least one row');
            const fx = mutantDir(mu, 'fx-c9-' + mu.id);
            for (const key of keys) {
                const row = findRow(key);
                assert.ok(mu.red[key].length > 0, 'c9-' + mu.id + ' ' + key + ': a root mutant pins at least one residue name');
                const probs = shakeProblems({ built: build(namedEntry(join(fx, row.entry), [row.k])), want: wantOf(row) });
                assert.deepEqual(probs, mu.red[key].map((n) => 'new residue: unexpected top-level declaration ' + n),
                    'c9-' + mu.id + ' ' + key + '\n' + probs.join('\n'));
            }
        });
    }

    // M3 is the one ruled site that is NOT a root for this bundler (maintainer ruling 2026-12-08: pinned CLEAN, the
    // annotation stays in Pick.js): esbuild treats `Symbol.for('<literal>')` as pure by itself, so the annotation on
    // `_INSPECT` is defensive, not load-bearing. Measured in the same run as the lists above: 0 red bundles of 31.
    // Judged on the rows M1 judges. The copy is checked to have really lost the annotation (never a silent no-op).
    const M3 = { id: 'M3', file: 'Pick.js', search: PURE + 'Symbol.for(', replace: 'Symbol.for(' };
    const M3_ROWS = ['Pick.js VERSION', 'Pool.js Pool', 'Pool.js liteQueryFetcher'];
    test('control (c9-M3): PINNED CLEAN -- the pure annotation dropped on `Symbol.for(` (Pick.js) leaves ' + M3_ROWS.join(', ') +
        " clean: esbuild " + ESBUILD_VERSION + " treats Symbol.for('<literal>') as pure, the annotation is defensive, not load-bearing", { skip: INSTALL_SKIP }, () => {
        assert.ok(M3_ROWS.length > 0, 'c9-M3: the pinned-clean control judges at least one row');
        const fx = mutantDir(M3, 'fx-c9-M3');
        const mutated = readFileSync(join(fx, 'Pick.js'), 'utf8');
        assert.ok(mutated !== SRC_TEXT['Pick.js'] && !mutated.includes(M3.search), 'c9-M3: the temp copy still carries the annotation (the replacement is a no-op)');
        for (const key of M3_ROWS) {
            const row = findRow(key);
            const probs = shakeProblems({ built: build(namedEntry(join(fx, row.entry), [row.k])), want: wantOf(row) });
            assert.deepEqual(probs, [], 'c9-M3 ' + key + ": RED here = a bundler change made the annotation on Symbol.for('<literal>') " +
                'load-bearing -> re-pin deliberately and update the docs\n' + probs.join('\n'));
        }
    });

    test('control (c9-M1 rename): under M1 the Pool.js bundles declare Pick.js `_err` AND `function _err2(` (the live control of KIND._err2 and of the `_err2` branch of nodeOf)', { skip: INSTALL_SKIP }, () => {
        const m1 = ROOT_MUTANTS[0];
        assert.equal(m1.id, 'M1');
        const fx = mutantDir(m1, 'fx-c9-M1-rename');
        for (const key of ['Pool.js Pool', 'Pool.js liteQueryFetcher']) {
            const clean = findRow(key);
            const built = build(namedEntry(join(fx, 'Pool.js'), [clean.k]));
            assert.equal(built.text.split('\nfunction _err2(').length - 1, 1, key + ': one `function _err2(`');
            assert.equal(built.text.split('\nfunction _err(').length - 1, 1, key + ': one `function _err(`');
            // the same bundle against its frozen-shaped pin: Pool.js `_err` is CLOSURE as `_err2`, Pick.js `_err` is R1 residue
            const row = { entry: 'Pool.js', k: clean.k, closure: clean.closure.map((n) => (n === '_err' ? '_err2' : n)), r1: m1.red['Pick.js VERSION'], r2: [] };
            const probs = shakeProblems({ built, want: wantOf(row) });
            assert.deepEqual(probs, [], key + ' under M1, pinned with `_err2`\n' + probs.join('\n'));
            assert.equal(nodeOf(row, '_err2'), 'Pool.js#_err');
            assert.equal(nodeOf(row, '_err'), 'Pick.js#_err');
            assert.equal(nodeOf(clean, '_err'), 'Pool.js#_err');
        }
    });

    test('control (c10): a CLEAN bundle judged against a RESIDUE pin -> cleaner than pinned (a fix cannot pass silently)', { skip: INSTALL_SKIP }, () => {
        const fx = fixture('fx-c10', { 'Pick.js': "export const VERSION = '1.2.0';\n" }, false);
        const built = build(namedEntry(join(fx, 'Pick.js'), ['VERSION']));
        assert.deepEqual(parseTop(built.text).decls, [{ name: 'VERSION', kind: 'var' }], 'the fixture bundle is clean');
        // a literal RESIDUE pin (the frozen build's `Pick.js VERSION` row): no pinned row carries residue to borrow
        const probs = shakeProblems({ built, want: { k: ['VERSION'], closure: [], r1: R1_BLOCK, r2: [] } });
        assert.deepEqual(probs, R1_BLOCK.map((n) => cleanerMsg(n, 'r1')));
        assert.match(probs[0], /^cleaner than pinned: known residue STAT_FALLBACK_SCANS \(root R1\) is gone from the bundle/);
    });

    test('control (c11): a missing CLOSURE name -> missing closure + new residue', { skip: INSTALL_SKIP }, () => {
        const text = realRR().text;
        const mutated = text.replace('\nvar PICK_NONE = ', '\nvar PICK_NONE9 = ');
        assert.notEqual(mutated, text);
        assert.deepEqual(judgeRR(mutated), ['missing closure: PICK_NONE (pinned as CLOSURE, absent from the bundle)', 'new residue: unexpected top-level declaration PICK_NONE9']);
    });

    test('control (c12): a declaration emitted as another kind -> kind', { skip: INSTALL_SKIP }, () => {
        const text = realRR().text;
        const mutated = text.replace('\nfunction _err(', '\nvar _err = function(');
        assert.notEqual(mutated, text);
        assert.deepEqual(judgeRR(mutated), ['kind: _err is emitted as a var, pinned function']);
    });

    test('control (c13): the entry line missing -> entry marker', { skip: INSTALL_SKIP }, () => {
        const text = realRR().text;
        const mutated = text.replace(/^globalThis\.__keep = .*$/m, '');
        assert.notEqual(mutated, text);
        assert.deepEqual(judgeRR(mutated), ['entry marker: 0 `globalThis.__keep = ` lines, want 1']);
    });
});
