/**
 * @zakkster/lite-pick/pool -- diagnostics_channel events (1.1.0, research/1.1.0-kernel-and-api.md 7.2, D7).
 *
 *     node --test test/PoolChannels.test.js
 *
 * Falsifiable assertions:
 *   P1. Where `process.getBuiltinModule` exists (Node >= 20.16 / 22.3), a run publishes one DISPATCH per
 *       attempt `{ pool, endpoint, attempt, key, now }` and one SETTLE per attempt `{ pool, endpoint, attempt,
 *       ok, error, aborted }`, in order; where it does not (Node 18), Pool publishes nothing and still works.
 *   P2. Failover: dispatch 0, settle 0 (ok false, the error), dispatch 1 on a DIFFERENT endpoint, settle 1 ok.
 *   P3. A caller abort mid-flight settles with `aborted: true`.
 *   P4. One reused message object per channel; after publish its references are cleared (no retained Pool or
 *       error); a run started INSIDE a subscriber gets a fresh object, so the outer event stays intact for the
 *       remaining subscribers.
 *   P5. Keyed (`key`) and latency (`now`) runs carry those fields; unsubscribing stops delivery.
 *   P6. A settle nested on the stack gets a fresh message; the outer settle stays intact (M3).
 *   P7. Loading Pool.js calls process.getBuiltinModule exactly once and channel() exactly twice (dispatch, then
 *       settle); a run then publishes 1 dispatch + 1 settle on exactly that pair (fake diagnostics_channel).
 *   P8. All-or-nothing: channel() throwing on the settle name, or a dc without channel(), leaves BOTH channels
 *       off: the import resolves, run() resolves, and neither channel receives a publish.
 *   Controls (must-fail, each on a mutated temp copy of Pool.js, exact failure list): mD doubled builtin call
 *       -> P7 names the getBuiltinModule count; mT per-channel try/catch -> P8 names the dispatch publish count;
 *       mC _chOf null guard removed -> P8 names the failed import; mL channels created lazily on the first run()
 *       -> P7 names the calls after load. The unmutated copy gives [] on the same path.
 */

import { test } from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import dc from 'node:diagnostics_channel';
import { P2cBalancer, ConsistentHashBalancer, PeakEwmaBalancer } from '../Pick.js';
import { Pool, POOL_CHANNEL_DISPATCH, POOL_CHANNEL_SETTLE } from '../Pool.js';

const HAS = typeof process.getBuiltinModule === 'function';
const NO_GBM = HAS ? false : 'process.getBuiltinModule is absent on ' + process.version + ': Pool.js loads node:diagnostics_channel through it, so the real channels are off';
const up = (n) => new Uint8Array(n).fill(1);

/** Subscribe both channels, copying each message; returns { events, raw, stop }. */
function listen() {
    const events = [], raw = [];
    const onD = (m) => { raw.push(m); events.push({ ch: 'dispatch', pool: m.pool, endpoint: m.endpoint, attempt: m.attempt, key: m.key, now: m.now }); };
    const onS = (m) => { raw.push(m); events.push({ ch: 'settle', pool: m.pool, endpoint: m.endpoint, attempt: m.attempt, ok: m.ok, error: m.error, aborted: m.aborted }); };
    dc.subscribe(POOL_CHANNEL_DISPATCH, onD);
    dc.subscribe(POOL_CHANNEL_SETTLE, onS);
    return { events, raw, stop() { dc.unsubscribe(POOL_CHANNEL_DISPATCH, onD); dc.unsubscribe(POOL_CHANNEL_SETTLE, onS); } };
}

test('P1: channel names are the module-prefixed constants', () => {
    assert.equal(POOL_CHANNEL_DISPATCH, 'lite-pick:pool:dispatch');
    assert.equal(POOL_CHANNEL_SETTLE, 'lite-pick:pool:settle');
});

