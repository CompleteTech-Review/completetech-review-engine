/**
 * Per-installation write queue paced by token buckets.
 *
 * Spec §4A (secondary rate limits) is not in this repository, so the contract below is
 * GitHub's public documentation of secondary rate limits for the REST API
 * (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api):
 *
 * - at most 100 concurrent requests, shared between REST and GraphQL;
 * - at most 900 points per minute for REST endpoints; most GET, HEAD and OPTIONS cost
 *   1 point and most POST, PATCH, PUT and DELETE cost 5 points, with undisclosed
 *   endpoint-specific exceptions;
 * - at most 80 content-generating requests per minute and 500 per hour;
 * - best practice: make mutative requests serially and wait at least one second between
 *   them.
 *
 * Every mutating request counts as a write, including check-run creation
 * (`POST /repos/{owner}/{repo}/check-runs`) and check-run updates
 * (`PATCH /repos/{owner}/{repo}/check-runs/{id}`). GitHub does not list which endpoints
 * are "content-generating", so every write is charged against the content budget.
 */

import { addAbortListener } from 'node:events';

export const GITHUB_SECONDARY_RATE_LIMITS = Object.freeze({
  maxConcurrentRequests: 100,
  restPointsPerMinute: 900,
  readPoints: 1,
  writePoints: 5,
  contentRequestsPerMinute: 80,
  contentRequestsPerHour: 500,
  minWriteIntervalMs: 1000,
});

const MINUTE = 60_000;
const HOUR = 3_600_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** A token bucket: `capacity` tokens, refilled continuously at `refillPerMs`. */
export interface TokenBucketLimit {
  readonly capacity: number;
  readonly refillPerMs: number;
}

/**
 * The most tokens a bucket can release in any window of `windowMs`: a full bucket plus
 * the refill during the window. A bucket is within a documented "N per window" limit
 * only when this is at most N.
 */
export function maxWritesInWindow(limit: TokenBucketLimit, windowMs: number): number {
  return limit.capacity + limit.refillPerMs * windowMs;
}

export interface WriteQueueLimits {
  /** Writes per installation are dispatched one at a time, at least this far apart. */
  readonly minIntervalMs: number;
  /** Every write takes one token from every bucket. */
  readonly buckets: readonly TokenBucketLimit[];
  /** Writes allowed to wait per installation before new writes are refused. */
  readonly maxQueuedPerInstallation: number;
}

/**
 * Defaults sized so that in any sliding window the queue stays within the documented
 * limits even from a full bucket: at most 20 + 60 = 80 writes in any minute, and at most
 * 100 + 400 = 500 writes in any hour (sustained 400 per hour). Serial dispatch with a
 * one-second spacing also caps a minute at 60 writes. Assuming ordinary 5-point
 * writes, that uses 300 of the 900 REST points; this is an estimate, not guaranteed
 * read headroom for endpoints with different costs or other concurrent clients.
 */
export const DEFAULT_WRITE_QUEUE_LIMITS: WriteQueueLimits = Object.freeze({
  minIntervalMs: GITHUB_SECONDARY_RATE_LIMITS.minWriteIntervalMs,
  buckets: Object.freeze([
    Object.freeze({ capacity: 20, refillPerMs: 60 / MINUTE }),
    Object.freeze({ capacity: 100, refillPerMs: 400 / HOUR }),
  ]),
  maxQueuedPerInstallation: 1000,
});

export type GitHubRequestKind = 'read' | 'write';

const writeMethods = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const readMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Classify a REST request by its method; unknown methods are refused, never guessed. */
export function classifyGitHubRequest(method: string): GitHubRequestKind {
  const upper = method.toUpperCase();
  if (writeMethods.has(upper)) return 'write';
  if (readMethods.has(upper)) return 'read';
  throw new WriteQueueError('configuration');
}

/** Usual secondary-limit point estimate; method alone cannot identify endpoint exceptions. */
export function requestPoints(method: string): number {
  return classifyGitHubRequest(method) === 'write'
    ? GITHUB_SECONDARY_RATE_LIMITS.writePoints
    : GITHUB_SECONDARY_RATE_LIMITS.readPoints;
}

export type WriteQueueReason = 'configuration' | 'busy' | 'cancelled';

