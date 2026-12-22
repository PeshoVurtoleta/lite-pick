/**
 * @zakkster/lite-pick -- NGINX-docs simulations (REPORTED tier, gates nothing).
 *
 *     node benchmark/NginxDocs.mjs            (spec sizes; NGINX_SHORT=1 for a tiny smoke run)
 *
 * An in-repo seeded discrete-tick simulation. A MODEL, not NGINX and not real processes: it measures what
 * lite-pick's balancers decide on the counters they are given, nothing about any other server's speed.
 * Every random draw comes from lite-pick's exported `Prng` (seeded); no Math.random, no Date in the tables.
 *
 *   A  several workers, stale in-flight counters: 8 FIFO backends, 4 dispatching workers, views exact /
 *      per-worker / snapshot-1 / snapshot-10, strategies RoundRobin / LeastConn / LeastConn random ties / P2C.
 *   B  slow start: B1 SmoothWRR share of a ramped node 0; B2 SED closed loop share of node 0.
 *   C  SED / NQ / LeastConn / SmoothWRR shares and latency at low load with mixed weights [1,1,1,1,4,4,4,4].
 *
 * Self-checks throw on failure (conservation of in-flight counts, valid picks). Output after the first
 * (provenance) line is deterministic: two runs must be byte-identical.
 */

import os from 'node:os';
import {
    RoundRobinBalancer, LeastConnBalancer, P2cBalancer, SedBalancer, NqBalancer, SmoothWRRBalancer, Prng,
} from '../Pick.js';

const SHORT = process.env.NGINX_SHORT === '1';
const K = SHORT ? 0.01 : 1; // tick-count scale (smoke only)
const sz = (n) => Math.max(10, Math.round(n * K));
const SEEDS = [1, 2, 3, 4, 5];
const U32 = 4294967296;
const CAP = 4096; // per-backend FIFO ring capacity (power of two)

const uni = (rng) => rng.next() / U32; // uniform in (0, 1)
const median5 = (a) => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
const f2 = (x) => x.toFixed(2);
const rng = (a) => f2(Math.min(...a)) + ".." + f2(Math.max(...a));
const fail = (m) => { throw new Error('NginxDocs self-check: ' + m); };

/** Knuth Poisson on Prng draws. */
function poisson(r, L) {
    let k = 0, p = 1;
    do { k++; p *= uni(r); } while (p > L);
    return k - 1;
}

const mkEl = (n) => { const e = new Uint8Array(n); e.fill(1); return e; };

// ---------------------------------------------------------------- A

const A_N = 8, A_W = 4, A_MU = 0.5, A_RHO = 0.9, A_LAMBDA = A_RHO * A_N * A_MU; // 3.6
const A_VIEWS = ['exact', 'per-worker', 'snapshot-1', 'snapshot-10'];
const A_STRATS = ['RoundRobin', 'LeastConn', 'LeastConn-random', 'P2C'];

function makeA(strat, w, seed, view) {
    const s = seed * 100 + w;
    if (strat === 'RoundRobin') return new RoundRobinBalancer(A_N, mkEl(A_N));
    if (strat === 'LeastConn') return new LeastConnBalancer(A_N, mkEl(A_N), view);
    if (strat === 'LeastConn-random') return new LeastConnBalancer(A_N, mkEl(A_N), view, { ties: 'random', seed: s });
    return new P2cBalancer(A_N, mkEl(A_N), view, s);
}

