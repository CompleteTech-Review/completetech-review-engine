/** Compares bounded i18next nesting depth across two normalized static graphs. */
export const I18NEXT_NESTING_DEPTH_VERSION = '1.0.0';

export const I18NEXT_NESTING_DEPTH_LIMITS = {
  maxKeys: 20_000,
  maxEdges: 100_000,
  maxDepth: 100_000,
} as const;

export interface I18nextNestingDepthKey {
  readonly locale: string;
  readonly namespace: string;
  readonly keyPath: readonly string[];
}

export type I18nextNestingDepthEdge =
  | {
      readonly from: I18nextNestingDepthKey;
      readonly to: I18nextNestingDepthKey;
      readonly kind?: 'static';
    }
  | { readonly from: I18nextNestingDepthKey; readonly kind: 'dynamic'; readonly to?: never };

export interface I18nextNestingDepthSnapshot {
  readonly keys: readonly I18nextNestingDepthKey[];
  readonly edges: readonly I18nextNestingDepthEdge[];
  readonly complete: boolean;
}

export interface I18nextNestingDepthInput {
  readonly before: I18nextNestingDepthSnapshot;
  readonly after: I18nextNestingDepthSnapshot;
  /** Maximum allowed number of nesting edges from a retained entry key. */
  readonly maxDepth: number;
}

export interface I18nextNestingDepthFinding {
  readonly root: I18nextNestingDepthKey;
  readonly depth: number;
  /** Longest path, including the root and terminal key. */
  readonly witness: readonly I18nextNestingDepthKey[];
}

export interface I18nextNestingDepthUncertainRoot {
  readonly root: I18nextNestingDepthKey;
  readonly reasons: readonly (
    'dynamic-reference' | 'unresolved-target' | 'incomplete-inventory' | 'cycle'
  )[];
}

export interface I18nextNestingDepthResult {
  readonly validatorVersion: typeof I18NEXT_NESTING_DEPTH_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'uncertain';
  readonly findings: readonly I18nextNestingDepthFinding[];
  readonly uncertainRoots: readonly I18nextNestingDepthUncertainRoot[];
}

