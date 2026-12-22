# Which strategy? -- the lite-pick decision guide

`@zakkster/lite-pick` ships **ten** selection strategies. They are not ranked; each wins a different
job. This guide is how you CHOOSE one. It is deliberately distinct from [RECIPES.md](./RECIPES.md),
which shows how to WIRE a chosen strategy (dispatch/settle counters, health, the `/pool` layer).

Every strategy shares the same contract: a hot `pick()` returning an endpoint **index** over a fixed
pool, **fail-closed** (`PICK_NONE` = -1 when nothing is pickable, never a dead pick), reading a
**read-only eligibility bitmap** it never writes -- flipped only through `setEligible` (the sole
supported writer, which keeps the cached `live` exact; a direct byte write desyncs it), and each
balancer has its own eligibility array.

`pick()` **allocates 0 B/op** (PerfGate scavenge counting) and **retains 0 B/op** (torture) in the
steady state. The strategies that take a **number argument** on the hot path --
`PeakEWMA.pick(now)` / `recordRtt(..., now)` with a realistic nanosecond clock, and
`ConsistentHash`/`BoundedLoad.pick(keyHash)` with a key `>= 2^31` -- box that argument into a ~16 B
transient `HeapNumber` when the call is not inlined (transient, does not retain, does not force a
major GC); V8's small-integer range is below 2^31 on stock 64-bit Node and below 2^30 on
pointer-compressed builds such as Chrome/Electron. Since 1.1.0 each has a ZERO-BOX sibling that reads
the number from a caller-owned typed-array slot -- `pickFrom(buf, i)` and `recordRttFrom(i, buf, j)`
-- gated at 0 B/op even with V8 inlining switched off.

## The one question that splits everything: what fixes the primary choice?

```
Is routing decided by a KEY (same key -> same backend, for cache/session affinity)?
|
+-- YES -> you want a CONSISTENT HASH.
|          |
|          +-- Do a few hot keys overload one backend?
|          |     NO  -> ConsistentHash   (sticky, minimal disruption, O(1))
|          |     YES -> BoundedLoad       (sticky + an occupancy cap that overflows a hotspot, O(1))
|
+-- NO -> the choice is by LOAD / LATENCY / WEIGHT, not a key.
          |
          +-- Do you have a LATENCY signal (rtt) and want to steer around a slow-but-up node?
          |     YES -> PeakEWMA           (latency-aware power-of-two-choices, O(1))
          |
          +-- Do you have live IN-FLIGHT counts (a closed dispatch/settle loop)?
          |     |
          |     +-- Want the EXACT least-loaded, and O(cap) is fine (dozens-hundreds of nodes)?
          |     |     unweighted        -> LeastConn   (exact fewest-in-flight, O(cap))
          |     |     weighted          -> SED         (minimizes (inflight+1)/weight, O(cap))
          |     |     worker pool (idle-first) -> NQ    (never-queue: idle node first, else SED, O(cap))
          |     |
          |     +-- Want O(1) at very large pools and can accept a tiny balance gap?
          |           -> P2C              (power-of-two-choices, the ln ln n ceiling, O(1))
          |
          +-- No load signal -- just spread by a fixed WEIGHT (or evenly)?
                |
                +-- Equal weight, simple rotation      -> RoundRobin   (O(1) amortized)
                +-- Weighted, want SMOOTH low-variance  -> SmoothWRR    (deterministic, O(cap))
                +-- Weighted, want STATELESS O(1) at scale -> WeightedRandom (alias table, O(1))
```

## The table