function runA(viewName, strat, seed, warm, meas) {
    const rA = new Prng(seed * 1000 + 1), rW = new Prng(seed * 1000 + 2), rC = new Prng(seed * 1000 + 3);
    const L = Math.exp(-A_LAMBDA);
    const tru = new Uint32Array(A_N);
    const local = [];
    for (let w = 0; w < A_W; w++) local.push(new Uint32Array(A_N));
    const snap = new Uint32Array(A_N);
    const period = viewName === 'snapshot-1' ? 1 : 10;
    const ring = new Int32Array(A_N * CAP), head = new Int32Array(A_N), cnt = new Int32Array(A_N);
    const outW = new Float64Array(A_W); // independent per-worker outstanding
    const bal = [];
    for (let w = 0; w < A_W; w++) {
        const view = viewName === 'exact' ? tru : viewName === 'per-worker' ? local[w] : snap;
        bal.push(makeA(strat, w, seed, view));
    }
    const hist = new Uint32Array(CAP + 1);
    let dispatched = 0, completed = 0, sumInflight = 0;
    const total = warm + meas;
    for (let t = 0; t < total; t++) {
        for (let b = 0; b < A_N; b++) {
            const u = uni(rC); // drawn every tick for every backend: common random numbers across strategies
            if (cnt[b] > 0 && u < A_MU) {
                const w = ring[b * CAP + head[b]];
                head[b] = (head[b] + 1) & (CAP - 1);
                cnt[b]--; tru[b]--; local[w][b]--; outW[w]--; completed++;
            }
        }
        if (viewName === 'snapshot-1' || viewName === 'snapshot-10') {
            if (t % period === 0) snap.set(tru);
        }
        const n = poisson(rA, L);
        for (let i = 0; i < n; i++) {
            const w = (rW.next() / U32 * A_W) | 0;
            const b = bal[w].pick();
            if (!(b >= 0 && b < A_N)) fail('invalid pick ' + b);
            if (cnt[b] >= CAP) fail('ring overflow (fail closed)');
            ring[b * CAP + ((head[b] + cnt[b]) & (CAP - 1))] = w;
            cnt[b]++; tru[b]++; local[w][b]++; outW[w]++; dispatched++;
        }
        if (t >= warm) {
            let mx = 0, sum = 0;
            for (let b = 0; b < A_N; b++) { const q = tru[b]; sum += q; if (q > mx) mx = q; }
            hist[mx]++; sumInflight += sum;
        }
    }
    let st = 0;
    for (let b = 0; b < A_N; b++) st += tru[b];
    if (st !== dispatched - completed) fail('sum(true) != dispatched - completed');
    for (let w = 0; w < A_W; w++) {
        let sl = 0;
        for (let b = 0; b < A_N; b++) sl += local[w][b];
        if (sl !== outW[w]) fail('sum(local[' + w + ']) != outstanding');
    }
    // independent oracle: count worker ids physically present in the FIFO rings, compare to sum(local[w])
    const inRing = new Float64Array(A_W);
    for (let b = 0; b < A_N; b++) {
        for (let k = 0; k < cnt[b]; k++) inRing[ring[b * CAP + ((head[b] + k) & (CAP - 1))]]++;
    }
    for (let w = 0; w < A_W; w++) {
        let sl = 0;
        for (let b = 0; b < A_N; b++) sl += local[w][b];
        if (inRing[w] !== sl) fail('ring entries of worker ' + w + ' != sum(local[' + w + '])');
    }
    // p99 of maxQ: smallest v with cumulative count >= 99% of the measured ticks
    let cum = 0, p99 = 0;
    for (let v = 0; v <= CAP; v++) { cum += hist[v]; if (cum * 100 >= 99 * meas) { p99 = v; break; } }
    return { p99, lat: sumInflight / meas / A_LAMBDA };
}

function sectionA() {
    const warm = sz(5000), meas = sz(100000);
    console.log('');
    console.log('== A: several workers, stale in-flight counters (N=8, W=4, mu=0.5, rho=0.9, lambda=3.6) ==');
    console.log('warm-up ' + warm + ' ticks, measure ' + meas + ' ticks, seeds 1..5; p99 = p99 of maxQ over ticks');
    console.log('view | strategy | p99 maxQ (5 seeds) | median | mean latency ticks (5 seeds) | median');
    for (const v of A_VIEWS) for (const s of A_STRATS) {
        const p = [], l = [];
        for (const seed of SEEDS) { const r = runA(v, s, seed, warm, meas); p.push(r.p99); l.push(r.lat); }
        console.log(v + ' | ' + s + ' | ' + p.join(',') + ' | ' + median5(p) + ' | ' +
            l.map(f2).join(',') + ' | ' + f2(median5(l)));
    }
}

// ---------------------------------------------------------------- B1

function sectionB1() {
    console.log('');
    console.log('== B1: SmoothWRR slow start, N=8, 10000 picks after setWeight(0, w); full share 12.50% ==');
    console.log('scale | f | node0 weight | node0 share %');
    const picks = 10000;
    for (const scale of [1, 100]) for (const f of [0.1, 0.25, 0.5, 1.0]) {
        const wts = new Uint32Array(8); wts.fill(scale);
        const bal = new SmoothWRRBalancer(8, mkEl(8), wts);
        const w0 = Math.max(1, Math.round(scale * f));
        bal.setWeight(0, w0);
        let c = 0;
        for (let i = 0; i < picks; i++) {
            const p = bal.pick();
            if (!(p >= 0 && p < 8)) fail('B1 invalid pick');
            if (p === 0) c++;
        }
        console.log('x' + scale + ' | ' + f + ' | ' + w0 + ' | ' + f2(c * 100 / picks));
    }
}

// ---------------------------------------------------------------- closed loop (B2, C)

