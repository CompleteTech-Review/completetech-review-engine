import {
  selectFairDispatch,
  type FairDispatchCapacity,
  type FairDispatchJob,
} from './fair-dispatch.js';

/** Hard upper bound prevents a caller from turning a batch into unbounded work. */
export const MAX_FAIR_DISPATCH_BATCH_SIZE = 1_000;

export type FairDispatchBatchOptions = {
  cursor?: string | undefined;
  maxJobs: number;
};

export type FairDispatchBatchResult<T extends FairDispatchJob> = {
  jobs: T[];
  remainingCapacity: FairDispatchCapacity;
  cursor: string | undefined;
};

/**
 * Plan a bounded batch against a private capacity copy. The caller must still
 * atomically acquire capacity for every returned job before dispatching it.
 */
export function planFairDispatchBatch<T extends FairDispatchJob>(
  jobs: readonly T[],
  capacity: FairDispatchCapacity,
  options: FairDispatchBatchOptions,
): FairDispatchBatchResult<T> {
  if (
    !Number.isSafeInteger(options.maxJobs) ||
    options.maxJobs < 1 ||
    options.maxJobs > MAX_FAIR_DISPATCH_BATCH_SIZE
  )
    throw new Error('Invalid dispatch batch size');

  const ids = new Set<string>();
  for (const job of jobs) {
    if (ids.has(job.id)) throw new Error('Duplicate dispatch job ID');
    ids.add(job.id);
  }

  let remainingCapacity: FairDispatchCapacity = {
    global: { ...capacity.global },
    endpoints: new Map([...capacity.endpoints].map(([id, entry]) => [id, { ...entry }])),
  };
  let cursor = options.cursor;
  const selected: T[] = [];
  const remainingJobs = [...jobs];

  while (selected.length < options.maxJobs) {
    const result = selectFairDispatch(remainingJobs, remainingCapacity, cursor);
    cursor = result.cursor;
    if (!result.job) break;

    selected.push(result.job);
    remainingJobs.splice(
      remainingJobs.findIndex(({ id }) => id === result.job!.id),
      1,
    );
    const endpoint = remainingCapacity.endpoints.get(result.job.endpointId)!;
    remainingCapacity = {
      global: {
        inFlight: remainingCapacity.global.inFlight + 1,
        limit: remainingCapacity.global.limit,
      },
      endpoints: new Map(remainingCapacity.endpoints).set(result.job.endpointId, {
        inFlight: endpoint.inFlight + 1,
        limit: endpoint.limit,
      }),
    };
  }

  return { jobs: selected, remainingCapacity, cursor };
}
