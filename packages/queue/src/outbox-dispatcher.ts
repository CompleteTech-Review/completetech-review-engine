import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { QueueError, type Reference } from './protocol.js';

/** A store-issued fence; epoch is a decimal bigint, never a JavaScript number. */
export interface OutboxLease {
  reference: Reference;
  /** Trusted store metadata for the checked tenant transaction, never sent to SQS. */
  tenantId: string;
  owner: string;
  epoch: string;
  attempt: number;
}

/** All operations must honor cancellation and commit before resolving. */
export interface OutboxStore {
  claim(
    options: { owner: string; limit: number; leaseMs: number; reference?: Reference },
    signal?: AbortSignal,
  ): Promise<OutboxLease[] & { unavailable?: boolean }>;
  /** False means this sender no longer holds the current lease. */
  confirm(lease: OutboxLease, signal?: AbortSignal): Promise<boolean>;
  defer(
    lease: OutboxLease,
    retry: { delayMs: number; outcome: 'failed' | 'unknown' },
    signal?: AbortSignal,
  ): Promise<boolean>;
}

export interface OutboxDispatcherOptions {
  batchSize?: number;
  concurrency?: number;
  leaseMs?: number;
  deadlineMs?: number;
  pollMs?: number;
  initialRetryMs?: number;
  maxRetryMs?: number;
  /** Best-effort fixed-label diagnostics; observers must not block dispatch. */
  onEvent?: (event: Readonly<OutboxDispatchEvent>) => void;
}

/** An attempted phase completed; never includes identifiers or underlying errors. */
export interface OutboxDispatchEvent {
  phase: 'claim' | 'send' | 'confirm' | 'defer';
  outcome: 'ok' | 'unknown' | 'failed' | 'stale' | 'unavailable';
  durationMs: number;
  reason?: QueueError['reason'] | 'store';
}

/** Fixed counters only: no payload, tenant, delivery identifier or raw error. */
export interface OutboxDispatchResult {
  claimed: number;
  queued: number;
  deferred: number;
  stale: number;
  recoverable: number;
  unavailable: boolean;
}

const defaults = {
  batchSize: 8,
  concurrency: 2,
  leaseMs: 30_000,
  deadlineMs: 8_000,
  pollMs: 1_000,
  initialRetryMs: 1_000,
  maxRetryMs: 300_000,
};

function captureClaimedLeases(
  leases: OutboxLease[] & { unavailable?: boolean },
  limit: number,
  targetedReference?: Reference,
): { valid: true; leases: OutboxLease[] } | { valid: false; claimed: number } {
  if (!Array.isArray(leases)) return { valid: false, claimed: 0 };
  const claimed = leases.length;
  // Enforce the batch bound before reading any entry so excess items are never inspected.
  if (claimed > limit) return { valid: false, claimed };
  const captured: OutboxLease[] = [];
  const seenReferences = new Map<unknown, Set<unknown>>();
  for (let index = 0; index < claimed; index++) {
    if (!Object.hasOwn(leases, index)) return { valid: false, claimed };
    const lease = leases[index];
    if (!lease || typeof lease !== 'object') return { valid: false, claimed };
    const rawReference = lease.reference;
    if (!rawReference || typeof rawReference !== 'object') return { valid: false, claimed };
    const reference = { ...rawReference };
    if (
      targetedReference &&
      (reference.version !== targetedReference.version || reference.id !== targetedReference.id)
    ) {
      return { valid: false, claimed };
    }
    let seenIds = seenReferences.get(reference.version);
    if (!seenIds) {
      seenIds = new Set();
      seenReferences.set(reference.version, seenIds);
    }
    if (seenIds.has(reference.id)) return { valid: false, claimed };
    seenIds.add(reference.id);
    captured.push({ ...lease, reference });
  }
  return { valid: true, leases: captured };
}

/**
 * At-least-once dispatch: an uncertain send or confirmation can produce another
 * message with the same opaque reference. Never abandon a persisted delivery.
 * The store owns due times, attempt increments and owner/epoch/expiry fencing.
 */
export class OutboxDispatcher {
  private readonly options: typeof defaults;
  private readonly onEvent: OutboxDispatcherOptions['onEvent'];
  private activeWorkers = 0;

  constructor(
    private readonly store: OutboxStore,
    private readonly queue: { send(reference: Reference, signal?: AbortSignal): Promise<void> },
    options: OutboxDispatcherOptions = {},
  ) {
    const { onEvent, ...limits } = options;
    this.options = { ...defaults, ...limits };
    this.onEvent = onEvent;
    const bounds: Array<[number, number, number]> = [
      [this.options.batchSize, 1, 100],
      [this.options.concurrency, 1, 8],
      [this.options.leaseMs, 1_000, 300_000],
      [this.options.deadlineMs, 100, 60_000],
      [this.options.pollMs, 10, 60_000],
      [this.options.initialRetryMs, 10, 300_000],
      [this.options.maxRetryMs, 10, 86_400_000],
    ];
    if (
      bounds.some(([value, min, max]) => !Number.isInteger(value) || value < min || value > max) ||
      this.options.deadlineMs >= this.options.leaseMs ||
      this.options.initialRetryMs > this.options.maxRetryMs ||
      this.options.concurrency > this.options.batchSize ||
      (onEvent !== undefined && typeof onEvent !== 'function')
    )
      throw new Error('Invalid outbox dispatcher configuration');
  }