export class WriteQueueError extends Error {
  constructor(public readonly reason: WriteQueueReason) {
    super(`GitHub write was not dispatched: ${reason}`);
    this.name = 'WriteQueueError';
  }
}

export interface WriteRequest {
  /** GitHub installation ID; each installation has its own queue and buckets. */
  readonly installationId: string;
  readonly method: string;
}

export interface WriteQueue {
  /**
   * Run `write` when the installation's budget allows. A write is charged when it is
   * dispatched, whatever its outcome: GitHub counts the request, not its success.
   * Aborting `signal` before dispatch removes the write without charging it.
   */
  schedule<T>(
    request: WriteRequest,
    write: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
  /** Hold every write for an installation until `delayMs` from now (e.g. Retry-After). */
  pause(installationId: string, delayMs: number): void;
  /** Writes waiting (not yet dispatched) for an installation. */
  pending(installationId: string): number;
}

export interface WriteQueueOptions {
  readonly limits?: WriteQueueLimits;
  /** Monotonic time in milliseconds. Defaults to performance.now(). */
  readonly now?: () => number;
}

interface Entry {
  readonly run: () => void;
  readonly signal: AbortSignal | undefined;
  readonly cancel: () => void;
  abortSubscription: ReturnType<typeof addAbortListener> | undefined;
}

interface Installation {
  readonly queue: Entry[];
  readonly tokens: number[];
  refilledAt: number;
  nextAt: number;
  running: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

const installationId = /^[1-9][0-9]{0,15}$/;

function validLimits(limits: WriteQueueLimits): boolean {
  return (
    Number.isFinite(limits.minIntervalMs) &&
    limits.minIntervalMs >= 0 &&
    Number.isSafeInteger(limits.maxQueuedPerInstallation) &&
    limits.maxQueuedPerInstallation > 0 &&
    limits.buckets.length > 0 &&
    limits.buckets.every(
      (bucket) =>
        Number.isFinite(bucket.capacity) &&
        bucket.capacity >= 1 &&
        Number.isFinite(bucket.refillPerMs) &&
        bucket.refillPerMs > 0,
    )
  );
}

export function createWriteQueue(options: WriteQueueOptions = {}): WriteQueue {
  const limits = options.limits ?? DEFAULT_WRITE_QUEUE_LIMITS;
  if (!validLimits(limits)) throw new WriteQueueError('configuration');
  const buckets = limits.buckets.map((bucket) => ({ ...bucket }));
  const now = options.now ?? (() => performance.now());
  const installations = new Map<string, Installation>();

  function state(id: string): Installation {
    let current = installations.get(id);
    if (!current) {
      current = {
        queue: [],
        tokens: buckets.map((bucket) => bucket.capacity),
        refilledAt: now(),
        nextAt: -Infinity,
        running: false,
        timer: undefined,
      };
      installations.set(id, current);
    }
    return current;
  }

  function refill(current: Installation, at: number): void {
    const elapsed = Math.max(0, at - current.refilledAt);
    current.refilledAt = Math.max(current.refilledAt, at);
    buckets.forEach((bucket, index) => {
      current.tokens[index] = Math.min(
        bucket.capacity,
        current.tokens[index]! + elapsed * bucket.refillPerMs,
      );
    });
  }

  /** Milliseconds until a write may be dispatched; 0 when it may go now. */
  function wait(current: Installation, at: number): number {
    let delay = Math.max(0, current.nextAt - at);
    buckets.forEach((bucket, index) => {
      const missing = 1 - current.tokens[index]!;
      if (missing > 0) delay = Math.max(delay, Math.ceil(missing / bucket.refillPerMs));
    });
    return delay;
  }

  function idle(id: string, current: Installation, at: number): void {
    // Forget an installation only once forgetting it is indistinguishable from keeping
    // it: no queue, nothing running, every bucket full and no spacing or pause pending.
    // Clear any armed timer first: a refill timer left behind would later run against a
    // forgotten state and, without the identity check, delete a newer live state.
    const full = buckets.every((bucket, index) => current.tokens[index]! >= bucket.capacity);
    if (current.queue.length === 0 && !current.running && full && current.nextAt <= at) {
      if (current.timer) {
        clearTimeout(current.timer);
        current.timer = undefined;
      }
      if (installations.get(id) === current) installations.delete(id);
    }
  }

  function arm(id: string, current: Installation, delay: number): void {
    if (current.timer) clearTimeout(current.timer);
    // Node falls back to a 1 ms timeout above this limit. Recheck the deadline
    // when a capped timer fires and arm another timer if necessary.
    current.timer = setTimeout(
      () => {
        current.timer = undefined;
        drain(id, current);
      },
      Math.min(Math.ceil(delay), MAX_TIMER_DELAY_MS),
    );
    // A timer that only waits for buckets to refill must not keep the process alive, but
    // one that dispatches waiting writes must, or a short-lived process would exit with
    // those writes unsettled. drain() re-arms whenever the queue changes, so the choice
    // is always made against the current queue.
    if (current.queue.length === 0) current.timer.unref?.();
  }

  function drain(id: string, current: Installation): void {
    if (current.running) return;
    const at = now();
    refill(current, at);
    let entry = current.queue[0];
    while (entry?.signal?.aborted) {
      current.queue.shift();
      entry.abortSubscription?.[Symbol.dispose]();
      entry.cancel();
      entry = current.queue[0];
    }
    if (!entry) {
      const delay = Math.max(
        current.nextAt - at,
        ...buckets.map((bucket, index) =>
          Math.ceil((bucket.capacity - current.tokens[index]!) / bucket.refillPerMs),
        ),
      );
      if (delay <= 0) idle(id, current, at);
      else arm(id, current, delay);
      return;
    }
    const delay = wait(current, at);
    if (delay > 0) {
      arm(id, current, delay);
      return;
    }
    if (current.timer) {
      clearTimeout(current.timer);
      current.timer = undefined;
    }
    current.queue.shift();
    entry.abortSubscription?.[Symbol.dispose]();
    buckets.forEach((_, index) => {
      current.tokens[index]! -= 1;
    });
    current.nextAt = at + limits.minIntervalMs;
    current.running = true;
    entry.run();
  }

  function finished(id: string, current: Installation): void {
    current.running = false;
    drain(id, current);
  }

  return {
    schedule<T>(
      request: WriteRequest,
      write: (signal: AbortSignal) => Promise<T>,
      signal?: AbortSignal,
    ): Promise<T> {
      if (
        !request ||
        typeof request.installationId !== 'string' ||
        !installationId.test(request.installationId) ||
        typeof request.method !== 'string' ||
        typeof write !== 'function'
      )
        return Promise.reject(new WriteQueueError('configuration'));
      try {
        if (classifyGitHubRequest(request.method) !== 'write')
          return Promise.reject(new WriteQueueError('configuration'));
      } catch (error) {
        return Promise.reject(error);
      }
      if (signal?.aborted) return Promise.reject(new WriteQueueError('cancelled'));
      const id = request.installationId;
      const current = state(id);
      if (current.queue.length >= limits.maxQueuedPerInstallation)
        return Promise.reject(new WriteQueueError('busy'));
      return new Promise<T>((resolve, reject) => {
        const entry: Entry = {
          signal,
          cancel: () => reject(new WriteQueueError('cancelled')),
          abortSubscription: undefined,
          run: () => {
            const controller = new AbortController();
            const inFlightAbort = signal
              ? addAbortListener(signal, () => controller.abort(signal.reason))
              : undefined;
            // Invoke in this dispatch turn. The async wrapper captures synchronous
            // throws without delaying the call or running cleanup inline.
            const invoke = async () => write(controller.signal);
            invoke()
              .then(resolve, reject)
              .finally(() => {
                inFlightAbort?.[Symbol.dispose]();
                finished(id, current);
              });
          },
        };
        if (signal) {
          entry.abortSubscription = addAbortListener(signal, () => {
            const index = current.queue.indexOf(entry);
            if (index < 0) return;
            current.queue.splice(index, 1);
            entry.abortSubscription?.[Symbol.dispose]();
            entry.cancel();
            drain(id, current);
          });
        }
        current.queue.push(entry);
        drain(id, current);
      });
    },
    pause(id: string, delayMs: number): void {
      if (!installationId.test(id) || !Number.isFinite(delayMs) || delayMs < 0)
        throw new WriteQueueError('configuration');
      const current = state(id);
      current.nextAt = Math.max(current.nextAt, now() + delayMs);
      drain(id, current);
    },
    pending(id: string): number {
      return installations.get(id)?.queue.length ?? 0;
    },
  };
}
