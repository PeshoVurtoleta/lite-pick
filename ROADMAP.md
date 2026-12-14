# lite-pick -- from-zero build roadmap (M0 scaffold, M1-M10 to 1.0.0)

A FEATURE roadmap for a NEW package: `@zakkster/lite-pick`, a zero-GC load-balancing
selection kernel. Modeled on `../BLUEPRINT_ROADMAP.md` (the session-brief blueprint)
and on `../LiteO1/ROADMAP.md`'s member-accounting discipline. Sourced from this
package's `RESEARCH.md` (2026-09-22). One strategy per session, simplest and most
broadly useful first; the integration adapter and the benchmark suite are their own
sessions, as in lite-o1.

**Why it exists.** The npm landscape has old algorithm libs (`load-balancers` ~7yr
stale, `loadbalance`, `wrr`) and heavy full proxies, but NO package that ships a
provably zero-GC pick path with a measured balance-quality anchor. lite-pick fills
that gap AND -- its real moat -- composes natively with lite-di-health (liveness),
lite-o1 (the O(1) substrate), lite-logn (exact O(log n) variants), lite-lru (sticky
affinity), lite-query (the fetcher), and lite-await (hedging). It is the policy brain
wiring proven zero-GC parts, not new low-level code.

| Session | Deliverable | Version | Bound | State |
| --- | --- | --- | --- | --- |
| **M0** | Scaffold + substrate seams (no strategy) | 0.0.1 | -- | SHIPPED |
| **M1** | **RoundRobin** + witness/balance harness | 0.1.0 | O(1) | SHIPPED |
| **M2** | **SmoothWRR** (nginx smooth weighted RR) | 0.2.0 | O(cap) | SHIPPED |
| **M3** | **P2C** (the headline + balance anchor) | 0.3.0 | O(d)=O(1) | SHIPPED |
| **M4** | **LeastConn family** (exact LeastConn/SED/NQ; P2C already the O(1) approx; lite-logn exact-O(log n) seam confirmed/deferred) + the invariant fuzzer | 0.4.0 | O(cap) exact / O(1) NQ-idle | SHIPPED |
| **M5** | **The `/pool` request layer** (dispatch/settle counters + distinct-endpoint failover + a duck-typed lite-query fetcher) | 0.5.0 | -- | SHIPPED |
| **M6** | **Benchmark suite** (ecosystem MVP: balance + GC blast-radius headlines, trust gates, vs-AWS positioning) | 0.6.0 | -- | SHIPPED |
| **M7** | **PeakEWMA** (latency-aware P2C) | 0.7.0 | O(d)=O(1) | SHIPPED |
| **M8** | **ConsistentHash** (Maglev table) | 0.8.0 | O(1) lookup | SHIPPED |
| **M9** | **BoundedLoad** (CHBL: ConsistentHash + occupancy cap) | 0.9.0 | O(1) lookup | SHIPPED |
| **M10** | **WeightedRandom** (inline Vose alias table) + docs/GUIDE capstone | 1.0.0 | O(1) | SHIPPED |
| **1.0.1** | **Audit fixes** (bug-fix, no new strategy): PeakEWMA black-hole (H1), eligibility ownership (H2), SmoothWRR weight-0 (H3), CHBL per-bin cap (H4), index validation (M1), the Pool contract (M2/M3/M4), green `verify` + CI | 1.0.1 | -- | SHIPPED |
| **1.1.0** | **Kernel fixes + buffer APIs + observability** (research/1.1.0-kernel-and-api.md D1-D8, bursts B1-B7): audit fixes L2/L3/L7/L8 + `setWeights`; rotating ties for LeastConn/SED/NQ (M5) and an opt-in BoundedLoad `minCap`; PeakEWMA on Finagle's update rule + a decaying pool mean (the busy-since stamp dropped for documented per-attempt timeouts, D5); error codes, a caller-owned stats slab (no per-pick counters -- measured), `describe()`, `assertConsistent()`, Pool `diagnostics_channel` events (ADR 0015); zero-box `pickFrom` / `recordRttFrom` + a PRNG that never boxes, 0 B/op with V8 inlining off (ADR 0016, closing the 1.0.1 boxing limitation and the `recordRtt` isolation item); docs: drain vs remove (D6, ADR 0010 amendment) and the named dynamic-weight seam, lite-logn `Fenwick.searchFrom` (ADR 0012 amendment, RECIPES 17) | 1.1.0 | -- | SHIPPED |

**1.0.0 = ten strategies (RoundRobin, SmoothWRR, P2C, LeastConn, SED, NQ, PeakEWMA,
ConsistentHash, BoundedLoad, WeightedRandom) + the lite-query adapter + the two-round
benchmark suite + the docs/GUIDE capstone.** "Complete for now", not "closed" -- AZ-aware
routing, the lite-await hedging combinator, and subsetting are queued post-1.0. 1.0.1 is the
audit bug-fix release (see decisions/0013-audit-1.0.1.md); 1.1.0 is the observability +
buffer-API release (below).

---

## 0. Preflight -- single-file accounting (do this before appending each strategy)

lite-pick is a SINGLE-FILE library (suite law): every strategy is a class appended to
`Pick.js`, and each release touches the SAME fixed set of registration sites. Adding a
strategy means editing all of them in one pass -- a missed site is how a strategy ships
witnessed-but-unbenchmarked, or typed-but-untortured.

| # | Site | What a new strategy adds |
| --- | --- | --- |
| 1 | `Pick.js` | the appended `export class <Strategy>Balancer` (+ any module-level `const`) |
| 2 | `Pick.js` header comment | the strategy-count word + roster list |
| 3 | `Pick.js` `VERSION` | bump (site one of four version places) |
| 4 | `package.json` `version` | bump (site two; `package-lock.json` root `version` and `packages[""].version` are site three and move with it) + `description` roster + `keywords` |
| 5 | `llms.txt` | API surface + version stamp (site four -- four-place sync) |
| 6 | `Pick.d.ts` | the typed export |
| 7 | `test/types/pick.test-d.ts` | a type-level smoke of the new export |
| 8 | `test/<Strategy>.test.js` | the boundary + behaviour suite |
| 9 | `test/torture.mjs` | import + retention (lite-leak) + 0 B/op hot-path phase (lite-gc-profiler) |
| 10 | `test/perf/PerfGate.test.mjs` | node:test-native HARD zero-alloc gate (lite-perf-gate `zgcSuite`) + a `mustFail` teeth-check |
| 11 | `test/witness.mjs` | pick throughput + flatness gate |
| 12 | `test/balance.mjs` | imbalance vs the strategy's ceiling + random foil (the anchor gate) |
| 13 | `benchmark/Matrix.mjs` (+ M6 `GcBlastRadius.mjs`, `Disruption.mjs`, `Fairness.mjs`, `Report.mjs`, `results.json`) | `SUBJECTS` + foil map + dimension flags; the M6 session adds the blast-radius / disruption / fairness dimensions + the seeded, version-stamped report |
| 14 | `test/fuzz.mjs` (+ the shared per-strategy invariant checker) | a state-owning strategy adds its invariant set + a subject to the seeded property-based fuzzer (RESEARCH section 3) |
| 15 | `README.md` + `CHANGELOG.md` + `decisions/00NN-*.md` | the docs + the ADR |

