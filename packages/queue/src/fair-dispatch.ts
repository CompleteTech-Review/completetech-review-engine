/** An already eligible job with caller-trusted identities. Larger priority wins. */
export interface FairDispatchJob {
  id: string;
  tenantId: string;
  endpointId: string;
  priority: number;
}

export interface FairDispatchCapacity {
  global: { inFlight: number; limit: number };
  endpoints: ReadonlyMap<string, { inFlight: number; limit: number }>;
}

export interface FairDispatchResult<T extends FairDispatchJob> {
  job?: T;
  cursor: string | undefined;
}

/** Select at most one job; the caller must reserve capacity before another decision. */
export function selectFairDispatch<T extends FairDispatchJob>(
  jobs: readonly T[],
  capacity: FairDispatchCapacity,
  cursor?: string,
): FairDispatchResult<T> {
  const validCount = (n: number) => Number.isSafeInteger(n) && n >= 0;
  const validCapacity = (entry: { inFlight: number; limit: number }) =>
    validCount(entry.inFlight) && validCount(entry.limit);
  if (!validCapacity(capacity.global)) throw new Error('Invalid dispatch capacity');
  for (const [id, entry] of capacity.endpoints) {
    if (!id || !validCapacity(entry)) throw new Error('Invalid dispatch capacity');
  }
  if (cursor !== undefined && (typeof cursor !== 'string' || !cursor))
    throw new Error('Invalid dispatch cursor');
  for (const job of jobs) {
    if (
      typeof job.id !== 'string' ||
      !job.id ||
      typeof job.tenantId !== 'string' ||
      !job.tenantId ||
      typeof job.endpointId !== 'string' ||
      !job.endpointId ||
      !Number.isFinite(job.priority)
    )
      throw new Error('Invalid dispatch job');
  }
  if (capacity.global.inFlight >= capacity.global.limit) return { cursor };

  const best = new Map<string, T>();
  for (const job of jobs) {
    const endpoint = capacity.endpoints.get(job.endpointId);
    if (!endpoint || endpoint.inFlight >= endpoint.limit) continue;
    const previous = best.get(job.tenantId);
    if (!previous || job.priority > previous.priority) best.set(job.tenantId, job);
  }
  const tenants = [...best.keys()].sort();
  const next = tenants.find((tenant) => cursor === undefined || tenant > cursor) ?? tenants[0];
  if (next === undefined) return { cursor };
  return { job: best.get(next)!, cursor: next };
}
