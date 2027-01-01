/** Static reachability of terminal success routes under a shared attempt allowance. */
export const RETRY_FALLBACK_SUCCESS_REACH_VERSION = '1.0.0';
const MAX_ITEMS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface RetryFallbackSuccessEdge {
  readonly from: string;
  readonly to: string;
  /** Positive integer attempt cost. Null or undefined marks an unresolved weight. */
  readonly attemptCost?: number | null;
}

export interface RetryFallbackSuccessReachSide {
  readonly attemptAllowance: number;
  readonly entryPoints: readonly string[];
  readonly successDestinations: readonly string[];
  readonly edges: readonly RetryFallbackSuccessEdge[];
}

export interface RetryFallbackSuccessReachInput {
  readonly before: RetryFallbackSuccessReachSide;
  readonly after: RetryFallbackSuccessReachSide;
}

export interface RetryFallbackMissingEdge {
  readonly from: string;
  readonly to: string;
}

export type RetryFallbackSuccessDestinationResult = {
  readonly destination: string;
  readonly attemptAllowance: number;
  readonly evidenceLevel: 'static_tool';
} & (
  | {
      readonly status: 'affordable';
      readonly minCost: number;
      readonly headroom: number;
      readonly entryPoint: string;
      readonly witness: readonly string[];
    }
  | {
      readonly status: 'unaffordable';
      readonly minCost: number;
      readonly shortfall: number;
      readonly entryPoint: string;
      readonly witness: readonly string[];
    }
  | {
      readonly status: 'no-path';
      readonly minCost: null;
      readonly entryPoint: null;
      readonly witness: null;
    }
  | {
      readonly status: 'inconclusive';
      readonly reason: 'missing-weight';
      readonly missingEdge: RetryFallbackMissingEdge;
      readonly minCost: null;
      readonly entryPoint: null;
      readonly witness: null;
    }
  | {
      readonly status: 'inconclusive';
      readonly reason: 'unsafe-arithmetic';
      readonly minCost: null;
      readonly entryPoint: null;
      readonly witness: null;
    }
);

export interface RetryFallbackSuccessReachSideResult {
  readonly validatorVersion: typeof RETRY_FALLBACK_SUCCESS_REACH_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly attemptAllowance: number;
  readonly destinations: readonly RetryFallbackSuccessDestinationResult[];
}

export type RetryFallbackSuccessReachDiagnostic =
  | {
      readonly code: 'success-route-became-unaffordable';
      readonly destination: string;
      readonly beforeAllowance: number;
      readonly afterAllowance: number;
      readonly beforeMinCost: number;
      readonly afterMinCost: number;
      readonly shortfall: number;
      readonly beforeWitness: readonly string[];
      readonly afterWitness: readonly string[];
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_FALLBACK_SUCCESS_REACH_VERSION;
    }
  | {
      readonly code: 'success-route-became-no-path';
      readonly destination: string;
      readonly beforeStatus: 'affordable' | 'unaffordable';
      readonly beforeMinCost: number;
      readonly beforeWitness: readonly string[];
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_FALLBACK_SUCCESS_REACH_VERSION;
    }
  | {
      readonly code: 'inconclusive';
      readonly destination: string;
      readonly reason: 'missing-weight' | 'unsafe-arithmetic' | 'missing-destination';
      readonly missingEdge?: RetryFallbackMissingEdge;
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_FALLBACK_SUCCESS_REACH_VERSION;
    };

export interface RetryFallbackSuccessReachResult {
  readonly validatorVersion: typeof RETRY_FALLBACK_SUCCESS_REACH_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly before: RetryFallbackSuccessReachSideResult;
  readonly after: RetryFallbackSuccessReachSideResult;
  readonly diagnostics: readonly RetryFallbackSuccessReachDiagnostic[];
}

interface NormalizedEdge {
  readonly from: string;
  readonly to: string;
  readonly cost: bigint | null;
}

interface NormalizedSide {
  readonly attemptAllowance: number;
  readonly entryPoints: readonly string[];
  readonly successDestinations: readonly string[];
  readonly outgoing: Map<string, NormalizedEdge[]>;
  readonly incoming: Map<string, NormalizedEdge[]>;
  readonly missingEdges: readonly RetryFallbackMissingEdge[];
}