test('P1: one dispatch + one settle per successful run (none where getBuiltinModule is absent)', async () => {
    const inf = new Uint32Array(4), pool = new Pool(new P2cBalancer(4, up(4), inf), inf);
    const l = listen();
    try {
        const out = await pool.run((i) => 'ok:' + i);
        if (!HAS) { assert.equal(l.events.length, 0, 'no channels without process.getBuiltinModule'); return; }
        assert.equal(l.events.length, 2);
        const [d, s] = l.events;
        assert.equal(d.ch, 'dispatch');
        assert.equal(d.pool, pool);
        assert.equal(out, 'ok:' + d.endpoint);
        assert.equal(d.attempt, 0);
        assert.equal(d.key, undefined);
        assert.equal(d.now, undefined);
        assert.deepEqual([s.ch, s.pool, s.endpoint, s.attempt, s.ok, s.error, s.aborted],
            ['settle', pool, d.endpoint, 0, true, undefined, false]);
    } finally { l.stop(); }
});

test('P2: failover publishes dispatch/settle per attempt, the failed one with its error', { skip: NO_GBM }, async () => {
    const inf = new Uint32Array(4), pool = new Pool(new P2cBalancer(4, up(4), inf), inf);
    const boom = new Error('boom');
    const l = listen();
    try {
        let first = -1;
        await pool.run((i) => { if (first < 0) { first = i; throw boom; } return i; }, { tries: 2 });
        assert.deepEqual(l.events.map((e) => e.ch + e.attempt), ['dispatch0', 'settle0', 'dispatch1', 'settle1']);
        assert.equal(l.events[1].ok, false);
        assert.equal(l.events[1].error, boom);
        assert.equal(l.events[1].aborted, false);
        assert.equal(l.events[1].endpoint, first);
        assert.notEqual(l.events[2].endpoint, first, 'the failover went to a distinct endpoint');
        assert.equal(l.events[3].ok, true);
    } finally { l.stop(); }
});

test('P3: a caller abort mid-flight settles with aborted: true', { skip: NO_GBM }, async () => {
    const inf = new Uint32Array(4), pool = new Pool(new P2cBalancer(4, up(4), inf), inf);
    const ac = new AbortController();
    const l = listen();
    try {
        await assert.rejects(pool.run(() => { ac.abort(); throw new Error('cancelled'); }, { signal: ac.signal, tries: 3 }));
        assert.deepEqual(l.events.map((e) => e.ch), ['dispatch', 'settle'], 'no failover after an abort');
        assert.equal(l.events[1].aborted, true);
        assert.equal(l.events[1].ok, false);
    } finally { l.stop(); }
});

test('P4: one reused message per channel, cleared after publish; a nested run gets a fresh one', { skip: NO_GBM }, async () => {
    const inf = new Uint32Array(4), pool = new Pool(new P2cBalancer(4, up(4), inf), inf);
    const l = listen();
    try {
        await pool.run((i) => i);
        await pool.run((i) => i);
        const dMsgs = l.raw.filter((m) => 'key' in m), sMsgs = l.raw.filter((m) => 'ok' in m);
        assert.equal(new Set(dMsgs).size, 1, 'one dispatch message object');
        assert.equal(new Set(sMsgs).size, 1, 'one settle message object');
        assert.equal(dMsgs[0].pool, null, 'no Pool retained after publish');
        assert.equal(sMsgs[0].pool, null);
        assert.equal(sMsgs[0].error, undefined, 'no error retained after publish');
    } finally { l.stop(); }

    // Nested: the FIRST subscriber starts a run synchronously (its dispatch publishes before the run's first
    // await); the SECOND subscriber, still inside the outer publish, must see the OUTER event.
    const inner = new Uint32Array(4), innerPool = new Pool(new P2cBalancer(4, up(4), inner), inner);
    const seen = [];
    let nested = false;
    const first = (m) => { if (m.pool === pool && !nested) { nested = true; innerPool.run((i) => i); } };
    const second = (m) => { seen.push(m.pool); };
    dc.subscribe(POOL_CHANNEL_DISPATCH, first);
    dc.subscribe(POOL_CHANNEL_DISPATCH, second);
    try {
        await pool.run((i) => i);
        await new Promise((r) => setImmediate(r));
        assert.deepEqual(seen, [innerPool, pool], 'inner event first (nested), then the intact outer event');
    } finally {
        dc.unsubscribe(POOL_CHANNEL_DISPATCH, first);
        dc.unsubscribe(POOL_CHANNEL_DISPATCH, second);
    }
});

