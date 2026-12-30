/**
 * pickEcosystem/live -- the kernel over lite-worker-pool 1.3.0 (unit LP2), on virtual workers and a virtual clock.
 *
 *   V1 ring      the virtual worker holds RING = 8 jobs, the pool allows 256 slots: slots 8 boots and serves with
 *                a full ring, slots 9 rejects with createVirtualWorkers' own RangeError before anything boots.
 *   V2 ring      a hub that was not told `slots` refuses the 9th job in flight; the first 8 are intact.
 *   T1 teardown  the set is disposed (or the kernel halted) from the FIRST settle of a killed worker, so its other
 *                jobs fail LWP_WORKER_DOWN over a disposed set and their retry is refused: every request is counted
 *                once, none as shed, every table slot and inflight count comes back. Both engines.
 *   T2 teardown  the same books for a plain dispose() / halt() with jobs in flight. Both engines.
 *   R1 respawn   a spawn that throws on a restart: the worker is DOWN (never STARTING for good), the next fleet
 *                tick retries, and it serves again once spawn works. Pool 1.2.0 fails this (stuck STARTING).
 *   R2 respawn   a spawn that never works again ends ESCALATED and DOWN, with no further attempt.
 *   R3 kill      kill twice: one restart. Kill while the restart is STARTING: a second restart, READY at the end.
 *                A start that lasts several fleet ticks, as a real thread's can: still one restart.
 *   R4 dispose   set.dispose() / halt() while a restart is STARTING: respawn rejects LWP_DISPOSED, no worker left.
 *   R5 respawn   the pool's own contract for two overlapping respawn(i) calls: one from a callback of a running respawn(i) shares
 *                its promise; a respawn(i) while STARTING replaces it (the first rejects LWP_WORKER_DOWN).
 *
 * No row may leave an unhandled rejection behind (`watched`). No row awaits a respawn promise: one that never settles
 * must fail an assertion, not hang the file (`outcome`).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as wp from '@zakkster/lite-worker-pool';
import { bootVirtual, flush } from './harness.mjs';
import { createVirtualWorkers } from '../vworker.js';
import { ENGINE_A, ENGINE_B } from '../kernel.js';
import { S_ARRIVED, S_OK, S_FAILED, S_SHED, S_DRAINED, S_REFUSED } from '../stats.js';

const W = 8;
const X = 2;                                       // the worker the restart rows break
const { STARTING, READY, DOWN } = wp.WORKER_STATE;
const liveWorkers = (hub) => hub.slots.filter((t) => t && !t.dead).length;

/** A test that also fails on any unhandled rejection raised while it ran. The timeout is only a backstop (rows take ms). */
function watched(name, body) {
    test(name, { timeout: 20000 }, async () => {
        const seen = [];
        const on = (e) => { seen.push(String((e && e.code) || e)); };
        process.on('unhandledRejection', on);
        try {
            await body();
            await flush();
            await flush();
        } finally {
            process.off('unhandledRejection', on);
        }
        assert.deepEqual(seen, [], 'unhandled rejections');
    });
}

/** Record how `p` settles ('pending' until then), so a row can look at it after a fixed number of flushes. */
function outcome(p) {
    const o = { is: 'pending' };
    p.then(() => { o.is = 'ok'; }, (e) => { o.is = (e && e.code) || String(e); });
    return o;
}

/** Quiet system: booted, every worker eligible, the traffic generator off, nothing in flight. */
async function quiet(config, mode) {
    const s = await bootVirtual(config);
    if (mode === ENGINE_B) s.kernel.setEngine(ENGINE_B);
    await s.run(300);
    s.kernel.traffic.stop();
    for (let j = 0; j < 400 && s.kernel.engine.pending() > 0; j++) await s.run(5);
    assert.equal(s.kernel.engine.pending(), 0, 'quiesced');
    assert.deepEqual(Array.from(s.kernel.balancers.shared.up), new Array(W).fill(1));
    return s;
}

// ---- the virtual worker's ring --------------------------------------------------------------------------

