/**
 * @zakkster/lite-pick/pool -- TypeScript declarations (M5).
 *
 * The async request layer over the 0 B/op kernel: dispatch/settle in-flight counter
 * ergonomics + distinct-endpoint failover, plus a duck-typed query-cache fetcher adapter.
 */

/** The source-of-truth version stamp (re-exported from the core). */
export const VERSION: string;

/** The frozen error-code map (1.2.0), re-exported from the core: the SAME object as `CODES` there. */
export { CODES } from './Pick.js';

/**
 * `node:diagnostics_channel` names (1.1.0). Pool publishes on them only where `process.getBuiltinModule`
 * exists (Node >= 20.16 / 22.3; never in browsers), only when the channel has subscribers, and never from
 * the kernel's `pick()`. Each channel reuses ONE message object: subscribers run synchronously inside the
 * publish and must copy what they need -- after the publish the object's references are cleared.
 *
 * A subscriber that THROWS does not corrupt the dispatch loop: by the time the throw is reported `run()`
 * has already settled with its result. But `diagnostics_channel` re-raises it out of band as a process
 * `uncaughtException` on the next tick, so with NO `process.on('uncaughtException')` handler installed Node
 * TERMINATES the process (its default for an unhandled exception), after the run resolved. Keep subscribers
 * total and non-throwing -- a throw there is a subscriber bug, not a routing fault.
 */
export const POOL_CHANNEL_DISPATCH: 'lite-pick:pool:dispatch';
/** See `POOL_CHANNEL_DISPATCH`. */
export const POOL_CHANNEL_SETTLE: 'lite-pick:pool:settle';

/** A `lite-pick:pool:dispatch` message: an endpoint was chosen, its in-flight count raised, `fn` is next. */
export interface PoolDispatchMessage {
    readonly pool: Pool;
    readonly endpoint: number;
    /** 0 for the first attempt, 1 for the first failover, ... */
    readonly attempt: number;
    /** The routing key, for a key-routed run; else undefined. */
    readonly key: number | undefined;
    /** The clock reading that drove `pick(now)`, for a clocked run; else undefined. */
    readonly now: number | undefined;
}

/** A `lite-pick:pool:settle` message: `fn` resolved or threw (published before rtt feedback / failover). */
export interface PoolSettleMessage {
    readonly pool: Pool;
    readonly endpoint: number;
    readonly attempt: number;
    readonly ok: boolean;
    /** What `fn` threw (undefined when `ok`). */
    readonly error: unknown;
    /** True when `fn` threw after the run's signal aborted (a caller cancel; no penalty, no failover). */
    readonly aborted: boolean;
}

/**
 * The minimal abort-signal shape Pool reads (L15). A structural type -- NOT the global DOM
 * `AbortSignal` -- so a consumer compiling with `lib: ["ES2022"]` only (no DOM, no @types/node)
 * still type-checks. A real `AbortSignal` (DOM or node:) satisfies it.
 */
export interface AbortLike {
    readonly aborted: boolean;
    readonly reason?: unknown;
    throwIfAborted?(): void;
}

/**
 * The minimal balancer shape Pool drives. A KEYED strategy (ConsistentHash / BoundedLoad) exposes a
 * static `KEYED === true` and takes `pick(keyHash)`; a LATENCY strategy (PeakEWMA) exposes a static
 * `LATENCY === true` and takes `pick(now)`; a plain strategy takes `pick()`. All lite-pick strategies
 * satisfy this (their required-arg `pick` is bivariant-compatible with the zero-arg method here).
 */
export interface Balancer {
    /** `now` (latency clock) or `keyHash` (keyed) when the strategy requires it, else no argument. */
    pick(arg?: number): number;
    readonly capacity: number;
    readonly live: number;
    /**
     * True iff endpoint `i` is currently pickable. Distinct failover's fallback choice needs it: without
     * it no fallback is possible and the run surfaces the last error once the re-picks repeat.
     */
    isEligible?(i: number): boolean;
    /**
     * Optional (1.2.0): endpoint `i`'s weight. Distinct failover's fallback is ONE weighted choice among
     * the untried, eligible endpoints whose weight is a finite number > 0 (a weight-0 endpoint is never
     * chosen); without `weightOf` every endpoint counts as weight 1. The six weighted strategies expose it.
     * Must not throw: a throwing `weightOf` rejects the run with that error (not attempt 0's error); every
     * in-flight count the run raised is still released.
     */
    weightOf?(i: number): number;
    /** Optional latency-feedback sink (PeakEwmaBalancer); fed on settle when a clock is in use. */
    recordRtt?(i: number, sampleNs: number, now: number): void;
    /** Optional occupancy sink (BoundedLoadBalancer); fed +1 on dispatch, -1 on settle. */
    note?(i: number, delta: number): void;
}

