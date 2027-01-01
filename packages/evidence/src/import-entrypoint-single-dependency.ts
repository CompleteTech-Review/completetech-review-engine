/** Compares bounded normalized runtime import inventories without inspecting source. */
export const IMPORT_ENTRYPOINT_SINGLE_DEPENDENCY_VERSION = '1.0.0';

const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const NAME_LIMIT = 512;
const WORK_LIMIT = 100_000;

export interface ImportDependencyEdge {
  readonly target: string;
  readonly kind: 'runtime' | 'type-only';
}

export interface ImportDependencyModule {
  readonly module: string;
  readonly imports: readonly ImportDependencyEdge[];
}

export interface ImportDependencySnapshot {
  readonly complete: boolean;
  readonly modules: readonly ImportDependencyModule[];
}

export interface ImportEntrypointSingleDependencyInput {
  readonly base: ImportDependencySnapshot;
  readonly head: ImportDependencySnapshot;
  readonly entrypoints: readonly string[];
}

export interface NewlyUnavoidableDependency {
  readonly entrypoint: string;
  readonly target: string;
  readonly intermediate: string;
  /** A deterministic head path; every head path to target includes intermediate. */
  readonly headWitness: readonly string[];
  /** A deterministic base path to target that avoids intermediate. */
  readonly previousAvoidingWitness: readonly string[];
}

export interface ImportEntrypointSingleDependencyResult {
  readonly validatorVersion: typeof IMPORT_ENTRYPOINT_SINGLE_DEPENDENCY_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ('incomplete-input' | 'unresolved-module' | 'work-limit')[];
  readonly dependencies: readonly NewlyUnavoidableDependency[];
}

type Graph = Map<string, string[]>;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalizeSnapshot(snapshot: ImportDependencySnapshot): Graph | null {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.modules)
  )
    throw new Error('invalid normalized input');
  if (!snapshot.complete) return null;
  if (snapshot.modules.length > MODULE_LIMIT) throw new Error('invalid normalized input');
  const graph: Graph = new Map();
  let edgeCount = 0;
  for (const record of snapshot.modules) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !validName(record.module) ||
      !Array.isArray(record.imports) ||
      graph.has(record.module)
    ) {
      throw new Error('invalid normalized input');
    }
    edgeCount += record.imports.length;
    if (edgeCount > EDGE_LIMIT) throw new Error('invalid normalized input');
    const runtime = new Set<string>();
    for (const edge of record.imports) {
      if (
        !edge ||
        typeof edge !== 'object' ||
        Array.isArray(edge) ||
        !validName(edge.target) ||
        (edge.kind !== 'runtime' && edge.kind !== 'type-only')
      ) {
        throw new Error('invalid normalized input');
      }
      if (edge.kind === 'runtime') runtime.add(edge.target);
    }
    graph.set(record.module, [...runtime].sort(compareText));
  }
  return new Map([...graph].sort(([a], [b]) => compareText(a, b)));
}

function inconclusive(
  diagnostic: ImportEntrypointSingleDependencyResult['diagnostics'][number],
): ImportEntrypointSingleDependencyResult {
  return {
    validatorVersion: IMPORT_ENTRYPOINT_SINGLE_DEPENDENCY_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'inconclusive',
    diagnostics: [diagnostic],
    dependencies: [],
  };
}

function path(
  graph: Graph,
  entry: string,
  target: string,
  excluded: string | undefined,
  budget: { remaining: number },
): string[] | null | undefined {
  if (entry === excluded || target === excluded) return null;
  const previous = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  for (let i = 0; i < queue.length; i++) {
    if (--budget.remaining < 0) return undefined;
    const node = queue[i]!;
    if (node === target) break;
    for (const next of graph.get(node)!) {
      if (--budget.remaining < 0) return undefined;
      if (next !== excluded && !previous.has(next)) {
        previous.set(next, node);
        queue.push(next);
      }
    }
  }
  if (!previous.has(target)) return null;
  const result: string[] = [];
  let current: string | null = target;
  while (current !== null) {
    result.push(current);
    current = previous.get(current) ?? null;
  }
  return result.reverse();
}

export function compareImportEntrypointSingleDependency(
  input: ImportEntrypointSingleDependencyInput,
): ImportEntrypointSingleDependencyResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid normalized input');
  }
  const base = normalizeSnapshot(input.base);
  const head = normalizeSnapshot(input.head);
  if (!base || !head) return inconclusive('incomplete-input');
  if (
    !Array.isArray(input.entrypoints) ||
    input.entrypoints.length === 0 ||
    input.entrypoints.length > MODULE_LIMIT
  )
    throw new Error('invalid normalized input');
  for (const entry of input.entrypoints)
    if (!validName(entry)) throw new Error('invalid normalized input');
  const entries = [...new Set<string>(input.entrypoints as string[])].sort(compareText);
  for (const graph of [base, head]) {
    if (entries.some((entry) => !graph.has(entry))) return inconclusive('unresolved-module');
    for (const targets of graph.values()) {
      if (targets.some((target) => !graph.has(target))) return inconclusive('unresolved-module');
    }
  }

  const budget = { remaining: WORK_LIMIT };
  const dependencies: NewlyUnavoidableDependency[] = [];
  const retainedTargets = [...base.keys()].filter((module) => head.has(module));
  for (const entrypoint of entries) {
    for (const target of retainedTargets) {
      if (target === entrypoint) continue;
      const headWitness = path(head, entrypoint, target, undefined, budget);
      if (headWitness === undefined) return inconclusive('work-limit');
      if (!headWitness) continue;
      for (const intermediate of head.keys()) {
        if (intermediate === entrypoint || intermediate === target) continue;
        const priorAlternative = path(base, entrypoint, target, intermediate, budget);
        if (priorAlternative === undefined) return inconclusive('work-limit');
        if (!priorAlternative) continue;
        const headAlternative = path(head, entrypoint, target, intermediate, budget);
        if (headAlternative === undefined) return inconclusive('work-limit');
        if (headAlternative) continue;
        dependencies.push({
          entrypoint,
          target,
          intermediate,
          headWitness,
          previousAvoidingWitness: priorAlternative,
        });
      }
    }
  }
  dependencies.sort(
    (a, b) =>
      compareText(a.entrypoint, b.entrypoint) ||
      compareText(a.target, b.target) ||
      compareText(a.intermediate, b.intermediate),
  );
  return {
    validatorVersion: IMPORT_ENTRYPOINT_SINGLE_DEPENDENCY_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'complete',
    diagnostics: [],
    dependencies,
  };
}
