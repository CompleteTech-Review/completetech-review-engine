/** Compares complete caller-normalized graphs; it does not extract imports or verify provenance. */
export const IMPORT_CYCLE_MERGERS_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;

export interface ImportModule {
  readonly module: string;
  readonly imports: readonly string[];
}

export interface ImportCycleMerger {
  readonly modules: readonly string[];
  readonly formerGroups: readonly (readonly string[])[];
  readonly linkingPath: readonly string[];
}

export interface ImportCycleGrowth {
  readonly modules: readonly string[];
  readonly formerGroup: readonly string[];
  readonly addedModules: readonly string[];
}

type Graph = Map<string, string[]>;
const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalize(input: unknown): Graph {
  if (!Array.isArray(input) || input.length > MODULE_LIMIT) return invalid();
  const graph: Graph = new Map();
  let edges = 0;
  for (const record of input) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !validName(record.module) ||
      !Array.isArray(record.imports) ||
      graph.has(record.module)
    )
      return invalid();
    edges += record.imports.length;
    if (edges > EDGE_LIMIT) return invalid();
    for (const target of record.imports) if (!validName(target)) return invalid();
    graph.set(record.module, [...new Set<string>(record.imports as string[])].sort(compareNames));
  }
  for (const targets of graph.values())
    for (const target of targets) if (!graph.has(target)) return invalid();
  return new Map([...graph].sort(([a], [b]) => compareNames(a, b)));
}

function components(graph: Graph): string[][] {
  let next = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const active = new Set<string>();
  const result: string[][] = [];
  function visit(node: string): void {
    index.set(node, next);
    low.set(node, next++);
    stack.push(node);
    active.add(node);
    for (const target of graph.get(node)!) {
      if (!index.has(target)) {
        visit(target);
        low.set(node, Math.min(low.get(node)!, low.get(target)!));
      } else if (active.has(target)) low.set(node, Math.min(low.get(node)!, index.get(target)!));
    }
    if (low.get(node) === index.get(node)) {
      const group: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        active.delete(member);
        group.push(member);
      } while (member !== node);
      result.push(group.sort(compareNames));
    }
  }
  for (const node of graph.keys()) if (!index.has(node)) visit(node);
  return result.sort((a, b) => compareNames(a[0]!, b[0]!));
}

function cyclic(group: readonly string[], graph: Graph): boolean {
  return group.length > 1 || graph.get(group[0]!)!.includes(group[0]!);
}

function path(graph: Graph, from: string, targets: Set<string>, allowed: Set<string>): string[] {
  const queue = [from];
  const previous = new Map<string, string | null>([[from, null]]);
  let found: string | undefined;
  for (let i = 0; i < queue.length && found === undefined; i++) {
    const node = queue[i]!;
    if (targets.has(node)) {
      found = node;
      break;
    }
    for (const target of graph.get(node)!) {
      if (allowed.has(target) && !previous.has(target)) {
        previous.set(target, node);
        queue.push(target);
      }
    }
  }
  if (found === undefined) return invalid();
  const result = [found];
  while (result[0] !== from) result.unshift(previous.get(result[0]!)!);
  return result;
}

export function compareImportCycleMergers(input: {
  readonly base: readonly ImportModule[];
  readonly head: readonly ImportModule[];
}): {
  readonly validatorVersion: typeof IMPORT_CYCLE_MERGERS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly mergers: readonly ImportCycleMerger[];
  readonly growth: readonly ImportCycleGrowth[];
} {
  if (!input || typeof input !== 'object') return invalid();
  const base = normalize(input.base);
  const head = normalize(input.head);
  const former = components(base).filter((group) => cyclic(group, base));
  const formerByModule = new Map<string, number>();
  former.forEach((group, id) => group.forEach((module) => formerByModule.set(module, id)));
  const mergers: ImportCycleMerger[] = [];
  const growth: ImportCycleGrowth[] = [];

  for (const group of components(head)) {
    if (!cyclic(group, head)) continue;
    const formerIds = [
      ...new Set(
        group.flatMap((module) => {
          const id = formerByModule.get(module);
          return id === undefined ? [] : [id];
        }),
      ),
    ].sort((a, b) => a - b);
    if (formerIds.length > 1) {
      const formerGroups = formerIds.map((id) => former[id]!);
      const allowed = new Set(group);
      const route = [formerGroups[0]![0]!];
      for (const nextGroup of [...formerGroups.slice(1), formerGroups[0]!]) {
        route.push(...path(head, route[route.length - 1]!, new Set(nextGroup), allowed).slice(1));
      }
      mergers.push({ modules: group, formerGroups, linkingPath: route });
    } else if (formerIds.length === 1) {
      const formerGroup = former[formerIds[0]!]!;
      const addedModules = group.filter((module) => !formerByModule.has(module));
      if (addedModules.length > 0) growth.push({ modules: group, formerGroup, addedModules });
    }
  }

  return {
    validatorVersion: IMPORT_CYCLE_MERGERS_VERSION,
    evidenceCeiling: 'static_tool',
    mergers,
    growth,
  };
}