/** Options for `Pool.run`. */
export interface RunOptions {
    /** Passed to `fn`; when already aborted, stops dispatch/failover (the abort propagates). */
    signal?: AbortLike;
    /**
     * Max distinct-endpoint attempts (default 1 = no failover). After a thrown attempt Pool re-picks (up to
     * 8 times) while the strategy repeats a tried endpoint, then makes one weighted choice among the
     * untried, eligible, positive-weight endpoints -- targeted by (key, attempt) for a keyed run (stable per
     * key), by a per-Pool sequence otherwise. No candidate left -> the run rejects with the last error.
     * Infinity or any value above 2^31 - 1 means every endpoint; NaN, 0 and negative count as 1; a fraction is
     * truncated (2.5 -> 2).
     */
    tries?: number;
    /**
     * A caller-owned nanosecond clock. REQUIRED for a latency-aware balancer (PeakEWMA): `run`
     * validates each reading is finite, drives `pick(now)`, and feeds `recordRtt` on settle (and a
     * failure penalty on a throw). For a non-latency balancer it is optional and only feeds
     * `recordRtt` if the balancer duck-types it; otherwise inert. Omitting it for a latency balancer
     * is a runtime error.
     */
    clock?: () => number;
    /**
     * An integer routing key. REQUIRED for a keyed balancer (ConsistentHash / BoundedLoad): `run`
     * drives `pick(key)` (sticky / bounded-load routing). Omitting it for a keyed balancer is a
     * runtime error. It is NOT passed to a latency balancer as `now`. An UNMARKED balancer (no
     * `KEYED` / `LATENCY` static -- e.g. a wrapper or custom keyed strategy) receives it verbatim as
     * `pick(key)`, as in 1.0.0; mark the class `static KEYED = true` to get key validation. The
     * non-keyed built-ins ignore the argument. The `note` occupancy hook is driven whenever the balancer duck-types
     * `note`, independently of `key`.
     */
    key?: number;
    /**
     * The minimum rtt penalty (nanoseconds) a thrown attempt feeds a latency-aware balancer via
     * `recordRtt(i, max(elapsed, failurePenaltyNs), done)`, so a fast-failing endpoint stops being the
     * cheapest pick. Not fed when the `signal` is aborted (a caller cancel is not the endpoint's
     * fault). Finite, > 0. Default 1e9 (1 s). RECOVERY: the penalized estimate decays back to
     * competitive after roughly `tauNs * ln(failurePenaltyNs / healthyRttNs)`, so the node is
     * periodically RE-PROBED at that cadence (recovery works) while its steady-state share stays low.
     */
    failurePenaltyNs?: number;
}

/**
 * Pool -- wraps a balancer + the caller-owned in-flight view with dispatch/settle counter
 * ergonomics and distinct-endpoint failover. `run` increments in-flight on dispatch, decrements
 * on settle, and on a thrown error keeps the failed endpoint elevated so a load-aware strategy
 * steers the next attempt elsewhere. NOT a 0 B/op path (the kernel `pick()` is).
 * Every error it throws or rejects with carries a stable `code` (1.1.0; see `LitePickErrorCode` in the
 * core): `LITE_PICK_ARGUMENT` / `LITE_PICK_ARRAY` from the constructor, `LITE_PICK_ARGUMENT` /
 * `LITE_PICK_OPTION` from `run`'s arguments, and the run-time codes listed on `run`.
 */
