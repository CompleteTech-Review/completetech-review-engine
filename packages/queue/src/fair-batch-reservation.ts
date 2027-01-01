import { planFairDispatchBatch, type FairDispatchBatchOptions } from './dispatch-batch.js';
import type { FairDispatchCapacity, FairDispatchJob } from './fair-dispatch.js';

export interface FairDispatchLimits {
  global: number;
  endpoints: ReadonlyMap<string, number>;
}

export interface FairBatchReservation<T extends FairDispatchJob = FairDispatchJob> {
  readonly job: T;
  readonly released: boolean;
  /** Release this reservation's global and endpoint capacity exactly once. */
  release(): boolean;
}

export interface FairBatchAcquireResult<T extends FairDispatchJob = FairDispatchJob> {
  readonly reservations: FairBatchReservation<T>[];
  readonly capacityBefore: FairDispatchCapacity;
  readonly capacityAfter: FairDispatchCapacity;
  readonly cursorBefore: string | undefined;
  readonly cursor: string | undefined;
}

export interface FairBatchMetrics {
  readonly activeCount: number;
  readonly maxGlobalInFlight: number;
  readonly maxEndpointInFlight: ReadonlyMap<string, number>;
}

export type FairBatchAcquireOptions = Omit<FairDispatchBatchOptions, 'cursor'>;

function isNonNegativeSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * Process-local coordinator that serializes fair dispatch batch selection
 * against live global and endpoint reservations. It assumes caller-trusted
 * eligible jobs and does not provide distributed locking or queue durability.
 */
export class FairBatchCoordinator {
  private readonly globalLimit: number;
  private readonly endpointLimits = new Map<string, number>();
  private readonly endpointInFlight = new Map<string, number>();
  private readonly maxEndpointInFlight = new Map<string, number>();
  private readonly activeIds = new Set<string>();
  private globalInFlight = 0;
  private maxGlobalInFlight = 0;
  private cursor: string | undefined;
  private tail: Promise<void> = Promise.resolve();

  constructor(limits: FairDispatchLimits, initialCursor?: string) {
    if (!isNonNegativeSafeInteger(limits.global)) throw new Error('Invalid dispatch capacity');
    for (const [endpointId, limit] of limits.endpoints) {
      if (typeof endpointId !== 'string' || !endpointId || !isNonNegativeSafeInteger(limit)) {
        throw new Error('Invalid dispatch capacity');
      }
      this.endpointLimits.set(endpointId, limit);
      this.endpointInFlight.set(endpointId, 0);
      this.maxEndpointInFlight.set(endpointId, 0);
    }
    if (initialCursor !== undefined && (typeof initialCursor !== 'string' || !initialCursor)) {
      throw new Error('Invalid dispatch cursor');
    }
    this.globalLimit = limits.global;
    this.cursor = initialCursor;
  }

  capacity(): FairDispatchCapacity {
    return {
      global: { inFlight: this.globalInFlight, limit: this.globalLimit },
      endpoints: new Map(
        [...this.endpointLimits].map(([endpointId, limit]) => [
          endpointId,
          { inFlight: this.endpointInFlight.get(endpointId) ?? 0, limit },
        ]),
      ),
    };
  }

  currentCursor(): string | undefined {
    return this.cursor;
  }

  activeJobIds(): ReadonlySet<string> {
    return new Set(this.activeIds);
  }

  metrics(): FairBatchMetrics {
    return {
      activeCount: this.activeIds.size,
      maxGlobalInFlight: this.maxGlobalInFlight,
      maxEndpointInFlight: new Map(this.maxEndpointInFlight),
    };
  }

  /**
   * Serialize batch planning and reservation acquisition across concurrent
   * callers in this process. Errors reject only the failing caller.
   */
  acquireBatch<T extends FairDispatchJob>(
    jobs: readonly T[],
    options: FairBatchAcquireOptions,
  ): Promise<FairBatchAcquireResult<T>> {
    const run = this.tail.then(() => this.acquireBatchNow(jobs, options));
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private acquireBatchNow<T extends FairDispatchJob>(
    jobs: readonly T[],
    options: FairBatchAcquireOptions,
  ): FairBatchAcquireResult<T> {
    for (const job of jobs) {
      if (this.activeIds.has(job.id)) {
        throw new Error('Duplicate active dispatch job ID');
      }
    }

    const capacityBefore = this.capacity();
    const cursorBefore = this.cursor;
    const plan = planFairDispatchBatch(jobs, capacityBefore, {
      cursor: cursorBefore,
      maxJobs: options.maxJobs,
    });

    if (plan.jobs.length > 0) {
      this.cursor = plan.cursor;
    }

    const reservations = plan.jobs.map((job) => this.reserve(job));
    const capacityAfter = this.capacity();

    return {
      reservations,
      capacityBefore,
      capacityAfter,
      cursorBefore,
      cursor: this.cursor,
    };
  }

  private reserve<T extends FairDispatchJob>(job: T): FairBatchReservation<T> {
    this.activeIds.add(job.id);
    this.globalInFlight += 1;
    this.maxGlobalInFlight = Math.max(this.maxGlobalInFlight, this.globalInFlight);

    const nextEndpointInFlight = (this.endpointInFlight.get(job.endpointId) ?? 0) + 1;
    this.endpointInFlight.set(job.endpointId, nextEndpointInFlight);
    this.maxEndpointInFlight.set(
      job.endpointId,
      Math.max(this.maxEndpointInFlight.get(job.endpointId) ?? 0, nextEndpointInFlight),
    );

    let settled = false;
    const release = (): boolean => {
      if (settled) return false;
      settled = true;
      this.activeIds.delete(job.id);
      this.globalInFlight -= 1;
      const current = this.endpointInFlight.get(job.endpointId) ?? 0;
      this.endpointInFlight.set(job.endpointId, current - 1);
      return true;
    };

    return {
      job,
      get released() {
        return settled;
      },
      release,
    };
  }
}