type Edge = { from: string; to: string };
type Graph = {
  ids: string[];
  keys: Map<string, I18nextNestingDepthKey>;
  edges: Edge[];
  outgoing: Map<string, string[]>;
  uncertain: Map<string, Set<string>>;
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function array(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function identity(raw: unknown): { id: string; key: I18nextNestingDepthKey } {
  if (!plain(raw)) throw new Error('invalid input');
  const { locale, namespace, keyPath } = raw;
  if (
    typeof locale !== 'string' ||
    !locale.trim() ||
    locale.length > 128 ||
    typeof namespace !== 'string' ||
    !namespace.trim() ||
    namespace.length > 256
  )
    throw new Error('invalid input');
  array(keyPath);
  if (
    !keyPath.length ||
    keyPath.length > 32 ||
    keyPath.some((part) => typeof part !== 'string' || !part || part.length > 1_024)
  )
    throw new Error('invalid input');
  const key = { locale, namespace, keyPath: [...keyPath] as string[] };
  return { id: JSON.stringify([locale, namespace, key.keyPath]), key };
}

function build(snapshot: I18nextNestingDepthSnapshot): Graph {
  if (!plain(snapshot) || typeof snapshot.complete !== 'boolean') throw new Error('invalid input');
  array(snapshot.keys);
  array(snapshot.edges);
  if (
    snapshot.keys.length > I18NEXT_NESTING_DEPTH_LIMITS.maxKeys ||
    snapshot.edges.length > I18NEXT_NESTING_DEPTH_LIMITS.maxEdges
  )
    throw new Error('resource limit');
  const keys = new Map<string, I18nextNestingDepthKey>();
  for (const raw of snapshot.keys) {
    const parsed = identity(raw);
    if (keys.has(parsed.id)) throw new Error('invalid input');
    keys.set(parsed.id, parsed.key);
  }
  const outgoing = new Map([...keys.keys()].map((id) => [id, [] as string[]]));
  const uncertain = new Map([...keys.keys()].map((id) => [id, new Set<string>()]));
  const edges: Edge[] = [];
  for (const raw of snapshot.edges) {
    if (!plain(raw)) throw new Error('invalid input');
    const from = identity(raw.from).id;
    if (!keys.has(from)) {
      if (snapshot.complete) throw new Error('invalid input');
      continue;
    }
    if (raw.kind === 'dynamic') {
      if (Object.hasOwn(raw, 'to')) throw new Error('invalid input');
      uncertain.get(from)!.add('dynamic-reference');
      continue;
    }
    if (raw.kind !== undefined && raw.kind !== 'static') throw new Error('invalid input');
    const to = identity(raw.to).id;
    if (!keys.has(to)) {
      uncertain.get(from)!.add('unresolved-target');
      continue;
    }
    edges.push({ from, to });
    outgoing.get(from)!.push(to);
  }
  for (const targets of outgoing.values()) targets.sort(cmp);
  return { ids: [...keys.keys()].sort(cmp), keys, edges, outgoing, uncertain };
}

function analyzeGraph(
  graph: Graph,
  complete: boolean,
): {
  depth: Map<string, number>;
  witness: Map<string, string[]>;
  uncertain: Map<string, Set<string>>;
} {
  const indegree = new Map(graph.ids.map((id) => [id, 0]));
  const reverse = new Map(graph.ids.map((id) => [id, [] as string[]]));
  for (const { from, to } of graph.edges) {
    indegree.set(to, indegree.get(to)! + 1);
    reverse.get(to)!.push(from);
  }
  const ready = graph.ids.filter((id) => indegree.get(id) === 0);
  let cursor = 0;
  const order: string[] = [];
  while (cursor < ready.length) {
    const node = ready[cursor++]!;
    order.push(node);
    for (const target of graph.outgoing.get(node)!) {
      indegree.set(target, indegree.get(target)! - 1);
      if (indegree.get(target) === 0) ready.push(target);
    }
  }
  const uncertain = new Map([...graph.uncertain].map(([id, reasons]) => [id, new Set(reasons)]));
  if (!complete) for (const reasons of uncertain.values()) reasons.add('incomplete-inventory');
  // A Kahn residual can include nodes downstream of a cycle. SCCs identify
  // actual cycle members while keeping long residual tails linear-time.
  const residual = new Set(graph.ids.filter((id) => indegree.get(id)! > 0));
  const cycleNodes = new Set<string>();
  const visited = new Set<string>();
  const finish: string[] = [];
  for (const root of residual) {
    if (visited.has(root)) continue;
    visited.add(root);
    const stack: Array<{ id: string; next: number; targets: string[] }> = [
      { id: root, next: 0, targets: graph.outgoing.get(root)!.filter((id) => residual.has(id)) },
    ];
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      if (frame.next < frame.targets.length) {
        const target = frame.targets[frame.next++]!;
        if (!visited.has(target)) {
          visited.add(target);
          stack.push({
            id: target,
            next: 0,
            targets: graph.outgoing.get(target)!.filter((id) => residual.has(id)),
          });
        }
      } else {
        finish.push(frame.id);
        stack.pop();
      }
    }
  }
  const assigned = new Set<string>();
  for (const root of finish.reverse()) {
    if (assigned.has(root)) continue;
    const component: string[] = [];
    const stack = [root];
    assigned.add(root);
    while (stack.length) {
      const node = stack.pop()!;
      component.push(node);
      for (const parent of reverse.get(node)!)
        if (residual.has(parent) && !assigned.has(parent)) {
          assigned.add(parent);
          stack.push(parent);
        }
    }
    if (component.length > 1 || graph.outgoing.get(component[0]!)!.includes(component[0]!))
      for (const id of component) cycleNodes.add(id);
  }
  const pending = [...cycleNodes];
  for (const id of cycleNodes) uncertain.get(id)!.add('cycle');
  for (const [id, reasons] of uncertain) if (reasons.size) pending.push(id);
  for (let i = 0; i < pending.length; i++) {
    const node = pending[i]!;
    for (const parent of reverse.get(node)!) {
      let changed = false;
      for (const reason of uncertain.get(node)!)
        if (!uncertain.get(parent)!.has(reason)) {
          uncertain.get(parent)!.add(reason);
          changed = true;
        }
      if (changed) pending.push(parent);
    }
  }
  const depth = new Map(graph.ids.map((id) => [id, 0]));
  const witness = new Map(graph.ids.map((id) => [id, [id]]));
  for (const from of order.reverse())
    for (const to of graph.outgoing.get(from)!) {
      const candidate = depth.get(to)! + 1;
      const candidatePath = [from, ...witness.get(to)!];
      const oldPath = witness.get(from)!;
      if (
        candidate > depth.get(from)! ||
        (candidate === depth.get(from)! && candidatePath.join('\0') < oldPath.join('\0'))
      ) {
        depth.set(from, candidate);
        witness.set(from, candidatePath);
      }
    }
  return { depth, witness, uncertain };
}

export function analyzeI18nextNestingDepth(
  input: I18nextNestingDepthInput,
): I18nextNestingDepthResult {
  if (
    !plain(input) ||
    !Number.isSafeInteger(input.maxDepth) ||
    input.maxDepth < 0 ||
    input.maxDepth > I18NEXT_NESTING_DEPTH_LIMITS.maxDepth
  )
    throw new Error('invalid input');
  const before = build(input.before);
  const after = build(input.after);
  const beforeAnalysis = analyzeGraph(before, input.before.complete);
  const afterAnalysis = analyzeGraph(after, input.after.complete);
  const retained = before.ids.filter((id) => after.keys.has(id));
  const uncertainRoots: I18nextNestingDepthUncertainRoot[] = [];
  const findings: I18nextNestingDepthFinding[] = [];
  for (const id of retained) {
    const reasons = new Set([
      ...beforeAnalysis.uncertain.get(id)!,
      ...afterAnalysis.uncertain.get(id)!,
    ]);
    if (reasons.size) {
      uncertainRoots.push({
        root: after.keys.get(id)!,
        reasons: [...reasons].sort(cmp) as I18nextNestingDepthUncertainRoot['reasons'][number][],
      });
    } else if (
      beforeAnalysis.depth.get(id)! <= input.maxDepth &&
      afterAnalysis.depth.get(id)! > input.maxDepth
    ) {
      findings.push({
        root: after.keys.get(id)!,
        depth: afterAnalysis.depth.get(id)!,
        witness: afterAnalysis.witness.get(id)!.map((keyId) => after.keys.get(keyId)!),
      });
    }
  }
  return {
    validatorVersion: I18NEXT_NESTING_DEPTH_VERSION,
    evidenceLevel: 'static_tool',
    status: uncertainRoots.length ? 'uncertain' : 'checked',
    findings,
    uncertainRoots,
  };
}
