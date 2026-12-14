/**
 * @zakkster/lite-pick -- NEON-FIX contract-fix suite (A1-A6, A8).
 *
 *     node --test test/ContractFixes.test.js
 *
 * Written from the planner ASSERTIONS (NEON-FIX-SPEC) and its maintainer RULINGS, not from running the
 * fixed code. Every expected value below is the spec's, or derived by hand in the comment beside it.
 *
 *   A1. setEligible normalizes the byte: eligible bytes 2..255 count as up; live / _ew stay exact.
 *   A2. SmoothWRR total: exact below 2^53, the ascending Float64 sum at or above it (recount when old or new
 *       total >= 2^53).
 *   A3. BoundedLoad counts STAT_DISPLACED only for picks that leave the home backend.
 *   A4. A bad weight / seed / tie option is a CODED RangeError (never an uncoded TypeError). Weights and tie
 *       options never run a user toString / valueOf; a positional seed is coerced once.
 *   A5. LeastConn / SED / NQ describe().tieCursor is in [0, capacity) -- wraps to 0.
 *   A6. Pool: tries >= 2^31 or Infinity means "every endpoint", a negative one means 1 (never wrapped); tries is
 *       coerced once per run (a BigInt is a TypeError); the ctor rejects a bad duck capacity.
 *   A8. Pool: a clock() reading with a throwing toString -> LITE_PICK_CLOCK_INVALID, toString never run.
 *
 * KEPT-behaviour and guard tests (named K-...) pass on the 9993c06 build and must keep passing; every other test
 * is red on the 9993c06 build.
 * Randomized A3 run: seeded mulberry32 (32-bit exact), independent key and op streams, coverage floors.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    Prng, RoundRobinBalancer, SmoothWRRBalancer, P2cBalancer, LeastConnBalancer, SedBalancer, NqBalancer,
    PeakEwmaBalancer, ConsistentHashBalancer, BoundedLoadBalancer, WeightedRandomBalancer,
    PICK_NONE, STAT_REBUILDS, STAT_DISPLACED, STAT_COUNT,
} from '../Pick.js';
import { Pool, liteQueryFetcher } from '../Pool.js';

const U8 = (...a) => Uint8Array.from(a);
const U32 = (...a) => Uint32Array.from(a);
const MAXW = 4294967295;

// ---------------------------------------------------------------------------------------------
// A1. the ten strategies on a shared eligible view whose byte 0 is 2 or 255
// ---------------------------------------------------------------------------------------------

const STRATEGIES = {
    RoundRobin: (el) => new RoundRobinBalancer(3, el),
    SmoothWRR: (el) => new SmoothWRRBalancer(3, el, U32(100, 1, 1)),
    P2C: (el) => new P2cBalancer(3, el, new Uint32Array(3)),
    LeastConn: (el) => new LeastConnBalancer(3, el, new Uint32Array(3)),
    SED: (el) => new SedBalancer(3, el, new Uint32Array(3), U32(100, 1, 1)),
    NQ: (el) => new NqBalancer(3, el, new Uint32Array(3), U32(100, 1, 1)),
    PeakEWMA: (el) => new PeakEwmaBalancer(3, el, new Uint32Array(3), 1e9),
    ConsistentHash: (el) => new ConsistentHashBalancer(3, el, U32(100, 1, 1), 131),
    BoundedLoad: (el) => new BoundedLoadBalancer(3, el, new Uint32Array(3), 0.25, U32(100, 1, 1), 131),
    WeightedRandom: (el) => new WeightedRandomBalancer(3, el, U32(100, 1, 1)),
};

test('K-A1: the roster has all ten strategies', () => {
    assert.equal(Object.keys(STRATEGIES).length, 10);
});

for (const first of [2, 255]) {
    for (const name of Object.keys(STRATEGIES)) {
        test('A1: ' + name + ' eligible [' + first + ',1,1]: setEligible(0,true) normalizes the byte, live stays 3', () => {
            const el = U8(first, 1, 1);
            const b = STRATEGIES[name](el);
            assert.equal(b.live, 3, 'the ctor counts any non-zero byte as up');
            b.setEligible(0, true);
            assert.equal(b.live, 3, 'setEligible(0,true) on an already-up node changes nothing');
            assert.equal(el[0], 1, 'the byte is written back as 1');
            assert.doesNotThrow(() => b.assertConsistent());
            b.setEligible(0, false);
            assert.equal(b.live, 2);
            assert.equal(el[0], 0);
            assert.doesNotThrow(() => b.assertConsistent());
            b.setEligible(0, true);
            assert.equal(b.live, 3);
            assert.equal(el[0], 1);
            assert.doesNotThrow(() => b.assertConsistent());
        });
    }
    test('A1: WeightedRandom [' + first + ',1,1] weights [100,1,1]: _ew[0] stays 102 (frozen: 202)', () => {
        const el = U8(first, 1, 1);
        const b = new WeightedRandomBalancer(3, el, U32(100, 1, 1));
        assert.equal(b._ew[0], 102);              // 100 + 1 + 1, all three up
        b.setEligible(0, true);
        assert.equal(b._ew[0], 102);
        b.setEligible(0, false);
        assert.equal(b._ew[0], 2);                // 102 - 100
        b.setEligible(0, true);
        assert.equal(b._ew[0], 102);
        assert.doesNotThrow(() => b.assertConsistent());
    });
    test('K-A1: SmoothWRR [' + first + ',1,1] weights [100,1,1]: eligibleWeight 102 / 2 / 102 (kept)', () => {
        const el = U8(first, 1, 1);
        const b = new SmoothWRRBalancer(3, el, U32(100, 1, 1));
        b.setEligible(0, true);
        assert.equal(b.describe().eligibleWeight, 102);
        b.setEligible(0, false);
        assert.equal(b.describe().eligibleWeight, 2);
        b.setEligible(0, true);
        assert.equal(b.describe().eligibleWeight, 102);
    });
}

for (const v of [2, 255]) {
    test('K-A1: RoundRobin eligible [' + v + ',1,1]: setEligible(0,false) straight from the raw byte -> live 2 (kept)', () => {
        const el = U8(v, 1, 1);
        const b = new RoundRobinBalancer(3, el);
        b.setEligible(0, false);                  // no setEligible(0,true) first: the byte is still 2..255 here
        assert.equal(b.live, 2);
        assert.equal(el[0], 0);
        assert.doesNotThrow(() => b.assertConsistent());
    });
}

test('K-A1: assertConsistent still rejects a direct byte > 1 write (kept)', () => {
    const b = new RoundRobinBalancer(3, U8(1, 1, 1));
    b._eligible[1] = 2;
    assert.throws(() => b.assertConsistent(), (e) => e.code === 'LITE_PICK_INCONSISTENT');
});

test('K-A1: setEligible(i, false) then (i, true) on a 0/1 view is exact (kept)', () => {
    const el = U8(1, 1, 1);
    const b = new LeastConnBalancer(3, el, new Uint32Array(3));
    b.setEligible(1, false);
    assert.equal(b.live, 2);
    b.setEligible(1, false);
    assert.equal(b.live, 2, 'idempotent');
    b.setEligible(1, true);
    assert.equal(b.live, 3);
    assert.equal(el[1], 1);
});

// ---------------------------------------------------------------------------------------------
// A2. SmoothWRR total past 2^53. cap 2^21 + 2 or + 3 (tens of MB of arrays per test; ~2M cold toggles in the first).
// ---------------------------------------------------------------------------------------------

const BIG = 2 ** 21;            // nodes 1..BIG carry weight 2^32 - 1
const BIGCAP = BIG + 2;         // index 0 carries 1, the last index BIGCAP - 1 = BIG + 1

function bigWeights(lastW) {
    const w = new Uint32Array(BIGCAP);
    w.fill(MAXW);
    w[0] = 1;
    w[BIGCAP - 1] = lastW;
    return w;
}

test('A2: SmoothWRR toggling down through 2^53 keeps the exact total: eligibleWeight 1, pick() 0 (frozen: 0 and -1)', () => {
    // Exact total with everything up: 1 + BIG * (2^32 - 1) + BIG = 1 + 2^53 - 2^21 + 2^21 = 2^53 + 1,
    // which a double cannot hold. Take the last node down: 2^53 - 2^21 + 1 (exact). Then nodes 1..BIG down
    // leaves exactly the weight of node 0, which is 1.
    const el = new Uint8Array(BIGCAP).fill(1);
    const b = new SmoothWRRBalancer(BIGCAP, el, bigWeights(BIG));
    b.setEligible(BIGCAP - 1, false);
    for (let j = 1; j <= BIG; j++) b.setEligible(j, false);
    assert.equal(b.live, 1);
    assert.equal(b.describe().eligibleWeight, 1);
    assert.equal(b.pick(), 0);
    assert.doesNotThrow(() => b.assertConsistent());
});

test('A2: SmoothWRR setWeight up through 2^53 and back: total is 2^53 - 2^21 + 1 (frozen: one less)', () => {
    // last = 0: total = 1 + BIG * (2^32 - 1) = 2^53 - 2^21 + 1 (exact, below 2^53). setWeight(last, 2^21) makes the
    // exact total 2^53 + 1 (not representable); setting it back to 0 must restore 2^53 - 2^21 + 1.
    const el = new Uint8Array(BIGCAP).fill(1);
    const b = new SmoothWRRBalancer(BIGCAP, el, bigWeights(0));
    const exact = 2 ** 53 - 2 ** 21 + 1;
    assert.equal(b.describe().eligibleWeight, exact);
    b.setWeight(BIGCAP - 1, BIG);
    b.setWeight(BIGCAP - 1, 0);
    assert.equal(b.describe().eligibleWeight, exact);
    assert.doesNotThrow(() => b.assertConsistent());
});

test('A2: crossing 2^53 upward: setEligible and setWeight both land on the ascending sum 2^53 (frozen: 2 short after the first toggle)', () => {
    // nodes 0..BIG-1 sum to 2^53 - 2^21, node BIG carries 2^21, the last two carry 1 each. With node BIG down the
    // total is 2^53 - 2^21 + 2 (exact, below 2^53). With it up the ASCENDING sum reaches 2^53 at node BIG, and each
    // + 1 after that rounds back to 2^53 (ties to even); a running total would give 2^53 + 2.
    const N = BIG + 3;
    const w = new Uint32Array(N).fill(MAXW);
    w[BIG] = BIG;
    w[BIG + 1] = 1;
    w[BIG + 2] = 1;
    const b = new SmoothWRRBalancer(N, new Uint8Array(N).fill(1), w);
    b.setEligible(BIG, false);
    assert.equal(b.describe().eligibleWeight, 2 ** 53 - BIG + 2);
    b.setEligible(BIG, true);
    assert.equal(b.describe().eligibleWeight, 2 ** 53);
    assert.doesNotThrow(() => b.assertConsistent());
    b.setWeight(BIG, 0);
    b.setWeight(BIG, BIG);
    assert.equal(b.describe().eligibleWeight, 2 ** 53);
    assert.doesNotThrow(() => b.assertConsistent());
});

test('K-A2: SmoothWRR below 2^53 keeps the running total (small pool, toggles and reweights)', () => {
    const el = U8(1, 1, 1);
    const w = U32(5, 3, 2);
    const b = new SmoothWRRBalancer(3, el, w);
    assert.equal(b.describe().eligibleWeight, 10);
    b.setEligible(0, false);
    assert.equal(b.describe().eligibleWeight, 5);
    b.setWeight(1, 7);
    assert.equal(b.describe().eligibleWeight, 9);
    b.setEligible(0, true);
    assert.equal(b.describe().eligibleWeight, 14);
    assert.doesNotThrow(() => b.assertConsistent());
});

// ---------------------------------------------------------------------------------------------
// A3. BoundedLoad STAT_DISPLACED counts only picks that LEAVE the home backend
// ---------------------------------------------------------------------------------------------

test('A3: BoundedLoad over cap with no probe hit returns home and counts displaced 0 (frozen: 1)', () => {
    const el = U8(1, 1);
    const inflight = U32(10, 0);
    const b = new BoundedLoadBalancer(2, el, inflight, 0.25, U32(100, 1));
    const slab = new Float64Array(STAT_COUNT);
    b.attachStats(slab);
    b.note(0, 10);
    // spec: pick(0) returns home 0 (weights [100,1] leave node 1 no slot within the probe window of slot 0)
    assert.equal(b.pick(0), 0);
    assert.equal(slab[STAT_DISPLACED], 0);
});

test('K-A3: BoundedLoad home down counts exactly 1 per pick (kept)', () => {
    const el = U8(1, 1);
    const b = new BoundedLoadBalancer(2, el, new Uint32Array(2), 0.25, U32(1, 1), 131);
    const slab = new Float64Array(STAT_COUNT);
    b.attachStats(slab);
    const home = b._lookup[0];
    b.setEligible(home, false);
    const r = b.pick(0);
    assert.equal(r, 1 - home);
    assert.equal(slab[STAT_DISPLACED], 1);
    b.pick(0);
    assert.equal(slab[STAT_DISPLACED], 2);
});

test('K-A3: BoundedLoad sticky home under cap counts 0 (kept)', () => {
    const b = new BoundedLoadBalancer(2, U8(1, 1), new Uint32Array(2), 0.25, U32(1, 1), 131);
    const slab = new Float64Array(STAT_COUNT);
    b.attachStats(slab);
    for (let k = 0; k < 50; k++) b.pick(k);
    assert.equal(slab[STAT_DISPLACED], 0);
});

// mulberry32: a 32-bit-exact seeded PRNG (Math.imul keeps every product in int32)
function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

test('A3: seeded run -- displaced equals the count of picks that left the home slot owner, per pick and in total', () => {
    const scenarios = [
        { cap: 2, w: [100, 1], m: 257, bias0: 0.85 },
        { cap: 6, w: [3, 1, 1, 1, 1, 1], m: 131, bias0: 0.3 },
        { cap: 8, w: [1, 1, 1, 1, 1, 1, 1, 1], m: 131, bias0: 0.2 },
        { cap: 3, w: [50, 1, 1], m: 67, bias0: 0.7 },
    ];
    const keyRng = mulberry32(0x1badc0de);   // independent streams: keys vs ops
    const opRng = mulberry32(0x5eed1234);
    let homeDown = 0, overHit = 0, allOver = 0, none = 0, expectedTotal = 0, slabTotal = 0, picks = 0;
    for (const s of scenarios) {
        const el = new Uint8Array(s.cap).fill(1);
        const inflight = new Uint32Array(s.cap);
        const b = new BoundedLoadBalancer(s.cap, el, inflight, 0.25, Uint32Array.from(s.w), s.m);
        const slab = new Float64Array(STAT_COUNT);
        b.attachStats(slab);
        let total = 0;     // my own running sum of inflight (the reference for the cap)
        for (let step = 0; step < 6000; step++) {
            const r = opRng();
            if (r < 0.5) {
                const key = Math.floor(keyRng() * 4294967296);
                const home = b._lookup[(key >>> 0) % s.m];   // slot owner, read independently of pick
                const homeUp = el[home] !== 0;
                let live = 0;
                for (let i = 0; i < s.cap; i++) live += el[i];
                const cap = total > 0 ? 1.25 * (total + 1) / live : 0;
                const before = slab[STAT_DISPLACED];
                const picked = b.pick(key);
                const delta = slab[STAT_DISPLACED] - before;
                picks++;
                if (picked === PICK_NONE) {
                    none++;
                    assert.equal(live, 0);
                    assert.equal(delta, 0);
                    continue;
                }
                const expected = picked !== home ? 1 : 0;
                assert.equal(delta, expected, 'step ' + step + ' key ' + key + ' home ' + home + ' picked ' + picked);
                expectedTotal += expected;
                if (!homeUp) homeDown++;
                else if (picked !== home) overHit++;
                else if (total > 0 && inflight[home] >= cap) allOver++;
            } else if (r < 0.75) {
                const i = opRng() < s.bias0 ? 0 : Math.floor(opRng() * s.cap);
                inflight[i]++; b.note(i, 1); total++;
            } else if (r < 0.88) {
                const i = Math.floor(opRng() * s.cap);
                if (inflight[i] > 0) { inflight[i]--; b.note(i, -1); total--; }
            } else {
                const i = Math.floor(opRng() * s.cap);
                b.setEligible(i, el[i] === 0);
            }
        }
        slabTotal += slab[STAT_DISPLACED];
    }
    assert.equal(slabTotal, expectedTotal);
    // the run must really have exercised each case (coverage floors)
    assert.ok(picks >= 8000, 'picks ' + picks);
    assert.ok(homeDown >= 200, 'home-down picks ' + homeDown);
    assert.ok(overHit >= 100, 'over-cap with a probe hit ' + overHit);
    assert.ok(allOver >= 100, 'all-over-cap (stays home) ' + allOver);
    assert.ok(expectedTotal >= 300, 'displaced total ' + expectedTotal);
});

// ---------------------------------------------------------------------------------------------
// A4. bad weights / seeds / tie options: coded RangeError; weights and tie options run no user code
// ---------------------------------------------------------------------------------------------

function badValues() {
    const calls = { valueOf: 0, toString: 0 };
    const thrower = {
        valueOf() { calls.valueOf++; throw new Error('valueOf ran'); },
        toString() { calls.toString++; throw new Error('toString ran'); },
    };
    return [
        ['0n', 0n, 'bigint'],
        ['Symbol()', Symbol(), 'symbol'],
        ['Object.create(null)', Object.create(null), 'object'],
        ['throwing valueOf', thrower, 'object'],
    ].map((r) => ({ label: r[0], v: r[1], type: r[2], calls }));
}

const WEIGHT_CLASSES = {
    SmoothWRR: () => new SmoothWRRBalancer(3, U8(1, 1, 1), U32(5, 3, 2)),
    ConsistentHash: () => new ConsistentHashBalancer(3, U8(1, 1, 1), U32(5, 3, 2), 131),
    BoundedLoad: () => new BoundedLoadBalancer(3, U8(1, 1, 1), new Uint32Array(3), 0.25, U32(5, 3, 2), 131),
    WeightedRandom: () => new WeightedRandomBalancer(3, U8(1, 1, 1), U32(5, 3, 2)),
};

for (const cls of Object.keys(WEIGHT_CLASSES)) {
    for (const bv of badValues()) {
        test('A4: ' + cls + '.setWeight(' + bv.label + ') -> RangeError LITE_PICK_WEIGHT, state untouched, no coercion', () => {
            const b = WEIGHT_CLASSES[cls]();
            const slab = new Float64Array(STAT_COUNT);
            b.attachStats(slab);
            const w0 = Array.from(b._weights.subarray(0, 3));
            const tableBefore = b._lookup ? Array.from(b._lookup) : null;
            bv.calls.valueOf = 0; bv.calls.toString = 0;
            let err;
            try { b.setWeight(1, bv.v); } catch (e) { err = e; }
            assert.ok(err instanceof RangeError, 'got ' + (err && err.constructor.name));
            assert.equal(err.code, 'LITE_PICK_WEIGHT');
            assert.ok(err.message.includes(bv.type), 'message names typeof: ' + err.message);
            assert.equal(bv.calls.valueOf, 0, 'valueOf must not run');
            assert.equal(bv.calls.toString, 0, 'toString must not run');
            assert.deepEqual(Array.from(b._weights.subarray(0, 3)), w0);
            assert.equal(slab[STAT_REBUILDS], 0);
            if (tableBefore) assert.deepEqual(Array.from(b._lookup), tableBefore);
            assert.doesNotThrow(() => b.assertConsistent());
        });
    }
}

for (const cls of Object.keys(WEIGHT_CLASSES)) {
    test('K-A4: ' + cls + '.setWeight rejects 1.5 / -1 / NaN / Infinity / 2^32 / a numeric string with LITE_PICK_WEIGHT (kept)', () => {
        for (const v of [1.5, -1, NaN, Infinity, 4294967296, '5']) {
            const b = WEIGHT_CLASSES[cls]();
            assert.throws(() => b.setWeight(1, v), (e) => e instanceof RangeError && e.code === 'LITE_PICK_WEIGHT', String(v));
            assert.deepEqual(Array.from(b._weights.subarray(0, 3)), [5, 3, 2]);
        }
    });
    test('K-A4: ' + cls + '.setWeight accepts 0 and 2^32 - 1 (kept)', () => {
        const b = WEIGHT_CLASSES[cls]();
        b.setWeight(1, 0);
        assert.equal(b.weightOf(1), 0);
        b.setWeight(1, MAXW);
        assert.equal(b.weightOf(1), MAXW);
    });
    test('K-A4: ' + cls + ' ctor rejects a Float64Array weights view with LITE_PICK_ARRAY (kept)', () => {
        const ctor = {
            SmoothWRR: () => new SmoothWRRBalancer(3, U8(1, 1, 1), new Float64Array(3)),
            ConsistentHash: () => new ConsistentHashBalancer(3, U8(1, 1, 1), new Float64Array(3), 131),
            BoundedLoad: () => new BoundedLoadBalancer(3, U8(1, 1, 1), new Uint32Array(3), 0.25, new Float64Array(3), 131),
            WeightedRandom: () => new WeightedRandomBalancer(3, U8(1, 1, 1), new Float64Array(3)),
        }[cls];
        assert.throws(ctor, (e) => e.code === 'LITE_PICK_ARRAY');
    });
}

const SEED_CLASSES = {
    Prng: (s) => new Prng(s),
    P2C: (s) => new P2cBalancer(3, U8(1, 1, 1), new Uint32Array(3), s),
    PeakEWMA: (s) => new PeakEwmaBalancer(3, U8(1, 1, 1), new Uint32Array(3), 1e9, s),
    ConsistentHash: (s) => new ConsistentHashBalancer(3, U8(1, 1, 1), null, 131, s),
    BoundedLoad: (s) => new BoundedLoadBalancer(3, U8(1, 1, 1), new Uint32Array(3), 0.25, null, 131, s),
    WeightedRandom: (s) => new WeightedRandomBalancer(3, U8(1, 1, 1), U32(5, 3, 2), s),
};

for (const cls of Object.keys(SEED_CLASSES)) {
    for (const bv of badValues()) {
        test('A4: ' + cls + ' seed ' + bv.label + ' -> RangeError LITE_PICK_OPTION', () => {
            let err;
            try { SEED_CLASSES[cls](bv.v); } catch (e) { err = e; }
            assert.ok(err instanceof RangeError, 'got ' + (err && err.constructor.name) + ': ' + (err && err.message));
            assert.equal(err.code, 'LITE_PICK_OPTION');
        });
    }
}

test('K-A4: accepted seeds give the ToUint32 seed (Prng: 0 remaps to the default) (control)', () => {
    // ToUint32: '5' -> 5, null -> 0, true -> 1, -1 -> 2^32 - 1, 1.5 -> 1, 0 -> 0 (Prng remaps 0 to 0x9e3779b9)
    const want = [['5', 5], [null, 0x9e3779b9], [true, 1], [-1, 4294967295], [1.5, 1], [0, 0x9e3779b9]];
    for (const [s, exp] of want) assert.equal(new Prng(s)._seed, exp, 'Prng ' + String(s));
    // ConsistentHash keeps the raw uint32 (no 0 remap)
    const wantCh = [['5', 5], [null, 0], [true, 1], [-1, 4294967295], [1.5, 1], [0, 0]];
    for (const [s, exp] of wantCh) {
        assert.equal(new ConsistentHashBalancer(3, U8(1, 1, 1), null, 131, s)._seed, exp, 'CH ' + String(s));
    }
    // the others accept them too (no throw)
    for (const [s] of want) {
        for (const cls of Object.keys(SEED_CLASSES)) assert.doesNotThrow(() => SEED_CLASSES[cls](s), cls + ' ' + String(s));
    }
});

const TIE_CLASSES = {
    LeastConn: (o) => new LeastConnBalancer(3, U8(1, 1, 1), new Uint32Array(3), o),
    SED: (o) => new SedBalancer(3, U8(1, 1, 1), new Uint32Array(3), U32(1, 1, 1), o),
    NQ: (o) => new NqBalancer(3, U8(1, 1, 1), new Uint32Array(3), U32(1, 1, 1), o),
};

for (const cls of Object.keys(TIE_CLASSES)) {
    for (const key of ['ties', 'seed']) {
        test('A4: ' + cls + ' { ' + key + ': throwing toString } -> LITE_PICK_OPTION, toString called 0 times', () => {
            let calls = 0;
            const v = { toString() { calls++; throw new Error('toString ran'); } };
            let err;
            try { TIE_CLASSES[cls]({ [key]: v }); } catch (e) { err = e; }
            assert.ok(err, 'must throw');
            assert.equal(err.code, 'LITE_PICK_OPTION');
            assert.equal(calls, 0);
        });
        test('A4: ' + cls + ' { ' + key + ': Object.create(null) } -> LITE_PICK_OPTION', () => {
            let err;
            try { TIE_CLASSES[cls]({ [key]: Object.create(null) }); } catch (e) { err = e; }
            assert.ok(err, 'must throw');
            assert.equal(err.code, 'LITE_PICK_OPTION');
        });
        test('A4: ' + cls + ' { ' + key + ': function } -> LITE_PICK_OPTION without calling it', () => {
            let calls = 0;
            const f = function () { calls++; };
            f.toString = () => { calls++; throw new Error('toString ran'); };
            let err;
            try { TIE_CLASSES[cls]({ [key]: f }); } catch (e) { err = e; }
            assert.ok(err, 'must throw');
            assert.equal(err.code, 'LITE_PICK_OPTION');
            assert.equal(calls, 0);
        });
    }
    test('K-A4: ' + cls + ' bad ties / seed values keep their coded error and echo a primitive (kept)', () => {
        assert.throws(() => TIE_CLASSES[cls]({ ties: 'bogus' }),
            (e) => e instanceof RangeError && e.code === 'LITE_PICK_OPTION' && e.message.includes('bogus'));
        assert.throws(() => TIE_CLASSES[cls]({ seed: -1 }),
            (e) => e instanceof RangeError && e.code === 'LITE_PICK_OPTION' && e.message.includes('-1'));
        assert.throws(() => TIE_CLASSES[cls]({ seed: 1.5 }), (e) => e.code === 'LITE_PICK_OPTION');
        assert.throws(() => TIE_CLASSES[cls]({ tie: 'random' }), (e) => e instanceof TypeError && e.code === 'LITE_PICK_OPTION');
        assert.doesNotThrow(() => TIE_CLASSES[cls]({ ties: 'random', seed: 7 }));
        assert.doesNotThrow(() => TIE_CLASSES[cls](null));
    });
}

// ---------------------------------------------------------------------------------------------
// A5. tieCursor stays below capacity
// ---------------------------------------------------------------------------------------------

const CURSOR_CLASSES = {
    LeastConn: () => new LeastConnBalancer(4, U8(1, 1, 1, 1), new Uint32Array(4)),
    SED: () => new SedBalancer(4, U8(1, 1, 1, 1), new Uint32Array(4), U32(1, 1, 1, 1)),
    NQ: () => new NqBalancer(4, U8(1, 1, 1, 1), new Uint32Array(4), U32(1, 1, 1, 1)),
};

for (const cls of Object.keys(CURSOR_CLASSES)) {
    test('A5: ' + cls + ' idle pool, capacity picks -> tieCursor 0 (frozen: capacity)', () => {
        const b = CURSOR_CLASSES[cls]();
        for (let k = 1; k <= 4; k++) {
            b.pick();
            const c = b.describe().tieCursor;
            assert.ok(c >= 0 && c < 4, 'tieCursor ' + c + ' after ' + k);
            // idle ties rotate 0,1,2,3: the cursor sits one past the winner, and wraps at capacity
            assert.equal(c, k % 4);
        }
        for (let k = 0; k < 9; k++) {
            b.pick();
            const c = b.describe().tieCursor;
            assert.ok(c >= 0 && c < 4, 'tieCursor ' + c);
        }
    });
    test('K-A5: ' + cls + ' tieCursor is -1 in random mode (kept)', () => {
        const mk = {
            LeastConn: () => new LeastConnBalancer(4, U8(1, 1, 1, 1), new Uint32Array(4), { ties: 'random' }),
            SED: () => new SedBalancer(4, U8(1, 1, 1, 1), new Uint32Array(4), U32(1, 1, 1, 1), { ties: 'random' }),
            NQ: () => new NqBalancer(4, U8(1, 1, 1, 1), new Uint32Array(4), U32(1, 1, 1, 1), { ties: 'random' }),
        }[cls];
        const b = mk();
        b.pick();
        assert.equal(b.describe().tieCursor, -1);
    });
}

// ---------------------------------------------------------------------------------------------
// A6. Pool tries and the Pool ctor capacity guard
// ---------------------------------------------------------------------------------------------

function throwingRun(n, tries, prep) {
    const inflight = new Uint32Array(n);
    const b = new LeastConnBalancer(n, new Uint8Array(n).fill(1), inflight);
    if (prep) prep(b);
    const pool = new Pool(b, inflight);
    const seen = [];
    const err = new Error('boom');
    const opts = tries === undefined ? undefined : { tries };
    return pool.run((e) => { seen.push(e); throw err; }, opts).then(
        () => { throw new Error('must reject'); },
        (e) => { assert.equal(e, err, 'rejects with the last fn error'); return { seen, inflight }; },
    );
}

for (const tries of [Infinity, 2 ** 31, 2 ** 32 + 2]) {
    test('A6: tries ' + tries + ' over 4 endpoints -> 4 distinct attempts, inflight all 0 (frozen: 1 / 1 / 2)', async () => {
        const { seen, inflight } = await throwingRun(4, tries);
        assert.equal(seen.length, 4);
        assert.equal(new Set(seen).size, 4);
        assert.deepEqual(Array.from(inflight), [0, 0, 0, 0]);
    });
}

test('A6: tries Infinity through liteQueryFetcher -> 4 attempts (frozen: 1)', async () => {
    const inflight = new Uint32Array(4);
    const pool = new Pool(new LeastConnBalancer(4, new Uint8Array(4).fill(1), inflight), inflight);
    const seen = [];
    const fetcher = liteQueryFetcher(pool, ({ endpoint }) => { seen.push(endpoint); throw new Error('boom'); }, { tries: Infinity });
    await assert.rejects(fetcher({}), /boom/);
    assert.equal(seen.length, 4);
    assert.equal(new Set(seen).size, 4);
    assert.deepEqual(Array.from(inflight), [0, 0, 0, 0]);
});

test('A6: one endpoint down, tries Infinity -> 3 attempts, never the down one', async () => {
    const { seen } = await throwingRun(4, Infinity, (b) => b.setEligible(2, false));
    assert.equal(seen.length, 3);
    assert.equal(new Set(seen).size, 3);
    assert.ok(!seen.includes(2));
});

test('A6: one endpoint at weight 0, tries Infinity -> 3 attempts, never the weight-0 one', async () => {
    const inflight = new Uint32Array(4);
    const b = new SmoothWRRBalancer(4, new Uint8Array(4).fill(1), U32(1, 1, 0, 1));
    const pool = new Pool(b, inflight);
    const seen = [];
    await assert.rejects(pool.run((e) => { seen.push(e); throw new Error('boom'); }, { tries: Infinity }), /boom/);
    assert.equal(seen.length, 3);
    assert.equal(new Set(seen).size, 3);
    assert.ok(!seen.includes(2));
    assert.deepEqual(Array.from(inflight), [0, 0, 0, 0]);
});

for (const tries of [Infinity, 2 ** 31, 2 ** 32 + 2]) {
    test('K-A6: duck balancer that always picks NaN, capacity 3, tries ' + tries + ' -> at most 3 attempts (bounded)', async () => {
        const duck = { pick() { return NaN; }, capacity: 3, live: 3 };
        const pool = new Pool(duck, new Uint32Array(3));
        let n = 0;
        await assert.rejects(pool.run(() => { n++; throw new Error('boom'); }, { tries }), /boom/);
        // spec: "at most 3". (The frozen build also satisfies this, by clamping Infinity / 2^31 to 1 and 2^32+2 to 2:
        // this row is the bound guard, the exact-3 row below is the one that is red on the frozen build.)
        assert.ok(n >= 1 && n <= 3, 'attempts ' + n);
    });
    test('A6: duck balancer picking NaN, capacity 3, tries ' + tries + ' -> exactly capacity = 3 attempts (derived; frozen: 1 / 1 / 2)', async () => {
        // derived: tries clamps to capacity (3); NaN never repeats under ===, so every attempt dispatches and throws.
        const duck = { pick() { return NaN; }, capacity: 3, live: 3 };
        const pool = new Pool(duck, new Uint32Array(3));
        let n = 0;
        await assert.rejects(pool.run(() => { n++; throw new Error('boom'); }, { tries }), /boom/);
        assert.equal(n, 3);
    });
}

for (const [tries, want] of [[NaN, 1], [0, 1], [-1, 1], [-Infinity, 1], [0.5, 1], [2.5, 2], [undefined, 1], [null, 1], [1, 1], [3, 3], [4, 4], [5, 4]]) {
    test('K-A6: tries ' + tries + ' over 4 endpoints -> ' + want + ' attempt(s) (kept)', async () => {
        const { seen, inflight } = await throwingRun(4, tries);
        assert.equal(seen.length, want);
        assert.equal(new Set(seen).size, want);
        assert.deepEqual(Array.from(inflight), [0, 0, 0, 0]);
    });
}

// `tries | 0` wraps: -2147483649 -> 2147483647 and -4294967294 -> 2, so the frozen build makes 4 and 2 attempts.
for (const [tries, want] of [[-2147483649, 1], [-4294967294, 1]]) {
    test('A6: tries ' + tries + ' over 4 endpoints -> ' + want + ' attempt, a negative never wraps (frozen: 4 / 2)', async () => {
        const { seen, inflight } = await throwingRun(4, tries);
        assert.equal(seen.length, want);
        assert.deepEqual(Array.from(inflight), [0, 0, 0, 0]);
    });
}

test('K-A6: an object tries has its valueOf called exactly once (kept)', async () => {
    let calls = 0;
    const { seen, inflight } = await throwingRun(4, { valueOf() { calls++; return 2; } });
    assert.equal(calls, 1);
    assert.equal(seen.length, 2);
    assert.deepEqual(Array.from(inflight), [0, 0, 0, 0]);
});

test('K-A6: a stateful tries valueOf (first 3, then 0) over 4 endpoints -> 3 attempts (kept)', async () => {
    let calls = 0;
    const { seen, inflight } = await throwingRun(4, { valueOf() { return calls++ === 0 ? 3 : 0; } });
    assert.equal(seen.length, 3);
    assert.equal(new Set(seen).size, 3);
    assert.deepEqual(Array.from(inflight), [0, 0, 0, 0]);
});

for (const tries of [0n, -1n, 1n, 2n ** 31n]) {
    test('K-A6: BigInt tries ' + tries + 'n -> TypeError before any dispatch (kept)', async () => {
        const inflight = new Uint32Array(4);
        const pool = new Pool(new LeastConnBalancer(4, new Uint8Array(4).fill(1), inflight), inflight);
        let n = 0;
        await assert.rejects(pool.run(() => { n++; return 1; }, { tries }), TypeError);
        assert.equal(n, 0, 'nothing dispatched');
        assert.deepEqual(Array.from(inflight), [0, 0, 0, 0]);
    });
}

test('K-A6: run(fn) with no opts and run(fn, null) make one attempt (kept)', async () => {
    for (const o of [undefined, null]) {
        const inflight = new Uint32Array(4);
        const pool = new Pool(new LeastConnBalancer(4, new Uint8Array(4).fill(1), inflight), inflight);
        let n = 0;
        await assert.rejects(pool.run(() => { n++; throw new Error('boom'); }, o), /boom/);
        assert.equal(n, 1);
    }
});

for (const bad of [0, -1, NaN]) {
    test('K-A6: duck balancer whose capacity becomes ' + bad + ' after construction, pick() -1, tries Infinity -> LITE_PICK_NONE (guard)', async () => {
        // tries = "every endpoint" reads capacity per run; at least one attempt must still be made, so the run
        // rejects with the coded error and never with undefined. (Frozen: Infinity counted as 1, the same outcome.)
        const duck = { pick() { return -1; }, capacity: 3, live: 3 };
        const inflight = new Uint32Array(3);
        const pool = new Pool(duck, inflight);
        duck.capacity = bad;
        let n = 0;
        await assert.rejects(pool.run(() => { n++; return 1; }, { tries: Infinity }),
            (e) => e instanceof Error && e.code === 'LITE_PICK_NONE');
        assert.equal(n, 0, 'nothing dispatched');
        assert.deepEqual(Array.from(inflight), [0, 0, 0]);
    });
}

for (const cap of [NaN, -1, 0, 1.5]) {
    test('A6: Pool ctor, duck balancer capacity ' + cap + ' -> RangeError LITE_PICK_ARGUMENT (frozen: constructs)', () => {
        const duck = { pick() { return 0; }, capacity: cap, live: 1 };
        assert.throws(() => new Pool(duck, new Uint32Array(4)),
            (e) => e instanceof RangeError && e.code === 'LITE_PICK_ARGUMENT');
    });
}

test('K-A6: Pool ctor keeps the earlier codes: bad balancer -> LITE_PICK_ARGUMENT, short or wrong inflight -> LITE_PICK_ARRAY (kept)', () => {
    assert.throws(() => new Pool({}, new Uint32Array(4)), (e) => e instanceof TypeError && e.code === 'LITE_PICK_ARGUMENT');
    const bad = { pick() { return 0; }, capacity: -1, live: 1 };
    assert.throws(() => new Pool(bad, [0, 0, 0, 0]), (e) => e.code === 'LITE_PICK_ARRAY');
    const ok = { pick() { return 0; }, capacity: 4, live: 1 };
    assert.throws(() => new Pool(ok, new Uint32Array(2)), (e) => e instanceof RangeError && e.code === 'LITE_PICK_ARRAY');
    assert.doesNotThrow(() => new Pool(ok, new Uint32Array(4)));
    assert.doesNotThrow(() => new Pool(new RoundRobinBalancer(1, U8(1)), new Uint32Array(1)));
});

// ---------------------------------------------------------------------------------------------
// A8. clock() reading with a throwing toString
// ---------------------------------------------------------------------------------------------

test('A8: clock() returns an object with a throwing toString -> LITE_PICK_CLOCK_INVALID, toString called 0 times (frozen: uncoded)', async () => {
    let calls = 0;
    const reading = { toString() { calls++; throw new Error('toString ran'); } };
    const inflight = new Uint32Array(3);
    const pool = new Pool(new LeastConnBalancer(3, new Uint8Array(3).fill(1), inflight), inflight);
    let err;
    let ran = 0;
    try { await pool.run(() => { ran++; return 1; }, { clock: () => reading }); } catch (e) { err = e; }
    assert.ok(err, 'must reject');
    assert.equal(err.code, 'LITE_PICK_CLOCK_INVALID');
    assert.equal(calls, 0);
    assert.equal(ran, 0, 'no dispatch');
    assert.deepEqual(Array.from(inflight), [0, 0, 0]);
});

test('A8: clock() returns Object.create(null) -> LITE_PICK_CLOCK_INVALID (frozen: uncoded TypeError)', async () => {
    const inflight = new Uint32Array(3);
    const pool = new Pool(new LeastConnBalancer(3, new Uint8Array(3).fill(1), inflight), inflight);
    await assert.rejects(pool.run(() => 1, { clock: () => Object.create(null) }), (e) => e.code === 'LITE_PICK_CLOCK_INVALID');
});

test('A8: clock() returns a function with a throwing toString -> LITE_PICK_CLOCK_INVALID, not called', async () => {
    let calls = 0;
    const f = () => { calls++; };
    f.toString = () => { calls++; throw new Error('toString ran'); };
    const inflight = new Uint32Array(3);
    const pool = new Pool(new LeastConnBalancer(3, new Uint8Array(3).fill(1), inflight), inflight);
    await assert.rejects(pool.run(() => 1, { clock: () => f }), (e) => e.code === 'LITE_PICK_CLOCK_INVALID');
    assert.equal(calls, 0);
});

test('K-A8: clock() returning NaN or a string stays LITE_PICK_CLOCK_INVALID and echoes the primitive (kept)', async () => {
    const inflight = new Uint32Array(3);
    const pool = new Pool(new LeastConnBalancer(3, new Uint8Array(3).fill(1), inflight), inflight);
    await assert.rejects(pool.run(() => 1, { clock: () => NaN }),
        (e) => e.code === 'LITE_PICK_CLOCK_INVALID' && e.message.includes('NaN'));
    await assert.rejects(pool.run(() => 1, { clock: () => 'abc' }),
        (e) => e.code === 'LITE_PICK_CLOCK_INVALID' && e.message.includes('abc'));
    assert.deepEqual(Array.from(inflight), [0, 0, 0]);
});