export class Pool {
    /**
     * @param balancer a lite-pick strategy (or duck-compatible) with `pick()`, `capacity`, `live`.
     * @param inflight the SAME caller-owned in-flight view the balancer reads (length >= capacity).
     * @throws TypeError (`LITE_PICK_ARGUMENT`) on a structurally invalid balancer; RangeError (`LITE_PICK_ARRAY`)
     *   on a bad `inflight`; RangeError (`LITE_PICK_ARGUMENT`) on a `balancer.capacity` that is not an integer >= 1.
     */
    constructor(balancer: Balancer, inflight: Uint32Array);
    /** The wrapped balancer. */
    readonly balancer: Balancer;
    /** The shared in-flight view Pool increments on dispatch and decrements on settle. */
    readonly inflight: Uint32Array;
    /**
     * Run `fn` against a chosen endpoint (in-flight incremented on dispatch, decremented on settle),
     * with up to `opts.tries` genuinely DISTINCT-endpoint failover attempts on a throw. Pool first
     * re-picks (up to 8 times) while the strategy repeats a tried endpoint, then makes ONE weighted choice
     * among the untried, eligible endpoints whose weight (`balancer.weightOf`, absent -> 1) is a finite
     * number > 0 -- targeted by (key, attempt) for a keyed run (stable per key), by a per-Pool sequence
     * for an unkeyed run; no such endpoint left -> the run rejects with the last error. A throwing
     * `weightOf` / `isEligible` rejects the run with THAT error (in-flight still released). A keyed
     * balancer requires `opts.key` and a latency balancer requires `opts.clock` (a `LITE_PICK_KEY_REQUIRED`
     * / `LITE_PICK_CLOCK_REQUIRED`-coded error otherwise); a non-finite clock reading rejects with a
     * `LITE_PICK_CLOCK_INVALID`-coded error before dispatch.
     *
     * Rejections: `LITE_PICK_NONE` when no endpoint is eligible; the last error when every attempt
     * fails; an already-aborted `signal` dispatches NOTHING and rejects (the signal's `reason`, or a
     * `LITE_PICK_ABORTED`-coded error). Feedback is loud and never re-runs `fn`: if SETTLE-time feedback
     * after a SUCCESS fails (clock throws / non-finite, or `recordRtt` throws), `run` rejects with a
     * `LITE_PICK_FEEDBACK`-coded error carrying `.cause` (the feedback error) and `.result` (fn's
     * resolved value). If PENALTY feedback after a FAILURE fails, `run` throws fn's error object
     * unchanged (identity preserved) with the feedback error attached as a non-enumerable
     * `liteFeedbackError`. A backwards-stepping but finite clock reading records NO rtt sample and
     * resolves normally (a failed attempt still records the full penalty). `opts` may be omitted or `null`.
     */
    run<T>(fn: (endpoint: number, signal?: AbortLike) => Promise<T> | T, opts?: RunOptions | null): Promise<T>;
}

/** Context passed to the per-endpoint fetcher. */
export interface PerEndpointContext {
    endpoint: number;
    key: any;
    signal?: AbortLike;
}

/** Context a query cache passes to the produced fetcher (lite-query's fetcher shape). */
export interface FetcherContext {
    key: any;
    signal?: AbortLike;
}

/** Options for `liteQueryFetcher`. */
export interface FetcherOptions {
    /**
     * Max distinct-endpoint attempts across the pool (default 1), forwarded to `pool.run`: Infinity or any value
     * above 2^31 - 1 means every endpoint; NaN, 0 and negative count as 1; a fraction is truncated.
     */
    tries?: number;
    /** A nanosecond clock forwarded to a latency-aware balancer (PeakEWMA); otherwise inert. */
    clock?: () => number;
    /** Minimum rtt penalty a thrown attempt feeds a latency-aware balancer; forwarded to `pool.run`. */
    failurePenaltyNs?: number;
}

/**
 * Adapt a Pool into a `({ key, signal }) => Promise` fetcher for a query cache (lite-query, or
 * any fetcher-shaped consumer). Imports nothing from lite-query -- duck-typed, zero peers.
 */
export function liteQueryFetcher<T>(
    pool: Pool,
    perEndpoint: (ctx: PerEndpointContext) => Promise<T> | T,
    opts?: FetcherOptions,
): (ctx: FetcherContext) => Promise<T>;