test('P5: keyed runs carry the key, latency runs carry now; unsubscribe stops delivery', { skip: NO_GBM }, async () => {
    const chInf = new Uint32Array(8), ch = new Pool(new ConsistentHashBalancer(8, up(8), null, 257), chInf);
    const peInf = new Uint32Array(4), pe = new Pool(new PeakEwmaBalancer(4, up(4), peInf, 1e6), peInf);
    let t = 1000;
    const l = listen();
    try {
        await ch.run((i) => i, { key: 0xBEEF });
        await pe.run((i) => { t += 5; return i; }, { clock: () => t });
        assert.equal(l.events[0].key, 0xBEEF);
        assert.equal(l.events[2].now, 1000, 'the clock reading that drove pick(now)');
    } finally { l.stop(); }
    const before = l.events.length;
    await ch.run((i) => i, { key: 1 });
    assert.equal(l.events.length, before, 'nothing delivered after unsubscribe');
    for (let i = 0; i < 8; i++) assert.equal(chInf[i], 0);
});

test('P6 (M3): a settle nested ON THE STACK gets a fresh message; the outer settle stays intact', { skip: NO_GBM }, async () => {
    // Settle-channel analogue of P4, but it must put a SECOND settle on the call stack while the outer one
    // is still publishing -- otherwise `_sDepth` is back to 0 and `_sMsg` is reused with nothing to smear.
    // The inner run's fn therefore throws SYNCHRONOUSLY: `out = await fn(i, signal)` evaluates fn before it
    // suspends, so the throw is caught and `_pubSettleErr` publishes the inner settle WITHOUT a microtask
    // hop -- still inside the first subscriber, inside the outer publish, with `_sDepth === 1`. The guard
    // (`_sDepth === 0 ? _sMsg : fresh`) hands that inner settle a FRESH object. The M3 mutant (`const m =
    // _sMsg` always) instead overwrites the shared object with the inner pool=innerPool, ok=false, then its
    // finally nulls `pool`, so the SECOND subscriber's view of the OUTER settle is smeared to pool=null,
    // ok=false. We assert on the entry whose pool === the outer pool, which arrives AFTER the nested one.
    const inf = new Uint32Array(4), pool = new Pool(new P2cBalancer(4, up(4), inf), inf);
    const inner = new Uint32Array(4), innerPool = new Pool(new P2cBalancer(4, up(4), inner), inner);
    const seen = [];
    let nested = false, innerSeenOk = null;
    const first = (m) => {
        if (m.pool === pool && !nested) {
            nested = true;
            innerPool.run(() => { throw new Error('sync'); }).catch(() => {});
        } else if (m.pool === innerPool) {
            innerSeenOk = m.ok;
        }
    };
    const second = (m) => { seen.push({ outer: m.pool === pool, inner: m.pool === innerPool, pool: m.pool, endpoint: m.endpoint, ok: m.ok, aborted: m.aborted }); };
    dc.subscribe(POOL_CHANNEL_SETTLE, first);
    dc.subscribe(POOL_CHANNEL_SETTLE, second);
    try {
        const out = await pool.run((i) => 'ok:' + i);
        await new Promise((r) => setImmediate(r));
        // The nested inner settle fired synchronously, so it is seen FIRST; the outer settle second.
        assert.equal(seen.length, 2, 'both the nested inner settle and the outer settle reached the 2nd subscriber');
        assert.ok(seen[0].inner && !seen[0].outer, 'the nested inner settle arrives first, on the stack');
        assert.equal(seen[0].ok, false, 'the inner run threw synchronously');
        assert.equal(innerSeenOk, false, 'the first subscriber also saw the inner settle as a failure');
        const outer = seen[1];
        assert.ok(outer.outer, 'the second entry is the outer settle, not smeared to pool=null by the nested run');
        assert.equal(outer.pool, pool);
        assert.equal(out, 'ok:' + outer.endpoint);
        assert.equal(outer.ok, true, 'the outer settle still reports success (M3 smears it to false)');
        assert.equal(outer.aborted, false);
        for (let i = 0; i < 4; i++) assert.equal(inf[i], 0, 'outer inflight net-zero');
        for (let i = 0; i < 4; i++) assert.equal(inner[i], 0, 'inner inflight net-zero');
    } finally {
        dc.unsubscribe(POOL_CHANNEL_SETTLE, first);
        dc.unsubscribe(POOL_CHANNEL_SETTLE, second);
    }
});

