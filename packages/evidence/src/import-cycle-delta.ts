/** Compares complete caller-normalized graphs; it does not extract imports or verify provenance. */
export const IMPORT_CYCLE_DELTA_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;

export interface ImportModule {
  readonly module: string;
  readonly imports: readonly string[];
}
export interface ImportCycle {
  readonly status: 'new' | 'existing';
  readonly modules: readonly string[];
  readonly witness: readonly string[];
}

type Graph = Map<string, string[]>;

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalize(input: readonly ImportModule[]): Graph {
  if (!Array.isArray(input) || input.length > MODULE_LIMIT)
    throw new Error('invalid normalized input');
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
      throw new Error('invalid normalized input');
    edges += record.imports.length;
    if (edges > EDGE_LIMIT) throw new Error('invalid normalized input');
    for (const target of record.imports)
      if (!validName(target)) throw new Error('invalid normalized input');
    graph.set(record.module, [...new Set<string>(record.imports as string[])].sort());
  }
  for (const targets of graph.values())
    for (const target of targets)
      if (!graph.has(target)) throw new Error('invalid normalized input');
  return new Map([...graph].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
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
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        active.delete(member);
        component.push(member);
      } while (member !== node);
      result.push(component.sort());
    }
  }
  for (const node of graph.keys()) if (!index.has(node)) visit(node);
  return result.sort((a, b) => (a[0]! < b[0]! ? -1 : a[0]! > b[0]! ? 1 : 0));
}

function path(graph: Graph, from: string, to: string, allowed: Set<string>): string[] {
  const queue = [from];
  const previous = new Map<string, string | null>([[from, null]]);
  for (let i = 0; i < queue.length && !previous.has(to); i++) {
    const node = queue[i]!;
    for (const target of graph.get(node)!) {
      if (allowed.has(target) && !previous.has(target)) {
        previous.set(target, node);
        queue.push(target);
      }
    }
  }
  const result = [to];
  while (result[0] !== from) result.unshift(previous.get(result[0]!)!);
  return result;
}

export function compareImportCycles(input: {
  readonly base: readonly ImportModule[];
  readonly head: readonly ImportModule[];
}): {
  readonly validatorVersion: typeof IMPORT_CYCLE_DELTA_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly cycles: readonly ImportCycle[];
} {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized input');
  const base = normalize(input.base);
  const head = normalize(input.head);
  const baseComponents = components(base);
  const baseId = new Map<string, number>();
  baseComponents.forEach((component, id) => component.forEach((node) => baseId.set(node, id)));
  const cycles: ImportCycle[] = [];
  for (const component of components(head)) {
    if (component.length === 1 && !head.get(component[0]!)!.includes(component[0]!)) continue;
    const first = component[0]!;
    const existing =
      baseId.has(first) &&
      component.every((node) => baseId.get(node) === baseId.get(first)) &&
      (component.length > 1 || base.get(first)!.includes(first));
    const allowed = new Set(component);
    let witness: string[] | undefined;
    for (const node of component) {
      for (const target of head.get(node)!) {
        if (!allowed.has(target)) continue;
        if (
          !existing &&
          (node === target
            ? base.get(node)?.includes(target)
            : baseId.has(node) && baseId.get(node) === baseId.get(target))
        )
          continue;
        witness = [node, ...path(head, target, node, allowed)];
        break;
      }
      if (witness) break;
    }
    cycles.push({ status: existing ? 'existing' : 'new', modules: component, witness: witness! });
  }
  return { validatorVersion: IMPORT_CYCLE_DELTA_VERSION, evidenceCeiling: 'static_tool', cycles };
}
