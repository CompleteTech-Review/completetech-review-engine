export const QUEUE_REDRIVE_CYCLE_REVIEW_VERSION = '1.0.0';

const MAX_QUEUES = 1000;
const MAX_ID_LENGTH = 256;

export interface QueueRedriveIdentity {
  readonly scope: string;
  readonly name: string;
}

export type QueueRedriveDestination =
  | ({ readonly kind: 'queue' } & QueueRedriveIdentity)
  | { readonly kind: 'external' }
  | { readonly kind: 'unresolved' }
  | null;

export interface QueueRedriveRoute {
  readonly scope: string;
  readonly name: string;
  readonly destination: QueueRedriveDestination;
}

export interface QueueRedriveCycleSnapshot {
  readonly complete: boolean;
  readonly queues: readonly QueueRedriveRoute[];
}

export interface QueueRedriveCycle {
  readonly key: string;
  readonly status: 'new' | 'existing' | 'uncertain';
  readonly queues: readonly QueueRedriveIdentity[];
  readonly witness: readonly QueueRedriveIdentity[];
  readonly evidenceLevel: 'model_inferred';
}

/** Compare caller-normalized routing graphs; this does not inspect broker behavior. */
export function compareQueueRedriveCycles(input: {
  readonly base: QueueRedriveCycleSnapshot;
  readonly head: QueueRedriveCycleSnapshot;
}): {
  readonly validatorVersion: typeof QUEUE_REDRIVE_CYCLE_REVIEW_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly cycles: readonly QueueRedriveCycle[];
  readonly newCycles: readonly QueueRedriveCycle[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (!record(input) || !record(input.base) || !record(input.head)) invalid();
  validateSnapshot(input.base);
  validateSnapshot(input.head);

  const base = inspect(input.base);
  const head = inspect(input.head);
  const cycles = head.cycles.map((cycle): QueueRedriveCycle => {
    const prior = base.byKey.get(cycle.key);
    const status = prior ? 'existing' : base.uncertain ? 'uncertain' : 'new';
    return { ...cycle, status, evidenceLevel: 'model_inferred' };
  });
  return {
    validatorVersion: QUEUE_REDRIVE_CYCLE_REVIEW_VERSION,
    evidenceLevel: 'model_inferred',
    cycles,
    newCycles: cycles.filter((cycle) => cycle.status === 'new'),
  };
}

function inspect(snapshot: QueueRedriveCycleSnapshot): {
  readonly cycles: readonly Omit<QueueRedriveCycle, 'status' | 'evidenceLevel'>[];
  readonly byKey: ReadonlyMap<string, true>;
  readonly uncertain: boolean;
} {
  const byIdentity = new Map<string, QueueRedriveRoute>();
  for (const queue of snapshot.queues) byIdentity.set(identityKey(queue), queue);
  const next = new Map<string, string>();
  let uncertain = !snapshot.complete;
  for (const [key, queue] of byIdentity) {
    const destination = queue.destination;
    if (destination === null) continue;
    if (destination.kind !== 'queue') {
      uncertain = true;
      continue;
    }
    const target = identityKey(destination);
    if (!byIdentity.has(target)) {
      uncertain = true;
      continue;
    }
    next.set(key, target);
  }

  // Each queue has at most one normalized destination, so iterative path walks
  // find every cyclic component without recursion or stack-depth dependence.
  const finished = new Set<string>();
  const found = new Map<string, Omit<QueueRedriveCycle, 'status' | 'evidenceLevel'>>();
  for (const start of [...byIdentity.keys()].sort(compareId)) {
    if (finished.has(start)) continue;
    const path: string[] = [];
    const positions = new Map<string, number>();
    let current: string | undefined = start;
    while (current !== undefined && !finished.has(current) && !positions.has(current)) {
      positions.set(current, path.length);
      path.push(current);
      current = next.get(current);
    }
    if (current !== undefined && positions.has(current)) {
      const ring = path.slice(positions.get(current)!);
      const canonical = canonicalCycle(ring);
      const identities = canonical.map((key) => identity(byIdentity.get(key)!));
      const witness = [...identities, identities[0]!];
      const key = JSON.stringify(
        canonical.map((item) => {
          const parsed = JSON.parse(item) as [string, string];
          return parsed;
        }),
      );
      found.set(key, { key, queues: identities, witness });
    }
    for (const key of path) finished.add(key);
  }
  const cycles = [...found.values()].sort((a, b) => compareId(a.key, b.key));
  return { cycles, byKey: new Map(cycles.map((cycle) => [cycle.key, true])), uncertain };
}

function validateSnapshot(value: QueueRedriveCycleSnapshot): void {
  if (
    !record(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.queues) ||
    value.queues.length > MAX_QUEUES
  )
    throw new Error('invalid normalized input');
  const seen = new Set<string>();
  for (const queue of value.queues) {
    if (!record(queue) || !validId(queue.scope) || !validId(queue.name))
      throw new Error('invalid normalized input');
    const key = identityKey({ scope: queue.scope as string, name: queue.name as string });
    if (seen.has(key)) throw new Error('invalid normalized input');
    seen.add(key);
    const destination: unknown = queue.destination;
    if (destination === null) continue;
    if (!record(destination)) throw new Error('invalid normalized input');
    if (destination.kind === 'queue') {
      if (!validId(destination.scope) || !validId(destination.name))
        throw new Error('invalid normalized input');
    } else if (destination.kind !== 'external' && destination.kind !== 'unresolved') {
      throw new Error('invalid normalized input');
    }
  }
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function canonicalCycle(ring: readonly string[]): string[] {
  let best = [...ring];
  for (let index = 1; index < ring.length; index += 1) {
    const candidate = [...ring.slice(index), ...ring.slice(0, index)];
    if (comparePath(candidate, best) < 0) best = candidate;
  }
  return best;
}

function identity(value: QueueRedriveIdentity): QueueRedriveIdentity {
  return { scope: value.scope, name: value.name };
}

function identityKey(value: QueueRedriveIdentity): string {
  return JSON.stringify([value.scope, value.name]);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const compared = compareId(a[index]!, b[index]!);
    if (compared !== 0) return compared;
  }
  return a.length - b.length;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
