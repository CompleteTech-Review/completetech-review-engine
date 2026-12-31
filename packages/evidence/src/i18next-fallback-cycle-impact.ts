/** Offline impact analysis of fallback cycles on previously resolvable i18next requests. */
export const I18NEXT_FALLBACK_CYCLE_IMPACT_VERSION = '1.0.0';

export const I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS = {
  maxResources: 20_000,
  maxEdges: 100_000,
  maxRequests: 5_000,
  maxLocaleLength: 128,
  maxNamespaceLength: 256,
  maxPathSegments: 32,
  maxPathSegmentLength: 1_024,
  maxTotalCharacters: 2_000_000,
  maxResolutionSteps: 1_000_000,
  maxWitnessLength: 128,
  maxAffected: 5_000,
} as const;

export interface I18nextResourceKey {
  readonly locale: string;
  readonly namespace: string;
  readonly keyPath: readonly string[];
}

export interface I18nextFallbackEdge {
  readonly from: I18nextResourceKey;
  /** Explicit ordered fallback targets tried in sequence when `from` is unavailable. */
  readonly targets: readonly I18nextResourceKey[];
}

export interface I18nextFallbackSnapshot {
  /** Concrete available resource keys in this snapshot. */
  readonly resources: readonly I18nextResourceKey[];
  /** Explicit ordered fallback edges per key. */
  readonly fallbackEdges: readonly I18nextFallbackEdge[];
  /** True only when resources and fallback edges are complete for the analyzed scope. */
  readonly complete: boolean;
}

export interface I18nextFallbackCycleImpactInput {
  readonly before: I18nextFallbackSnapshot;
  readonly after: I18nextFallbackSnapshot;
  /** Translation requests to evaluate against both snapshots. */
  readonly requests: readonly I18nextResourceKey[];
}

export type I18nextFallbackCycleImpactUncertainty =
  'incomplete-before-inventory' | 'incomplete-after-inventory';

export interface I18nextFallbackCycleAffectedRequest {
  readonly request: I18nextResourceKey;
  /** Concrete resource that previously satisfied the request in `before`. */
  readonly previousResolution: I18nextResourceKey;
  /** Bounded deterministic witness path from `request` to the repeated cycle entry key. */
  readonly witness: readonly I18nextResourceKey[];
  readonly witnessTruncated: boolean;
  /** Canonical closed cycle witness starting and ending at the smallest key id. */
  readonly cycle: readonly I18nextResourceKey[];
  readonly cycleTruncated: boolean;
}

export interface I18nextFallbackCycleImpactCounts {
  readonly totalRequests: number;
  readonly newlyAffected: number;
  readonly newlyMissing: number;
  readonly uncertain: number;
  readonly preExistingFailures: number;
  readonly repaired: number;
  readonly stillResolvable: number;
}

export interface I18nextFallbackCycleImpactResult {
  readonly validatorVersion: typeof I18NEXT_FALLBACK_CYCLE_IMPACT_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'uncertain';
  readonly uncertainty: readonly I18nextFallbackCycleImpactUncertainty[];
  readonly affected: readonly I18nextFallbackCycleAffectedRequest[];
  readonly uncertainRequests: readonly I18nextResourceKey[];
  readonly counts: I18nextFallbackCycleImpactCounts;
}

interface ParsedKey {
  readonly id: string;
  readonly key: I18nextResourceKey;
}

interface NormalizedSnapshot {
  readonly complete: boolean;
  readonly resources: Set<string>;
  readonly edges: Map<string, string[]>;
  readonly keys: Map<string, I18nextResourceKey>;
}