| Strategy | Decides by | Bound / pick | State the balancer owns | Wins when |
| --- | --- | --- | --- | --- |
| **RoundRobin** | rotation | O(1) amortized | a cursor | equal weight, no load signal, simplest fair spread |
| **SmoothWRR** | fixed weight | O(cap) | smoothing accumulators (`_current`) | weighted **and** you want deterministic, smooth, low-variance interleaving |
| **WeightedRandom** | fixed weight | **O(1)** | a Vose alias table (`_prob`/`_alias`) | weighted at **very large** pools where SmoothWRR's O(cap) scan hurts; can accept sampling variance |
| **P2C** | in-flight load | **O(1)** | just a PRNG | O(1) load-balancing at scale; the `ln ln n` peak ceiling, a tiny gap vs exact |
| **LeastConn** | in-flight load | O(cap) | none (reads live) | the **exact** least-loaded in a feedback loop; dozens-hundreds of nodes |
| **SED** | (inflight+1)/weight | O(cap) | none (reads live) | **weighted** exact least-loaded (load settles proportional to weight) |
| **NQ** | idle-first, else SED | O(cap) | none (reads live) | **worker pools** -- never queue while a server is idle |
| **PeakEWMA** | (inflight+1) x decayed rtt | **O(1)** | EWMA rtt state (`_ewma`/`_stamp`/`_sampled`) | you have latency and want to steer around a **slow-but-up** node |
| **ConsistentHash** | key hash (Maglev) | **O(1)** | a Maglev lookup table | **sticky** cache/session affinity; minimal disruption on scale events (~1/N keys move) |
| **BoundedLoad** | key hash + occupancy cap | **O(1)** | Maglev table + a running `_total` | sticky routing **and** a few hot keys would otherwise overload one backend |