/** One dispatcher, exact counters, FIFO-less servers completing with probability mu[i] per tick. */
function closedLoop(n, mu, lambda, mk, seed, warm, meas) {
    const rA = new Prng(seed * 1000 + 11), rC = new Prng(seed * 1000 + 13);
    const L = Math.exp(-lambda);
    const inflight = new Uint32Array(n);
    const bal = mk(inflight);
    const picks = new Float64Array(n);
    let sumInflight = 0, tot = 0;
    for (let t = 0; t < warm + meas; t++) {
        for (let b = 0; b < n; b++) {
            const u = uni(rC);
            if (inflight[b] > 0 && u < mu[b]) inflight[b]--;
        }
        const k = poisson(rA, L);
        for (let i = 0; i < k; i++) {
            const b = bal.pick();
            if (!(b >= 0 && b < n)) fail('closed loop invalid pick ' + b);
            inflight[b]++;
            if (t >= warm) { picks[b]++; tot++; }
        }
        if (t >= warm) { let s = 0; for (let b = 0; b < n; b++) s += inflight[b]; sumInflight += s; }
    }
    return { picks, tot, lat: sumInflight / meas / lambda };
}

function sectionB2() {
    const warm = sz(5000), meas = sz(50000);
    console.log('');
    console.log('== B2: SED slow start, closed loop, N=8, mu=0.5 all, rho=0.5 (lambda=2.0); full share 12.50% ==');
    console.log('warm-up ' + warm + ' ticks, measure ' + meas + ' ticks, seeds 1..5');
    console.log('scale | f | node0 weight | node0 share % (5 seeds) | median | range');
    const mu = new Float64Array(8); mu.fill(0.5);
    for (const scale of [1, 100]) for (const f of [0.1, 0.25, 0.5, 1.0]) {
        const w0 = Math.max(1, Math.round(scale * f));
        const sh = [];
        for (const seed of SEEDS) {
            const wts = new Uint32Array(8); wts.fill(scale); wts[0] = w0;
            const r = closedLoop(8, mu, 2.0, (inf) => new SedBalancer(8, mkEl(8), inf, wts), seed, warm, meas);
            sh.push(r.picks[0] * 100 / r.tot);
        }
        console.log('x' + scale + ' | ' + f + ' | ' + w0 + ' | ' + sh.map(f2).join(',') + ' | ' +
            f2(median5(sh)) + ' | ' + rng(sh));
    }
}

// ---------------------------------------------------------------- C

function sectionC() {
    const warm = sz(5000), meas = sz(100000);
    const weights = Uint32Array.from([1, 1, 1, 1, 4, 4, 4, 4]);
    const mu = new Float64Array(8);
    for (let i = 0; i < 8; i++) mu[i] = 0.1 * weights[i];
    const strats = {
        SED: (inf) => new SedBalancer(8, mkEl(8), inf, weights),
        NQ: (inf) => new NqBalancer(8, mkEl(8), inf, weights),
        LeastConn: (inf) => new LeastConnBalancer(8, mkEl(8), inf),
        SmoothWRR: () => new SmoothWRRBalancer(8, mkEl(8), weights),
    };
    console.log('');
    console.log('== C: low load, weights [1,1,1,1,4,4,4,4], mu_i = 0.1 * w_i (capacity 2.0), single dispatcher ==');
    console.log('warm-up ' + warm + ' ticks, measure ' + meas + ' ticks, seeds 1..5; target shares 20% / 80%');
    console.log('rho | strategy | w1 group % median | range | w4 group % median | range | ' +
        'latency ticks median | range');
    for (const rho of [0.1, 0.5, 0.9]) for (const name of Object.keys(strats)) {
        const g1 = [], g4 = [], lat = [];
        for (const seed of SEEDS) {
            const r = closedLoop(8, mu, rho * 2.0, strats[name], seed, warm, meas);
            const a = r.picks[0] + r.picks[1] + r.picks[2] + r.picks[3];
            g1.push(a * 100 / r.tot); g4.push((r.tot - a) * 100 / r.tot); lat.push(r.lat);
        }
        console.log(rho + ' | ' + name + ' | ' + f2(median5(g1)) + ' | ' + rng(g1) + ' | ' + f2(median5(g4)) + ' | ' +
            rng(g4) + ' | ' + f2(median5(lat)) + ' | ' + rng(lat));
    }
}

console.log('provenance: node ' + process.version + ' load1 ' + os.loadavg()[0].toFixed(2) + ' ' +
    new Date().toISOString() + (SHORT ? ' SHORT-MODE' : ''));
sectionA();
sectionB1();
sectionB2();
sectionC();