`npm pack --dry-run` must exclude `test/`, `benchmark/`, `demo/`, and `decisions/`, and
include only the `files[]` entries. Published metadata (`homepage`/`repository`/`bugs`)
points at `PeshoVurtoleta/lite-pick` -- set it at M0 and verify it stays clean.

---

## 1. The substrate seams -- SETTLED (decisions/0001-selection-kernel-boundary.md)

Load-bearing and shared by every strategy. The five ownership forks are RATIFIED in ADR 0001
(in-process-first; shared read-only eligibility; breaker consumed not built-in; caller-owned
counters; one bitmap path with fastbit32 later). M0 wires them; it does not re-litigate them.

- **Eligibility bitmap (lite-di-health seam).** A `Uint8Array` (1 = pickable, 0 = down)
  WRITTEN by lite-di-health, READ by every `pick()`. Zero-copy shared buffer; pick never
  calls into health. lite-pick keeps a cold-path `_live` count for O(1) fail-closed.
- **In-flight / rtt counters (caller-owned).** `Uint32Array` inflight + `Float64Array`
  rtt/EWMA, passed in at construction. The kernel holds no request state; the lite-query
  adapter (M5) provides the ergonomic increment/decrement layer.
- **lite-o1 reuse (never fork, never vendor).** `RandomSet` (O(1) random eligible draw for
  P2C), `SparseSet` (eligible set with O(1) add/remove), `AliasTable` (WeightedRandom, M10),
  `MonoDeque`/`RingLog` (sliding-window latency for PeakEWMA/BoundedLoad). Consumed as an
  OPTIONAL PEER dependency (`peerDependenciesMeta.optional: true`), NOT inlined and NOT a
  hard dep: zero-deps law = zero HARD deps, and the suite composes via optional peers (the
  LiteQuery model). The kernel runs over raw TypedArrays with zero peers present; a peer is
  declared only when a shipped code path imports it -- lite-o1 lands at M3 (P2C), not before.
- **Deterministic PRNG.** Instance-local xorshift32 (seed arg, `reset()`), so the balance
  benchmark (the anchor) is reproducible. No `Math.random` on a gated path.
- **Fail-closed contract.** Whole pool ineligible -> `pick()` returns -1 by default
  (configurable throw); NEVER a silent dead pick. null is not zero.

---

## 2. Design calls to settle per session (lifted from RESEARCH.md, so they are not a surprise)

- **M1 RoundRobin:** SETTLED (ADR 0003) -- Option A, the stateless bitmap forward-scan
  (owns only a cursor, reads the one shared eligibility view). Option B (a lite-o1
  SparseSet of eligibles, an optional peer) is revisited at M3 when P2C needs the random
  eligible draw. Foil: `i++ % n` (eligibility-blind -> the dead-pick trap RR avoids).
- **M2 SmoothWRR:** SHIPPED (ADR 0004). nginx smooth algorithm (`current += weight; pick
  max; current -= total`), the weighted default. Weights are the caller's Uint32Array, the
  balancer the sole writer via cold `setWeight`; Float64 accumulators; eligibility toggles
  reset the accumulator (epoch-bounded, anti-flap). O(cap) per pick (NOT O(1) -- corrected),
  0 B/op. Foil: naive weight-expansion WRR (bursty) -- beaten on smoothness (max-run 3 vs 10
  for weights [10,3,2,1]) at exact fairness. The witness gained a per-strategy complexity
  flag ('linear' asserts flat work-rate ops/ms*n).
- **M3 P2C:** SETTLED (ADR 0005) -- REJECTION-SAMPLE two distinct eligible draws over the
  shared bitmap (no peer, no owned draw-set): expected O(1) draws when eligibility is dense
  (the common case), a bounded retry + zero-alloc linear-scan fallback for the degenerate
  sparse case. A true worst-case-O(1) draw via lite-o1 `RandomSet` (the DYNAMIC-set member,
  NOT RankSelect -- whose static O(n) rebuild is wrong for a mutating bitmap) is a deferred
  optional-peer optimization, added only when sparse-eligibility measurement demands it.
  d=2 fixed; distinct-second via one nudge-redraw (not a loop); tie-break to the first draw
  (unbiased over many picks); `inflight` a caller-owned Uint32Array, pure-read (ADR 0001).
  The balance-quality gate (imbalance vs `ln ln n / ln 2` + random foil) is THE deliverable.
- **M4 LeastConn family:** SHIPPED (ADR 0006). P2C over inflight (M3) IS the O(1) least-conn
  APPROXIMATION, so M4 ships the EXACT complement -- `LeastConnBalancer` (exact fewest-in-flight,
  O(cap) scan), `SedBalancer` (minimizes `(inflight+1)/weight`, IPVS `sed`), `NqBalancer` (idle
  eligible node first, else SED -- IPVS `nq`, the worker-pool fit) -- NO redundant P2cLeastConn
  alias. Counters/weights are caller-owned and read LIVE (no setWeight, no derived total -- the
  documented asymmetry with SmoothWRR); weight-0 eligible nodes are not candidates; all fail closed.
  0 B/op, all gated. The EXACT-O(log n) variant is a CONFIRMED-but-DEFERRED lite-logn `BinaryHeap`
  optional-peer seam (its `changeKey` is the O(log n) decrease-key), added only when a large pool
  makes the O(cap) scan measurably hot. The invariant fuzzer (see s3) lands here with an M2 retrofit.