type ResolutionOutcome =
  | { readonly kind: 'resolved'; readonly resolvedAt: string }
  | { readonly kind: 'cycle'; readonly path: string[]; readonly cycleEntry: string }
  | { readonly kind: 'missing' };

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function denseArray(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function parseKey(raw: unknown, budget: { chars: number }): ParsedKey {
  if (!plain(raw)) throw new Error('invalid input');
  const { locale, namespace, keyPath } = raw;
  if (
    typeof locale !== 'string' ||
    !locale.trim() ||
    locale.length > I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxLocaleLength ||
    typeof namespace !== 'string' ||
    !namespace.trim() ||
    namespace.length > I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxNamespaceLength
  )
    throw new Error('invalid input');
  denseArray(keyPath);
  if (keyPath.length === 0 || keyPath.length > I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxPathSegments)
    throw new Error('invalid input');
  const path: string[] = [];
  for (const segment of keyPath) {
    if (
      typeof segment !== 'string' ||
      !segment ||
      segment.length > I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxPathSegmentLength
    )
      throw new Error('invalid input');
    budget.chars += segment.length;
    path.push(segment);
  }
  budget.chars += locale.length + namespace.length;
  if (budget.chars > I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxTotalCharacters)
    throw new Error('resource limit');
  const key: I18nextResourceKey = { locale, namespace, keyPath: path };
  return { id: JSON.stringify([locale, namespace, path]), key };
}

function parseSnapshot(raw: unknown, budget: { chars: number }): NormalizedSnapshot {
  if (!plain(raw) || typeof raw.complete !== 'boolean') throw new Error('invalid input');
  denseArray(raw.resources);
  denseArray(raw.fallbackEdges);
  if (raw.resources.length > I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxResources)
    throw new Error('resource limit');

  const keys = new Map<string, I18nextResourceKey>();
  const resources = new Set<string>();
  for (const entry of raw.resources) {
    const parsed = parseKey(entry, budget);
    if (resources.has(parsed.id)) throw new Error('invalid input');
    resources.add(parsed.id);
    keys.set(parsed.id, parsed.key);
  }

  let edgeCount = 0;
  const edges = new Map<string, string[]>();
  for (const entry of raw.fallbackEdges) {
    if (!plain(entry)) throw new Error('invalid input');
    const from = parseKey(entry.from, budget);
    if (edges.has(from.id)) throw new Error('invalid input');
    if (!keys.has(from.id)) keys.set(from.id, from.key);
    denseArray(entry.targets);
    edgeCount += entry.targets.length;
    if (edgeCount > I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxEdges)
      throw new Error('resource limit');
    const targets: string[] = [];
    for (const rawTarget of entry.targets) {
      const target = parseKey(rawTarget, budget);
      if (!keys.has(target.id)) keys.set(target.id, target.key);
      targets.push(target.id);
    }
    edges.set(from.id, targets);
  }

  return { complete: raw.complete, resources, edges, keys };
}

/**
 * Resolves a single request using strict left-to-right ordered fallback edges.
 * - A concrete resource immediately succeeds and masks any outgoing fallback cycle.
 * - A missing (non-cyclic) branch falls through to the next target in order.
 * - Entering a cycle stops that lookup path immediately.
 */
function resolveRequest(
  snapshot: NormalizedSnapshot,
  startId: string,
  steps: { count: number },
): ResolutionOutcome {
  const path: string[] = [];
  const onPath = new Set<string>();
  const missingCache = new Set<string>();

  function visit(nodeId: string): ResolutionOutcome {
    if (++steps.count > I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxResolutionSteps)
      throw new Error('resource limit');
    if (snapshot.resources.has(nodeId)) return { kind: 'resolved', resolvedAt: nodeId };
    if (missingCache.has(nodeId)) return { kind: 'missing' };

    const targets = snapshot.edges.get(nodeId);
    if (!targets || targets.length === 0) {
      missingCache.add(nodeId);
      return { kind: 'missing' };
    }

    path.push(nodeId);
    onPath.add(nodeId);
    for (const targetId of targets) {
      if (onPath.has(targetId)) {
        const result: ResolutionOutcome = {
          kind: 'cycle',
          path: [...path, targetId],
          cycleEntry: targetId,
        };
        onPath.delete(nodeId);
        path.pop();
        return result;
      }
      const outcome = visit(targetId);
      if (outcome.kind !== 'missing') {
        onPath.delete(nodeId);
        path.pop();
        return outcome;
      }
    }
    onPath.delete(nodeId);
    path.pop();
    missingCache.add(nodeId);
    return { kind: 'missing' };
  }

  return visit(startId);
}

function canonicalCycle(
  path: readonly string[],
  cycleEntry: string,
): { ids: string[]; truncated: boolean } {
  const startIndex = path.indexOf(cycleEntry);
  // Loop excludes the trailing repeated entry so we can rotate cleanly.
  const loop = path.slice(startIndex, path.length - 1);
  let minIndex = 0;
  for (let i = 1; i < loop.length; i++) {
    if (cmp(loop[i]!, loop[minIndex]!) < 0) minIndex = i;
  }
  const rotated = [...loop.slice(minIndex), ...loop.slice(0, minIndex), loop[minIndex]!];
  const limit = I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxWitnessLength;
  if (rotated.length > limit) return { ids: rotated.slice(0, limit), truncated: true };
  return { ids: rotated, truncated: false };
}

function boundWitness(path: readonly string[]): { ids: string[]; truncated: boolean } {
  const limit = I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxWitnessLength;
  if (path.length > limit) return { ids: path.slice(0, limit), truncated: true };
  return { ids: [...path], truncated: false };
}

/**
 * Measures which previously resolvable translation requests lose their value because
 * their ordered fallback chain enters a cycle in `after`.
 */
export function analyzeI18nextFallbackCycleImpact(
  input: I18nextFallbackCycleImpactInput,
): I18nextFallbackCycleImpactResult {
  if (!plain(input)) throw new Error('invalid input');
  denseArray(input.requests);
  if (input.requests.length > I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxRequests)
    throw new Error('resource limit');

  const budget = { chars: 0 };
  const before = parseSnapshot(input.before, budget);
  const after = parseSnapshot(input.after, budget);

  const requestMap = new Map<string, I18nextResourceKey>();
  for (const rawRequest of input.requests) {
    const parsed = parseKey(rawRequest, budget);
    if (requestMap.has(parsed.id)) throw new Error('invalid input');
    requestMap.set(parsed.id, parsed.key);
  }

  const uncertainty: I18nextFallbackCycleImpactUncertainty[] = [];
  if (!before.complete) uncertainty.push('incomplete-before-inventory');
  if (!after.complete) uncertainty.push('incomplete-after-inventory');

  const sortedRequestIds = [...requestMap.keys()].sort(cmp);
  const steps = { count: 0 };
  const affected: I18nextFallbackCycleAffectedRequest[] = [];
  const uncertainRequests: I18nextResourceKey[] = [];

  let newlyMissing = 0;
  let preExistingFailures = 0;
  let repaired = 0;
  let stillResolvable = 0;

  for (const requestId of sortedRequestIds) {
    const requestKey = requestMap.get(requestId)!;
    const beforeOutcome = resolveRequest(before, requestId, steps);
    const afterOutcome = resolveRequest(after, requestId, steps);

    if (beforeOutcome.kind === 'resolved') {
      if (afterOutcome.kind === 'resolved') {
        stillResolvable++;
      } else if (afterOutcome.kind === 'cycle') {
        if (!after.complete) {
          uncertainRequests.push(requestKey);
        } else {
          if (affected.length >= I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxAffected)
            throw new Error('resource limit');
          const witness = boundWitness(afterOutcome.path);
          const cycle = canonicalCycle(afterOutcome.path, afterOutcome.cycleEntry);
          affected.push({
            request: requestKey,
            previousResolution: before.keys.get(beforeOutcome.resolvedAt)!,
            witness: witness.ids.map((id) => after.keys.get(id)!),
            witnessTruncated: witness.truncated,
            cycle: cycle.ids.map((id) => after.keys.get(id)!),
            cycleTruncated: cycle.truncated,
          });
        }
      } else if (!after.complete) {
        uncertainRequests.push(requestKey);
      } else {
        newlyMissing++;
      }
    } else if (!before.complete) {
      uncertainRequests.push(requestKey);
    } else if (afterOutcome.kind === 'resolved') {
      repaired++;
    } else {
      preExistingFailures++;
    }
  }

  return {
    validatorVersion: I18NEXT_FALLBACK_CYCLE_IMPACT_VERSION,
    evidenceLevel: 'static_tool',
    status: uncertainty.length > 0 ? 'uncertain' : 'checked',
    uncertainty,
    affected,
    uncertainRequests,
    counts: {
      totalRequests: sortedRequestIds.length,
      newlyAffected: affected.length,
      newlyMissing,
      uncertain: uncertainRequests.length,
      preExistingFailures,
      repaired,
      stillResolvable,
    },
  };
}