  private observe(
    phase: OutboxDispatchEvent['phase'],
    outcome: OutboxDispatchEvent['outcome'],
    started: number,
    reason?: OutboxDispatchEvent['reason'],
  ): void {
    if (!this.onEvent) return;
    try {
      const returned: unknown = this.onEvent(
        Object.freeze({
          phase,
          outcome,
          durationMs: Math.max(0, performance.now() - started),
          ...(reason === undefined ? {} : { reason }),
        }),
      );
      // TypeScript permits an async function where a void callback is expected.
      // Its rejection is diagnostic failure too, never an unhandled rejection.
      if (returned instanceof Promise) void returned.catch(() => {});
    } catch {
      // Observability cannot change lease, retry, cancellation or completion state.
    }
  }

  /** One bounded pass, also used by HTTP acceptance for its committed reference. */
  async dispatchOnce(
    options: { reference?: Reference; signal?: AbortSignal } = {},
  ): Promise<OutboxDispatchResult> {
    const targetedReference = options.reference ? { ...options.reference } : undefined;
    const result: OutboxDispatchResult = {
      claimed: 0,
      queued: 0,
      deferred: 0,
      stale: 0,
      recoverable: 0,
      unavailable: false,
    };
    // Reserve capacity before any async work: no unbounded waiters or overlapping
    // batches. Targeted HTTP passes can share these same fixed worker slots.
    const workers = Math.min(
      options.reference ? 1 : this.options.concurrency,
      this.options.concurrency - this.activeWorkers,
    );
    if (workers === 0 || options.signal?.aborted) return { ...result, unavailable: true };
    this.activeWorkers += workers;
    const deadline = AbortSignal.timeout(this.options.deadlineMs);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    try {
      let leases: OutboxLease[] & { unavailable?: boolean };
      const claimStarted = performance.now();
      try {
        leases = await this.store.claim(
          {
            owner: randomUUID(),
            limit: targetedReference ? 1 : this.options.batchSize,
            leaseMs: this.options.leaseMs,
            ...(targetedReference ? { reference: { ...targetedReference } } : {}),
          },
          signal,
        );
      } catch {
        this.observe('claim', 'unavailable', claimStarted, 'store');
        return { ...result, unavailable: true };
      }
      const limit = targetedReference ? 1 : this.options.batchSize;
      const batch = captureClaimedLeases(leases, limit, targetedReference);
      result.claimed = batch.valid ? batch.leases.length : batch.claimed;
      // The store is trusted server code; reject malformed batches before any send.
      if (!batch.valid) {
        this.observe('claim', 'failed', claimStarted, 'store');
        return { ...result, recoverable: result.claimed, unavailable: true };
      }
      const claimedLeases = batch.leases;
      if (leases.unavailable) result.unavailable = true;
      this.observe(
        'claim',
        leases.unavailable ? 'unavailable' : 'ok',
        claimStarted,
        ...(leases.unavailable ? ['store' as const] : []),
      );
      let next = 0;
      const worker = async () => {
        while (next < claimedLeases.length) {
          const lease = claimedLeases[next++]!;
          if (signal.aborted) {
            result.recoverable++;
            continue;
          }
          const sendStarted = performance.now();
          try {
            await this.queue.send({ ...lease.reference }, signal);
            this.observe('send', 'ok', sendStarted);
          } catch (error) {
            const outcome =
              error instanceof QueueError && error.outcome === 'failed' ? 'failed' : 'unknown';
            const reason =
              error instanceof QueueError &&
              ['aborted', 'timeout', 'service', 'transport'].includes(error.reason)
                ? error.reason
                : 'transport';
            this.observe('send', outcome, sendStarted, reason);
            if (signal.aborted) {
              result.recoverable++;
              continue;
            }
            const exponent = Math.min(30, Math.max(0, lease.attempt - 1));
            const delayMs = Math.min(
              this.options.maxRetryMs,
              this.options.initialRetryMs * 2 ** exponent,
            );
            const deferStarted = performance.now();
            try {
              const deferred = await this.store.defer(lease, { delayMs, outcome }, signal);
              this.observe('defer', deferred ? 'ok' : 'stale', deferStarted);
              if (deferred) result.deferred++;
              else result.stale++;
            } catch {
              this.observe('defer', 'unavailable', deferStarted, 'store');
              result.recoverable++;
            }
            continue;
          }
          const confirmStarted = performance.now();
          try {
            const confirmed = await this.store.confirm(lease, signal);
            this.observe('confirm', confirmed ? 'ok' : 'stale', confirmStarted);
            if (confirmed) result.queued++;
            else result.stale++;
          } catch {
            this.observe('confirm', 'unavailable', confirmStarted, 'store');
            // Send may have succeeded. Keep the row for a future same-reference retry.
            result.recoverable++;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(workers, claimedLeases.length) }, worker));
      return result;
    } finally {
      this.activeWorkers -= workers;
    }
  }

  /** A caller owns the process signal and closes its store/client after this resolves. */
  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      await this.dispatchOnce({ signal });
      try {
        await delay(this.options.pollMs, undefined, { signal });
      } catch {
        if (signal.aborted) return;
        throw new Error('Outbox dispatcher wait unavailable');
      }
    }
  }
}
