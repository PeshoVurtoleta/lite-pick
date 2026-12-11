# 0006 -- LeastConn family (M4): exact-O(cap) scan, live-read counters, SED/NQ, the lite-logn exact-O(log n) seam

- Status: ratified
- Package: @zakkster/lite-pick 0.4.0 (M4)
- Builds on: ADR 0001 (selection-kernel boundary), ADR 0004 (weight ownership), ADR 0005 (P2C).
- Date: 2026-09-23

## Context

M4 ships the load-aware cohort -- the IPVS `lc` / `sed` / `nq` family made zero-GC. M3's
`P2cBalancer` already reads the caller-owned in-flight view and returns the lower of two random
choices, so **P2C IS the O(1) least-connections APPROXIMATION** ("P2C-least-conn"). M4 therefore
adds the EXACT complement (a full scan) and the weighted variants, plus confirms the seam for the
exact-O(log n) variant. Four forks were settled.

## Fork 1 -- P2C-least-conn is already shipped; M4 ships the EXACT family (ratified)

- The roadmap listed "P2C-least-conn (O(1) default)" as an M4 deliverable, but P2cBalancer over
  `inflight` (M3) already IS that -- a distinct `P2cLeastConnBalancer` class would be a redundant
  alias. Ratified: **do not ship a redundant alias.** M4's net-new value is the EXACT scan family:
  `LeastConnBalancer` (exact fewest-in-flight), `SedBalancer`, `NqBalancer`. Docs make explicit
  that P2C is the O(1) approximation and LeastConn the exact-O(cap) complement (the same
  approximate/exact split lite-o1 : lite-logn draws across the suite).

## Fork 2 -- Granularity: exact O(cap) scan first, P2C-approximation deferred (ratified)

- Options: (a) exact full O(cap) scan (exact minimum, deterministic); (b) P2C-sample the SED/least
  score for O(1) (approximate).
- Ratified: **(a) exact scan first.** It is the simplest correct implementation, gives the exact
  optimum (a strong fuzzer invariant -- see Fork 4), and matches SmoothWRR's already-accepted
  honest O(cap). A P2C-approximation of SED/least-conn is a labeled O(1) fast-path variant to add
  only if the witness/benchmark shows the cap-scan cost matters at real pool sizes (dozens to
  hundreds of endpoints, where an O(cap) scan is a few ns). Exact-first, approximate-on-demand.

## Fork 3 -- Counter/weight ownership: caller-owned, read LIVE, no derived aggregate (ratified)

- `inflight` (LeastConn/SED/NQ) and `weights` (SED/NQ) are the CALLER's `Uint32Array`s, read on
  each scan. Ratified: **no `setWeight`, no maintained total.** UNLIKE SmoothWRR (ADR 0004), these
  strategies keep NO derived weight/inflight aggregate -- the score is recomputed from the live
  arrays every pick -- so there is nothing to desync, and the caller MAY mutate `inflight` and
  `weights` directly between picks. That is the whole point of the shared-counter seam (ADR 0001
  Fork 4): the feedback loop (increment on dispatch, decrement on settle) writes `inflight`
  directly; the M5 lite-query adapter provides the ergonomic layer. This is a deliberate,
  documented API asymmetry with SmoothWRR (which owns smoothing accumulators and therefore MUST be
  the sole weight writer).
- SED/NQ candidacy: an eligible endpoint with weight 0 has infinite expected delay -> it is NOT a
  candidate. If every eligible endpoint has weight 0, `pick()` fails closed (`PICK_NONE`), even
  while `live > 0`. Tie-break is the lowest index (deterministic); the feedback loop breaks a
  startup all-equal tie by raising the picked node's count.
- NQ ("never queue"): the FIRST idle eligible positive-weight node (in-flight 0) short-circuits the
  scan (O(1) when an early node is idle); with no idle node it reduces to SED (a full O(cap) scan).

## Fork 4 -- Exact-O(log n) fewest-in-flight: a deferred lite-logn `BinaryHeap` peer seam (confirmed)

- The exact minimum in O(log n) (not O(cap)) needs an addressable priority queue with an O(log n)
  decrease/change-key. Confirmed seam: **@zakkster/lite-logn `BinaryHeap`** -- an INDEXED min-heap
  over three parallel typed arrays with `changeKey(id, newKey)` O(log n), `peek()` / `keyOf` /
  `has` O(1), 0 B/op per op (llms.txt, lite-logn 0.16.0). An exact-O(log n) least-conn balancer is
  a `BinaryHeap` keyed by endpoint index: `changeKey(i, inflight[i])` on each dispatch/settle,
  `peek()` = the least-loaded endpoint. This would be lite-pick's FIRST lite-logn OPTIONAL PEER.
- Ratified: **confirm the seam, DEFER the code.** The exact-O(cap) scan is correct and 0 B/op at
  real pool sizes; the heap variant earns its peer dependency only when a large pool (thousands of
  endpoints) makes the O(cap) scan measurably hot. When it lands it is `peerDependencies:
  { "@zakkster/lite-logn": ... }` + `peerDependenciesMeta.optional: true` (the LiteQuery model,
  ADR 0001) -- never inlined, never vendored. Eligibility interplay (a down node must be excluded
  from the heap min) is the design note carried to that session.

## Consequences

- Three new classes, all `extends BalancerBase`, all O(cap)/pick (NQ O(1) when an early node is
  idle), all 0 B/op (torture phases 6-8 + PerfGate scenarios 7-9 + three `mustFail` teeth).
