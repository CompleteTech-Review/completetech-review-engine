/** Offline analysis of ordered, single-feature fallback alternatives. */
import {
  checkBrowserSupport,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserSupportSource,
  type FeatureUsage,
} from './browser-support-check.js';

export const BROWSER_FALLBACK_RECURSION_VERSION = '1.0.0';

export interface BrowserFallbackEdge {
  readonly from: string;
  readonly to: string;
  readonly source: BrowserSupportSource;
}

export interface BrowserFallbackRecursionInput extends BrowserSupportInput {
  /** Array order gives the order of alternatives for each feature. */
  readonly edges: readonly BrowserFallbackEdge[];
  readonly expectedTableRevision?: string;
}

type Outcome =
  | { readonly status: 'supported'; readonly supportedFeature: string }
  | {
      readonly status: 'unresolved';
      readonly unresolvedFeature: string;
      readonly reason: BrowserSupportDiagnostic['reason'] | 'table-revision-mismatch';
    }
  | { readonly status: 'cycle'; readonly cycleWitness: readonly string[] }
  | { readonly status: 'unsupported' };

export type BrowserFallbackRecursionResult = {
  readonly primary: BrowserSupportDiagnostic;
} & Outcome;

type Graph = Map<string, string[]>;

function addEdge(graph: Graph, from: string, to: string) {
  const neighbors = graph.get(from) ?? [];
  neighbors.push(to);
  graph.set(from, neighbors);
}

/** Iterative Kosaraju passes over just the graph reachable from requested features. */
function components(roots: readonly BrowserSupportDiagnostic[], outgoing: Graph): string[][] {
  const incoming: Graph = new Map();
  const seen = new Set<string>();
  const finished: string[] = [];
  for (const { feature } of roots) {
    if (seen.has(feature)) continue;
    seen.add(feature);
    const stack = [{ id: feature, index: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      const next = outgoing.get(frame.id)?.[frame.index++];
      if (next === undefined) {
        finished.push(frame.id);
        stack.pop();
        continue;
      }
      addEdge(incoming, next, frame.id);
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push({ id: next, index: 0 });
    }
  }

  const groups: string[][] = [];
  for (const root of finished.reverse()) {
    if (!seen.delete(root)) continue;
    const group = [root];
    for (const id of group) {
      for (const parent of incoming.get(id) ?? []) {
        if (seen.delete(parent)) group.push(parent);
      }
    }
    groups.push(group.sort());
  }
  return groups.reverse(); // Every exit has a known outcome before its callers.
}

/** In a closed cyclic component every first edge stays inside and must eventually repeat. */
function witness(start: string, outgoing: Graph): string[] {
  const path: string[] = [];
  const positions = new Map<string, number>();
  let id = start;
  while (!positions.has(id)) {
    positions.set(id, path.length);
    path.push(id);
    id = outgoing.get(id)![0]!;
  }
  return [...path.slice(positions.get(id)!), id];
}

const priority = { supported: 3, unresolved: 2, cycle: 1, unsupported: 0 };

function resolveTarget(
  roots: readonly BrowserSupportDiagnostic[],
  fallbacks: readonly BrowserSupportDiagnostic[],
  edges: readonly BrowserFallbackEdge[],
  revisionMismatch: boolean,
): Map<string, Outcome> {
  const outcomes = new Map<string, Outcome>();
  for (const { feature, status, reason } of [...roots, ...fallbacks]) {
    if (revisionMismatch || status === 'unknown' || status === 'partial') {
      outcomes.set(feature, {
        status: 'unresolved',
        unresolvedFeature: feature,
        reason: revisionMismatch ? 'table-revision-mismatch' : reason,
      });
    } else if (status === 'supported') {
      outcomes.set(feature, { status, supportedFeature: feature });
    }
  }

  // Only known unsupported features need their fallbacks evaluated.
  const outgoing: Graph = new Map();
  for (const { from, to } of edges) {
    if (!outcomes.has(from)) addEdge(outgoing, from, to);
  }
  for (const group of components(roots, outgoing)) {
    const first = group[0]!;
    if (outcomes.has(first)) continue;
    let best: Outcome | undefined;
    for (const id of group) {
      for (const next of outgoing.get(id) ?? []) {
        const exit = outcomes.get(next);
        if (!exit) continue; // Internal edge of this component.
        if (!best || priority[exit.status] > priority[best.status]) best = exit;
      }
    }
    // A sink with no edges is just an unsupported leaf.
    best ??= outgoing.has(first)
      ? { status: 'cycle', cycleWitness: witness(first, outgoing) }
      : { status: 'unsupported' };
    for (const id of group) outcomes.set(id, best);
  }
  return outcomes;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

/** The caller binds the normalized declarations, exact targets and table to trusted revisions. */
export function checkBrowserFallbackRecursion(input: BrowserFallbackRecursionInput) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.edges) ||
    input.edges.length > 1000 ||
    (input.expectedTableRevision !== undefined && !identifier(input.expectedTableRevision))
  )
    throw new Error('invalid normalized input');

  const requested = checkBrowserSupport(input);
  const usages: FeatureUsage[] = [];
  for (const edge of input.edges) {
    if (!edge || typeof edge !== 'object' || Array.isArray(edge) || !identifier(edge.from))
      throw new Error('invalid normalized input');
    usages.push({ feature: edge.to, source: edge.source });
  }
  const fallbacks = checkBrowserSupport({
    usages,
    targets: input.targets,
    ...(input.table === undefined ? {} : { table: input.table }),
  });
  const { validatorVersion: checkVersion, tableRevision, evidenceLevel } = requested.provenance;
  const tableRevisionMatches =
    input.expectedTableRevision === undefined || input.expectedTableRevision === tableRevision;

  // The support checker emits one contiguous run of targets per occurrence.
  const stride = Math.max(1, input.targets.length);
  const seen = new Set<string>();
  const results: BrowserFallbackRecursionResult[] = [];
  for (let index = 0; index < stride; index++) {
    const target = input.targets[index];
    const key = JSON.stringify([target?.browser, target?.version]);
    if (seen.has(key)) continue;
    seen.add(key);
    const roots = input.usages.map((_, i) => requested.diagnostics[i * stride + index]!);
    const alternatives = input.edges.map((_, i) => fallbacks.diagnostics[i * stride + index]!);
    const outcomes = resolveTarget(
      roots,
      alternatives,
      input.edges,
      !!target && tableRevision !== null && !tableRevisionMatches,
    );
    for (const primary of roots) results.push({ primary, ...outcomes.get(primary.feature)! });
  }
  return {
    provenance: {
      validatorVersion: BROWSER_FALLBACK_RECURSION_VERSION,
      checkVersion,
      tableRevision,
      tableRevisionMatches,
      evidenceLevel,
    } as const,
    results,
  };
}
