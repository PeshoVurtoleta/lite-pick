/**
 * @zakkster/lite-pick -- 1.1.0 observability (research/1.1.0-kernel-and-api.md section 7, D7; audit H2).
 *
 *     node --test test/Observability.test.js
 *
 * Falsifiable assertions:
 *   E1. Every kernel and Pool throw carries its stable `code` and keeps its error class.
 *   S1. attachStats validates (Float64Array, length >= STAT_COUNT, or null) and `stats` reads it back.
 *   S2. A healthy pick counts NOTHING; each internal event counts exactly once: the P2C / PeakEWMA /
 *       WeightedRandom sparse fallback and the ConsistentHash sweep (STAT_FALLBACK_SCANS), every table
 *       build (STAT_REBUILDS), a keyed pick that leaves its home (STAT_DISPLACED). A shared slab adds up.
 *   D1. describe() for all ten strategies: the right strategy name, base fields, JSON-safe, a snapshot.
 *   D2. util.inspect prints the class name and the describe() fields.
 *   D3. The inspect hook on the live module: an OWN property of BalancerBase.prototype (not of a subclass),
 *       name '[nodejs.util.inspect.custom]', length 3, not a constructor, no own `prototype`, descriptor
 *       { writable: true, enumerable: false, configurable: true }, and STRICT (hook.call(undefined, -1, {}) throws).
 *   D4. The hook is strict in esbuild bundles of the live Pick.js: esm / cjs / iife x minify off / on (six cells).
 *       Needs node_modules (named skip without; esbuild failing to load WITH node_modules is a failure).
 *   D3c. Must-fail controls on mkdtemp copies of Pick.js: mE (enumerable: true) -> descriptor only; mF (function
 *       expression instead of a method) -> constructor + prototype only; mS (no 'use strict') -> D3 and D4 esm
 *       stay green, D4 cjs + iife go red in both minify settings. mU (D4 control): strictFailures(undefined) names
 *       the missing hook instead of passing vacuously.
 *   C1. assertConsistent() passes on a clean balancer of every strategy, and throws LITE_PICK_INCONSISTENT
 *       on a direct eligible write, a non-0/1 eligible byte, a direct SmoothWRR / WeightedRandom weight
 *       write, and a BoundedLoad inflight change without note().
 *   W1. weightOf(i) (1.2.0) on SmoothWRR / SED / NQ / WeightedRandom returns the LIVE caller weight, on
 *       ConsistentHash / BoundedLoad the owned copy the table routes on; a bad index throws
 *       RangeError LITE_PICK_INDEX; the unweighted strategies have no weightOf (Pool counts them as weight 1).
 */

import { test, after } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import {
    BalancerBase, RoundRobinBalancer, SmoothWRRBalancer, P2cBalancer, LeastConnBalancer, SedBalancer, NqBalancer,
    PeakEwmaBalancer, ConsistentHashBalancer, BoundedLoadBalancer, WeightedRandomBalancer,
    STAT_FALLBACK_SCANS, STAT_REBUILDS, STAT_DISPLACED, STAT_COUNT, PICK_NONE,
} from '../Pick.js';
import * as PickNS from '../Pick.js';
import { Pool, liteQueryFetcher } from '../Pool.js';

const up = (n) => new Uint8Array(n).fill(1);
const u32 = (n, v = 1) => new Uint32Array(n).fill(v);

/** Every strategy, freshly built over `n` nodes. */
function all(n) {
    return [
        ['RoundRobin', new RoundRobinBalancer(n, up(n))],
        ['SmoothWRR', new SmoothWRRBalancer(n, up(n), u32(n, 2))],
        ['P2C', new P2cBalancer(n, up(n), u32(n, 0))],
        ['LeastConn', new LeastConnBalancer(n, up(n), u32(n, 0))],
        ['SED', new SedBalancer(n, up(n), u32(n, 0), u32(n, 3))],
        ['NQ', new NqBalancer(n, up(n), u32(n, 0), u32(n, 3))],
        ['PeakEWMA', new PeakEwmaBalancer(n, up(n), u32(n, 0), 1e6)],
        ['ConsistentHash', new ConsistentHashBalancer(n, up(n), null, 257)],
        ['BoundedLoad', new BoundedLoadBalancer(n, up(n), u32(n, 0), 0.25, null, 257)],
        ['WeightedRandom', new WeightedRandomBalancer(n, up(n), u32(n, 2))],
    ];
}