watched('V1 slots 8 boots and serves with a full ring; slots 9 rejects before anything boots', async () => {
    const { kernel: k, hub, run } = await quiet({ slots: 8 });
    const ok0 = k.stats.c[S_OK];
    for (let q = 0; q < 160; q++) k.engine.request(q);
    assert.equal(Math.max(...hub.slots.map((t) => t.count)), 8, 'a worker holds 8 jobs');
    await run(500);
    assert.equal(k.stats.c[S_OK] - ok0, 160);
    assert.equal(k.stats.c[S_FAILED], 0);
    // The message, not only the class: pool 1.2.0 refused 9 slots with a RangeError of its own.
    const ours = (got) => (e) => e instanceof RangeError && e.message === 'createVirtualWorkers: slots must be an integer in [1, 8] (RING), got ' + got;
    await assert.rejects(bootVirtual({ slots: 9 }), ours('9'));
    await assert.rejects(bootVirtual({ slots: 256 }), ours('256'));
    for (const bad of [0, -1, 1.5, NaN, Infinity, '2', null]) assert.throws(() => createVirtualWorkers({ slots: bad }), ours(String(bad)));
    for (let s = 1; s <= 8; s++) createVirtualWorkers({ slots: s });
});

watched('V2 a hub not told `slots`: the 9th job in flight on one worker throws, the first 8 are intact', async () => {
    const hub = createVirtualWorkers();
    const got = [];
    const set = wp.createWorkerSet((x) => x, {
        size: 1, slots: 9, queue: 4, spawn: hub.spawn, now: hub.now,
        onSettle: (i, tag, ok, value) => got.push([tag, ok, value]),
    });
    hub.advance(hub.now() + 10);
    assert.equal(set.state(0), READY);
    for (let q = 0; q < 8; q++) assert.equal(set.post(0, 100 + q, q), true);
    assert.throws(() => set.post(0, 108, 8), (e) => e instanceof RangeError && /already holds RING = 8 jobs/.test(e.message));
    hub.advance(hub.now() + 100);
    assert.deepEqual(got, [0, 1, 2, 3, 4, 5, 6, 7].map((q) => [q, true, 101 + q]));
    set.dispose();
});

// ---- teardown with requests in flight ---------------------------------------------------------------------

/** 96 requests in flight over every worker. Returns the busiest worker and the shed count before the teardown. */
async function load(k) {
    for (let q = 0; q < 96; q++) k.engine.request(Math.imul(q + 1, 0x9e3779b1) >>> 0);
    for (let j = 0; j < 4; j++) await flush();                 // engine B places its jobs in microtasks
    assert.equal(k.engine.pending(), 96);
    let x = 0, busy = 0;
    for (let i = 0; i < W; i++) {
        if (k.set.load(i) > k.set.load(x)) x = i;
        if (k.set.load(i) > 0) busy++;
    }
    assert.ok(k.set.load(x) >= 3 && busy >= 3, 'several jobs on several workers: ' + k.set.load(x) + ' / ' + busy);
    return { x, shed: k.stats.c[S_SHED] };
}

/** Count the placements the disposed set refuses, and every request finished while its table slot is already free. */
function probe(k) {
    const p = { refused: 0, twice: 0 };
    const set = k.set, e = k.engine;
    const post = set.post.bind(set), submit = set.submit.bind(set), fin = e._finishA.bind(e);
    set.post = (i, v, tag) => { const ok = post(i, v, tag); if (!ok && set._disposed) p.refused++; return ok; };
    set.submit = (i, v, o) => { if (set._disposed) p.refused++; return submit(i, v, o); };
    e._finishA = (r, ok) => {
        for (let q = 0; q < e.freeTop; q++) if (e.free[q] === r) p.twice++;
        return fin(r, ok);
    };
    return p;
}

function books(k, hub, shed, p, where) {
    const c = k.stats.c, e = k.engine;
    assert.equal(c[S_ARRIVED], c[S_OK] + c[S_FAILED] + c[S_SHED] + c[S_DRAINED], where + ': every request counted once');
    assert.equal(c[S_SHED], shed, where + ': the teardown is not a shed');
    assert.ok(c[S_FAILED] > 0, where + ': the requests in flight failed');
    assert.equal(e.pending(), 0, where);
    assert.equal(e.pendingB, 0, where);
    assert.equal(e.freeTop, e.R, where);
    assert.equal(new Set(e.free).size, e.R, where + ': the free list holds every slot once');
    assert.deepEqual(Array.from(k.balancers.shared.inflight), new Array(W).fill(0), where);
    if (k.balancers.hasNote) {
        k.balancers.lb.assertConsistent();
        assert.equal(k.balancers.lb.describe().total, 0, where);
    }
    assert.equal(p.twice, 0, where + ': no request finished twice');
    assert.equal(liveWorkers(hub), 0, where);
}

