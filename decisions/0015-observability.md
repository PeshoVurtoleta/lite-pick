# 0015 -- Observability: error codes, a stats slab of internal events, describe(), assertConsistent()

- Status: Accepted
- Package: @zakkster/lite-pick 1.1.0
- Builds on: ADR 0001 (selection-kernel boundary: the kernel owns as little as it can), ADR 0013 Fork 1
  (setEligible is the only eligibility writer; the Eligibility object waits for 2.0).
- Research: `research/1.1.0-kernel-and-api.md` section 7, decision D7 (accepted 2026-10-04).
- Date: 2026-10-04

## Context

1.0.x threw plain TypeError / RangeError with messages only (Pool's six run-time rejections already had a
`code`), counted nothing, and printed as a dump of private fields. Operators of Envoy, HAProxy and IPVS
expect stable error codes, counters, and a status snapshot. The kernel's constraint: none of it may touch
the healthy pick path (0 B/op, ns-scale).

## Fork 1 -- Error codes: `LITE_PICK_*` on the existing classes

Every throw keeps its class and gains `code`. Node's rule: messages may change, codes are API. Codes are
coarse on purpose (8 kernel codes: CAPACITY, ARRAY, INDEX, WEIGHT, OPTION, ARGUMENT, ABSTRACT,
INCONSISTENT), so a new validation lands in an existing code instead of growing the list.