interface QueueEntry {
  readonly node: string;
  readonly cost: bigint;
  readonly path: readonly string[];
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  const limit = Math.min(a.length, b.length);
  for (let i = 0; i < limit; i++) {
    const order = compareText(a[i]!, b[i]!);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

function compareQueueEntry(a: QueueEntry, b: QueueEntry): number {
  if (a.cost < b.cost) return -1;
  if (a.cost > b.cost) return 1;
  return comparePath(a.path, b.path);
}

function compareEdge(a: RetryFallbackMissingEdge, b: RetryFallbackMissingEdge): number {
  return compareText(a.from, b.from) || compareText(a.to, b.to);
}

function validateUniqueIdentifiers(values: unknown): string[] {
  if (!Array.isArray(values) || values.length > MAX_ITEMS) {
    throw new Error('invalid normalized input');
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (let i = 0; i < values.length; i++) {
    const value: unknown = values[i];
    if (!identifier(value) || seen.has(value)) {
      throw new Error('invalid normalized input');
    }
    seen.add(value);
    result.push(value);
  }
  result.sort(compareText);
  return result;
}

function normalizeSide(side: RetryFallbackSuccessReachSide): NormalizedSide {
  if (
    !side ||
    typeof side !== 'object' ||
    Array.isArray(side) ||
    !Number.isSafeInteger(side.attemptAllowance) ||
    side.attemptAllowance < 0 ||
    !Array.isArray(side.edges) ||
    side.edges.length > MAX_ITEMS
  ) {
    throw new Error('invalid normalized input');
  }

  const entryPoints = validateUniqueIdentifiers(side.entryPoints);
  const successDestinations = validateUniqueIdentifiers(side.successDestinations);
  const outgoing = new Map<string, NormalizedEdge[]>();
  const incoming = new Map<string, NormalizedEdge[]>();
  const missingEdges: RetryFallbackMissingEdge[] = [];
  const seenEdges = new Set<string>();

  for (let i = 0; i < side.edges.length; i++) {
    const edge: unknown = side.edges[i];
    if (!edge || typeof edge !== 'object' || Array.isArray(edge)) {
      throw new Error('invalid normalized input');
    }
    const candidate = edge as RetryFallbackSuccessEdge;
    if (!identifier(candidate.from) || !identifier(candidate.to)) {
      throw new Error('invalid normalized input');
    }
    const edgeKey = JSON.stringify([candidate.from, candidate.to]);
    if (seenEdges.has(edgeKey)) {
      throw new Error('invalid normalized input');
    }
    seenEdges.add(edgeKey);

    let cost: bigint | null = null;
    if (candidate.attemptCost !== undefined && candidate.attemptCost !== null) {
      if (!Number.isSafeInteger(candidate.attemptCost) || candidate.attemptCost < 1) {
        throw new Error('invalid normalized input');
      }
      cost = BigInt(candidate.attemptCost);
    } else {
      missingEdges.push({ from: candidate.from, to: candidate.to });
    }

    const normalized: NormalizedEdge = { from: candidate.from, to: candidate.to, cost };
    let outList = outgoing.get(candidate.from);
    if (!outList) {
      outList = [];
      outgoing.set(candidate.from, outList);
    }
    outList.push(normalized);

    let inList = incoming.get(candidate.to);
    if (!inList) {
      inList = [];
      incoming.set(candidate.to, inList);
    }
    inList.push(normalized);
  }

  for (const list of outgoing.values()) {
    list.sort((a, b) => compareText(a.to, b.to));
  }
  missingEdges.sort(compareEdge);

  return {
    attemptAllowance: side.attemptAllowance,
    entryPoints,
    successDestinations,
    outgoing,
    incoming,
    missingEdges,
  };
}

function collectReachable(
  starts: readonly string[],
  adjacency: Map<string, NormalizedEdge[]>,
  nextNode: (edge: NormalizedEdge) => string,
): Set<string> {
  const visited = new Set<string>();
  const stack = [...starts];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (visited.has(node)) continue;
    visited.add(node);
    const edges = adjacency.get(node);
    if (!edges) continue;
    for (const edge of edges) {
      const target = nextNode(edge);
      if (!visited.has(target)) {
        stack.push(target);
      }
    }
  }
  return visited;
}

function findBestPaths(
  entryPoints: readonly string[],
  outgoing: Map<string, NormalizedEdge[]>,
): Map<string, QueueEntry> {
  const settled = new Map<string, QueueEntry>();
  const bestKnown = new Map<string, QueueEntry>();
  const queue: QueueEntry[] = [];

  for (const entry of entryPoints) {
    const initial: QueueEntry = { node: entry, cost: 0n, path: [entry] };
    bestKnown.set(entry, initial);
    queue.push(initial);
  }

  while (queue.length > 0) {
    let bestIndex = 0;
    for (let i = 1; i < queue.length; i++) {
      if (compareQueueEntry(queue[i]!, queue[bestIndex]!) < 0) {
        bestIndex = i;
      }
    }
    const current = queue.splice(bestIndex, 1)[0]!;
    if (settled.has(current.node)) continue;
    settled.set(current.node, current);

    const edges = outgoing.get(current.node);
    if (!edges) continue;
    for (const edge of edges) {
      if (edge.cost === null || settled.has(edge.to)) continue;
      const next: QueueEntry = {
        node: edge.to,
        cost: current.cost + edge.cost,
        path: [...current.path, edge.to],
      };
      const existing = bestKnown.get(edge.to);
      if (!existing || compareQueueEntry(next, existing) < 0) {
        bestKnown.set(edge.to, next);
        queue.push(next);
      }
    }
  }

  return settled;
}

/**
 * Computes minimum cumulative attempt costs from named entry points to designated
 * success destinations for one normalized graph snapshot.
 */
export function evaluateRetryFallbackSuccessReachSide(
  side: RetryFallbackSuccessReachSide,
): RetryFallbackSuccessReachSideResult {
  const normalized = normalizeSide(side);
  const forwardReachable = collectReachable(
    normalized.entryPoints,
    normalized.outgoing,
    (edge) => edge.to,
  );
  const bestPaths = findBestPaths(normalized.entryPoints, normalized.outgoing);
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  const allowanceBig = BigInt(normalized.attemptAllowance);
  const destinations: RetryFallbackSuccessDestinationResult[] = [];

  for (const destination of normalized.successDestinations) {
    const base = {
      destination,
      attemptAllowance: normalized.attemptAllowance,
      evidenceLevel: 'static_tool',
    } as const;

    let missingEdge: RetryFallbackMissingEdge | undefined;
    if (normalized.missingEdges.length > 0) {
      const backwardReachable = collectReachable(
        [destination],
        normalized.incoming,
        (edge) => edge.from,
      );
      missingEdge = normalized.missingEdges.find(
        (edge) => forwardReachable.has(edge.from) && backwardReachable.has(edge.to),
      );
    }

    if (missingEdge) {
      destinations.push({
        ...base,
        status: 'inconclusive',
        reason: 'missing-weight',
        missingEdge: { ...missingEdge },
        minCost: null,
        entryPoint: null,
        witness: null,
      });
      continue;
    }

    const best = bestPaths.get(destination);
    if (!best) {
      destinations.push({
        ...base,
        status: 'no-path',
        minCost: null,
        entryPoint: null,
        witness: null,
      });
      continue;
    }

    if (best.cost > maxSafe) {
      destinations.push({
        ...base,
        status: 'inconclusive',
        reason: 'unsafe-arithmetic',
        minCost: null,
        entryPoint: null,
        witness: null,
      });
      continue;
    }

    const minCost = Number(best.cost);
    if (best.cost <= allowanceBig) {
      destinations.push({
        ...base,
        status: 'affordable',
        minCost,
        headroom: normalized.attemptAllowance - minCost,
        entryPoint: best.path[0]!,
        witness: best.path,
      });
    } else {
      destinations.push({
        ...base,
        status: 'unaffordable',
        minCost,
        shortfall: minCost - normalized.attemptAllowance,
        entryPoint: best.path[0]!,
        witness: best.path,
      });
    }
  }

  return {
    validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
    evidenceLevel: 'static_tool',
    attemptAllowance: normalized.attemptAllowance,
    destinations,
  };
}

/**
 * Compares two normalized retry-fallback graphs and reports terminal success routes
 * made unaffordable by a reduced allowance, removed paths, and inconclusive cases.
 */
export function compareRetryFallbackSuccessReach(
  input: RetryFallbackSuccessReachInput,
): RetryFallbackSuccessReachResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid normalized input');
  }

