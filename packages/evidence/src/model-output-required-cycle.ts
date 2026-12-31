/** Bounded offline detection of recursive ModelGuard output schemas. */
export const MODEL_OUTPUT_REQUIRED_CYCLE_VERSION = '1.0.0';

export interface ModelOutputRequiredCycleLocation {
  readonly definition: string;
  readonly propertyPath: readonly string[];
}

export type ModelOutputRequiredCycleDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'required-cycle' | 'optional-recursion' | 'unreachable-cycle';
      readonly witness: readonly ModelOutputRequiredCycleLocation[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputRequiredCycleResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_REQUIRED_CYCLE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputRequiredCycleDiagnostic[];
}

interface Edge {
  readonly from: string;
  readonly to: string;
  readonly required: boolean;
  readonly location: ModelOutputRequiredCycleLocation;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 32;
const MAX_WIDTH = 1_000;
const MAX_GRAPH_VERTICES = 512;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function bound(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!isRecord(node) && !Array.isArray(node)) || active.has(node)) return false;
    active.add(node);
    const keys = Reflect.ownKeys(node);
    const array = Array.isArray(node);
    if (
      keys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || keys.length !== node.length + 1))
    )
      return false;
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH) return false;
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length)) ||
        !visit(descriptor.value, depth + 1)
      )
        return false;
    }
    active.delete(node);
    return true;
  }
  try {
    return visit(value, 0);
  } catch {
    return false;
  }
}

