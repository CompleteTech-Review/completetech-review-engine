/** Bounded offline detection of newly reachable recursive partial expansion in prompt templates. */
export const MODEL_TEMPLATE_PARTIAL_CYCLE_VERSION = '1.0.0';

export type ModelTemplatePartialIncludeKind = 'unconditional' | 'conditional' | 'dynamic';

export interface ModelTemplateSourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export interface ModelTemplatePartialInclude {
  /** Explicitly resolved target template ID, or null when unresolved or dynamic. */
  readonly targetId: string | null;
  readonly kind: ModelTemplatePartialIncludeKind;
  readonly location: ModelTemplateSourceLocation;
}

export interface ModelTemplatePartialNode {
  readonly id: string;
  readonly location: ModelTemplateSourceLocation;
  readonly includes: readonly ModelTemplatePartialInclude[];
}

export interface ModelTemplatePartialSnapshot {
  readonly templates: readonly ModelTemplatePartialNode[];
  readonly entryPoints: readonly string[];
}

export type ModelTemplatePartialCycleClassification =
  'new-cycle' | 'existing-cycle-exposed' | 'already-reachable' | 'unreachable';

export interface ModelTemplatePartialCycleFinding {
  readonly classification: ModelTemplatePartialCycleClassification;
  readonly reachable: boolean;
  /** Deterministic closed cycle path, e.g. ['a', 'b', 'a'] or ['self', 'self']. */
  readonly closedPath: readonly string[];
  readonly members: readonly string[];
  /** Shortest path from a declared entry point to the start of closedPath; empty when unreachable. */
  readonly entryPath: readonly string[];
  /** Source locations for each edge in closedPath. */
  readonly locations: readonly ModelTemplateSourceLocation[];
  readonly evidenceLevel: 'model_inferred';
}

export type ModelTemplatePartialDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'conditional-include' | 'dynamic-include' | 'missing-target';
      readonly side: 'base' | 'head';
      readonly templateId: string;
      readonly targetId: string | null;
      readonly location: ModelTemplateSourceLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'missing-entry-point';
      readonly side: 'base' | 'head';
      readonly entryPoint: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelTemplatePartialCycleResult {
  readonly validatorVersion: typeof MODEL_TEMPLATE_PARTIAL_CYCLE_VERSION;
  readonly status: 'complete' | 'uncertain' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly cycles: readonly ModelTemplatePartialCycleFinding[];
  readonly diagnostics: readonly ModelTemplatePartialDiagnostic[];
}

const MAX_TEMPLATES = 2_000;
const MAX_INCLUDES_PER_TEMPLATE = 256;
const MAX_TOTAL_INCLUDES = 10_000;
const MAX_ENTRY_POINTS = 1_000;
const MAX_STRING_LENGTH = 512;
const MAX_TRAVERSAL_STEPS = 20_000;

const SNAPSHOT_KEYS = new Set(['templates', 'entryPoints']);
const TEMPLATE_KEYS = new Set(['id', 'location', 'includes']);
const INCLUDE_KEYS = new Set(['targetId', 'kind', 'location']);
const LOCATION_KEYS = new Set(['file', 'line', 'column']);
const INCLUDE_KINDS = new Set<string>(['unconditional', 'conditional', 'dynamic']);

const CLASSIFICATION_ORDER: Record<ModelTemplatePartialCycleClassification, number> = {
  'new-cycle': 0,
  'existing-cycle-exposed': 1,
  'already-reachable': 2,
  unreachable: 3,
};

type PlainRecord = Record<string, unknown>;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareLocation(a: ModelTemplateSourceLocation, b: ModelTemplateSourceLocation): number {
  return compareText(a.file, b.file) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0);
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const cmp = compareText(a[i]!, b[i]!);
    if (cmp !== 0) return cmp;
  }
  return a.length - b.length;
}

function isPlainRecord(value: unknown): value is PlainRecord {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function hasOnlyDataKeys(record: PlainRecord, allowed: ReadonlySet<string>): boolean {
  const keys = Reflect.ownKeys(record);
  for (const key of keys) {
    if (typeof key !== 'string' || !allowed.has(key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) return false;
  }
  return true;
}

function isDenseArray(value: unknown, maxLength: number): value is readonly unknown[] {
  if (!Array.isArray(value) || value.length > maxLength) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== value.length + 1) return false;
  for (let i = 0; i < value.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) return false;
  }
  return true;
}