  const before = evaluateRetryFallbackSuccessReachSide(input.before);
  const after = evaluateRetryFallbackSuccessReachSide(input.after);
  const beforeByDest = new Map(before.destinations.map((entry) => [entry.destination, entry]));
  const afterByDest = new Map(after.destinations.map((entry) => [entry.destination, entry]));
  const allDestinations = [...new Set([...beforeByDest.keys(), ...afterByDest.keys()])].sort(
    compareText,
  );

  const diagnostics: RetryFallbackSuccessReachDiagnostic[] = [];
  for (const destination of allDestinations) {
    const prev = beforeByDest.get(destination);
    const curr = afterByDest.get(destination);
    if (!prev || !curr) {
      diagnostics.push({
        code: 'inconclusive',
        destination,
        reason: 'missing-destination',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      });
      continue;
    }

    if (prev.status === 'inconclusive') {
      diagnostics.push({
        code: 'inconclusive',
        destination,
        reason: prev.reason,
        ...(prev.reason === 'missing-weight' ? { missingEdge: { ...prev.missingEdge } } : {}),
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      });
      continue;
    }

    if (curr.status === 'inconclusive') {
      diagnostics.push({
        code: 'inconclusive',
        destination,
        reason: curr.reason,
        ...(curr.reason === 'missing-weight' ? { missingEdge: { ...curr.missingEdge } } : {}),
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      });
      continue;
    }

    if (
      (prev.status === 'affordable' || prev.status === 'unaffordable') &&
      curr.status === 'no-path'
    ) {
      diagnostics.push({
        code: 'success-route-became-no-path',
        destination,
        beforeStatus: prev.status,
        beforeMinCost: prev.minCost,
        beforeWitness: [...prev.witness],
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      });
      continue;
    }

    if (prev.status === 'affordable' && curr.status === 'unaffordable') {
      diagnostics.push({
        code: 'success-route-became-unaffordable',
        destination,
        beforeAllowance: before.attemptAllowance,
        afterAllowance: after.attemptAllowance,
        beforeMinCost: prev.minCost,
        afterMinCost: curr.minCost,
        shortfall: curr.shortfall,
        beforeWitness: [...prev.witness],
        afterWitness: [...curr.witness],
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
      });
    }
  }

  return {
    validatorVersion: RETRY_FALLBACK_SUCCESS_REACH_VERSION,
    evidenceLevel: 'static_tool',
    before,
    after,
    diagnostics,
  };
}
