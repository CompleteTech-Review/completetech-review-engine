/** Estimates bounded i18next nested substitution expansion from normalized static graphs. */
export const I18NEXT_EXPANSION_BUDGET_VERSION = '1.0.0';

export const I18NEXT_EXPANSION_BUDGET_LIMITS = {
  maxKeys: 20_000,
  maxEdges: 100_000,
  maxRequestedKeys: 20_000,
  maxBudget: 1_000_000,
  maxLocaleLength: 128,
  maxNamespaceLength: 256,
  maxPathSegments: 32,
  maxPathSegmentLength: 1_024,
  maxTotalCharacters: 2_000_000,
} as const;

export interface I18nextExpansionKey {
  readonly locale: string;
  readonly namespace: string;
  readonly keyPath: readonly string[];
}
export type I18nextExpansionEdge =
  | {
      readonly from: I18nextExpansionKey;
      readonly to: I18nextExpansionKey;
      readonly kind?: 'static';
    }
  | { readonly from: I18nextExpansionKey; readonly kind: 'dynamic'; readonly to?: never };
export interface I18nextExpansionRevision {
  readonly keys: readonly I18nextExpansionKey[];
  readonly edges: readonly I18nextExpansionEdge[];
  readonly requested: readonly I18nextExpansionKey[];
}
export interface I18nextExpansionBudgetInput {
  readonly budget: number;
  readonly base: I18nextExpansionRevision;
  readonly head: I18nextExpansionRevision;
}
export interface I18nextExpansionEstimate {
  readonly key: I18nextExpansionKey;
  readonly status: 'estimated' | 'uncertain';
  /** Exact when at most budget; otherwise budget + 1 is the saturation marker. */
  readonly total: number | null;
  readonly uncertainty: readonly ('cycle' | 'dynamic-reference' | 'unresolved-target')[];
}
export interface I18nextExpansionCrossing {
  readonly key: I18nextExpansionKey;
  readonly before: number;
  readonly after: number;
  /** A deterministic root-to-reference path that contributes to the over-budget total. */
  readonly path: readonly I18nextExpansionKey[];
}
export interface I18nextExpansionBudgetResult {
  readonly validatorVersion: typeof I18NEXT_EXPANSION_BUDGET_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly budget: number;
  readonly base: readonly I18nextExpansionEstimate[];
  readonly head: readonly I18nextExpansionEstimate[];
  readonly newlyExceeded: readonly I18nextExpansionCrossing[];
}

type Graph = Map<string, string[]>;
type KeyMap = Map<string, I18nextExpansionKey>;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
function plain(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return (p === Object.prototype || p === null) && Object.getOwnPropertySymbols(v).length === 0;
}
function dense(v: unknown): asserts v is readonly unknown[] {
  if (!Array.isArray(v)) throw new Error('invalid input');
  for (let i = 0; i < v.length; i++) if (!Object.hasOwn(v, i)) throw new Error('invalid input');
}
function idOf(raw: unknown, chars: { n: number }): { id: string; key: I18nextExpansionKey } {
  if (!plain(raw)) throw new Error('invalid input');
  const { locale, namespace, keyPath } = raw;
  if (
    typeof locale !== 'string' ||
    !locale.trim() ||
    locale.length > I18NEXT_EXPANSION_BUDGET_LIMITS.maxLocaleLength ||
    typeof namespace !== 'string' ||
    !namespace.trim() ||
    namespace.length > I18NEXT_EXPANSION_BUDGET_LIMITS.maxNamespaceLength
  )
    throw new Error('invalid input');
  dense(keyPath);
  if (!keyPath.length || keyPath.length > I18NEXT_EXPANSION_BUDGET_LIMITS.maxPathSegments)
    throw new Error('invalid input');
  const path: string[] = [];
  chars.n += locale.length + namespace.length;
  for (const part of keyPath) {
    if (
      typeof part !== 'string' ||
      !part ||
      part.length > I18NEXT_EXPANSION_BUDGET_LIMITS.maxPathSegmentLength
    )
      throw new Error('invalid input');
    chars.n += part.length;
    path.push(part);
  }
  if (chars.n > I18NEXT_EXPANSION_BUDGET_LIMITS.maxTotalCharacters)
    throw new Error('resource limit');
  const key = { locale, namespace, keyPath: path };
  return { id: JSON.stringify([locale, namespace, path]), key };
}