- **M5 the /pool request layer:** SHIPPED (ADR 0007). HOME SETTLED = a `@zakkster/lite-pick/pool`
  subpath (Pool.js), NOT the lite-query repo (keeps selection knowledge in lite-pick; the lite-query
  /stream + /await subpath precedent). `Pool(balancer, inflight).run(fn, {signal, tries})` = pick ->
  inflight++ -> await fn -> inflight-- (finally); on a throw it keeps the failed node ELEVATED and
  re-picks so a load-aware strategy STEERS to a distinct endpoint (no avoid-last hack) -- SPATIAL
  failover only; the caller/cache owns TEMPORAL retry (no double-own). `liteQueryFetcher` is
  DUCK-TYPED (imports nothing from lite-query -> peerDependencies stays EMPTY). Pool is async, NOT
  0 B/op (disclosed); gated by a node:test boundary suite incl. a 200-way concurrent in-flight-drain
  check. demo/fanout.mjs is the moat. rtt/EWMA feed lands at M7 (PeakEWMA). NOTE: adapter session,
  no s0 strategy-accounting row.
- **M6 benchmark suite:** all TEN dimensions (RESEARCH section 3), framed as "parity on
  speed, superiority on the contract + balance + tail" -- NOT "X times faster" (a trivial
  RR/wrr foil matches P2C on raw ops/sec; a speed-superiority headline shows lite-pick
  losing rows and gets the whole suite discounted). The two headline charts are (1) the
  balance-quality anchor vs the P2C ceiling + random foil, and (2) the GC blast-radius:
  SERVICE-LEVEL p99.9 + max pause under a sustained mixed workload, allocating competitor
  vs lite-pick (a major GC pause freezes every in-flight request, so this is the number a
  paying/AWS evaluator actually cares about). Plus the trust gates -- consistent-hash
  disruption on a scale event, weighted-fairness convergence, and fail-closed-under-churn
  (never a dead pick) -- an honest-cost disclosure table (what allocates on the COLD path,
  so the 0 B/op hot-path claim is bounded and credible), and the "vs AWS NLB/ALB
  (complementary, not a competitor)" positioning (RESEARCH section 4: ALB's LOR =
  least-conn, ALB weighted_random+anomaly = WeightedRandom+BoundedLoad, NLB flow-hash =
  ConsistentHash -- the same family, at the in-process hop AWS does not bill). Competitor
  list stays SHARP (`load-balancers`, `loadbalance`, `wrr` + foils we write), never padded.
  Reproducibility has TEETH: pinned competitor versions, Node/CPU/OS stamped into
  `results.json`, every PRNG seeded, and a `bench:verify` that FAILS CI if README numbers
  drift from a fresh run. Node LTS + current is the CI bar; Bun/browser is a post-1.0 axis.
  Dedicated session; do not fold in piecemeal.
- **M7 PeakEWMA:** EWMA time constant tau (half-life = tau x ln2); score = inflight x ewmaRtt; the Float64Array ring
  substrate (lite-o1). The documented "FE profile" (PeakEWMA + health only) is defined here.
  LATENCY-SOURCE SEAM (lite-sketch, PUBLISHED 0.3.0 2026-09-23): the base signal is an EWMA
  scalar (lite-o1 RingLog), but @zakkster/lite-sketch `DDSketch` is the optional-peer TAIL-AWARE
  complement -- `add(rtt)` is worst-case O(1) / 0 B/op (warm settle path), `quantile(q)` carries a
  HARD per-query relative-error bound `|v-v_true| <= alpha*v_true` with collapsing-lowest keeping
  p50/p90/p99 tail-accurate. Enables a p99-aware score (inflight x p99Rtt) beside the EWMA-mean
  score, and feeds the viz's real peak/avg latency header. Optional peer, declared only if a shipped
  path imports it; EWMA stays the zero-peer default.
- **M8 ConsistentHash:** Maglev table (O(1) lookup, minimal disruption, O(n) build --
  fits lite-o1's static build-once contract) vs ring-with-vnodes (now viable on lite-o1's
  `EliasFano` -- a ring lookup IS a `nextGEQ` successor query over the sorted vnode hashes,
  O(1) typical / O(log n) clustered). Lean Maglev -- it is the
  in-kernel/production choice (Linux IPVS `mh`, Meta Katran, Cilium). Key MUST be an integer /
  buffer view -- NO per-pick string hashing (the one zero-GC hazard). Disruption disclosed.
  OPTIONAL PEER SEAM (lite-filter, added when M8 lands, never on the pick path): the KEY-routing
  layer is where @zakkster/lite-filter (zero-GC approximate-membership family: Bloom / BlockedBloom
  / Cuckoo / Quotient / XorFilter / BinaryFuse, `keys:'int'` zero-alloc, 0 false negatives) earns a
  seam -- a cheap "known-key / hot-key?" oracle for warm-affinity + admission decisions (BlockedBloom's
  one-cache-line query is the throughput fit). WARM/COLD only; the integer `pick()` never consults it.
  Duck-typed / optional-peer like every sibling; declared only if a shipped path imports it.
- **M9 BoundedLoad:** SHIPPED as CHBL (ADR 0011) -- consistent-hashing-with-bounded-loads
  (Mirrokni et al.), NOT the "P2C with a cap" this row originally read. FINDING (ADR 0011
  Fork 0): P2C-over-inflight + a `(1+eps)*mean` cap is provably byte-identical to plain P2C
  (with two free choices the cap never changes the pick), so the cap is only load-bearing on
  a STICKY hash. `BoundedLoadBalancer extends ConsistentHashBalancer` (M8 Maglev table reused
  verbatim) and overrides `pick(keyHash)` with a cap-aware overflow probe: return the first
  eligible AND under-cap backend, fall back to the first eligible (sticky) if all are over cap,
  PICK_NONE only when none is reachable (pool-down; never for overload). eps 0.25 (Vimeo). Owns
  `_total` (running inflight sum via `note(i,delta)`, the PeakEWMA writer-seam precedent); Pool
  gained `opts.key`. The distinct-value anchor is HOTSPOT PROTECTION: under Zipfian-skewed keys
  plain ConsistentHash spikes (~13x mean) while CHBL holds max occupancy near `(1+eps)*mean` by
  overflowing, keeping ConsistentHash's minimal disruption (~1/N). Windowed staleness is a
  labeled trade (bench dim 5), not a cliff.