const ENDS = [['dispose', (k) => k.set.dispose()], ['halt', (k) => k.halt()]];
const CONFIGS = [{}, { tries: 4 }, { strategy: 'boundedload' }, { strategy: 'peakewma' }];

watched('T1 engine A: the first settle of a killed worker tears the set down, its other jobs retry into a refusal', async () => {
    for (const config of CONFIGS) for (const [end, stop] of ENDS) for (const when of ['before', 'after']) {
        const where = JSON.stringify(config) + ' ' + end + ' ' + when;
        const { kernel: k, hub, run } = await quiet(config, ENGINE_A);
        const { x, shed } = await load(k);
        const p = probe(k);
        const settle = k.engine.onSettle;
        let downs = 0, after = 0;                                // LWP_WORKER_DOWN settles; those over a disposed set
        k.engine.onSettle = (i, tag, ok, value, code) => {
            if (code === 'LWP_WORKER_DOWN') {
                downs++;
                if (k.set._disposed) after++;
                if (downs === 1 && when === 'before') stop(k);
            }
            settle(i, tag, ok, value, code);
            if (code === 'LWP_WORKER_DOWN' && downs === 1 && when === 'after') stop(k);
        };
        const refusedBefore = k.stats.c[S_REFUSED];
        k.fault(x, 'kill');
        assert.ok(after >= 2, where + ': jobs of the killed worker arrive after dispose: ' + after);
        assert.ok(p.refused >= after, where + ': the path is reached, post() refused ' + p.refused);
        assert.equal(k.stats.c[S_REFUSED] - refusedBefore, p.refused, where);
        books(k, hub, shed, p, where);
        const failed = k.stats.c[S_FAILED];
        await run(200);
        assert.equal(k.stats.c[S_FAILED], failed, where + ': nothing settles later');
        books(k, hub, shed, p, where + ' (later)');
    }
});

watched('T1 engine B: the same teardown, the retries meet a disposed set', async () => {
    for (const config of CONFIGS) for (const [end, stop] of ENDS) {
        const where = JSON.stringify(config) + ' ' + end;
        const { kernel: k, hub, run } = await quiet(config, ENGINE_B);
        const { x, shed } = await load(k);
        const p = probe(k);
        const onResult = k.fleet.onResult.bind(k.fleet);
        let downs = 0;
        k.fleet.onResult = (i, ok, code) => {
            if (code === 'LWP_WORKER_DOWN' && downs++ === 0) stop(k);
            return onResult(i, ok, code);
        };
        k.fault(x, 'kill');
        for (let j = 0; j < 20; j++) await flush();
        assert.ok(downs >= 2, where + ': ' + downs);
        assert.ok(p.refused > 0, where + ': the path is reached, submit() refused ' + p.refused);
        books(k, hub, shed, p, where);
        await run(200);
        books(k, hub, shed, p, where + ' (later)');
    }
});

watched('T2 both engines: a plain dispose() or halt() with jobs in flight keeps the books', async () => {
    for (const mode of [ENGINE_A, ENGINE_B]) for (const config of CONFIGS) for (const [end, stop] of ENDS) {
        const where = 'engine ' + mode + ' ' + JSON.stringify(config) + ' ' + end;
        const { kernel: k, hub, run } = await quiet(config, mode);
        const { shed } = await load(k);
        const p = probe(k);
        const failed = k.stats.c[S_FAILED];
        stop(k);
        for (let j = 0; j < 20; j++) await flush();
        books(k, hub, shed, p, where);
        assert.equal(k.stats.c[S_FAILED] - failed, 96, where + ': all 96 failed');
        if (mode === ENGINE_A) assert.equal(p.refused, 0, where + ': LWP_DISPOSED is final, never retried');
        await run(200);
        books(k, hub, shed, p, where + ' (later)');
    }
});

