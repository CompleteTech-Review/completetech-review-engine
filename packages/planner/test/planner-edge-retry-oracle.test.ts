import { describe, expect, it } from 'vitest';
import { prepareEdgeInventoryHandoff } from '../src/edge-inventory-handoff.js';
import type { ReceiptBinding, ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { DiffEntry } from '../src/plan-object-diff.js';
import {
  type EdgeInventory,
  type ObservedEdge,
  type PlannedEdge,
} from '../src/plan-edge-ordering.js';

const nodes = ['A', 'B', 'C'] as const;
const identities = nodes.map((id) => ({ key: `issue:${id.toLowerCase()}`, id }));
const idByKey = new Map(identities.map(({ key, id }) => [key, id]));
const repository = 'offline/repo';
const binding: ReceiptBinding = {
  repository,
  session: 'oracle',
  version: 1,
  digest: 'bounded-graph',
};
const pairs = nodes.flatMap((from) =>
  nodes.filter((to) => to !== from).map((to) => [from, to] as const),
);

function hasCycle(edges: readonly { from: string; to: string }[]): boolean {
  const outgoing = new Map<string, string[]>();
  for (const { from, to } of edges) outgoing.set(from, [...(outgoing.get(from) ?? []), to]);
  const reaches = (from: string, target: string, seen = new Set<string>()): boolean => {
    if (from === target) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (outgoing.get(from) ?? []).some((next) => reaches(next, target, seen));
  };
  return edges.some(({ from, to }) => reaches(to, from));
}

function oracleAccepts(observed: EdgeInventory['edges'], proposed: PlannedEdge[]): boolean {
  for (const kind of ['sub_issue', 'blocked_by'] as const) {
    const graph = [
      ...observed.filter((edge) => edge.kind === kind),
      ...proposed
        .filter((edge) => edge.kind === kind)
        .filter(
          (edge) =>
            !observed.some(
              (seen) =>
                seen.kind === kind &&
                seen.from === idByKey.get(edge.from) &&
                seen.to === idByKey.get(edge.to),
            ),
        )
        .map((edge) => ({ kind, from: idByKey.get(edge.from)!, to: idByKey.get(edge.to)! })),
    ];
    if (kind === 'sub_issue') {
      const parentByChild = new Map<string, string>();
      for (const edge of graph) {
        const parent = parentByChild.get(edge.to);
        if (parent !== undefined && parent !== edge.from) return false;
        parentByChild.set(edge.to, edge.from);
      }
    }
    if (hasCycle(graph)) return false;
  }
  return true;
}

function signature(edge: { kind: string; from: string; to: string }): string {
  return JSON.stringify([edge.kind, edge.from, edge.to]);
}

function enumeratePartitions(
  kind: PlannedEdge['kind'],
): Array<{ observed: EdgeInventory['edges']; proposed: PlannedEdge[] }> {
  const result: Array<{ observed: EdgeInventory['edges']; proposed: PlannedEdge[] }> = [];
  const states = new Array<number>(pairs.length).fill(0);
  const visit = (index: number): void => {
    if (index === pairs.length) {
      const observed: ObservedEdge[] = [];
      const proposed: PlannedEdge[] = [];
      pairs.forEach(([from, to], i) => {
        if (states[i] === 1) observed.push({ kind, from, to });
        if (states[i] === 2)
          proposed.push({
            kind,
            from: `issue:${from.toLowerCase()}`,
            to: `issue:${to.toLowerCase()}`,
          });
      });
      result.push({ observed, proposed });
      return;
    }
    for (let state = 0; state < 3; state++) {
      states[index] = state;
      visit(index + 1);
    }
  };
  visit(0);
  return result;
}

const emptyPlan: DiffEntry[] = nodes.map((id) => ({
  key: `issue:${id.toLowerCase()}`,
  digest: id.toLowerCase(),
  action: 'no_op' as const,
  id,
}));
const baseReadbacks: ReceiptEvidence[] = nodes.map((id) => ({
  binding,
  type: 'read_back',
  key: `issue:${id.toLowerCase()}`,
  observation: { key: `issue:${id.toLowerCase()}`, id, digest: id.toLowerCase() },
}));

function handoff(
  edges: PlannedEdge[],
  inventory: EdgeInventory,
  evidence: ReceiptEvidence[] = baseReadbacks,
  issuePlan: readonly DiffEntry[] = emptyPlan,
) {
  return prepareEdgeInventoryHandoff(binding, issuePlan, evidence, edges, inventory);
}

describe('planner edge retry bounded graph oracle', () => {
  it('matches independent reachability for every small observed/proposed partition and every retry prefix', () => {
    for (const kind of ['sub_issue', 'blocked_by'] as const) {
      for (const { observed, proposed } of enumeratePartitions(kind)) {
        const inventory: EdgeInventory = { repository, complete: true, edges: observed };
        const accepted = oracleAccepts(observed, proposed);
        let result: ReturnType<typeof handoff> | undefined;
        try {
          result = handoff(proposed, inventory);
        } catch {
          expect(
            accepted,
            `${kind} observed=${JSON.stringify(observed)} proposed=${JSON.stringify(proposed)}`,
          ).toBe(false);
        }
        if (!accepted) continue;
        expect(result, `${kind} accepted partition`).toBeDefined();
        const expected = proposed
          .map((edge) => ({
            kind: edge.kind,
            from: idByKey.get(edge.from)!,
            to: idByKey.get(edge.to)!,
          }))
          .filter((edge) => !observed.some((seen) => signature(seen) === signature(edge)))
          .sort(
            (a, b) =>
              a.kind.localeCompare(b.kind) ||
              a.from.localeCompare(b.from) ||
              a.to.localeCompare(b.to),
          );
        expect(result!.readyEdges).toEqual(expected);
        for (let prefix = 0; prefix <= result!.readyEdges.length; prefix++) {
          const replay = handoff(proposed, {
            ...inventory,
            edges: [...observed, ...result!.readyEdges.slice(0, prefix)],
          });
          expect(replay.readyEdges).toEqual(expected.slice(prefix));
        }
      }
    }
  });

  it('detects a path through an unplanned issue and keeps sub-issue parent constraints separate', () => {
    const pathInventory: EdgeInventory = {
      repository,
      complete: true,
      edges: [
        { kind: 'blocked_by', from: 'A', to: 'unplanned' },
        { kind: 'blocked_by', from: 'unplanned', to: 'B' },
      ],
    };
    expect(() =>
      handoff([{ kind: 'blocked_by', from: 'issue:b', to: 'issue:a' }], pathInventory),
    ).toThrow(/cycle/i);

    const independentKinds: EdgeInventory = {
      repository,
      complete: true,
      edges: [{ kind: 'sub_issue', from: 'A', to: 'B' }],
    };
    expect(
      handoff([{ kind: 'blocked_by', from: 'issue:b', to: 'issue:a' }], independentKinds)
        .readyEdges,
    ).toEqual([{ kind: 'blocked_by', from: 'B', to: 'A' }]);
    expect(() =>
      handoff([{ kind: 'sub_issue', from: 'issue:c', to: 'issue:b' }], independentKinds),
    ).toThrow(/parent/i);
  });

  it('keeps edges unresolved until issue readback, then applies the same oracle and retry behavior', () => {
    const issuePlan = [
      { key: 'issue:a', digest: 'a', action: 'no_op', id: 'A' },
      { key: 'issue:b', digest: 'b', action: 'create' },
    ] as const;
    const edge: PlannedEdge = { kind: 'blocked_by', from: 'issue:a', to: 'issue:b' };
    const inventory: EdgeInventory = { repository, complete: true, edges: [] };
    const pending = handoff(
      [edge],
      inventory,
      [baseReadbacks[0]!, { binding, type: 'begin_write', key: 'issue:b', atMs: 2 }],
      issuePlan,
    );
    expect(pending.status).toBe('unresolved');
    expect(pending.readyEdges).toEqual([]);
    expect(pending.unresolvedEdges).toEqual([{ edge, missingEndpoints: ['issue:b'] }]);

    const completed = handoff(
      [edge],
      inventory,
      [
        baseReadbacks[0]!,
        { binding, type: 'begin_write', key: 'issue:b', atMs: 2 },
        {
          binding,
          type: 'read_back',
          key: 'issue:b',
          observation: { key: 'issue:b', id: 'B', digest: 'b' },
        },
      ],
      issuePlan,
    );
    expect(completed.status).toBe('ready');
    expect(completed.readyEdges).toEqual([{ kind: 'blocked_by', from: 'A', to: 'B' }]);
    expect(
      handoff(
        [edge],
        { ...inventory, edges: completed.readyEdges },
        [
          baseReadbacks[0]!,
          {
            binding,
            type: 'begin_write',
            key: 'issue:b',
            atMs: 2,
          },
          {
            binding,
            type: 'read_back',
            key: 'issue:b',
            observation: { key: 'issue:b', id: 'B', digest: 'b' },
          },
        ],
        issuePlan,
      ).readyEdges,
    ).toEqual([]);
  });
});