> **Tie-fairness caveat (measured, 1.2.0).** The default rotating cursor leaves a small positional tie bias
> under **mixed weights**. In-repo seeded simulation, weights `[1,1,1,1,4,4,4,4]`, rate = weight, load 0.9:
> SED is the WORST -- its weight-1 group took 3.66 / 3.49 / 3.31 / 3.14 % (about 17% relative, first vs last);
> NQ and LeastConn skew about 1% relative (0.16-0.18 pp). The bias follows position and vanishes for
> interleaved layouts. (The 2026-10-05 audit's "Rotating ties leave a positional bias in NQ. ... LeastConn and SED are fair." was wrong about LeastConn and SED.) Use `ties: 'random'` when exact tie
> fairness matters: `new SedBalancer(cap, el, inflight, weights, { ties: 'random', seed })` picks uniformly (up to the 2^-32 draw grid; max abs error ~5e-10 at k = 128)
> among tied minima (opt-in; it costs time -- measured 2026-12-08, cap 64, `'random'` vs the default `'rotate'`,
> median of 10 rounds: LeastConn ~1.1-2.8x, SED ~1.2-2.1x, NQ 1.24x all-busy, about equal all-idle, up to ~9.3x when
> only some nodes are idle -- a large ratio on a small base, since `'rotate'` finds an idle node in a few ns there;
> one host, not a law; [research section 8](./research/1.2.0-phase2-ties-failover.md#8-opt-in-cost-measured-2026-12-08)).

## SmoothWRR vs WeightedRandom -- the weighted fork, made explicit

Both send load proportional to a configured integer weight. They differ in HOW and in cost:

- **SmoothWRR** is DETERMINISTIC and SMOOTH: weights `[5,1,1]` yield `A A B A C A A`, not bursts. It
  converges EXACTLY (counts == k x weight over a cycle) with the lowest variance. Cost: **O(cap) per
  pick**, and it owns per-endpoint accumulator state that is maintained in lockstep.
- **WeightedRandom** is a STATELESS **O(1)** sample from a Vose alias table: one column draw + one
  compare. It converges to the weight ratios by the law of large numbers (any single pick is random --
  it pays SAMPLING VARIANCE). No accumulator to desync.

Rule of thumb: **small-to-medium pools or when smoothness matters -> SmoothWRR; very large pools where
the O(cap) scan hurts -> WeightedRandom.** For weights that change **all the time** (per-request load
reports), use a `@zakkster/lite-logn` `Fenwick` (>= 1.4.0) beside lite-pick: O(log n) to change a weight,
O(log n) to sample with `searchFrom(buf, i)` (0 B/op). At 1000 endpoints it picks in ~57-98 ns where
WeightedRandom takes ~16 ns, but a weight change costs ~12-22 ns where WeightedRandom rebuilds its table
in ~10-17 us -- so the tree wins once weights change more often than about once per 200 picks. lite-pick
does not import it; RECIPES.md section 17 has the wiring.

## Taking a backend out of ConsistentHash / BoundedLoad: drain or remove?

- **Drain** -- `setEligible(i, false)`: the table is unchanged, **0** other keys move, and marking it up
  again brings every key back. For health flaps, deploys, breaker trips.
- **Remove** -- `setWeight(i, 0)`: the table is rebuilt (cold), **~0.5%** of other keys move at the default
  M (~2.5% at M = 4099). For a backend that is gone for good, or many down at once (a drained backend's
  keys probe past its slots). Note that IPVS's weight 0 DRAINS; lite-pick's weight 0 removes -- and
  removing EVERY backend (all-zero weights) is pool-down: `PICK_NONE` for every key (1.2.0; 1.1.x routed
  everywhere on equal shares).

Measured numbers and the full trade-off: RECIPES.md section 9, "Drain vs remove".

## Not sure you even want lite-pick? -- the sibling boundary

- **`@zakkster/lite-random` is NOT a load balancer.** It is a GAME RNG (Mulberry32) for loot tables,
  particle systems, and gaussian sampling; its `weighted(items, weights) -> T` returns an **item**
  one-shot, is not eligibility-aware, and holds no reusable table. For **game loot tables use
  lite-random**; **lite-pick WeightedRandom is the eligibility-aware LB selector** (returns an endpoint
  INDEX, honours the shared eligibility bitmap, owns a persistent alias table rebuilt only on reweight,
  fail-closed). Different domain, different contract -- lite-random is not a peer or a substrate here.
- lite-pick is the **in-process** hop selector: it consumes health/circuit state and returns an index;
  it is never a proxy. It is complementary to AWS NLB/ALB (which balance the network hop AWS sees) --
  ALB's `weighted_random` + anomaly mitigation is lite-pick's WeightedRandom + BoundedLoad, and NLB's
  flow-hash is ConsistentHash, at the hop AWS never sees.

## Coming from NGINX? -- the directive map

This maps MEANINGS: what each `upstream` directive decides by, and the nearest lite-pick piece. NGINX was not run,
and nothing here compares speed. Facts are from the nginx docs page (nginx.org, `ngx_http_upstream_module`) and the
nginx source (`github.com/nginx/nginx`, branch master), read 2026-12-21.

| nginx | what it decides by | nearest lite-pick piece | what differs |
| --- | --- | --- | --- |
| (default) | smooth weighted round-robin | `SmoothWRR` | same idea; weights change via `setWeight` |
| `least_conn` | fewest conns / weight; ties by weighted RR | `SED` (or `LeastConn`) | tie rule below |
| `random` | one draw by weight | `WeightedRandom` | an O(1) alias table, rebuilt when a weight changes |
| `random two` | two draws by weight, keeps lower conns / weight | `P2C` | P2C is UNWEIGHTED (weighted not shipped) |
| `hash key` | CRC32-derived value, weighted list | `ConsistentHash` | Maglev, never modulo; you hash the key |
| `hash key consistent` | CRC32 ring points; first at or after key | `ConsistentHash` | Maglev table, not a ring |
| `ip_hash` | first 3 IPv4 octets (all of IPv6) | `ConsistentHash` | you hash the address to an integer |
| `least_time` | least avg response time + least conns | `PeakEWMA` | cost (inflight+1) x decayed rtt; you feed it |
| `max_conns` | absolute cap (per worker, no `zone`) | `BoundedLoad` or your wiring | cap is relative to the mean |
| `max_fails` / `fail_timeout` | failures in a window mark it down | none: breaker + `setEligible` | RECIPES.md 3 |
| `down` | server is out | `setEligible(i, false)` | hash table unchanged; keys return on mark-up |
| `backup` | used only when primaries are down | none: do it in your wiring | two balancers, or flip eligibility |
| `drain` | only sticky-bound requests keep going | `setEligible(i, false)` | keys move too: no sticky exception |
| `slow_start` | weight ramps from zero to nominal over a time | `setWeight` steps | you own the ramp: RECIPES.md 19 |
| `zone` | shared memory: every worker sees one set of state | none: do it in your wiring | RECIPES.md 18 |

The rows that need a sentence more:

- **Ties under `least_conn` vs SED / NQ.** nginx compares conns / weight and hands ties to a weighted round-robin
  pass, so when every server is idle the picks split by weight. lite-pick SED minimizes (inflight+1) / weight, so
  an idle pick goes to the heaviest node. NQ takes an idle node first and splits idle picks evenly. LeastConn has
  no weights at all.
- **Consistent hash and load.** nginx's `hash ... consistent` has no cap relative to the average: a server is skipped
  only when down, failed or at `max_conns` (nginx docs + source, read 2026-12-21). lite-pick `BoundedLoad` adds
  that cap, relative to the mean occupancy; `max_conns` is an absolute number.
- **`ConsistentHash` is Maglev**, a lookup table: adding or removing a node moves about 1/N of the keys; nginx's
  `ip_hash` is not a ring, so changing the server list remaps clients.

## SED and NQ at low load

When most nodes are idle, a weight has nothing to divide: the question is where idle picks go. In-repo seeded
simulation (`benchmark/NginxDocs.mjs`, section C, `npm run bench:nginx`), 5 seeds, 2026-12-21, a model, not NGINX and
not real processes: 8 nodes, weights `[1,1,1,1,4,4,4,4]`, a weight-4 server is 4x faster (rate = 0.1 x weight,
capacity 2.0 per tick), one dispatcher with exact counts. SmoothWRR is the weight-proportional reference (20% / 80%).
Each cell: median of 5 seeds [min..max].

| load | strategy | weight-1 group, % of picks | weight-4 group, % of picks | mean latency, ticks |
| --- | --- | --- | --- | --- |
| 0.1 | SED | 0.00 [0.00..0.00] | 100.00 [100.00..100.00] | 2.52 [2.51..2.55] |
| 0.1 | NQ | 49.00 [48.83..49.04] | 51.00 [50.96..51.17] | 6.23 [6.18..6.27] |
| 0.1 | LeastConn | 49.00 [48.83..49.04] | 51.00 [50.96..51.17] | 6.23 [6.18..6.27] |
| 0.1 | SmoothWRR | 20.00 [19.99..20.00] | 80.00 [80.00..80.01] | 4.06 [4.04..4.07] |
| 0.5 | SED | 0.08 [0.07..0.10] | 99.92 [99.90..99.93] | 3.04 [3.01..3.08] |
| 0.5 | NQ | 30.60 [30.56..30.76] | 69.40 [69.24..69.44] | 4.92 [4.91..4.94] |
| 0.5 | LeastConn | 31.07 [31.00..31.15] | 68.93 [68.85..69.00] | 5.09 [5.06..5.10] |
| 0.5 | SmoothWRR | 20.00 [20.00..20.00] | 80.00 [80.00..80.00] | 5.04 [4.96..5.08] |
| 0.9 | SED | 12.53 [12.26..12.95] | 87.47 [87.05..87.74] | 9.21 [9.02..9.55] |
| 0.9 | NQ | 20.98 [20.87..21.04] | 79.02 [78.96..79.13] | 7.50 [7.33..7.82] |
| 0.9 | LeastConn | 21.74 [21.55..21.79] | 78.26 [78.21..78.45] | 8.46 [8.28..8.78] |
| 0.9 | SmoothWRR | 20.00 [20.00..20.00] | 80.00 [80.00..80.00] | 19.28 [18.18..20.51] |

Reading it: at load 0.1, SED sends every idle pick to the heavy nodes, which is also its lowest latency here (2.52
ticks against 6.23 for NQ and LeastConn), because in this model a heavy node is faster. NQ and LeastConn split idle
picks across all eight nodes. At load 0.9 the worst latency is SmoothWRR's (19.28), the load-blind reference, and
SED's is 9.21 against NQ's 7.50. nginx `least_conn` splits idle ties by weight (source fact, above); under mixed
weights that is a different tie rule from all three, and no number is given for it.

## Then wire it

Once you have picked a strategy, [RECIPES.md](./RECIPES.md) shows the real wiring: the shared
eligibility bitmap from a health source, the caller-owned in-flight / weight arrays, the `/pool`
dispatch/settle + failover layer, and the latency (`recordRtt`) / occupancy (`note`) / keyed
(`opts.key`) feedback hooks.