// ---- restarts --------------------------------------------------------------------------------------------

/** Wrap the set's spawn: every transport of worker X is recorded, and `s.broken` makes its spawn throw. */
function tapSpawn(k) {
    const s = { broken: false, threw: 0, made: 0 };
    const spawn = k.set._spawn;
    k.set._spawn = (spec) => {
        if (spec.index === X) {
            if (s.broken) { s.threw++; throw new Error('no thread'); }
            s.made++;
        }
        return spawn(spec);
    };
    return s;
}

/** Step 1 virtual ms at a time until worker X is in `state` (at most `ms`). */
async function until(k, run, state, ms) {
    for (let j = 0; j < ms && k.set.state(X) !== state; j++) await run(1);
    assert.equal(k.set.state(X), state, 'worker ' + X + ' reaches state ' + state);
}

/** Worker X is back: READY, eligible, serving, its supervisor idle. */
async function serves(k, run, restarts) {
    assert.equal(k.set.state(X), READY);
    assert.equal(k.balancers.shared.up[X], 1, 'eligible');
    assert.equal(k.fleet.restarting[X], 0);
    assert.equal(k.fleet.escalated[X], 0);
    assert.equal(k.fleet.restarts[X], restarts, 'restarts');
    const ok = k.stats.perOk[X];
    await run(300);
    assert.ok(k.stats.perOk[X] > ok, 'serving');
    assert.equal(k.fleet.restarts[X], restarts, 'and no further restart');
    assert.equal(k.stats.c[S_FAILED], 0, 'no request failed');
}

watched('R1 a spawn that throws on a restart leaves the worker DOWN; the fleet retries until it works', async () => {
    const { kernel: k, hub, run } = await bootVirtual();
    await run(500);
    const s = tapSpawn(k);
    s.broken = true;
    k.fault(X, 'kill');
    for (let j = 0; j < 100 && s.threw === 0; j++) await run(1);
    assert.equal(s.threw, 1, 'the first restart threw');
    await flush();
    assert.equal(k.set.state(X), DOWN, 'DOWN, not STARTING for good');
    assert.equal(k.fleet.restarting[X], 0, 'the fleet may try again');
    assert.equal(k.fleet.restarts[X], 0, 'a failed restart is not counted');
    await run(60);
    assert.equal(s.threw, 2, 'the next tick tried again');
    assert.equal(k.set.state(X), DOWN);
    assert.equal(k.balancers.shared.up[X], 0, 'ineligible meanwhile');
    s.broken = false;
    await run(200);
    assert.equal(s.made, 1, 'one worker started');
    await serves(k, run, 1);
    assert.equal(liveWorkers(hub), W);
});

watched('R2 a spawn that never works again: ESCALATED after 5 attempts, DOWN, no further attempt', async () => {
    const { kernel: k, hub, run } = await bootVirtual();
    await run(500);
    const s = tapSpawn(k);
    s.broken = true;
    k.fault(X, 'kill');
    await run(1000);
    assert.equal(s.threw, 5, 'the restart budget');
    assert.equal(k.fleet.escalated[X], 1);
    assert.equal(k.fleet.restarting[X], 0);
    assert.equal(k.set.state(X), DOWN);
    assert.equal(k.balancers.shared.up[X], 0);
    assert.equal(k.stats.c[S_FAILED], 0, 'the others carry the load');
    assert.equal(liveWorkers(hub), W - 1);
});

watched('R3 kill twice is one restart; a kill while the restart is STARTING is one more, and the worker ends READY', async () => {
    {
        const { kernel: k, hub, run } = await bootVirtual();
        await run(500);
        const s = tapSpawn(k);
        k.fault(X, 'kill');
        k.fault(X, 'kill');
        k.fleet.tick(hub.now());
        k.fleet.tick(hub.now());                                 // still DOWN, its restart pending: not a second fault
        await run(300);
        assert.equal(s.made, 1);
        await serves(k, run, 1);
        assert.equal(liveWorkers(hub), W);
    }
    {
        const { kernel: k, hub, run } = await bootVirtual();
        await run(500);
        const s = tapSpawn(k);
        k.fault(X, 'kill');
        await until(k, run, STARTING, 100);
        const first = hub.slots[X];
        k.fault(X, 'kill');
        k.fault(X, 'kill');
        assert.equal(k.set.state(X), DOWN);
        assert.equal(first.dead, true, 'the half-started worker is terminated');
        await flush();
        assert.equal(k.fleet.restarting[X], 0, 'the interrupted restart is over');
        await run(300);
        assert.equal(s.made, 2);
        await serves(k, run, 1);                                 // onRestart counts only the one that completed
        assert.equal(liveWorkers(hub), W);
    }
});