// ---- P7 / P8: channel LOADING (fake diagnostics_channel; runs on every lane, no skip) ----

const POOL_SRC = readFileSync(new URL('../Pool.js', import.meta.url), 'utf8');
const PICK_PATH = new URL('../Pick.js', import.meta.url);

/**
 * Import a FRESH copy of Pool.js (optionally mutated source) in its own temp dir, with process.getBuiltinModule
 * stubbed for the duration of the import AND the run (restored in finally): it counts calls and returns a fake dc whose channel objects
 * record publishes by channel name. mode: 'ok' | 'throwSettle' (channel() throws for the settle name) |
 * 'noChannel' (the dc has no channel function). Returns the observations; the real dc is never touched.
 */
async function loadFresh(src, mode) {
    const tmp = mkdtempSync(join(tmpdir(), 'pick-p7-'));
    const gbm = [], chan = [], pubs = {}, kinds = {};
    pubs[POOL_CHANNEL_DISPATCH] = 0; pubs[POOL_CHANNEL_SETTLE] = 0;
    kinds[POOL_CHANNEL_DISPATCH] = []; kinds[POOL_CHANNEL_SETTLE] = [];
    const fake = mode === 'noChannel' ? {} : {
        channel(name) {
            chan.push(name);
            if (mode === 'throwSettle' && name === POOL_CHANNEL_SETTLE) throw new Error('no settle channel');
            // The message object is reused and cleared after publish: record its kind NOW. Only the settle message
            // carries `ok`; only the dispatch message carries `key`.
            return { hasSubscribers: true, publish(m) { pubs[name]++; kinds[name].push('ok' in m ? 'settle' : 'dispatch'); } };
        },
    };
    const had = Object.getOwnPropertyDescriptor(process, 'getBuiltinModule');
    const obs = { gbm, chan, pubs, kinds, importErr: null, mod: null, pick: null };
    try {
        writeFileSync(join(tmp, 'package.json'), '{"type":"module"}');
        writeFileSync(join(tmp, 'Pool.js'), src);
        copyFileSync(PICK_PATH, join(tmp, 'Pick.js'));
        Object.defineProperty(process, 'getBuiltinModule', {
            configurable: true, writable: true, enumerable: had ? had.enumerable : false,
            value: (id) => { gbm.push(id); return fake; },
        });
        try {
            obs.mod = await import(pathToFileURL(join(tmp, 'Pool.js')).href);
            obs.pick = await import(pathToFileURL(join(tmp, 'Pick.js')).href);
        } catch (e) { obs.importErr = e; }
        obs.gbmLoad = gbm.length; obs.chanLoad = chan.length;
        if (obs.mod !== null) {
            obs.inf = new Uint32Array(4);
            obs.pool = new obs.mod.Pool(new obs.pick.P2cBalancer(4, up(4), obs.inf), obs.inf);
            try { obs.out = await obs.pool.run(() => 'v'); obs.runOk = true; } catch (e) { obs.runOk = false; obs.runErr = e; }
        }
    } finally {
        if (had) Object.defineProperty(process, 'getBuiltinModule', had); else delete process.getBuiltinModule;
        rmSync(tmp, { recursive: true, force: true });
    }
    return obs;
}