Deviation from the research text: D7 proposed `LITE_PICK_ERR_*`. Pool has shipped `LITE_PICK_NONE`,
`LITE_PICK_ABORTED`, `LITE_PICK_FEEDBACK`, `LITE_PICK_KEY_REQUIRED`, `LITE_PICK_CLOCK_REQUIRED` and
`LITE_PICK_CLOCK_INVALID` since 0.5.0-1.0.1; renaming them is a breaking change and two prefixes in one
package is worse than one. New codes follow the shipped `LITE_PICK_*` prefix. (Still not `ERR_*`, which
reads like Node's own.)

## Fork 2 -- Counters: only what the caller cannot see, only off the healthy path

A caller-owned `Float64Array` (exact to 2^53; a Uint32Array wraps in ~7 minutes at 10M/s; BigUint64Array
allocates), indices `STAT_*` only ever appended, never reset by the library. Attached with
`attachStats(slab)`; without one the sites write a shared scratch slab, so no counting site branches.

Deviation from the research text: D7 listed `STAT_PICKS` and `STAT_PICK_NONE`. Measured (darwin arm64,
Node 26, 256 nodes): one `this._stats[0] += 1` per pick took RoundRobin from 2.1 to 5.7 ns (a
read-modify-write of one memory slot every pick serializes the loop), P2C +2%, ConsistentHash +5%. The
caller already sees every pick and every PICK_NONE, so counting them in the kernel buys nothing it cannot
count itself. Shipped instead, each on a cold or already-slow branch:

- `STAT_FALLBACK_SCANS` -- the P2C / PeakEWMA (now a cold module function `_kthEligible`, out of the hot
  `_draw`) and WeightedRandom very-sparse fallbacks, the ConsistentHash / BoundedLoad full-table sweep.
- `STAT_REBUILDS` -- every CH / BL / WR table build.
- `STAT_DISPLACED` -- a CH / BL keyed pick that leaves its home backend: the affinity-loss signal no caller
  can compute without re-deriving the table. On the probe branch only: 0 cost when the home serves;
  measured +8-12% (CH) / +2-8% (BL) per pick with HALF the pool down, ~0.5 ns per displaced pick.

## Fork 3 -- describe() and util.inspect

A cold, allocating, JSON-safe snapshot (plain arrays, copied) with base fields and per-strategy state,
for logs and admin endpoints (Envoy `/clusters`, HAProxy `show stat`). Node's inspect hook is installed by
its registry symbol `Symbol.for('nodejs.util.inspect.custom')`: no `node:util` import, a dead key in
browsers. `toJSON` was not added: `JSON.stringify(lb.describe())` is explicit and costs nothing.

## Fork 4 -- assertConsistent() (audit H2, until the 2.0 Eligibility object)

Opt-in, O(cap), throws `LITE_PICK_INCONSISTENT`: recount `live` from `eligible[]` (and reject a byte other
than 0/1 -- setEligible writes only those), SmoothWRR's eligible-weight total, WeightedRandom's table weight
sum, and BoundedLoad's noted total against the inflight sum. It detects the misuses, it does not repair them
(a repair would hide the caller's bug). For tests and debug builds.

## Consequences

- No healthy-path cost: PerfGate 34/34 at 0 B/op on Node 22 and 26 with the counting sites in place.
- The stats layout and the code list are semver API; both may only grow.
- Pool's dispatch/settle events are not counters: they are channel events (Fork 5).

## Fork 5 -- Pool events on `node:diagnostics_channel` (added with B5, 2026-10-04)

`lite-pick:pool:dispatch` `{ pool, endpoint, attempt, key, now }` and `lite-pick:pool:settle` `{ pool, endpoint,
attempt, ok, error, aborted }`, once per attempt, from `Pool.run` only (never the kernel). Plain channels, not
`TracingChannel` (stable only from Node 26.8; `tracePromise` wraps and allocates per request).

- Guarded by `hasSubscribers`, ONE reused message object per channel (research 7.2: a fresh object per publish
  cost 315-458 scavenges / 10M). Its references are cleared after the publish, so a message never retains a
  Pool or an error; a publish nested inside a subscriber gets a fresh object so the outer event stays intact.
- Measured (darwin arm64, Node 26, semi-space pinned at 1 MB, 3.5M runs over P2C): nobody subscribed, the
  same time (~125 ns/run) and the same bytes (4443 scavenges) as 1.0.x, and the same 57-register `run` frame;
  both channels subscribed, +18-24 ns/run (two events) and still 4443 scavenges. (An unpinned semi-space showed
  2642 vs 2942 scavenges for identical bytes -- V8's dynamic sizing, not allocation; pin it when comparing.)
- Loaded with `process.getBuiltinModule('node:diagnostics_channel')` inside a try/catch: browsers, Node 18 and
  anything without it get no channels, and the module needs no top-level await (which would break `require()`
  of it on Node 22+). Observability can never break a Pool.
- A throwing subscriber does not affect the run: Node reports it as an uncaught exception on the next tick.

## Amendment 2026-10-10 (1.2.0): `STAT_REBUILDS` counts builds performed; the `CODES` runtime export

- **`STAT_REBUILDS` semantics.** It counts a table build actually PERFORMED. A ConsistentHash / BoundedLoad /
  WeightedRandom `setWeights` whose weights equal the built snapshot now performs none and counts nothing
  (ADR 0010 / 0012 amendments 2026-10-10); `rebuild()` and every real reweight still count one. The index and
  `STAT_COUNT` (3) are unchanged.
- **`CODES`.** Fork 1 shipped the codes as strings plus a type (`LitePickErrorCode`); 1.2.0 adds the runtime
  value: `export const CODES` -- a frozen object, value === key, all 14 codes (8 kernel + 6 /pool). `/pool`
  re-exports the SAME object; `Pick.d.ts` types it `{ readonly [K in LitePickErrorCode]: K }`. The throw sites
  keep their literals; `test/Codes.test.js` is the census: the key set equals the d.ts union, every thrown code
  (`_err(X, 'LITE_PICK_*'` / `code = 'LITE_PICK_*'`) is a key, and every key is thrown somewhere (the census
  skips the CODES block itself, or "every key used" would pass trivially).

## Amendment 2026-12-08 (unreleased): the inspect hook and the Pool channels move out of bundler roots

- **What moved, and why.** Fork 3's hook was a computed `[Symbol.for('nodejs.util.inspect.custom')]` member of
  `class BalancerBase`; a computed member key made esbuild keep the whole class in every bundle that takes anything
  from `Pick.js`. The hook is now installed once at module load by a cold installer, `_scratch(BalancerBase)` (which
  also returns the stats scratch slab), with `Object.defineProperty(..., { writable: true, enumerable: false,
  configurable: true })`; the function is a method of an object literal inside a function-level `'use strict'`.
  Fork 5's channels were bare module-level property reads on the pair (`_ch.dispatch` / `_ch.settle`); they now come
  from one cold helper, `_chOf(ch, settle)`, with a null guard (no pair -> both null). Sources: `Pick.js` :141-142
  and :401-428; `Pool.js` :48-78.
- **What a `/* @__PURE__ */` annotation promises.** The annotated CALL has no side effect the bundler must keep when
  its result is unused. It is the author's promise, not checked by the bundler, and it becomes FALSE if the callee
  ever gains a side effect something else relies on. One case is deliberate: `_scratch` DOES have a side effect (it
  installs the hook on the prototype). The annotation is sound only because every construction reads the slab it
  returns, so a bundle that keeps any balancer class keeps the call (comment above `Pick.js` :410). A bundle with no
  balancer class has nothing to print.
- **The five sites this change adds.** FOUR are load-bearing on esbuild 0.28.2: `Pick.js`:428
  `_scratch(BalancerBase)`, `Pool.js`:76 `_channels()`, `Pool.js`:77 `_chOf(_ch, false)`, `Pool.js`:78
  `_chOf(_ch, true)`. ONE is defensive: `Pick.js`:142 `Symbol.for('nodejs.util.inspect.custom')`
  (esbuild 0.28.2 already treats `Symbol.for('<literal>')` as pure; dropping that annotation stays clean).
  Each load-bearing site has a must-be-red control in `test/TreeShake.test.js` (c9-M2, c9-M6, c9-M4a,
  c9-M5a); the defensive one has a pinned-clean control (c9-M3). `Pick.js`:124 (`CODES`, `Object.freeze`) is an
  older sixth annotation: not part of this change, and it has no mutant in `test/TreeShake.test.js`.
- **Identity kept, and where it is gated.** The hook is an own, non-enumerable, writable, configurable method of
  `BalancerBase.prototype` (not own on any of the ten strategies' prototypes), name `[nodejs.util.inspect.custom]`,
  length 3, not a constructor, strict in esm / cjs / iife bundles (`test/Observability.test.js` D3 and D4). Channel
  loading is one `process.getBuiltinModule` call and two `channel()` calls, all-or-nothing
  (`test/PoolChannels.test.js` P7 and P8). Both are DETERMINISTIC gates in `npm test`; no timing claim.
- **Observable differences (all cold).** `Function.prototype.toString.call(BalancerBase)` 5883 -> 5416 chars; the
  hook's own source text 352 -> 376 chars (indentation); V8's internal debug name of the hook function '' -> 'm',
  measured in coverage `functionName` and `--print-bytecode` output; `hook.name`, `util.inspect` and the name in
  stack frames / the CallSite API are unchanged (frame positions move with the source). Other tools that print V8
  debug names (e.g. CPU profiles) were not probed.
- **Correction to Fork 5's measurement line.** The 2026-10-04 line above says "the same 57-register `run` frame";
  it is left as written. On 77ba67b (Pool.js 5ba809f1) and on 877f360 (Pool.js 4fda82f4), `Pool#run` measures 1774 B
  of bytecode, 58 registers, 3 parameters (Node v26.8.2), unchanged by this change; the 57 is the 2026-10-04
  measurement's own figure (the B5 build, not re-measured in this cycle).
- **Limits.** esbuild 0.28.2 only (rollup, terser and webpack are untested). TreeShake rows: `minify: false` only
  (`test/TreeShake.test.js` :8); D4's strictness cells run minify off and on. On the Node 18 no-install CI leg the
  esbuild-backed rows are named skips (every TreeShake bundle row; Observability D4 and its control mS), so a
  bundling regression and a lost `'use strict'` are seen only on the installed legs. Still running there:
  Observability D0 and D3 and controls mX / mE / mF / mU; PoolChannels P7 / P8 and controls mD / mT / mC / mL /
  mR / mW (they use a fake `diagnostics_channel` behind a stubbed `process.getBuiltinModule`, so they need
  neither esbuild nor a real channel). P7 snapshots its call counts at the end of the import, so channels
  created later (on a first run) are red (control mL). Counts from this cycle's untimed runs (HEAD b5f3629, the
  test files of ad3b383; tests / pass / skipped per file): on Node v26.8.2 (node_modules installed)
  Observability 17 / 17 / 0, PoolChannels 17 / 17 / 0, TreeShake 65 / 65 / 0; on Node v18.20.8 (no
  node_modules) Observability 17 / 15 / 2, PoolChannels 17 / 12 / 5, TreeShake 65 / 10 / 55.

## Amendment 2026-12-14 (unreleased): `STAT_DISPLACED`, `tieCursor` and the eligibility byte, stated exactly

Found by the 2026-12-11 audit.

- **`STAT_DISPLACED` (Fork 2).** It counts a ConsistentHash / BoundedLoad keyed pick that did not return its home
  slot's backend: the home is down, or (BoundedLoad) it is over cap and the probe window holds an eligible under-cap
  backend. An over-cap home returned anyway, because no eligible backend in the window is under cap, is NOT counted.
  Through 1.2.1 BoundedLoad counted it, so displaced reads lower on BoundedLoad pools that run at their cap. Still
  counted only off the healthy path.
- **`tieCursor` (Fork 3).** `describe().tieCursor` is the next scan's start, in [0, capacity); -1 under
  `ties: 'random'`. It could read `capacity` before.
- **Eligibility byte (Fork 4).** Any non-zero byte counts as up (the constructor accepts 2..255); `setEligible` writes
  only 0 or 1, and marking up a node whose byte is already 2..255 no longer counts it into `live` twice.
  `assertConsistent` still rejects a byte above 1 (`LITE_PICK_INCONSISTENT`).
