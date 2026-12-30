/** Finds cycles in caller-normalized, statically resolved i18next nesting graphs. */
export const I18NEXT_NESTING_CYCLES_VERSION = '1.0.0';

export const I18NEXT_NESTING_CYCLE_LIMITS = {
  maxKeys: 20_000,
  maxEdges: 100_000,
  maxLocaleLength: 128,
  maxNamespaceLength: 256,
  maxPathSegments: 32,
  maxPathSegmentLength: 1_024,
  maxTotalCharacters: 2_000_000,
} as const;

export interface I18nextResourceKey {
  readonly locale: string;
  readonly namespace: string;
  readonly keyPath: readonly string[];
}

export type I18nextNestingEdge =
  | { readonly from: I18nextResourceKey; readonly to: I18nextResourceKey; readonly kind?: 'static' }
  | { readonly from: I18nextResourceKey; readonly kind: 'dynamic'; readonly to?: never };

export interface I18nextNestingCycleInput {
  /** Complete or partial inventory of normalized resource keys. */
  readonly keys: readonly I18nextResourceKey[];
  /** Explicit edges emitted by a trusted static parser. */
  readonly edges: readonly I18nextNestingEdge[];
  readonly complete: boolean;
}

export interface I18nextNestingCycle {
  readonly keys: readonly I18nextResourceKey[];
  /** Closed path: the first key is repeated at the end. */
  readonly witness: readonly I18nextResourceKey[];
}

export interface I18nextNestingCycleResult {
  readonly validatorVersion: typeof I18NEXT_NESTING_CYCLES_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'uncertain';
  readonly uncertainty: readonly (
    'dynamic-reference' | 'incomplete-inventory' | 'unresolved-target'
  )[];
  readonly cycles: readonly I18nextNestingCycle[];
}

type Graph = Map<string, string[]>;
type KeyMap = Map<string, I18nextResourceKey>;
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

function identity(
  raw: unknown,
  budget: { chars: number },
): { id: string; key: I18nextResourceKey } {
  if (!plain(raw)) throw new Error('invalid input');
  const { locale, namespace, keyPath } = raw;
  if (
    typeof locale !== 'string' ||
    !locale.trim() ||
    locale.length > I18NEXT_NESTING_CYCLE_LIMITS.maxLocaleLength ||
    typeof namespace !== 'string' ||
    !namespace.trim() ||
    namespace.length > I18NEXT_NESTING_CYCLE_LIMITS.maxNamespaceLength
  )
    throw new Error('invalid input');
  denseArray(keyPath);
  if (keyPath.length === 0 || keyPath.length > I18NEXT_NESTING_CYCLE_LIMITS.maxPathSegments)
    throw new Error('invalid input');
  const path: string[] = [];
  for (const segment of keyPath) {
    if (
      typeof segment !== 'string' ||
      !segment ||
      segment.length > I18NEXT_NESTING_CYCLE_LIMITS.maxPathSegmentLength
    )
      throw new Error('invalid input');
    budget.chars += segment.length;
    path.push(segment);
  }
  budget.chars += locale.length + namespace.length;
  if (budget.chars > I18NEXT_NESTING_CYCLE_LIMITS.maxTotalCharacters)
    throw new Error('resource limit');
  const key = { locale, namespace, keyPath: path };
  return { id: JSON.stringify([locale, namespace, path]), key };
}