/** PURE: roster completeness. Failure strings, [] = pass. `roster` is all()'s [name, instance] list. */
function rosterFailures(ns, Base, roster) {
    const f = [], ctors = roster.map(([, b]) => b.constructor);
    const exported = [];
    for (const k of Object.keys(ns)) {
        const v = ns[k];
        if (typeof v !== 'function' || v === Base || !Base.prototype.isPrototypeOf(v.prototype)) continue;
        exported.push(v);
        if (!ctors.includes(v)) f.push('not in all(): ' + v.name);
    }
    for (const c of ctors) if (!exported.includes(c)) f.push('all() has a class the module does not export: ' + c.name);
    return f;
}

test('D0: every exported BalancerBase subclass is in all() (and nothing else is)', () => {
    const roster = all(2);
    assert.equal(roster.length, 10, 'ten strategies');
    assert.deepEqual(rosterFailures(PickNS, BalancerBase, roster), []);
});

test('D0 control mX: an 11th exported subclass that all() lacks is named', () => {
    class Extra extends BalancerBase {} // only DEFINED, never constructed
    assert.deepEqual(rosterFailures({ ...PickNS, Extra }, BalancerBase, all(2)), ['not in all(): Extra']);
    // A roster missing one entry names that class (RoundRobin dropped).
    assert.deepEqual(rosterFailures(PickNS, BalancerBase, all(2).slice(1)), ['not in all(): RoundRobinBalancer']);
    // The reverse direction: all() holds a class the namespace does not export.
    const { RoundRobinBalancer: _drop, ...rest } = PickNS;
    assert.deepEqual(rosterFailures(rest, BalancerBase, all(2)),
        ['all() has a class the module does not export: RoundRobinBalancer']);
});

function code(fn, Cls, c) {
    assert.throws(fn, (e) => e instanceof Cls && e.code === c, 'expected ' + Cls.name + ' ' + c);
}

test('E1: every kernel throw carries its code and keeps its class', () => {
    code(() => new RoundRobinBalancer(0, up(1)), RangeError, 'LITE_PICK_CAPACITY');
    code(() => new RoundRobinBalancer(4, up(2)), RangeError, 'LITE_PICK_ARRAY');
    code(() => new BalancerBase(2, up(2)).pick(), Error, 'LITE_PICK_ABSTRACT');
    code(() => new RoundRobinBalancer(2, up(2)).setEligible(5, true), RangeError, 'LITE_PICK_INDEX');
    code(() => new SmoothWRRBalancer(2, up(2), [1, 1]), RangeError, 'LITE_PICK_ARRAY');
    code(() => new SmoothWRRBalancer(2, up(2), u32(2)).setWeight(0, -1), RangeError, 'LITE_PICK_WEIGHT');
    code(() => new P2cBalancer(2, up(2), null), RangeError, 'LITE_PICK_ARRAY');
    code(() => new SedBalancer(2, up(2), u32(2), null), RangeError, 'LITE_PICK_ARRAY');
    code(() => new PeakEwmaBalancer(2, up(2), u32(2), 'x'), TypeError, 'LITE_PICK_OPTION');
    code(() => new PeakEwmaBalancer(2, up(2), u32(2), 0), RangeError, 'LITE_PICK_OPTION');
    const pe = new PeakEwmaBalancer(2, up(2), u32(2), 1e6);
    code(() => pe.recordRtt(0, '1', 1), TypeError, 'LITE_PICK_ARGUMENT');
    code(() => pe.recordRtt(0, -1, 1), RangeError, 'LITE_PICK_ARGUMENT');
    code(() => pe.recordRtt(0, 1, NaN), RangeError, 'LITE_PICK_ARGUMENT');
    code(() => pe.recordRtt(9, 1, 1), RangeError, 'LITE_PICK_INDEX');
    code(() => new ConsistentHashBalancer(2, up(2), null, 'x'), TypeError, 'LITE_PICK_OPTION');
    code(() => new ConsistentHashBalancer(2, up(2), null, 256), RangeError, 'LITE_PICK_OPTION');
    code(() => new ConsistentHashBalancer(8, up(8), null, 7), RangeError, 'LITE_PICK_OPTION');
    code(() => new ConsistentHashBalancer(2, up(2), null, 257).setWeight(0, 1.5), RangeError, 'LITE_PICK_WEIGHT');
    code(() => new ConsistentHashBalancer(2, up(2), null, 257).setWeights([1, 1]), RangeError, 'LITE_PICK_ARRAY');
    code(() => new BoundedLoadBalancer(2, up(2), u32(2), 'x'), TypeError, 'LITE_PICK_OPTION');
    code(() => new BoundedLoadBalancer(2, up(2), u32(2), -1), RangeError, 'LITE_PICK_OPTION');
    code(() => new BoundedLoadBalancer(2, up(2), u32(2), 0.25, null, 257, 1, 'x'), TypeError, 'LITE_PICK_OPTION');
    code(() => new BoundedLoadBalancer(2, up(2), u32(2), 0.25, null, 257, 1, -1), RangeError, 'LITE_PICK_OPTION');
    const bl = new BoundedLoadBalancer(2, up(2), u32(2), 0.25, null, 257);
    code(() => bl.note(0, '1'), TypeError, 'LITE_PICK_ARGUMENT');
    code(() => bl.note(0, 0.5), RangeError, 'LITE_PICK_ARGUMENT');
    code(() => new WeightedRandomBalancer(2, up(2), [1, 1]), RangeError, 'LITE_PICK_ARRAY');
    code(() => new WeightedRandomBalancer(2, up(2), u32(2)).setWeight(0, 2 ** 32), RangeError, 'LITE_PICK_WEIGHT');
    code(() => new RoundRobinBalancer(2, up(2)).attachStats(new Float64Array(STAT_COUNT - 1)), RangeError, 'LITE_PICK_ARRAY');
});