function inconclusive(): ModelOutputRequiredCycleResult {
  return {
    validatorVersion: MODEL_OUTPUT_REQUIRED_CYCLE_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareEdge(a: Edge, b: Edge): number {
  return (
    compareText(a.from, b.from) ||
    compareText(a.location.propertyPath.join('\0'), b.location.propertyPath.join('\0')) ||
    compareText(a.to, b.to)
  );
}

function findCycle(
  vertices: readonly string[],
  edges: readonly Edge[],
  requiredOnly: boolean,
): Edge[] | null {
  const adjacency = new Map<string, Edge[]>();
  for (const edge of edges) {
    if (requiredOnly && !edge.required) continue;
    const list = adjacency.get(edge.from) ?? [];
    list.push(edge);
    adjacency.set(edge.from, list);
  }
  for (const list of adjacency.values()) list.sort(compareEdge);
  const state = new Map<string, 0 | 1 | 2>();
  const verticesOnPath: string[] = [];
  const edgesOnPath: Edge[] = [];
  let witness: Edge[] | null = null;
  function visit(vertex: string): boolean {
    state.set(vertex, 1);
    verticesOnPath.push(vertex);
    for (const edge of adjacency.get(vertex) ?? []) {
      if (state.get(edge.to) === 1) {
        const index = verticesOnPath.lastIndexOf(edge.to);
        witness = [...edgesOnPath.slice(index), edge];
        return true;
      }
      if (state.get(edge.to) !== 2) {
        edgesOnPath.push(edge);
        if (visit(edge.to)) return true;
        edgesOnPath.pop();
      }
    }
    verticesOnPath.pop();
    state.set(vertex, 2);
    return false;
  }
  for (const vertex of [...vertices].sort(compareText)) {
    if (!state.has(vertex) && visit(vertex)) return witness;
  }
  return null;
}

function findOptionalCycle(edges: readonly Edge[]): Edge[] | null {
  const orderedEdges = [...edges].sort(compareEdge);
  for (const optionalEdge of orderedEdges.filter((edge) => !edge.required)) {
    const adjacency = new Map<string, Edge[]>();
    for (const edge of orderedEdges) {
      const list = adjacency.get(edge.from) ?? [];
      list.push(edge);
      adjacency.set(edge.from, list);
    }
    const visited = new Set<string>([optionalEdge.to]);
    const path: Edge[] = [];
    function findPath(current: string): boolean {
      if (current === optionalEdge.from) return true;
      for (const edge of adjacency.get(current) ?? []) {
        if (visited.has(edge.to)) continue;
        visited.add(edge.to);
        path.push(edge);
        if (findPath(edge.to)) return true;
        path.pop();
      }
      return false;
    }
    if (findPath(optionalEdge.to)) return [optionalEdge, ...path];
  }
  return null;
}

/** Checks required object recursion in a bounded decoded JSON Schema subset. */
export function analyzeModelOutputRequiredCycles(schema: unknown): ModelOutputRequiredCycleResult {
  if (!bound(schema) || !isRecord(schema) || !isRecord(schema.$defs)) return inconclusive();
  const defs = schema.$defs;
  const names = Object.keys(defs).sort(compareText);
  if (
    names.length + 1 > MAX_GRAPH_VERTICES ||
    names.some((name) => !PROPERTY_NAME_PATTERN.test(name))
  )
    return inconclusive();
  const root = '$root';
  const edges: Edge[] = [];
  let invalid = false;

  function scan(
    scope: string,
    node: unknown,
    path: readonly string[],
    required: boolean,
    depth: number,
  ): void {
    if (invalid) return;
    if (depth > MAX_DEPTH || !isRecord(node)) {
      invalid = true;
      return;
    }
    if ('$ref' in node) {
      if (Object.keys(node).length !== 1 || typeof node.$ref !== 'string') {
        invalid = true;
        return;
      }
      const match = /^#\/\$defs\/([A-Za-z0-9_][A-Za-z0-9_.:-]{0,127})$/.exec(node.$ref);
      if (!match || !Object.hasOwn(defs, match[1]!)) {
        invalid = true;
        return;
      }
      edges.push({
        from: scope,
        to: match[1]!,
        required,
        location: { definition: scope, propertyPath: path },
      });
      return;
    }
    if (node.type === 'object') {
      if (
        Object.keys(node).some(
          (key) => !OBJECT_KEYS.includes(key as (typeof OBJECT_KEYS)[number]),
        ) ||
        !isRecord(node.properties)
      ) {
        invalid = true;
        return;
      }
      const propertyNames = Object.keys(node.properties).sort(compareText);
      const requiredNames = new Set<string>();
      if (node.required !== undefined) {
        if (!Array.isArray(node.required)) {
          invalid = true;
          return;
        }
        for (const name of node.required) {
          if (
            typeof name !== 'string' ||
            !PROPERTY_NAME_PATTERN.test(name) ||
            !Object.hasOwn(node.properties, name) ||
            requiredNames.has(name)
          ) {
            invalid = true;
            return;
          }
          requiredNames.add(name);
        }
      }
      for (const name of propertyNames) {
        if (!PROPERTY_NAME_PATTERN.test(name)) {
          invalid = true;
          return;
        }
        scan(
          scope,
          node.properties[name],
          [...path, name],
          required && requiredNames.has(name),
          depth + 1,
        );
      }
      return;
    }
    if (
      typeof node.type === 'string' &&
      (PRIMITIVE_TYPES as readonly string[]).includes(node.type) &&
      Object.keys(node).length === 1
    )
      return;
    // Nullable alternatives and all other schema vocabulary can change whether an edge is mandatory.
    invalid = true;
  }

  const topKeys = Object.keys(schema);
  if (topKeys.some((key) => !['type', 'properties', 'required', '$defs'].includes(key)))
    return inconclusive();
  scan(
    root,
    Object.fromEntries(Object.entries(schema).filter(([key]) => key !== '$defs')),
    [],
    true,
    0,
  );
  for (const name of names) scan(name, defs[name], [], true, 0);
  if (invalid) return inconclusive();

  const reachable = new Set<string>();
  const queue = edges.filter((edge) => edge.from === root).map((edge) => edge.to);
  while (queue.length) {
    const current = queue.shift()!;
    if (reachable.has(current)) continue;
    reachable.add(current);
    for (const edge of edges) if (edge.from === current) queue.push(edge.to);
  }
  const reachableEdges = edges.filter((edge) => edge.from === root || reachable.has(edge.from));
  const requiredCycle = findCycle([root, ...reachable], reachableEdges, true);
  const optionalCycle = findOptionalCycle(reachableEdges);
  const unreachableNames = names.filter((name) => !reachable.has(name));
  const unreachableCycle = findCycle(
    unreachableNames,
    edges.filter(
      (edge) => unreachableNames.includes(edge.from) && unreachableNames.includes(edge.to),
    ),
    false,
  );

  const diagnostics: ModelOutputRequiredCycleDiagnostic[] = [];
  const witness = (cycle: readonly Edge[]) => cycle.map((edge) => edge.location);
  if (requiredCycle)
    diagnostics.push({
      code: 'required-cycle',
      witness: witness(requiredCycle),
      evidenceLevel: 'model_inferred',
    });
  if (optionalCycle)
    diagnostics.push({
      code: 'optional-recursion',
      witness: witness(optionalCycle),
      evidenceLevel: 'model_inferred',
    });
  if (unreachableCycle)
    diagnostics.push({
      code: 'unreachable-cycle',
      witness: witness(unreachableCycle),
      evidenceLevel: 'model_inferred',
    });
  diagnostics.sort((a, b) => compareText(a.code, b.code));
  return {
    validatorVersion: MODEL_OUTPUT_REQUIRED_CYCLE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