- `peerDependencies` stays EMPTY -- no shipped code path imports a sibling yet (lite-logn is the
  Fork 4 deferred seam). Zero HARD deps, zero peers present.
- The invariant fuzzer (test/fuzz.mjs, RESEARCH s3) is the M4 correctness headline: it asserts the
  EXACT-optimum invariant for LeastConn/SED/NQ (the chosen score equals the recomputed minimum),
  NQ's idle-first rule, weight-0 exclusion, and fail-closed-IFF -- after every op, seeded, with a
  retrofit covering M2 SmoothWRR's `_totalEligibleWeight`/`_live` state-synchronisation.
- Balance anchors (test/balance.mjs): LeastConn is greedy-perfect (max-minus-min <= 1, tighter than
  P2C's ln ln n gap); SED converges to load proportional-to-weight (< 1% drift, weighted-imbalance
  far below a random foil); NQ fans the first n dispatches out to n distinct idle workers.

## Amended in 1.0.1 (2026-09-27) -- tie order is unspecified (audit M5)

The 0.4.0 text above documented "tie-break is the lowest index (deterministic)" for LeastConn / SED
/ NQ. The audit (M5) noted this concentrates cache and connection warm-up on node 0 under
low/sequential traffic (nginx/HAProxy break least-conn ties round-robin). To reserve the freedom to
add a rotating tie-break WITHOUT a breaking change, 1.0.1 DE-COMMITS the contract: **tie order among
equal-load (LeastConn) / equal-(inflight+1)/weight (SED) / equally-idle (NQ) endpoints is
UNSPECIFIED.** The implementation is still deterministic (it happens to keep the lowest index), but
callers must not depend on which tied endpoint wins. A rotating-cursor tie-break (0 B/op, still
deterministic) is planned for 1.1.0. No code change in 1.0.1 -- this is a contract de-commitment only.

## Amendment 2026-10-04 (1.1.0, audit M5): ties rotate

The family took the lowest index on every exact tie, so at low load one endpoint took all traffic (8 idle,
concurrency 1: 100% to endpoint 0; concurrency 3: three endpoints share it all). 1.1.0 keeps a cursor
(`_cur`, set past each pick) and scans [cursor, cap) then [0, cursor), keeping the first minimum in that
order; NQ returns the first idle endpoint in that order. Result: 12.5% each in both cases. Prior art
(research/1.1.0-kernel-and-api.md section 3): NGINX `least_conn` runs weighted round-robin among tied peers,
HAProxy `leastconn` serves equal keys first-in-first-out, Envoy samples among ties; Linux IPVS takes the first.
Rejected shapes, measured at 256 endpoints: one loop with a wrapped index (+55-85%); one forward pass that
tracks the first tie after the cursor (fine for LeastConn/SED, but NQ then scans every endpoint before the
cursor on its way to an idle one: 6.8 -> 247 ns). Chosen: two loops, +5-8% LeastConn, +2-7% SED.

## Amendment 2026-10-11 (1.2.0, K3): random ties are OPT-IN, rotation stays the default

Added: a trailing `{ ties?: 'rotate' | 'random', seed?: number }` (`TieOptions`). `'random'` is uniform up to the 2^-32 draw grid (max abs error ~5e-10 at k = 128) among
the tied minima (a seeded skip-based reservoir, Vitter 1985: ~ln k draws for a k-way tie; NQ first tries up to 4
random draws for an idle node). Unknown keys throw `LITE_PICK_OPTION` with a did-you-mean.

Why NOT the default: the first design (a reservoir draw per tied node) was measured against the pre-change time at
cap 64 and missed the user's 1.25x bar in 8 of 9 cells (1.4-8.6x; 63 draws per pick when 64 nodes tie, and NQ's
all-idle cells cost 2-3 ns before any draw). The default therefore stays the rotating cursor: no slowdown, no
behaviour change. The opt-in cost (report only): see Amendment 2026-12-10 below (the figures first written here
had no recorded run).

Corrected bias numbers for the rotation (in-repo seeded sim, load 0.9, weights [1,1,1,1,4,4,4,4], rate = weight): SED
is the worst (weight-1 group 3.66 / 3.49 / 3.31 / 3.14 %, ~17% relative); NQ and LeastConn ~1% relative (0.16-0.18
pp); the bias follows position and vanishes for interleaved layouts. The 2026-10-05 audit's "Rotating ties leave a positional bias in NQ. ... LeastConn and SED are fair." was wrong about LeastConn and SED.
Research: research/1.2.0-phase2-ties-failover.md.

## Amendment 2026-12-10 -- the opt-in cost, measured

The cost of `ties: 'random'` against the default `ties: 'rotate'` was measured 2026-12-08 (cap 64, ns/pick 'random'
over 'rotate', median of 10 rounds as computed by the harness at f5f6e11b, build Pick.js 226e16aa PINNED,
`npm run bench:ties` = benchmark/TiesCost.mjs): LeastConn ~1.1-2.8x, SED ~1.2-2.1x, NQ 1.24x all-busy, about equal
all-idle, up to ~9.3x when only some nodes are idle -- a large ratio on a small base, since 'rotate' finds an idle
node in a few ns there. One host and one Node version, static in-flight counts, fixed seeds: a measurement, not
throughput and not a law (REPORTED tier, gates nothing). The opt-in cost figures this ADR's 2026-10-11 amendment
carried had no recorded run; they are replaced above by a pointer here, and the 1.25x-bar text of that amendment
(the rejected default-on measurement) stands as written. Full table, cell definitions, provenance and the old ->
new mapping: research/1.2.0-phase2-ties-failover.md section 8.