test('E1: every Pool throw and rejection carries a code', async () => {
    code(() => new Pool({}, u32(2)), TypeError, 'LITE_PICK_ARGUMENT');
    const b = new P2cBalancer(2, up(2), u32(2, 0));
    code(() => new Pool(b, new Uint32Array(1)), RangeError, 'LITE_PICK_ARRAY');
    const pool = new Pool(b, u32(2, 0));
    await assert.rejects(pool.run('nope'), (e) => e instanceof TypeError && e.code === 'LITE_PICK_ARGUMENT');
    await assert.rejects(pool.run(() => 1, { failurePenaltyNs: 0 }), (e) => e instanceof RangeError && e.code === 'LITE_PICK_OPTION');
    code(() => liteQueryFetcher({}, () => 1), TypeError, 'LITE_PICK_ARGUMENT');
    code(() => liteQueryFetcher(pool, null), TypeError, 'LITE_PICK_ARGUMENT');
    code(() => liteQueryFetcher(pool, () => 1, { failurePenaltyNs: -1 }), RangeError, 'LITE_PICK_OPTION');
});

test('S1: attachStats validates; stats reads back; null detaches', () => {
    const b = new RoundRobinBalancer(4, up(4));
    assert.equal(b.stats, null, 'no slab by default');
    const slab = new Float64Array(STAT_COUNT);
    b.attachStats(slab);
    assert.equal(b.stats, slab);
    b.attachStats(null);
    assert.equal(b.stats, null);
    for (const bad of [undefined, [0, 0, 0], new Uint32Array(STAT_COUNT), new Float64Array(STAT_COUNT - 1)]) {
        assert.throws(() => b.attachStats(bad), RangeError);
    }
    assert.equal(b.stats, null, 'a rejected slab attaches nothing');
});