interface Parsed {
  keys: KeyMap;
  graph: Graph;
  roots: string[];
  uncertainty: Map<string, Set<'dynamic-reference' | 'unresolved-target'>>;
}
function parseRevision(raw: unknown): Parsed {
  if (!plain(raw)) throw new Error('invalid input');
  const { keys: rawKeys, edges: rawEdges, requested: rawRequested } = raw;
  dense(rawKeys);
  dense(rawEdges);
  dense(rawRequested);
  if (
    rawKeys.length > I18NEXT_EXPANSION_BUDGET_LIMITS.maxKeys ||
    rawEdges.length > I18NEXT_EXPANSION_BUDGET_LIMITS.maxEdges ||
    rawRequested.length > I18NEXT_EXPANSION_BUDGET_LIMITS.maxRequestedKeys
  )
    throw new Error('resource limit');
  const chars = { n: 0 },
    keys: KeyMap = new Map();
  for (const item of rawKeys) {
    const parsed = idOf(item, chars);
    if (keys.has(parsed.id)) throw new Error('invalid input');
    keys.set(parsed.id, parsed.key);
  }
  const graph: Graph = new Map([...keys.keys()].sort(cmp).map((id) => [id, []]));
  const uncertainty = new Map<string, Set<'dynamic-reference' | 'unresolved-target'>>();
  const add = (id: string, reason: 'dynamic-reference' | 'unresolved-target') => {
    const set = uncertainty.get(id) ?? new Set();
    set.add(reason);
    uncertainty.set(id, set);
  };
  for (const rawEdge of rawEdges) {
    if (!plain(rawEdge)) throw new Error('invalid input');
    const from = idOf(rawEdge.from, chars).id;
    if (!keys.has(from)) throw new Error('invalid input');
    if (rawEdge.kind === 'dynamic') {
      if (Object.hasOwn(rawEdge, 'to')) throw new Error('invalid input');
      add(from, 'dynamic-reference');
      continue;
    }
    if (rawEdge.kind !== undefined && rawEdge.kind !== 'static') throw new Error('invalid input');
    const to = idOf(rawEdge.to, chars).id;
    if (!keys.has(to)) {
      add(from, 'unresolved-target');
      continue;
    }
    graph.get(from)!.push(to); // Keep duplicates: each edge is an occurrence.
  }
  for (const targets of graph.values()) targets.sort(cmp);
  const requested: string[] = [],
    seen = new Set<string>();
  for (const item of rawRequested) {
    const id = idOf(item, chars).id;
    if (!keys.has(id) || seen.has(id)) throw new Error('invalid input');
    seen.add(id);
    requested.push(id);
  }
  requested.sort(cmp);
  return { keys, graph, roots: requested, uncertainty };
}