function stronglyConnected(graph: Graph): string[][] {
  const visited = new Set<string>();
  const finish: string[] = [];
  for (const root of graph.keys()) {
    if (visited.has(root)) continue;
    visited.add(root);
    const stack: Array<{ node: string; next: number }> = [{ node: root, next: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      const targets = graph.get(frame.node)!;
      if (frame.next < targets.length) {
        const target = targets[frame.next++]!;
        if (!visited.has(target)) {
          visited.add(target);
          stack.push({ node: target, next: 0 });
        }
      } else {
        finish.push(frame.node);
        stack.pop();
      }
    }
  }
  const reverse: Graph = new Map([...graph.keys()].map((node) => [node, []]));
  for (const [from, targets] of graph) for (const to of targets) reverse.get(to)!.push(from);
  for (const targets of reverse.values()) targets.sort(cmp);
  const assigned = new Set<string>();
  const result: string[][] = [];
  for (const root of finish.reverse()) {
    if (assigned.has(root)) continue;
    const component: string[] = [];
    const stack = [root];
    assigned.add(root);
    while (stack.length) {
      const node = stack.pop()!;
      component.push(node);
      for (const target of reverse.get(node)!)
        if (!assigned.has(target)) {
          assigned.add(target);
          stack.push(target);
        }
    }
    result.push(component.sort(cmp));
  }
  return result.sort((a, b) => cmp(a[0]!, b[0]!));
}

function cycleWitness(graph: Graph, component: readonly string[]): string[] {
  const start = component[0]!;
  const allowed = new Set(component);
  if (graph.get(start)!.includes(start)) return [start, start];
  for (const next of graph.get(start)!) {
    if (!allowed.has(next)) continue;
    const queue = [next];
    const previous = new Map<string, string | null>([[next, null]]);
    for (let i = 0; i < queue.length && !previous.has(start); i++) {
      const node = queue[i]!;
      for (const target of graph.get(node)!)
        if (allowed.has(target) && !previous.has(target)) {
          previous.set(target, node);
          queue.push(target);
        }
    }
    if (previous.has(start)) {
      const path = [start];
      while (path[0] !== next) path.unshift(previous.get(path[0]!)!);
      return [start, ...path];
    }
  }
  throw new Error('invalid graph');
}

export function analyzeI18nextNestingCycles(
  input: I18nextNestingCycleInput,
): I18nextNestingCycleResult {
  if (!plain(input) || typeof input.complete !== 'boolean') throw new Error('invalid input');
  denseArray(input.keys);
  denseArray(input.edges);
  if (
    input.keys.length > I18NEXT_NESTING_CYCLE_LIMITS.maxKeys ||
    input.edges.length > I18NEXT_NESTING_CYCLE_LIMITS.maxEdges
  )
    throw new Error('resource limit');
  const budget = { chars: 0 };
  const keys: KeyMap = new Map();
  for (const raw of input.keys) {
    const parsed = identity(raw, budget);
    if (keys.has(parsed.id)) throw new Error('invalid input');
    keys.set(parsed.id, parsed.key);
  }
  const graph: Graph = new Map([...keys.keys()].sort(cmp).map((id) => [id, []]));
  const uncertainty = new Set<I18nextNestingCycleResult['uncertainty'][number]>();
  if (!input.complete) uncertainty.add('incomplete-inventory');
  for (const raw of input.edges) {
    if (!plain(raw)) throw new Error('invalid input');
    const from = identity(raw.from, budget).id;
    if (!keys.has(from)) {
      if (input.complete) throw new Error('invalid input');
      uncertainty.add('incomplete-inventory');
      continue;
    }
    if (raw.kind === 'dynamic') {
      if (Object.hasOwn(raw, 'to')) throw new Error('invalid input');
      uncertainty.add('dynamic-reference');
      continue;
    }
    if (raw.kind !== undefined && raw.kind !== 'static') throw new Error('invalid input');
    const to = identity(raw.to, budget).id;
    if (!keys.has(to)) {
      uncertainty.add('unresolved-target');
      continue;
    }
    graph.get(from)!.push(to);
  }
  for (const targets of graph.values()) targets.sort(cmp);
  const cycles = stronglyConnected(graph)
    .filter(
      (component) => component.length > 1 || graph.get(component[0]!)!.includes(component[0]!),
    )
    .map((component) => ({
      keys: component.map((id) => keys.get(id)!),
      witness: cycleWitness(graph, component).map((id) => keys.get(id)!),
    }));
  const reasons = [...uncertainty].sort(cmp);
  return {
    validatorVersion: I18NEXT_NESTING_CYCLES_VERSION,
    evidenceLevel: 'static_tool',
    status: reasons.length ? 'uncertain' : 'checked',
    uncertainty: reasons,
    cycles,
  };
}