/** PURE verdict for P7: failure strings, [] = pass. */
function verdictP7(o) {
    if (o.importErr !== null) return ['import failed: ' + o.importErr.name];
    const f = [];
    if (o.gbmLoad !== o.gbm.length || o.chanLoad !== o.chan.length) f.push('calls after load: getBuiltinModule +' + (o.gbm.length - o.gbmLoad) + ', channel +' + (o.chan.length - o.chanLoad));
    if (o.gbm.length !== 1) f.push('getBuiltinModule calls: ' + o.gbm.length);
    else if (o.gbm[0] !== 'node:diagnostics_channel') f.push('getBuiltinModule arg: ' + o.gbm[0]);
    if (o.chan.length !== 2 || o.chan[0] !== POOL_CHANNEL_DISPATCH || o.chan[1] !== POOL_CHANNEL_SETTLE) f.push('channel calls: ' + o.chan.join(','));
    if (!o.runOk) f.push('run rejected');
    if (o.pubs[POOL_CHANNEL_DISPATCH] !== 1) f.push('dispatch publishes: ' + o.pubs[POOL_CHANNEL_DISPATCH]);
    if (o.pubs[POOL_CHANNEL_SETTLE] !== 1) f.push('settle publishes: ' + o.pubs[POOL_CHANNEL_SETTLE]);
    for (const k of o.kinds[POOL_CHANNEL_DISPATCH]) if (k !== 'dispatch') f.push('dispatch channel got: ' + k);
    for (const k of o.kinds[POOL_CHANNEL_SETTLE]) if (k !== 'settle') f.push('settle channel got: ' + k);
    return f;
}

/** PURE verdict for P8 (all-or-nothing): the module loads, run() resolves with fn's value, 0 publishes on BOTH. */
function verdictP8(o) {
    if (o.importErr !== null) return ['import failed: ' + o.importErr.name];
    const f = [];
    if (o.gbmLoad !== o.gbm.length || o.chanLoad !== o.chan.length) f.push('calls after load: getBuiltinModule +' + (o.gbm.length - o.gbmLoad) + ', channel +' + (o.chan.length - o.chanLoad));
    if (!o.runOk) f.push('run rejected');
    else if (o.out !== 'v') f.push('run value: ' + String(o.out));
    if (o.pubs[POOL_CHANNEL_DISPATCH] !== 0) f.push('dispatch publishes: ' + o.pubs[POOL_CHANNEL_DISPATCH]);
    if (o.pubs[POOL_CHANNEL_SETTLE] !== 0) f.push('settle publishes: ' + o.pubs[POOL_CHANNEL_SETTLE]);
    return f;
}

/** Replace `needle` (must occur exactly once) with `rep` in Pool.js source. */
function mutate(needle, rep) {
    assert.equal(POOL_SRC.split(needle).length - 1, 1, 'mutation needle matches exactly once');
    return POOL_SRC.replace(needle, () => rep);
}

const N_GBM = "const dc = process.getBuiltinModule('node:diagnostics_channel');";
const N_RET = 'return { dispatch: dc.channel(POOL_CHANNEL_DISPATCH), settle: dc.channel(POOL_CHANNEL_SETTLE) };';
const N_GUARD = '    if (ch === null) return null;\n';

test('P7: loading Pool.js = 1 getBuiltinModule call, 2 channel() calls (dispatch, settle); a run publishes 1 + 1', async () => {
    const o = await loadFresh(POOL_SRC, 'ok');
    assert.deepEqual(verdictP7(o), []);
    assert.deepEqual(o.gbm, ['node:diagnostics_channel']);
    assert.deepEqual(o.chan, [POOL_CHANNEL_DISPATCH, POOL_CHANNEL_SETTLE]);
});

test('P8: channel() throwing on the settle name leaves BOTH channels off; run() still resolves', async () => {
    const o = await loadFresh(POOL_SRC, 'throwSettle');
    assert.deepEqual(o.chan, [POOL_CHANNEL_DISPATCH, POOL_CHANNEL_SETTLE], 'dispatch was created before the throw');
    assert.deepEqual(verdictP8(o), []);
    assert.equal(o.out, 'v');
});

test('P8: a dc without channel() leaves both channels off; run() still resolves', async () => {
    const o = await loadFresh(POOL_SRC, 'noChannel');
    assert.deepEqual(o.chan, []);
    assert.deepEqual(verdictP8(o), []);
});