test('S2: a healthy pick counts nothing; each internal event counts once', () => {
    const n = 64, slab = new Float64Array(STAT_COUNT);
    const p2c = new P2cBalancer(n, up(n), u32(n, 0));
    p2c.attachStats(slab);
    for (let i = 0; i < 1000; i++) p2c.pick();
    assert.deepEqual(Array.from(slab), [0, 0, 0], 'healthy P2C: nothing counted');

    // P2C sparse fallback: 1 of 2048 up -> the 64 draws almost always miss.
    const sp = new Uint8Array(2048); sp[1500] = 1;
    const p = new P2cBalancer(2048, sp, new Uint32Array(2048)), s1 = new Float64Array(STAT_COUNT);
    p.attachStats(s1);
    let got = 0;
    for (let i = 0; i < 200; i++) if (p.pick() === 1500) got++;
    assert.equal(got, 200);
    assert.ok(s1[STAT_FALLBACK_SCANS] > 150 && s1[STAT_FALLBACK_SCANS] <= 400, 'P2C fallbacks counted: ' + s1[0]);
    // PeakEWMA borrows P2C's _draw and so its fallback.
    const pe = new PeakEwmaBalancer(2048, sp.slice(), new Uint32Array(2048), 1e6), s2 = new Float64Array(STAT_COUNT);
    pe.attachStats(s2);
    for (let i = 0; i < 100; i++) pe.pick(0);
    assert.ok(s2[STAT_FALLBACK_SCANS] > 50, 'PeakEWMA fallbacks counted: ' + s2[0]);
    // WeightedRandom sparse fallback.
    const wr = new WeightedRandomBalancer(2048, sp.slice(), u32(2048, 1)), s3 = new Float64Array(STAT_COUNT);
    wr.attachStats(s3);
    for (let i = 0; i < 100; i++) assert.equal(wr.pick(), 1500);
    assert.ok(s3[STAT_FALLBACK_SCANS] > 90, 'WeightedRandom fallbacks counted: ' + s3[0]);

    // ConsistentHash: rebuilds, displaced, sweep.
    const ch = new ConsistentHashBalancer(n, up(n), null, 257), s4 = new Float64Array(STAT_COUNT);
    ch.attachStats(s4);
    for (let k = 0; k < 1000; k++) ch.pick(k);
    assert.deepEqual(Array.from(s4), [0, 0, 0], 'healthy CH: nothing counted');
    ch.setWeight(3, 5);
    ch.setWeights(u32(n, 2));
    ch.rebuild();
    assert.equal(s4[STAT_REBUILDS], 3, 'setWeight + setWeights + rebuild = 3 builds');
    const homes = new Int32Array(1000);
    for (let k = 0; k < 1000; k++) homes[k] = ch.pick(k);
    ch.setEligible(homes[0], false);
    let moved = 0;
    for (let k = 0; k < 1000; k++) if (homes[k] === homes[0]) moved++;
    for (let k = 0; k < 1000; k++) ch.pick(k);
    assert.equal(s4[STAT_DISPLACED], moved, 'exactly the keys homed on the down backend are displaced');
    assert.equal(s4[STAT_FALLBACK_SCANS], 0);
    // The sweep: every backend down but one -> most keys run past the 64-slot window.
    for (let i = 1; i < n; i++) ch.setEligible(i, i === n - 1);
    ch.setEligible(0, false);
    for (let k = 0; k < 200; k++) assert.equal(ch.pick(k), n - 1);
    assert.ok(s4[STAT_FALLBACK_SCANS] > 0, 'the full-table sweep is counted');

    // BoundedLoad: an over-cap home is displaced even though it is up.
    const inf = u32(4, 0), bl = new BoundedLoadBalancer(4, up(4), inf, 0.25, null, 257), s5 = new Float64Array(STAT_COUNT);
    bl.attachStats(s5);
    const h = bl.pick(7);
    inf[h] = 3; bl.note(h, 3);                 // cap = 1.25 x 4 / 4 = 1.25 -> the home (3) is over
    assert.notEqual(bl.pick(7), h);
    assert.equal(s5[STAT_DISPLACED], 1, 'the over-cap home displaced the key');

    // A shared slab adds up; WeightedRandom counts its builds.
    const shared = new Float64Array(STAT_COUNT);
    const w1 = new WeightedRandomBalancer(4, up(4), u32(4, 1)), w2 = new WeightedRandomBalancer(4, up(4), u32(4, 1));
    w1.attachStats(shared); w2.attachStats(shared);
    w1.rebuild(); w2.setWeight(0, 3); w2.setWeights(u32(4, 2));
    assert.equal(shared[STAT_REBUILDS], 3);
});