function isValidString(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_STRING_LENGTH) {
    return false;
  }
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function parseLocation(value: unknown): ModelTemplateSourceLocation | null {
  if (!isPlainRecord(value) || !hasOnlyDataKeys(value, LOCATION_KEYS)) return null;
  if (!isValidString(value.file)) return null;
  if (typeof value.line !== 'number' || !Number.isSafeInteger(value.line) || value.line < 1) {
    return null;
  }
  if (value.column !== undefined) {
    if (
      typeof value.column !== 'number' ||
      !Number.isSafeInteger(value.column) ||
      value.column < 1
    ) {
      return null;
    }
    return { file: value.file, line: value.line, column: value.column };
  }
  return { file: value.file, line: value.line };
}

function inconclusive(): ModelTemplatePartialCycleResult {
  return {
    validatorVersion: MODEL_TEMPLATE_PARTIAL_CYCLE_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    cycles: [],
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

interface NormalizedGraph {
  readonly nodes: readonly string[];
  readonly adjacency: ReadonlyMap<string, readonly string[]>;
  readonly edgeLocations: ReadonlyMap<string, ModelTemplateSourceLocation>;
  readonly entryPoints: readonly string[];
}

function edgeKey(from: string, to: string): string {
  return JSON.stringify([from, to]);
}

function normalizeSnapshot(
  snapshot: unknown,
  side: 'base' | 'head',
  diagnostics: ModelTemplatePartialDiagnostic[],
): NormalizedGraph | null {
  if (!isPlainRecord(snapshot) || !hasOnlyDataKeys(snapshot, SNAPSHOT_KEYS)) return null;
  if (!isDenseArray(snapshot.templates, MAX_TEMPLATES)) return null;
  if (!isDenseArray(snapshot.entryPoints, MAX_ENTRY_POINTS)) return null;

  const templateIds = new Set<string>();
  const parsedTemplates: {
    id: string;
    includes: {
      targetId: string | null;
      kind: ModelTemplatePartialIncludeKind;
      location: ModelTemplateSourceLocation;
    }[];
  }[] = [];
  let totalIncludes = 0;

  for (const rawTemplate of snapshot.templates) {
    if (!isPlainRecord(rawTemplate) || !hasOnlyDataKeys(rawTemplate, TEMPLATE_KEYS)) return null;
    if (!isValidString(rawTemplate.id) || templateIds.has(rawTemplate.id)) return null;
    if (!parseLocation(rawTemplate.location)) return null;
    if (!isDenseArray(rawTemplate.includes, MAX_INCLUDES_PER_TEMPLATE)) return null;

    totalIncludes += rawTemplate.includes.length;
    if (totalIncludes > MAX_TOTAL_INCLUDES) return null;

    const includes: {
      targetId: string | null;
      kind: ModelTemplatePartialIncludeKind;
      location: ModelTemplateSourceLocation;
    }[] = [];

    for (const rawInclude of rawTemplate.includes) {
      if (!isPlainRecord(rawInclude) || !hasOnlyDataKeys(rawInclude, INCLUDE_KEYS)) return null;
      if (typeof rawInclude.kind !== 'string' || !INCLUDE_KINDS.has(rawInclude.kind)) return null;
      if (rawInclude.targetId !== null && !isValidString(rawInclude.targetId)) return null;
      const location = parseLocation(rawInclude.location);
      if (!location) return null;

      includes.push({
        targetId: rawInclude.targetId,
        kind: rawInclude.kind as ModelTemplatePartialIncludeKind,
        location,
      });
    }

    templateIds.add(rawTemplate.id);
    parsedTemplates.push({ id: rawTemplate.id, includes });
  }

  const validEntryPoints = new Set<string>();
  for (const rawEntry of snapshot.entryPoints) {
    if (!isValidString(rawEntry)) return null;
    if (templateIds.has(rawEntry)) {
      validEntryPoints.add(rawEntry);
    } else {
      diagnostics.push({
        code: 'missing-entry-point',
        side,
        entryPoint: rawEntry,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  const adjacencySets = new Map<string, Set<string>>();
  for (const id of templateIds) adjacencySets.set(id, new Set());
  const edgeLocations = new Map<string, ModelTemplateSourceLocation>();

  for (const template of parsedTemplates) {
    for (const include of template.includes) {
      if (include.kind === 'conditional') {
        diagnostics.push({
          code: 'conditional-include',
          side,
          templateId: template.id,
          targetId: include.targetId,
          location: include.location,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (include.kind === 'dynamic') {
        diagnostics.push({
          code: 'dynamic-include',
          side,
          templateId: template.id,
          targetId: include.targetId,
          location: include.location,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (include.targetId === null || !templateIds.has(include.targetId)) {
        diagnostics.push({
          code: 'missing-target',
          side,
          templateId: template.id,
          targetId: include.targetId,
          location: include.location,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      adjacencySets.get(template.id)!.add(include.targetId);
      const key = edgeKey(template.id, include.targetId);
      const existing = edgeLocations.get(key);
      if (!existing || compareLocation(include.location, existing) < 0) {
        edgeLocations.set(key, include.location);
      }
    }
  }

  const nodes = [...templateIds].sort(compareText);
  const adjacency = new Map<string, readonly string[]>(
    nodes.map((id) => [id, [...adjacencySets.get(id)!].sort(compareText)]),
  );

  return {
    nodes,
    adjacency,
    edgeLocations,
    entryPoints: [...validEntryPoints].sort(compareText),
  };
}

interface TraversalBudget {
  remaining: number;
}

function consumeStep(budget: TraversalBudget): boolean {
  if (budget.remaining <= 0) return false;
  budget.remaining -= 1;
  return true;
}

function stronglyConnectedCycles(
  graph: NormalizedGraph,
  budget: TraversalBudget,
): string[][] | null {
  const visited = new Set<string>();
  const finished: string[] = [];

  for (const start of graph.nodes) {
    if (visited.has(start)) continue;
    visited.add(start);
    const stack: { id: string; nextIndex: number }[] = [{ id: start, nextIndex: 0 }];
    while (stack.length > 0) {
      if (!consumeStep(budget)) return null;
      const frame = stack[stack.length - 1]!;
      const next = graph.adjacency.get(frame.id) ?? [];
      if (frame.nextIndex < next.length) {
        const child = next[frame.nextIndex++]!;
        if (!visited.has(child)) {
          visited.add(child);
          stack.push({ id: child, nextIndex: 0 });
        }
      } else {
        finished.push(frame.id);
        stack.pop();
      }
    }
  }

  const reverse = new Map<string, string[]>(graph.nodes.map((id) => [id, []]));
  for (const [from, targets] of graph.adjacency) {
    for (const to of targets) reverse.get(to)!.push(from);
  }
  for (const targets of reverse.values()) targets.sort(compareText);

  const assigned = new Set<string>();
  const components: string[][] = [];

  for (let i = finished.length - 1; i >= 0; i--) {
    const start = finished[i]!;
    if (assigned.has(start)) continue;
    const component: string[] = [];
    const stack = [start];
    assigned.add(start);
    while (stack.length > 0) {
      if (!consumeStep(budget)) return null;
      const node = stack.pop()!;
      component.push(node);
      for (const prev of reverse.get(node) ?? []) {
        if (!assigned.has(prev)) {
          assigned.add(prev);
          stack.push(prev);
        }
      }
    }
    component.sort(compareText);
    if (component.length > 1 || (graph.adjacency.get(start) ?? []).includes(start)) {
      components.push(component);
    }
  }

  return components.sort((a, b) => comparePath(a, b));
}

function reachableNodes(graph: NormalizedGraph, budget: TraversalBudget): Set<string> | null {
  const seen = new Set<string>(graph.entryPoints);
  const queue = [...graph.entryPoints];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    if (!consumeStep(budget)) return null;
    const node = queue[cursor]!;
    for (const next of graph.adjacency.get(node) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

function bfsPath(
  graph: NormalizedGraph,
  starts: readonly string[],
  target: string,
  budget: TraversalBudget,
  allowed?: ReadonlySet<string>,
): string[] | null | 'limit' {
  const queue = [...starts];
  const previous = new Map<string, string | null>(queue.map((id) => [id, null]));
  for (let cursor = 0; cursor < queue.length; cursor++) {
    if (!consumeStep(budget)) return 'limit';
    const node = queue[cursor]!;
    if (node === target) {
      const path: string[] = [];
      let at: string | null = node;
      while (at !== null) {
        path.push(at);
        at = previous.get(at) ?? null;
      }
      return path.reverse();
    }
    for (const next of graph.adjacency.get(node) ?? []) {
      if ((!allowed || allowed.has(next)) && !previous.has(next)) {
        previous.set(next, node);
        queue.push(next);
      }
    }
  }
  return null;
}

function shortestClosedPath(
  graph: NormalizedGraph,
  component: readonly string[],
  budget: TraversalBudget,
): string[] | null {
  const allowed = new Set(component);
  const start = component[0]!;
  let best: string[] | null = null;

  for (const next of graph.adjacency.get(start) ?? []) {
    if (!allowed.has(next)) continue;
    let candidate: string[] | null;
    if (next === start) {
      candidate = [start, start];
    } else {
      const tail = bfsPath(graph, [next], start, budget, allowed);
      if (tail === 'limit') return null;
      candidate = tail ? [start, ...tail] : null;
    }
    if (
      candidate &&
      (!best ||
        candidate.length < best.length ||
        (candidate.length === best.length && comparePath(candidate, best) < 0))
    ) {
      best = candidate;
    }
  }

  return best;
}

function diagnosticSortKey(d: ModelTemplatePartialDiagnostic): {
  code: string;
  side: string;
  owner: string;
  target: string;
  location: ModelTemplateSourceLocation;
} {
  if (d.code === 'inconclusive') {
    return { code: d.code, side: '', owner: '', target: '', location: { file: '', line: 0 } };
  }
  if (d.code === 'missing-entry-point') {
    return {
      code: d.code,
      side: d.side,
      owner: d.entryPoint,
      target: '',
      location: { file: '', line: 0 },
    };
  }
  return {
    code: d.code,
    side: d.side,
    owner: d.templateId,
    target: d.targetId ?? '',
    location: d.location,
  };
}

/**
 * Compares base and head caller-parsed prompt template partial include graphs without
 * expanding prompt bodies or calling models.
 */
export function compareModelTemplatePartialCycles(
  base: ModelTemplatePartialSnapshot,
  head: ModelTemplatePartialSnapshot,
): ModelTemplatePartialCycleResult {
  const diagnostics: ModelTemplatePartialDiagnostic[] = [];
  let baseGraph: NormalizedGraph | null;
  let headGraph: NormalizedGraph | null;
  try {
    baseGraph = normalizeSnapshot(base, 'base', diagnostics);
    headGraph = normalizeSnapshot(head, 'head', diagnostics);
  } catch {
    return inconclusive();
  }
  if (!baseGraph || !headGraph) return inconclusive();

  const budget: TraversalBudget = { remaining: MAX_TRAVERSAL_STEPS };
  const baseCycles = stronglyConnectedCycles(baseGraph, budget);
  const headCycles = stronglyConnectedCycles(headGraph, budget);
  const baseReachable = reachableNodes(baseGraph, budget);
  const headReachable = reachableNodes(headGraph, budget);
  if (!baseCycles || !headCycles || !baseReachable || !headReachable) return inconclusive();

  const baseCycleSignatures = new Map<string, readonly string[]>(
    baseCycles.map((members) => [JSON.stringify(members), members]),
  );

  const cycles: ModelTemplatePartialCycleFinding[] = [];
  for (const members of headCycles) {
    const signature = JSON.stringify(members);
    const previousMembers = baseCycleSignatures.get(signature);
    const reachable = members.some((id) => headReachable.has(id));
    const wasReachable = Boolean(previousMembers?.some((id) => baseReachable.has(id)));
    const classification: ModelTemplatePartialCycleClassification = !reachable
      ? 'unreachable'
      : previousMembers
        ? wasReachable
          ? 'already-reachable'
          : 'existing-cycle-exposed'
        : 'new-cycle';

    const closedPath = shortestClosedPath(headGraph, members, budget);
    if (!closedPath) return inconclusive();

    let entryPath: string[] = [];
    if (reachable) {
      const resolvedEntry = bfsPath(headGraph, headGraph.entryPoints, closedPath[0]!, budget);
      if (resolvedEntry === 'limit') return inconclusive();
      entryPath = resolvedEntry ?? [];
    }

    const locations: ModelTemplateSourceLocation[] = [];
    for (let i = 0; i < closedPath.length - 1; i++) {
      const location = headGraph.edgeLocations.get(edgeKey(closedPath[i]!, closedPath[i + 1]!));
      if (location) locations.push(location);
    }

    cycles.push({
      classification,
      reachable,
      closedPath,
      members,
      entryPath,
      locations,
      evidenceLevel: 'model_inferred',
    });
  }

  cycles.sort(
    (a, b) =>
      CLASSIFICATION_ORDER[a.classification] - CLASSIFICATION_ORDER[b.classification] ||
      comparePath(a.closedPath, b.closedPath) ||
      comparePath(a.members, b.members),
  );

  diagnostics.sort((a, b) => {
    const ka = diagnosticSortKey(a);
    const kb = diagnosticSortKey(b);
    return (
      compareText(ka.code, kb.code) ||
      compareText(ka.side, kb.side) ||
      compareText(ka.owner, kb.owner) ||
      compareText(ka.target, kb.target) ||
      compareLocation(ka.location, kb.location)
    );
  });

  return {
    validatorVersion: MODEL_TEMPLATE_PARTIAL_CYCLE_VERSION,
    status: diagnostics.length > 0 ? 'uncertain' : 'complete',
    evidenceLevel: 'model_inferred',
    cycles,
    diagnostics,
  };
}