test('P7/P8 control for the controls: the unmutated copy passes through the same code path', async () => {
    assert.deepEqual(verdictP7(await loadFresh(mutate(N_GBM, N_GBM), 'ok')), []);
    assert.deepEqual(verdictP8(await loadFresh(mutate(N_GBM, N_GBM), 'throwSettle')), []);
});

test('P7 control mD: a doubled getBuiltinModule call is caught (names the count, nothing else)', async () => {
    const src = mutate(N_GBM, "process.getBuiltinModule('node:diagnostics_channel'); " + N_GBM);
    assert.deepEqual(verdictP7(await loadFresh(src, 'ok')), ['getBuiltinModule calls: 2']);
});

test('P8 control mT: per-channel try/catch (dispatch survives the settle throw) is caught', async () => {
    const src = mutate(N_RET, 'let a = null, b = null; try { a = dc.channel(POOL_CHANNEL_DISPATCH); } catch {} '
        + 'try { b = dc.channel(POOL_CHANNEL_SETTLE); } catch {} return { dispatch: a, settle: b };');
    assert.deepEqual(verdictP8(await loadFresh(src, 'throwSettle')), ['dispatch publishes: 1']);
});

test('P8 control mC: the _chOf null guard removed fails the import', async () => {
    const src = mutate(N_GUARD, '');
    assert.deepEqual(verdictP8(await loadFresh(src, 'throwSettle')), ['import failed: TypeError']);
});

const N_CH3 = "const _ch = /* @__PURE__ */ _channels();\nconst _chDispatch = /* @__PURE__ */ _chOf(_ch, false);\nconst _chSettle = /* @__PURE__ */ _chOf(_ch, true);\n";
const N_RUN = '    async run(fn, opts) {\n';
test('P7 control mL: channels created lazily on the first run() are caught (names the calls after load, nothing else)', async () => {
    assert.equal(POOL_SRC.split(N_RUN).length - 1, 1, 'mL: the run needle matches exactly once');
    const src = mutate(N_CH3, 'let _ch = null;\nlet _chDispatch = null;\nlet _chSettle = null;\n')
        .replace(N_RUN, () => N_RUN + '        if (_ch === null) { _ch = _channels(); _chDispatch = _chOf(_ch, false); _chSettle = _chOf(_ch, true); }\n');
    assert.deepEqual(verdictP7(await loadFresh(src, 'ok')), ['calls after load: getBuiltinModule +1, channel +2']);
});

// T3 / T4 controls.
const N_CH_OF = '_chOf(_ch, false);\nconst _chSettle = /* @__PURE__ */ _chOf(_ch, true);';
test('P8 control mR: channel creation retried on a later run() while the channels are off is caught', async () => {
    // Channels are still created at load (lets, not consts); run() retries when they are off.
    assert.equal(POOL_SRC.split(N_RUN).length - 1, 1, 'mR: the run needle matches exactly once');
    const src = mutate(N_CH3, 'let _ch = /* @__PURE__ */ _channels();\nlet _chDispatch = /* @__PURE__ */ _chOf(_ch, false);\nlet _chSettle = /* @__PURE__ */ _chOf(_ch, true);\n')
        .replace(N_RUN, () => N_RUN + '        if (_ch === null) { _ch = _channels(); _chDispatch = _chOf(_ch, false); _chSettle = _chOf(_ch, true); }\n');
    // noChannel: retry calls getBuiltinModule once, finds no channel(), creates none.
    assert.deepEqual(verdictP8(await loadFresh(src, 'noChannel')), ['calls after load: getBuiltinModule +1, channel +0']);
    // throwSettle: the retry calls getBuiltinModule once and channel() twice (dispatch, then the throwing settle).
    assert.deepEqual(verdictP8(await loadFresh(src, 'throwSettle')), ['calls after load: getBuiltinModule +1, channel +2']);
});

test('P7 control mW: a swapped dispatch / settle pair is caught', async () => {
    const src = mutate(N_CH_OF, '_chOf(_ch, true);\nconst _chSettle = /* @__PURE__ */ _chOf(_ch, false);');
    assert.deepEqual(verdictP7(await loadFresh(src, 'ok')),
        ['dispatch channel got: settle', 'settle channel got: dispatch']);
});