test('D1b (1.2.0): LeastConn / SED / NQ describe() carry the tie mode; tieCursor is -1 under ties random', () => {
    const n = 5;
    const mk = (o) => [
        new LeastConnBalancer(n, up(n), u32(n, 0), o),
        new SedBalancer(n, up(n), u32(n, 0), u32(n, 3), o),
        new NqBalancer(n, up(n), u32(n, 0), u32(n, 3), o),
    ];
    for (const b of mk()) {
        b.pick(); b.pick();
        const d = b.describe();
        assert.equal(d.ties, 'rotate', d.strategy);
        assert.equal(d.tieCursor, 2, d.strategy + ': the rotate cursor (1.1.0 meaning, unchanged)');
        assert.deepEqual(JSON.parse(JSON.stringify(d)), d);
    }
    for (const b of mk({ ties: 'random', seed: 3 })) {
        b.pick();
        const d = b.describe();
        assert.equal(d.ties, 'random', d.strategy);
        assert.equal(d.tieCursor, -1, d.strategy + ': not applicable in random mode');
        assert.ok(inspect(b).includes("ties: 'random'"), d.strategy + ' inspect shows the mode');
    }
});

test('D1: describe() for every strategy -- name, base fields, JSON-safe, a snapshot', () => {
    for (const [name, b] of all(8)) {
        const d = b.describe();
        assert.equal(d.strategy, name);
        assert.equal(d.capacity, 8);
        assert.equal(d.live, 8);
        assert.equal(d.stats, null);
        assert.deepEqual(JSON.parse(JSON.stringify(d)), d, name + ' snapshot is JSON-safe');
        b.setEligible(0, false);
        assert.equal(d.live, 8, 'a snapshot, not a live view');
        assert.equal(b.describe().live, 7);
        if (d.weights) assert.ok(Array.isArray(d.weights) && d.weights.length === 8, name + ' weights copied');
    }
    const slab = new Float64Array(STAT_COUNT); slab[STAT_REBUILDS] = 4; slab[STAT_DISPLACED] = 2;
    const ch = new ConsistentHashBalancer(4, up(4), null, 257);
    ch.attachStats(slab);
    assert.deepEqual(ch.describe().stats, { fallbackScans: 0, rebuilds: 4, displaced: 2 });

    const inf = u32(4, 0), bl = new BoundedLoadBalancer(4, up(4), inf, 0.25, null, 257, 0, 2);
    assert.equal(bl.describe().cap, null, 'no cap while nothing is in flight');
    inf[1] = 4; bl.note(1, 4);
    const d = bl.describe();
    assert.equal(d.total, 4);
    assert.equal(d.inflight, 4);
    assert.equal(d.minCap, 2);
    assert.equal(d.cap, 2, 'the minCap floor: max(2, 1.25 x 5 / 4)');
    const bl0 = new BoundedLoadBalancer(4, up(4), Uint32Array.from([0, 4, 0, 0]), 0.25, null, 257);
    bl0.note(1, 4);
    assert.equal(bl0.describe().cap, 1.25 * 5 / 4, 'the cap a pick would use: (1 + eps)(T + 1) / live');

    const pe = new PeakEwmaBalancer(4, up(4), u32(4, 0), 1e6);
    assert.equal(pe.describe().poolMeanNs, null);
    pe.recordRtt(2, 500, 10);
    assert.equal(pe.describe().sampled, 1);
    assert.equal(pe.describe().poolMeanNs, 500);
    const wr = new WeightedRandomBalancer(3, up(3), Uint32Array.from([1, 2, 3]));
    assert.equal(wr.describe().weightSum, 6);
});