watched('R3 slow start: a restart that stays STARTING over several fleet ticks is still one restart', async () => {
    const { kernel: k, hub, run } = await bootVirtual();
    await run(500);
    const s = tapSpawn(k);
    k.fault(X, 'kill');
    await until(k, run, STARTING, 100);
    hub.slots[X].readyAt += 220;                                 // over four fleet ticks (20 Hz)
    await run(200);
    assert.equal(k.set.state(X), STARTING, 'still starting');
    assert.equal(k.fleet.restarting[X], 1);
    await run(300);
    assert.equal(s.made, 1, 'a slow start is not another fault');
    await serves(k, run, 1);
    assert.equal(liveWorkers(hub), W);
});

watched('R4 dispose() or halt() while a restart is STARTING: respawn rejects LWP_DISPOSED, no worker left alive', async () => {
    for (const [end, stop] of ENDS) {
        const { kernel: k, hub, run } = await bootVirtual();
        await run(500);
        const s = tapSpawn(k);
        const codes = [];
        const respawn = k.set.respawn.bind(k.set);
        k.set.respawn = (i) => { const p = respawn(i); p.then(() => codes.push('ok'), (e) => codes.push(e.code)); return p; };
        k.fault(X, 'kill');
        await until(k, run, STARTING, 100);
        k.traffic.stop();
        stop(k);
        assert.equal(liveWorkers(hub), 0, end + ': every worker terminated');
        await flush();
        assert.deepEqual(codes, ['LWP_DISPOSED'], end);
        assert.equal(k.fleet.restarting[X], 0, end);
        for (let i = 0; i < W; i++) assert.equal(k.set.state(i), DOWN, end);
        await run(1000);                                         // after a bare dispose() the fleet still ticks
        assert.equal(s.made, 1, end + ': nothing is started again');
        assert.equal(liveWorkers(hub), 0, end);
    }
});

watched('R5 respawn(i) twice: shared from a callback of the first, replaced while STARTING', async () => {
    const { kernel: k, hub } = await quiet();                    // from here only the hub advances: no fleet tick
    const s = tapSpawn(k);
    {
        for (let q = 0; q < 64; q++) k.engine.request(q);
        assert.ok(k.set.load(X) > 0);
        const settle = k.engine.onSettle;
        let inner = null;
        k.engine.onSettle = (i, tag, ok, value, code) => {
            if (i === X && !ok && inner === null) inner = k.set.respawn(X);
            settle(i, tag, ok, value, code);
        };
        const outer = k.set.respawn(X);
        k.engine.onSettle = settle;
        assert.ok(inner !== null, 'the callback ran inside respawn()');
        const a = outcome(inner), b = outcome(outer);
        hub.advance(hub.now() + 100);
        await flush();
        await flush();
        assert.deepEqual([a.is, b.is], ['ok', 'ok'], 'both callers are answered');
        assert.equal(inner, outer, 'one promise');
        assert.equal(s.made, 1, 'one worker started');
        assert.equal(k.set.state(X), READY);
    }
    {
        const first = k.set.respawn(X);
        assert.equal(k.set.state(X), STARTING);
        const second = k.set.respawn(X);
        assert.notEqual(first, second);
        const a = outcome(first), b = outcome(second);
        hub.advance(hub.now() + 100);
        await flush();
        await flush();
        assert.deepEqual([a.is, b.is], ['LWP_WORKER_DOWN', 'ok']);
        assert.equal(s.made, 3, 'each started a worker');
        assert.equal(k.set.state(X), READY);
        assert.equal(liveWorkers(hub), W);
    }
});