- **M10 WeightedRandom:** SHIPPED (ADR 0012) with an INLINE Vose/Walker alias table (O(1) sample,
  O(n) rebuild), NOT the lite-o1 `AliasTable` this row originally read -- the ~15-line cold Vose build
  is inlined so `peerDependencies` stays `{}` (the lite-o1 `AliasTable` remains a deferred optional-peer
  build-path upgrade, imported by nothing). Dynamic-weight callers are pointed at a lite-logn Fenwick
  instead (1.1.0 names it: `Fenwick.searchFrom(buf, i)`, wired in RECIPES.md section 17). Docs/GUIDE capstone.

---

## 3. Gates (every session, no exceptions)

The zero-GC proof is TWO complementary tools, kept separate exactly as lite-o1 does
(torture-harness skill) -- one soak-tester, one node:test-native hard gate:

- **Torture soak:** `node --expose-gc test/torture.mjs` -- TWO jobs, kept apart:
  - **@zakkster/lite-leak** -- RETENTION: `createLeakTracker(...)`; a balancer instance
    owns no external kernel, so `tracker.size() -> 0` after a build/run/reset churn is the
    proof nothing is retained by an accidental global.
  - **@zakkster/lite-gc-profiler** -- BUDGET: `GcProfiler` / `checkNoGc` / `measureAllocs`
    over the hot `pick()` path -- 0 B/op, `maxMajor 0`, `maxPauseMs <= 2`.
  - ENTRY CONTRACT (copy lite-o1): fail fast if `globalThis.gc` is absent (remedy, not a
    stack trace); import the two devDeps AFTER the guard so a fresh clone that skipped
    `npm install` fails with a fix-it message.
- **Hard perf gate:** `node --expose-gc --max-semi-space-size=4 --test test/perf/PerfGate.test.mjs`
  -- **@zakkster/lite-perf-gate** `zgcSuite`: scavenge-scaling at N and k*N with the old-gen and
  external/arrayBuffers lanes PINNED to 0, plus a `grows` counter (the eligibility/score buffers'
  byteLength) that must show a 0 delta (fixed capacity never reallocates). MUST include a
  `mustFail` scenario (e.g. a `pick()` variant that builds a fresh array per call) that TRIPS the
  gate -- proving the instrument has teeth. This is the node:test-native COMPLEMENT to torture.
- **Pool.run async cost gate:** `npm run test:perf:pool` (`test/perf/PoolCost.test.mjs`, same pinned
  1 MiB young gen) -- the kernel `pick()` is 0 B/op but `Pool.run` is a normal async function and is
  NOT. A ladder (`test/perf/pool-cost-lanes.mjs`, one lane per child, FIXED 3,000,000-run warm-up;
  `npm run bench:pool` prints it) attributes Pool's OWN share above the `await` driver floor L1 by
  scavenge count -- attempt-0 (L3-L1, ~900 B/run) and each extra failover attempt (L6-L3, ~375 B/run)
  -- and gates both at **`CEIL = measured share + 8 B` keyed by EXACT `process.version`** (`<= 912 B`
  attempt-0 / `<= 1288 B` failover on v22.23.3 at the time; re-pinned in 1.2.0 to `<= 896.3 B` / `<= 1270.8 B`). Teeth: an escaped boxed-double and an escaped
  `{a:i}`/run control MUST trip both ceilings; a PROMOTE control MUST force an old-gen collection (the
  oldGen==0 assertion is otherwise vacuous -- a retained, pretenured allocation does not show in B/run);
  a retained-Pool control MUST keep the lite-leak tracker non-empty (else the no-Pool-outlives-its-cycle
  check is blind). A `process.version` with no measured row fails closed, printing the shares
  (decisions/0007 Amendment). The CI perf job is pinned to node 22.23.3.
- **Throughput witness:** `test/witness.mjs` -- pick ops/ms stays within its flatness floor
  across the pool-size sweep (O(1)/O(d) does not decay with n).
- **Balance quality (the anchor):** `test/balance.mjs` -- measured peak-to-average within
  the strategy's theoretical bound across the workload matrix (uniform / skewed-weight /
  skewed-cost), and strictly better than the random foil where the strategy claims to be.
- **Anti-flapping (ADR 0002):** where a strategy changes routing on a signal (eligibility flip,
  bounded-load redirect, AZ escalation), a dwell/hysteresis test asserts a single noisy sample
  does NOT flip the decision -- no ping-pong.
- **Fail-closed under churn (the trust gate):** under adversarial eligibility churn (nodes flipped
  down/up between picks, up to and including all-down), `pick()` NEVER returns a down index and
  returns `PICK_NONE` when the pool is empty -- proven per strategy. For an evaluator replacing a
  trusted paid lib, "never routes to a dead node" outweighs any ops/sec bar. (Boundary suite.)