test('D2: util.inspect prints the class name and the snapshot', () => {
    const b = new SmoothWRRBalancer(3, up(3), Uint32Array.from([5, 1, 1]));
    const s = inspect(b);
    assert.match(s, /^SmoothWRRBalancer \{/);
    assert.match(s, /strategy: 'SmoothWRR'/);
    assert.match(s, /eligibleWeight: 7/);
    assert.match(inspect({ a: { c: b } }, { depth: 1 }), /\[SmoothWRRBalancer\]/, 'past depth: the bare name');
});

// ---- D3 / D4: the inspect hook is a strict, non-constructor, non-enumerable own method ----------------------
const HOOK_KEY = Symbol.for('nodejs.util.inspect.custom');
const PICK_URL = new URL('../Pick.js', import.meta.url);
const TMP_DIRS = [];
after(() => { for (const d of TMP_DIRS) rmSync(d, { recursive: true, force: true }); });
function tmp(tag) {
    const d = mkdtempSync(join(tmpdir(), 'pick-obs-' + tag + '-'));
    TMP_DIRS.push(d);
    return d;
}

// Strictness verdict: a strict function called with this === undefined throws on `this.constructor` (TypeError);
// a sloppy one gets the global object and returns a string. Error is matched by name (a vm realm has its own TypeError).
function strictFailures(hook) {
    if (typeof hook !== 'function') return ['strict: the hook is not a function (typeof ' + typeof hook + ')'];
    try {
        hook.call(undefined, -1, {});
    } catch (e) {
        return e && e.name === 'TypeError' ? [] : ['strict: threw something other than a TypeError'];
    }
    return ['strict: hook.call(undefined, -1, {}) did not throw (sloppy function)'];
}

// PURE: failure strings for the hook on (Base, Sub); [] = pass. BalancerBase is exported, so it is used directly.
function hookVerdict(Base, Sub) {
    const out = [];
    const own = Object.getOwnPropertyDescriptor(Base.prototype, HOOK_KEY);
    if (own === undefined) return ['own: no hook on BalancerBase.prototype'];
    if (Object.getOwnPropertyDescriptor(Sub.prototype, HOOK_KEY) !== undefined) out.push('own: the hook is own on a subclass prototype');
    const hook = own.value;
    if (typeof hook !== 'function') return out.concat('own: the hook is not a function');
    if (hook.name !== '[nodejs.util.inspect.custom]') out.push('name: ' + hook.name);
    if (hook.length !== 3) out.push('length: ' + hook.length);
    let isCtor = true;
    try { Reflect.construct(function () {}, [], hook); } catch (e) { isCtor = false; }   // newTarget check, never runs the hook
    if (isCtor) out.push('constructor: the hook is a constructor');
    if (Object.prototype.hasOwnProperty.call(hook, 'prototype')) out.push('prototype: the hook has an own prototype');
    if (own.writable !== true || own.enumerable !== false || own.configurable !== true || 'get' in own || 'set' in own) {
        out.push('descriptor: writable=' + own.writable + ' enumerable=' + own.enumerable + ' configurable=' + own.configurable);
    }
    return out.concat(strictFailures(hook));
}

// ---- esbuild (install handling copied from TreeShake S5) ----
const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const HAS_MODULES = existsSync(join(ROOT_DIR, 'node_modules'));
const D4_SKIP = HAS_MODULES ? false : 'esbuild is a devDependency and nothing is installed (no node_modules next to package.json: ' +
    'the Node 18 no-install CI leg); the bundle rows need `npm ci`';
let esbuild = null;
let esbuildLoadError = null;
if (D4_SKIP === false) {
    try {
        const m = await import('esbuild');
        esbuild = typeof m.buildSync === 'function' ? m : m.default;
    } catch (e) {
        esbuildLoadError = e;
    }
}

// Bundle `pickPath` (re-exporting BalancerBase), evaluate it in-process, return the hook's strictness failures.
function bundleStrict(pickPath, format, minify) {
    const dir = tmp('b-' + format);
    const entry = join(dir, 'entry.js');
    writeFileSync(entry, "export { BalancerBase } from " + JSON.stringify(pickPath) + ";\n");
    const r = esbuild.buildSync({ entryPoints: [entry], bundle: true, write: false, format, minify, globalName: format === 'iife' ? 'G' : undefined, logLevel: 'silent' });
    const code = r.outputFiles[0].text;
    let Base;
    if (format === 'esm') {
        const f = join(dir, 'out.mjs');
        writeFileSync(f, code);
        return import(pathToFileURL(f).href).then((m) => strictFailures(m.BalancerBase.prototype[HOOK_KEY]));
    }
    if (format === 'cjs') {
        const f = join(dir, 'out.cjs');
        writeFileSync(f, code);
        Base = createRequire(f)(f).BalancerBase;
    } else {
        Base = vm.runInNewContext(code + ';G', {}).BalancerBase;
    }
    return Promise.resolve(strictFailures(Base.prototype[HOOK_KEY]));
}

// A mutated copy of Pick.js (single-match, count-checked), loaded as ESM; returns { path, mod }.
const PICK_SRC = readFileSync(PICK_URL, 'utf8');
async function mutant(tag, needle, replacement) {
    assert.equal(PICK_SRC.split(needle).length - 1, 1, tag + ': the needle must match exactly once');
    const dir = tmp('m-' + tag);
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
    const path = join(dir, 'Pick.js');
    writeFileSync(path, PICK_SRC.replace(needle, () => replacement));
    return { path, mod: await import(pathToFileURL(path).href) };
}
const N_E = "Object.defineProperty(C.prototype, _INSPECT, { value: m[_INSPECT], writable: true, enumerable: false, configurable: true });";
const N_F = '[_INSPECT](depth, options, inspect) {';
const N_S = "function _scratch(C) {\n    'use strict';\n";

test('D3: the inspect hook is an own, strict, non-constructor, non-enumerable method of BalancerBase.prototype', () => {
    for (const [name, b] of all(8)) assert.deepEqual(hookVerdict(BalancerBase, b.constructor), [], name);
});

test('D4: the hook is strict in esbuild esm / cjs / iife bundles, minify off and on', { skip: D4_SKIP }, async () => {
    assert.equal(esbuildLoadError, null, 'node_modules exists but esbuild did not load -- a FAILURE, never a skip: ' +
        String(esbuildLoadError && esbuildLoadError.message));
    assert.equal(typeof esbuild.buildSync, 'function');
    const pickPath = fileURLToPath(PICK_URL);
    for (const format of ['esm', 'cjs', 'iife']) {
        for (const minify of [false, true]) {
            assert.deepEqual(await bundleStrict(pickPath, format, minify), [], format + ' minify=' + minify);
        }
    }
});

test('D4 control mU: the strictness verdict on a missing hook (undefined) is a named failure, never a vacuous pass', () => {
    assert.deepEqual(strictFailures(undefined), ['strict: the hook is not a function (typeof undefined)']);
});

test('D3 control mE: enumerable: true -> the verdict names the descriptor and nothing else', async () => {
    const { mod } = await mutant('mE', N_E, N_E.replace('enumerable: false', 'enumerable: true'));
    assert.deepEqual(hookVerdict(mod.BalancerBase, mod.SmoothWRRBalancer),
        ['descriptor: writable=true enumerable=true configurable=true']);
});

test('D3 control mF: a function expression instead of a method -> constructor + own prototype, nothing else', async () => {
    const { mod } = await mutant('mF', N_F, '[_INSPECT]: function (depth, options, inspect) {');
    assert.deepEqual(hookVerdict(mod.BalancerBase, mod.SmoothWRRBalancer), [
        'constructor: the hook is a constructor',
        'prototype: the hook has an own prototype',
    ]);
});

test("control mS: without 'use strict' D3 (ESM import) and D4 esm stay GREEN, D4 cjs + iife go RED (both minify)", { skip: D4_SKIP }, async () => {
    const { path, mod } = await mutant('mS', N_S, 'function _scratch(C) {\n');
    assert.deepEqual(hookVerdict(mod.BalancerBase, mod.SmoothWRRBalancer), [], 'module code is strict: D3 stays green');
    const RED = ['strict: hook.call(undefined, -1, {}) did not throw (sloppy function)'];
    for (const minify of [false, true]) {
        assert.deepEqual(await bundleStrict(path, 'esm', minify), [], 'esm minify=' + minify);
        assert.deepEqual(await bundleStrict(path, 'cjs', minify), RED, 'cjs minify=' + minify);
        assert.deepEqual(await bundleStrict(path, 'iife', minify), RED, 'iife minify=' + minify);
    }
});

test('C1: assertConsistent passes clean, throws LITE_PICK_INCONSISTENT on each misuse', () => {
    for (const [name, b] of all(8)) {
        assert.doesNotThrow(() => b.assertConsistent(), name + ' clean');
        b.setEligible(3, false);
        assert.doesNotThrow(() => b.assertConsistent(), name + ' after setEligible');
        b._eligible[5] = 0;                         // the H2 misuse: a direct write
        code(() => b.assertConsistent(), Error, 'LITE_PICK_INCONSISTENT');
        b._eligible[5] = 1;
        assert.doesNotThrow(() => b.assertConsistent(), name + ' restored');
        b._eligible[5] = 2;
        code(() => b.assertConsistent(), Error, 'LITE_PICK_INCONSISTENT');
    }
    const w = Uint32Array.from([1, 2, 3]);
    const sw = new SmoothWRRBalancer(3, up(3), w);
    w[1] = 9;
    code(() => sw.assertConsistent(), Error, 'LITE_PICK_INCONSISTENT');
    sw.setWeight(1, 2); w[1] = 2;
    const ww = Uint32Array.from([1, 2, 3]), wr = new WeightedRandomBalancer(3, up(3), ww);
    ww[0] = 7;
    code(() => wr.assertConsistent(), Error, 'LITE_PICK_INCONSISTENT');
    wr.rebuild();
    assert.doesNotThrow(() => wr.assertConsistent(), 'rebuild() re-syncs the table');
    const inf = u32(4, 0), bl = new BoundedLoadBalancer(4, up(4), inf, 0.25, null, 257);
    inf[2] = 1;                                     // dispatch without note()
    code(() => bl.assertConsistent(), Error, 'LITE_PICK_INCONSISTENT');
    bl.note(2, 1);
    assert.doesNotThrow(() => bl.assertConsistent());
    assert.notEqual(bl.pick(1), PICK_NONE);
});

test('W1: weightOf(i) reads the routed weight; a bad index throws LITE_PICK_INDEX', () => {
    const live = (n) => {
        const w = Uint32Array.from([0, 1, 4, 2 ** 31 + 5]);
        return [
            ['SmoothWRR', new SmoothWRRBalancer(4, up(4), w), w],
            ['SED', new SedBalancer(4, up(4), u32(4, 0), w), w],
            ['NQ', new NqBalancer(4, up(4), u32(4, 0), w), w],
            ['WeightedRandom', new WeightedRandomBalancer(4, up(4), w), w],
        ];
    };
    for (const [name, b, w] of live()) {
        for (let i = 0; i < 4; i++) assert.equal(b.weightOf(i), w[i], name + ' weightOf(' + i + ')');
        w[1] = 7;                                    // the caller array is read live (an in-place edit shows)
        assert.equal(b.weightOf(1), 7, name + ' reads the live caller array');
        if (typeof b.setWeight === 'function') { b.setWeight(2, 9); assert.equal(b.weightOf(2), 9, name + ' after setWeight'); }
    }
    const src = Uint32Array.from([3, 0, 5, 1]);
    const ch = new ConsistentHashBalancer(4, up(4), src, 257);
    const bl = new BoundedLoadBalancer(4, up(4), u32(4, 0), 0.25, src, 257);
    const chEq = new ConsistentHashBalancer(4, up(4), null, 257);
    for (const [name, b] of [['ConsistentHash', ch], ['BoundedLoad', bl]]) {
        assert.equal(b.weightOf, ConsistentHashBalancer.prototype.weightOf, name + ' shares the CH method');
        assert.deepEqual([0, 1, 2, 3].map((i) => b.weightOf(i)), [3, 0, 5, 1], name + ' owned copy');
    }
    src[0] = 99;                                     // the owned copy does NOT follow the caller's array
    assert.equal(ch.weightOf(0), 3, 'CH routes on its copy');
    ch.setWeight(0, 6);
    assert.equal(ch.weightOf(0), 6, 'CH setWeight shows');
    bl.setWeights(Uint32Array.from([1, 2, 3, 4]));
    assert.equal(bl.weightOf(3), 4, 'BL setWeights shows');
    assert.equal(chEq.weightOf(2), 1, 'null weights = equal weight 1');
    const all6 = [...live().map((r) => r[1]), ch, bl];
    for (const b of all6) {
        for (const bad of [-1, 4, 1.5, NaN, '1', 2 ** 32, undefined]) {
            code(() => b.weightOf(bad), RangeError, 'LITE_PICK_INDEX');
        }
    }
    for (const [name, b] of all(4)) {
        const weighted = ['SmoothWRR', 'SED', 'NQ', 'ConsistentHash', 'BoundedLoad', 'WeightedRandom'].includes(name);
        assert.equal(typeof b.weightOf === 'function', weighted, name + (weighted ? ' has' : ' has no') + ' weightOf');
    }
});