function estimate(
  graph: Parsed,
  budget: number,
  totals: Map<string, number>,
): Map<string, I18nextExpansionEstimate> {
  const cap = budget + 1,
    memo = new Map<string, number>(),
    bad = new Map<string, Set<string>>();
  interface Frame {
    node: string;
    next: number;
    total: number;
  }
  const active = new Set<string>();
  // Evaluate all nodes before querying uncertainty, so cycle membership is complete.
  for (const start of graph.graph.keys()) {
    if (memo.has(start)) continue;
    const stack: Frame[] = [{ node: start, next: 0, total: 0 }];
    active.add(start);
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      const targets = graph.graph.get(frame.node)!;
      if (frame.next === targets.length) {
        memo.set(frame.node, frame.total);
        active.delete(frame.node);
        stack.pop();
        if (stack.length) {
          const parent = stack[stack.length - 1]!;
          parent.total = Math.min(cap, parent.total + 1 + frame.total);
        }
        continue;
      }
      const child = targets[frame.next++]!;
      const childTotal = memo.get(child);
      if (childTotal !== undefined) {
        frame.total = Math.min(cap, frame.total + 1 + childTotal);
      } else if (active.has(child)) {
        const cycleStart = stack.findIndex((item) => item.node === child);
        for (const member of stack.slice(cycleStart)) {
          const reasons = bad.get(member.node) ?? new Set<string>();
          reasons.add('cycle');
          bad.set(member.node, reasons);
        }
        frame.total = cap;
      } else {
        active.add(child);
        stack.push({ node: child, next: 0, total: 0 });
      }
    }
  }
  for (const [node, total] of memo) totals.set(node, total);
  const reverse: Graph = new Map([...graph.graph.keys()].map((node) => [node, []]));
  for (const [from, targets] of graph.graph)
    for (const target of targets) reverse.get(target)!.push(from);
  const reasonsByNode = new Map<string, Set<string>>();
  const pending: string[] = [];
  for (const node of graph.graph.keys()) {
    const reasons = new Set<string>([
      ...(graph.uncertainty.get(node) ?? []),
      ...(bad.get(node) ?? []),
    ]);
    if (reasons.size) {
      reasonsByNode.set(node, reasons);
      pending.push(node);
    }
  }
  for (let index = 0; index < pending.length; index++) {
    const node = pending[index]!;
    const reasons = reasonsByNode.get(node)!;
    for (const parent of reverse.get(node)!) {
      const parentReasons = reasonsByNode.get(parent) ?? new Set<string>();
      let changed = false;
      for (const reason of reasons)
        if (!parentReasons.has(reason)) {
          parentReasons.add(reason);
          changed = true;
        }
      if (changed) {
        reasonsByNode.set(parent, parentReasons);
        pending.push(parent);
      }
    }
  }
  const result = new Map<string, I18nextExpansionEstimate>();
  for (const root of graph.roots) {
    const reasons = [...(reasonsByNode.get(root) ?? [])].sort(
      cmp,
    ) as I18nextExpansionEstimate['uncertainty'][number][];
    result.set(root, {
      key: graph.keys.get(root)!,
      status: reasons.length ? 'uncertain' : 'estimated',
      total: reasons.length ? null : memo.get(root)!,
      uncertainty: reasons,
    });
  }
  return result;
}

function crossingPath(
  graph: Parsed,
  root: string,
  budget: number,
  totals: Map<string, number>,
): string[] {
  const path = [root];
  let remaining = budget;
  let node = root;
  while (true) {
    let selected: string | undefined;
    for (const child of graph.graph.get(node)!) {
      const contribution = 1 + totals.get(child)!;
      if (contribution > remaining) {
        selected = child;
        break;
      }
      remaining -= contribution;
    }
    if (selected === undefined) return path;
    path.push(selected);
    node = selected;
    remaining = Math.max(0, remaining - 1);
  }
}

export function compareI18nextExpansionBudget(
  input: I18nextExpansionBudgetInput,
): I18nextExpansionBudgetResult {
  if (
    !plain(input) ||
    !Number.isSafeInteger(input.budget) ||
    input.budget < 0 ||
    input.budget > I18NEXT_EXPANSION_BUDGET_LIMITS.maxBudget
  )
    throw new Error('invalid input');
  const baseGraph = parseRevision(input.base),
    headGraph = parseRevision(input.head);
  const baseTotals = new Map<string, number>(),
    headTotals = new Map<string, number>();
  const base = estimate(baseGraph, input.budget, baseTotals),
    head = estimate(headGraph, input.budget, headTotals);
  const newlyExceeded: I18nextExpansionCrossing[] = [];
  for (const root of headGraph.roots) {
    const before = base.get(root),
      after = head.get(root);
    if (
      !before ||
      !after ||
      before.status !== 'estimated' ||
      after.status !== 'estimated' ||
      before.total! > input.budget ||
      after.total! <= input.budget
    )
      continue;
    newlyExceeded.push({
      key: after.key,
      before: before.total!,
      after: after.total!,
      path: crossingPath(headGraph, root, input.budget, headTotals).map((id) =>
        headGraph.keys.get(id)!,
      ),
    });
  }
  return {
    validatorVersion: I18NEXT_EXPANSION_BUDGET_VERSION,
    evidenceLevel: 'static_tool',
    budget: input.budget,
    base: [...base.values()],
    head: [...head.values()],
    newlyExceeded,
  };
}