- **Invariant fuzzer (the state-machine attack, `test/fuzz.mjs`):** REQUIRED for any strategy that
  owns mutable state (SmoothWRR accumulators/totals; later LeastConn/BoundedLoad/AdaptiveWeight),
  recommended for all. A SEEDED, property-based barrage of `pick`/`setEligible`/`setWeight` that
  asserts the strategy's INVARIANTS after each op via a REUSABLE per-strategy checker -- not just
  "never down" (the churn test's job) but STATE-SYNCHRONISATION: every maintained aggregate stays
  EXACT vs a manual recompute (`_totalEligibleWeight` == sum eligible weights, `live` == count),
  owned Float64 state stays finite, and `PICK_NONE` IFF pickable-mass is 0. Prints the SEED on
  failure (byte-for-byte replay). Strict mode (every op -- the real proof) + fast mode (every N).
  CI runs one FIXED seed (regression) + one RANDOM seed (discovery) + a REGRESSION CORPUS of
  bug-finding seeds, plus a pathological corpus (max-weight 0xFFFFFFFF -> 0 proving the Float64
  absorbs a large total under 2^53; all-zero-weight while live>0; single-node; pure-flap phase).
  Prior art: AWS lightweight formal methods, Linux scheduler selftests/syzkaller, Envoy's RR-LB
  fuzz test (RESEARCH section 3). Complements -- never replaces -- the balance/anchor gate: the
  fuzzer proves no state corruption, the anchor proves the algorithm does the right thing.
- **Pipeline:** planner -> coder -> reviewer -> qa. Reviewer REJECTED goes back to coder.
- **Release:** `/release <semver>` -- version-site sync (four places: package.json, package-lock.json, Pick.js VERSION, llms.txt stamp), changelog, prepublish
  gate; card sync after. User commits/publishes.

### LiteUtils V8 tools -- SETTLED (unit LU, 2026-12-06; exact-pinned devDependency @zakkster/lite-utils 1.4.2)

Repo-only V8 tooling; nothing here ships (`files[]` does not list `test/`). The ids are cited by
`test/LiteUtils.test.js`, `test/LiteUtilsTools.test.js` and the two files under `test/tools/`.

- **LU-1 pin.** `devDependencies` holds `"@zakkster/lite-utils": "1.4.2"` (exact, no range);
  `dependencies` stays empty (zero-deps law). The installed copy must be exactly 1.4.2.
- **LU-2 resolver.** `test/tools/lite-utils.mjs` (`LITE_UTILS_VERSION = '1.4.2'`) reads only
  `<root>/node_modules/@zakkster/lite-utils`: no module resolution, no walk-up; the package name and the
  exact version are checked, and a failed lookup is `{ ok: false, why }`, never a throw.
- **LU-3 runner.** `test/tools/lite-utils-run.mjs FILE [ARGS...]` runs `bash <script>` as its own process
  group and fails closed (exit 2, `VERDICT NO-VERDICT`). Wired: inlining-budget-diff.sh,
  bytecode-budget.sh, deopt-diff.sh, shape-diff.sh, code-size-diff.sh, import-audit.sh. Refused with exit
  2 and a named reason: ic-diff.sh (deferred to its own unit; it is the check for the mixed tie-mode
  warning), allocation-diff.sh and alloc-per-op.mjs (declined: PerfGate / PoolCost / torture already gate
  allocation).
- **LU-4 scripts.** Six npm scripts, each `node test/tools/lite-utils-run.mjs <file>`:
  `inline-budget-diff`, `bytecode-budget`, `deopt-diff`, `shape-diff`, `code-size-diff`, `import-audit`.
  None for alloc-per-op. They are not part of `verify`.
- **LU-5 tests.** Both files are in the explicit `npm test` list. `test/LiteUtils.test.js` pins the 1.4.2
  pin, the installed version, no runtime deps, no vendored copy under `test/` or `benchmark/`, the
  resolver and wrapper rows, and deopt-diff.sh (sha256 + line count + self-test CHECKS literals).
  `test/LiteUtilsTools.test.js` pins the other five scripts the same way, each pin with teeth (a flipped
  byte and an appended newline both miss it). It also runs import-audit.sh live on `Pick.js` and on
  `Pool.js` (backing `sideEffects: false`): exit 0 `VERDICT CLEAN`; must-fail controls (a side-effect
  fixture, and a one-appended-global mutant of each main file) exit 1 `VERDICT DIRTY`. The literals are
  typed in from the installed copy, never computed.
- **LU-6 skips (all visible, never a pass).** win32: every row that spawns bash. Node < 22 (lite-utils
  `engines`): every row that spawns a real script or reads `node_modules/@zakkster/lite-utils` (the Node
  18 CI leg has no install). The live import-audit rows and their must-fail controls: only on Node 24 /
  26 / 27 (`importAuditNodeSkip`); the import-audit.sh pin and `--self-test` rows follow the Node < 22
  rule. Stub-tree rows run on every POSIX node.
- **LU-7 scope.** The unit (13c5bf1) touched only `package.json` (the pin, the six scripts, the two
  `npm test` entries), `package-lock.json` (the lite-utils entries), the two `test/tools/` files, the
  two tests and the fixture `test/fixtures/import-audit/side-effect.mjs`.

---

## 4. Post-1.0 queue (drafted, greenlit one at a time, like every strategy before)

Note: the `Version` column below is INDICATIVE feature sequencing from before the 2026-09-26 audit.
The audit inserts 1.0.1 (bug-fix, shipped) and 1.1.0 (buffer APIs + M5 + observability -- see the
milestone table), so the feature versions here re-sequence AFTER 1.1.0; the ordering of the features
themselves is unchanged.

| Session | Deliverable | Why | Version |
| --- | --- | --- | --- |
| Post-1.0 #1 | **lite-worker-pool integration** (sticky/keyed + push dispatch) | The in-process consumer beyond work-stealing: consistent-hash an item to a worker (warm caches), push/fire-and-forget dispatch, routing across heterogeneous pools. Doubles as the integration torture test. | 1.1.0 |
| Post-1.0 #2 | **lite-await hedging combinator** (`hedged()`) | The async power-of-two: race the P2C second choice past a percentile. The lite-await face of the kernel. | 1.2.0 |
| Post-1.0 #3 | **AZ-aware / zone-affinity** wrapper (sched-domains model) | Local-first, threshold-to-escalate -- modeled on Linux CFS scheduler domains (SMT->socket->NUMA, escalate a level only when imbalanced) with a latency-health escape hatch (Zalando: suppress local to a 1% probe floor at >35% rtt drift). A wrapper over PeakEWMA + a zone tag array. | 1.3.0 |
| Post-1.0 #4 | **Subsetting** (Google SRE deterministic subset) | Cap connection fan-out from a large client set to a large pool. A cold-path pool-shaping helper. Substrate: lite-o1 `Reservoir` (Vitter Algo R, O(1)/item uniform k-sampling) -- pick k of N endpoints uniformly, zero-GC. | 1.4.0 |
| Post-1.0 #5 | **The visual demo -- an `htop` for the endpoint pool** (lite-lru style) -- SHIPPED (both surfaces: the browser-canvas Pool Scope AND the terminal TUI, driving the same live system; demo-only, not in the tarball). | A live process-monitor panel: each endpoint a row with a real-time load bar (its `inflight`), color-coded by state (live / hot / flapping / down); a header of aggregates (picks/sec, imbalance vs the P2C ceiling, live count, RSS/GC); a STRATEGY SWITCH flipped live so you WATCH the distribution snap between shapes (random's lopsided piles -> RoundRobin's flat comb -> P2C's tight band -> LeastConn's exact even fill -> SED's weighted staircase), plus interactive chaos (kill a node, watch traffic redistribute; flap storm; add load). Reads `dump()` on a throttled ~10Hz rAF tick so the panel NEVER perturbs the 0 B/op pick path (lite-law: no per-pick telemetry). Composes the suite's canvas bricks -- lite-hud / lite-charts(-gl) / lite-canvas-graph / lite-fps-meter / lite-signal(+dom) -- NO new low-level code. Doubles as the LIVE FACE of the #8 endurance soak (leave it on `caffeinate -i`, the panel is the overnight dashboard). THE pitch artifact for an evaluator: "my selector vs random, live, killing nodes on demand." NICHE
POSITIONING (user, 2026-09-23, after admiring btop): borrow btop/htop's AESTHETIC (density, braille/
block sub-cell bars, color discipline) but DO NOT compete on their turf -- btop/htop visualize RESOURCES
("how is my machine doing?"); this visualizes a DECISION ("where is each pick going, and can I SEE the
policy working?"), the empty niche no monitor fills. Two core primitives from the user's mockups: (1) a
LOAD panel -- per-endpoint inflight as a filling bar over a TIME axis + an aggregate header (per-queue
depth, total rebalances, peak/avg latency); (2) a DECISION/REBALANCE STREAM -- a scrolling `A -> D` feed,
every failover/rebalance as an event (the "why" narrative a resource monitor has no equivalent for, since
it makes no decisions). The HERO mechanic = the live STRATEGY SWITCH morphing the distribution into a
strategy FINGERPRINT (random piles -> RR comb -> SmoothWRR staircase -> P2C tight band -> LeastConn level
fill -> NQ idle-first) -- watching random snap into P2C's band IS the pitch. Unique-not-clone mechanics:
GHOST-MORPH afterimage of the previous distribution on switch; the `ln ln n` CEILING line overlaid on the
P2C distribution (the balance.mjs proof over live data); a FLOW/PARTICLE fan-out (picks streaming
source->endpoint, the fan-out made literal); color by STATE (live/hot/flapping/down) not utilization.
Open before build: a dedicated RESEARCH pass on LB/distribution-viz prior art + "eye-catchy in our niche"
(user wants to research WHAT to visualize + HOW before building). TWO RENDER TARGETS (user, 2026-09-23):
(a) the browser-canvas panel above, and (b) a TERMINAL-ONLY TUI -- a genuine htop/btop-for-load-balancing
rendered with braille/block glyphs (U+2800 braille, U+2580-259F blocks, sextant/octant density tiers per the
research), the PUREST expression of the "decision monitor, not resource monitor" thesis. SAME design brief +
data (dump() snapshot) + pathology detectors; only the render target differs. See design/pool-scope.md. | 1.5.0 |
| Post-1.0 #6 | **AdaptiveWeight** (WLM-style goal/feedback) | Recompute per-endpoint weights from observed latency vs a target (IBM z/OS WLM composite weight 0-64). The feedback-driven parent of PeakEWMA/bounded-load; a Tier-3 strategy. Weights written cold, read hot -- ADR 0001 ownership. | 1.6.0 |
| Post-1.0 #7 | **Observability adapter** (lite-di-signal) | Expose balancer status (per-endpoint eligibility/load, live imbalance) as DI-wired reactive signals/computeds with deterministic teardown -- the reactivity pillar beside lite-di-health. FE dashboards use lite-signal-decorators instead. WARM/COLD only, never the pick path. Home of the `lite-pick-devtools` SNAPSHOT MODEL (see design/pool-scope.md s9): a SoA ring-buffer of fairness(Gini)/throughput/latency-percentile snapshots off the ~10 Hz tick -- NO rebalance/queue-age telemetry (lite-pick is a selector, not a scheduler; those belong to lite-worker-pool #1). Combines with #5 as the devtools surface. | 1.7.0 |
| Post-1.0 #8 | **The endurance soak** (`benchmark/soak/*`, multi-hour burn-in) -- REDESIGNED per the 2026-09-26 audit (RECOMMENDATIONS section 1; ADR 0014, benchmark-only). Time-axis drift gates (per-lane early-vs-late medians across cycles), a discrete-event load model, per-strategy quality invariants + `/pool` lanes, a DDSketch p99 gate, a hot-path all-data-space 0-B/op probe, fail-closed config/provenance, a `soak:teeth` must-fail battery (incl. a 1.0.0-kernel revert the new gates catch) and a `soak:report` analyser + nightly CI. The old `Soak.mjs` (one P2C lane, lane-vs-lane gates) is retired. | The UNBOUNDED cousin of torture: run a continuous mixed-chaos workload (heavy pick streams + eligibility flap storms + whole-pool-down + load feedback + weight retuning + idle troughs) over a realistic pool for HOURS/DAYS, snapshotting RSS / GC pauses / ops-sec + RUNNING the M4 invariant checker (test/invariants.mjs, reused) at every checkpoint to catch slow drift no bounded gate can: RSS creep, GC-pause degradation, a one-in-a-billion aggregate desync, throughput decay. Emits a time-series (JSONL) + a headline summary ("ran 6h, 14B picks, RSS flat, GC major 0, invariants green at all N checkpoints") -- the A+ evidence artifact for an evaluator replacing a paid lib. Scaffold opportunistically at M6 (shares the sustained-load GC machinery), grow a lane per strategy. | any |
| Post-1.0 #8b | **Release-time relative soak A/B** -- IMPLEMENTED (benchmark-only; ADR 0017, research/soak-release-ab.md). `npm run soak:ab` + `.github/workflows/soak-ab.yml` (`workflow_dispatch`), a pure analyser (`ab-analyse.mjs`), an integrity-checked packer (`ab-pack.mjs`), a per-version `ab-accept.json`, and the `soak:ab:teeth` battery (7 controls, all behaved AS REQUIRED on the idle M4 Pro at K=10). K (10) is still provisional: a hosted A/A dispatch measures the runner's process-to-process CV, then K is fixed from the 5.3 power table. First real run gates 1.1.1 (published 1.1.0 vs the candidate). | The only trustworthy timing-regression signal on hosted runners: the previous release and the new one run INTERLEAVED in one job on the SAME runner, compared per lane with the exact Mann-Whitney test the soak gates already use (Node.js `compare.js` / Go benchstat / Bencher "relative" pattern). The nightly baseline keeps timing report-only until this exists. Release-time only (doubles that job's runtime). | 1.1.1 |
| Post-1.0 #8c | **Soak history window** (option B; CONDITIONAL) -- only if the nightly's report-only timing notes prove worth watching. | Keep ~14 nightly summaries; flag a timing change outside Q3 + 3 x IQR of the night-to-night changes AND > 5% (rustc-perf style), so the noise level is learned from our own history instead of a fixed 15%. INCONCLUSIVE until ~2 weeks of history exist. | if warranted |
| Optional peer | **lite-fastbit32 small-pool fast path** | N <= 32 eligibility in one branchless word; internal optimization, identical `pick()`, opt-in/auto. ADR 0001 Fork 5 (most reversible fork, deferred by design). | any |

---

## 4b. Deferred from the 2026-10-05 audit -- the 1.2.0 queue

The 1.1.1 kernel pass (audit Unit 3) shipped K1 (measured, reverted -- a correction only), K2, K4, K5, K9's
correctness bound, the type/doc fixes and the K11 test closures. The remaining audit items are deferred here,
greenlit one at a time like every feature. Some were latent correctness holes: K6 failed open and K8 was an
undocumented per-strategy divergence (both DONE in 1.2.0, below); K10 is DONE (1.2.0). 1.1.1
documented the contract where it could (the K7 treatment: `now` had to be `>= 0`, lifted by K6) and deferred
the code fix; each open item still wants its own pass.

| Item | What | Why deferred |
| --- | --- | --- |
| K3 | **Tie fairness for LeastConn / SED / NQ** -- a seeded uniform reservoir pick among the tied minima. | **DONE as OPT-IN (1.2.0):** `{ ties: 'random', seed }` (`TieOptions`), a skip-based reservoir (~ln k draws, 0 B/op). The rotation stays the DEFAULT: default-on missed the 1.25x bar at cap 64 in 8 of 9 cells (1.4-8.6x). The bias was re-measured in-repo: SED is the worst (weight-1 group 3.66 / 3.49 / 3.31 / 3.14 %, ~17% relative), NQ / LeastConn ~1% relative -- not the 2026-10-05 audit's "Rotating ties leave a positional bias in NQ. ... LeastConn and SED are fair." ADR 0006 amendment 2026-10-11; research/1.2.0-phase2-ties-failover.md. |
| K6 | **DONE (1.2.0).** ~~A negative `now` silently disables PeakEWMA (fails open).~~ `_stamp < 0` doubled as the "never sampled" marker, so a finite `now < 0` left every node "unsampled". Fixed with a separate `_sampled` bitmap (the user's choice over validating `now >= 0`) plus a `-Number.MAX_VALUE` seed for the pool stamp: any finite `now`, negative / offset included, learns like its translate (bit-identical when every shifted reading is exact, e.g. integer clocks below 2^53; rounding-level otherwise); `now >= 0` is byte-identical to 1.1.1 (StreamParity + `test/fixtures/peak-k6-head.json`). ADR 0009 amendment 2026-10-10. | Shipped with two new PerfGate lanes on a -1.7e15 clock (0 B/op, inlining on and off). |
| K8 | **All-zero weights mean different things per strategy, undocumented.** ConsistentHash / BoundedLoad `setWeights(all 0)` fell back (1.1.x) to equal quotas and routed everywhere (even though "weight 0 = remove"); WeightedRandom returns `PICK_NONE`. | **DONE (1.2.0):** all-zero -> `PICK_NONE` everywhere, never a throw; the CH / BL guard folds a build-time mask (`_live & _wmask`, one AND, no new branch). ADR 0010 / 0011 amendments 2026-10-10. A behaviour change that is a FIX, not a breaking change (1.1.1 documented weight 0 as a remove and all-weight-0 as fail closed); CHANGELOG migration note. |
| K10 | **Failover neighbour double share (N6 residual).** The keyed failover start landed on the failed node and the linear scan gave the next node ~2x the spill. | **DONE (1.2.0):** one weighted choice among untried, eligible, weight > 0 backends, keyed by (key, attempt); measured 1.75x at cap 8, ~2x at cap 64 before. Uses the new `weightOf(i)`. ADR 0007 Fork 2 / ADR 0013 M2 amendments 2026-10-11. |
| Failover ignores weight 0 | `/pool` failover could dispatch to a ConsistentHash / BoundedLoad backend REMOVED by weight 0 (still eligible); pre-existing since 1.0. | **DONE (1.2.0):** fixed together with K10 -- a removed backend is never chosen; with no positive-weight untried backend left the run stops and surfaces the last error (same rule as K8). RECIPES section 9. |
| CH 2^24 hard cap | A HARD `M <= 2^24` allocation cap with a `LITE_PICK_OPTION` did-you-mean, so an over-large table is a catchable `RangeError`, never a V8 fatal (packaging law). 1.1.1 shipped only the `M <= 2^31 - 1` correctness bound (K9). | **DEFERRED TO 2.0 (user decision, 2026-10-10):** 1.1.1 documented `M` valid up to `2^31 - 1` (`2^24` only recommended), so rejecting `(2^24, 2^31 - 1]` in a minor breaks SemVer. 1.2.0 keeps K9 exactly; see "2.0 candidates" below and the ADR 0010 amendment 2026-10-10. |
| `setWeights` no-op short-circuit | Skip the rebuild when the new weights equal the built snapshot. | **DONE (1.2.0):** CH / BL / WR skip (WR compares against `_built` after the K5 copy); `STAT_REBUILDS` now counts builds performed. ADR 0010 / 0012 / 0015 amendments 2026-10-10. |
| `CODES` runtime export | Export the error-code set as a runtime value (1.1.1 ships type-only `LitePickError` + `STAT_COUNT: 3`). | **DONE (1.2.0):** frozen `CODES` (14 keys, value === key) from the core, re-exported by `/pool`; census in `test/Codes.test.js`. ADR 0015 amendment 2026-10-10. |

### 2.0 candidates (breaking -- held for the next major)

| Item | What | Why not in a minor |
| --- | --- | --- |
| CH / BL hard `M <= 2^24` cap | ConsistentHash / BoundedLoad reject `M > 2^24` (16777216) with `RangeError` / `LITE_PICK_OPTION` and a did-you-mean naming 16777213 (the largest prime `<= 2^24`), before the primality test and any allocation -- a catchable error, never a multi-GB typed array (packaging law). | 1.1.1 documented `M` valid up to `2^31 - 1` (K9); rejecting an `M` it accepted is a breaking change (SemVer). Until 2.0, `M <= 2^24` is a recommendation. |
| Strict `tries` | `Pool.run` / `liteQueryFetcher` reject a `tries` that is NaN, 0, negative or fractional with a coded error instead of counting it as 1 / truncating it. | Maintainer ruling 2026-12-14: 1.x keeps the lenient reading (documented exactly: NaN / 0 / negative count as 1, a fraction is truncated), because rejecting input a minor accepted breaks callers (SemVer). |
| `Eligibility` value object | The shared eligibility unit (audit 2026-09-26 RECOMMENDATIONS section 3.1; ADR 0001, amended 1.0.1). | A breaking change deferred to 2.0 since 1.0.1 (CHANGELOG [1.0.1]). |

## 5. THE CAPSTONE (north-star, user 2026-09-23) -- a served, FUNCTIONING load-balancing system

**Status: BUILT (2026-10-05)** -- `pickEcosystem/`, served at https://peshovurtoleta.github.io/lite-pick/pickEcosystem/
(research/capstone-pickEcosystem.md, phases P0-P5): lite-worker-pool 1.1.0's `createWorkerSet` (P0); the kernel,
`bootKernel`, over real workers with a per-worker supervised scope, health and breaker (P1); Pool Scope on the live
system in the terminal (P2) and in the browser over Web Workers (P3); the hub and the Pages deploy after every gate
(P4); the soak heartbeat and the guided tour (P5). Differences from the sketch below: the backends are workers
(Web Workers in the page, worker_threads in the terminal) rather than a feed server, so the served system runs in
each visitor's tab; the heartbeat runs nightly in CI rather than under `caffeinate`; the lite-query read path,
flight-recorder replay and drain-vs-remove are not built yet.

Modeled on lite-di-container's `diEcosystem/` (a served hub page + REAL working sub-apps -- audio-rooms,
market-map with a live feed-server -- deployed via CI, "not built but functioning, anyone can see the served
system"). The lite-pick equivalent, built when the roster is complete (>= 1.0), UNIFIES the already-planned
threads into one living artifact -- the proof that an A+, zero-GC, zero-alloc module is still worth building
in the AI age (the user's explicit mission: "me and you should prove it is still possible"). It doesn't
matter how many sessions it takes.

Composition (each part is already on this roadmap; the capstone WIRES them together and SERVES them):
- **The hub page** (mirrors diEcosystem/index.html): what lite-pick is, all ten strategies, the SHIPPED
  evidence (balance anchor, GC blast-radius, the ~1.5%-vs-98% disruption headline, the fingerprint gallery),
  links into the live demos. Served on GitHub Pages via a YAML workflow -- anyone sees it, no clone.
- **A REAL fan-out service, watched LIVE** (the market-map equivalent): actual backends with real latency +
  injectable failure, a real lite-pick balancer routing real traffic, with Pool Scope (post-1.0 #5) rendering
  the live `dump()` -- flip the strategy, kill a node, watch the distribution morph + pathologies light up
  FROM REAL REQUESTS, not a sim. Functioning, not just built.
- **Both surfaces** (user requirement): the BROWSER Pool Scope (canvas) AND the TERMINAL TUI Pool Scope
  (braille/block) driving the SAME live system.
- **Kept alive by the endurance soak** (post-1.0 #8): run under `caffeinate -i` so the served demo is a
  genuinely long-running system -- the soak is the demo's heartbeat, not a canned recording.
- **The lego proof**: the service is built from lite-pick + di-health (eligibility) + lite-query (fetcher) +
  lite-charts/lite-signal (the viz) + lite-sketch (latency percentiles) -- the bricks snapping into a real
  self-balancing system.

Deliverable shape (when scoped): a `pickEcosystem/` dir (hub + the live fan-out app + browser & TUI Pool
Scope + a feed/backend server) + a GitHub Pages CI workflow. Depends on: #5 (viz, browser + TUI --
SHIPPED) and #8 (soak). Both prerequisites are now met: 1.0.1 shipped the correctness fixes (the served
system must not black-hole a failing node or misroute keys) and the #8 soak REDESIGN is done (ADR 0014:
time-axis drift gates + a clean heap sample + per-strategy quality invariants), so the capstone's "kept
alive by the endurance soak" heartbeat now has gates that measure drift over time. Design captured in
design/pool-scope.md. This is the LAST thing built, and the thing everything else was evidence for.

---

*First-pass build roadmap for lite-pick, modeled on lite-o1/ROADMAP.md + the suite
blueprint. Turns RESEARCH.md's strategy roster into one pipeline session each, substrate
and benchmark suite as dedicated sessions. Name SETTLED: LitePick (@zakkster/lite-pick).
Ownership forks SETTLED: decisions/0001-selection-kernel-boundary.md. Still open before M0:
the M5 lite-query adapter home (lite-pick/adapters vs the LiteQuery repo).*

## LiteBisect adoption lead (note added 2026-11-12 from the LiteBisect orchestrator; a LEAD, not a plan)

`@zakkster/lite-bisect` (../LiteBisect) ships per-type sorted-array search kernels for Float64Array,
Float32Array, Uint32Array, Uint16Array and Int32Array, each called as `(a, lo, hi, x)` on a sub-range:
lowerBound / upperBound in a branchless and a branchy form, lowerBoundHint (gallops from the previous
answer; coherent query streams only), segment (upper - 1), nearest (tie -> lower index), and cold
assertRange / assertSorted. Status: 1.0.0 NOT released yet (its P3: the STATISTICAL A/B and a week of
green nightly CI come first). Inventory and plan: ../LiteBisect/ROADMAP.md sections 2 and 8 (P2 adoption).

Checked 2026-11-12 (Pick.js, Pool.js): no sorted-array search today.
- The weighted path is an alias table (O(1)). `_sparsePick` (the cold degenerate-sparsity fallback, called
  at Pick.js:2411) is a linear walk over weights.
- A bisect would fit only if a cumulative-weight (CDF) array were added: upperBound over a nondecreasing
  Float64Array (inverse-CDF sampling). Not worth it on a cold path; reopen if an inverse-CDF sampling
  path is designed.

Rules if this is ever picked up:
- Adoption is this package's own reviewed change, with its own A/B that times the consumer, not the
  search alone (LiteBisect LEDGER law 1). Start only after lite-bisect 1.0 is on npm.
- Suite law: zero runtime deps. Using lite-bisect at runtime needs a maintainer decision first
  (peerDependency, or a copied kernel pinned by sha); ask before adding it.
- A site whose result feeds a write (splice / copyWithin) stays branchy unless measured: LiteBisect's
  P3 A/B read branchless SLOWER there (PRELIMINARY: one Apple M4 Pro, claims review pending).
- LiteBisect's speed evidence covers n <= 65,536 Float64 (powers of two); larger arrays are unmeasured.
