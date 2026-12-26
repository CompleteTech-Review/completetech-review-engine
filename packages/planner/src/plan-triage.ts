export interface ProposedItem {
  readonly key: string;
  readonly priority: 'P0' | 'P1' | 'P2' | 'P3';
  readonly readiness: 'Ready' | 'Needs input' | 'Blocked';
  readonly readinessNote?: string;
  readonly size: 'XS' | 'S' | 'M' | 'L' | 'XL';
  readonly blockedBy: readonly string[];
  readonly duration?: number | undefined;
}

export type CriticalPath =
  | { readonly status: 'complete'; readonly duration: number; readonly path: readonly string[] }
  | { readonly status: 'incomplete'; readonly missingDurations: readonly string[] };

export interface PlanTriage {
  readonly items: readonly ProposedItem[];
  readonly criticalPath: CriticalPath;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const difference = compare(a[i]!, b[i]!);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

/** Validates proposed triage and computes a longest blocker-to-dependent path. */
export function calculatePlanTriage(input: readonly ProposedItem[]): PlanTriage {
  const items = input.map((item) => ({ ...item, blockedBy: [...item.blockedBy] }));
  const byKey = new Map<string, ProposedItem>();
  for (const item of items) {
    if (typeof item.key !== 'string' || item.key.trim() === '' || byKey.has(item.key)) {
      throw new Error('Item keys must be nonblank and unique');
    }
    if (!['P0', 'P1', 'P2', 'P3'].includes(item.priority)) throw new Error('Invalid priority');
    if (!['Ready', 'Needs input', 'Blocked'].includes(item.readiness))
      throw new Error('Invalid readiness');
    if (!['XS', 'S', 'M', 'L', 'XL'].includes(item.size)) throw new Error('Invalid size');
    if (item.readinessNote !== undefined && typeof item.readinessNote !== 'string')
      throw new Error('Invalid readiness note');
    if (item.readiness !== 'Ready' && !item.readinessNote?.trim())
      throw new Error('Non-Ready item needs a reason');
    if (item.duration !== undefined && (!Number.isSafeInteger(item.duration) || item.duration < 0))
      throw new Error('Invalid duration');
    byKey.set(item.key, item);
  }

  const successors = new Map(items.map(({ key }) => [key, [] as string[]]));
  const remaining = new Map<string, number>();
  for (const item of items) {
    const blockers = new Set(item.blockedBy);
    if (blockers.size !== item.blockedBy.length) throw new Error('Duplicate blocker');
    for (const blocker of blockers) {
      if (!byKey.has(blocker)) throw new Error('Unknown blocker');
      successors.get(blocker)!.push(item.key);
    }
    remaining.set(item.key, blockers.size);
  }
  const queue = items
    .filter((item) => item.blockedBy.length === 0)
    .map((item) => item.key)
    .sort(compare);
  const order: string[] = [];
  for (let index = 0; index < queue.length; index++) {
    const key = queue[index]!;
    order.push(key);
    for (const next of successors.get(key)!) {
      const count = remaining.get(next)! - 1;
      remaining.set(next, count);
      if (count === 0) queue.push(next);
    }
  }
  if (order.length !== items.length) throw new Error('Dependency cycle');

  items.sort((a, b) => compare(a.key, b.key));
  const missingDurations = items
    .filter((item) => item.duration === undefined)
    .map((item) => item.key);
  if (missingDurations.length)
    return { items, criticalPath: { status: 'incomplete', missingDurations } };

  const best = new Map<string, { duration: number; path: string[] }>();
  for (const key of order) {
    const item = byKey.get(key)!;
    let previous: { duration: number; path: string[] } | undefined;
    for (const blocker of item.blockedBy) {
      const candidate = best.get(blocker)!;
      if (
        !previous ||
        candidate.duration > previous.duration ||
        (candidate.duration === previous.duration &&
          comparePaths([...candidate.path, key], [...previous.path, key]) < 0)
      )
        previous = candidate;
    }
    const duration = (previous?.duration ?? 0) + item.duration!;
    if (!Number.isSafeInteger(duration))
      throw new Error('Path duration exceeds safe integer range');
    best.set(key, { duration, path: [...(previous?.path ?? []), key] });
  }
  let longest: { duration: number; path: string[] } | undefined;
  for (const [key, candidate] of best) {
    if (successors.get(key)!.length !== 0) continue;
    if (
      !longest ||
      candidate.duration > longest.duration ||
      (candidate.duration === longest.duration && comparePaths(candidate.path, longest.path) < 0)
    )
      longest = candidate;
  }
  return { items, criticalPath: { status: 'complete', ...(longest ?? { duration: 0, path: [] }) } };
}
