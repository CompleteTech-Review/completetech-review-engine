import { describe, expect, it } from 'vitest';
import { buildTriagedPlan, type TriagedPlanInput } from '../src/triaged-plan.js';
import type { ProposedItem } from '../src/plan-triage.js';

interface GraphNode {
  readonly key: string;
  readonly duration?: number | undefined;
  readonly blockedBy: readonly string[];
  readonly readiness?: 'Ready' | 'Blocked';
  readonly readinessNote?: string;
}

interface GraphCase {
  readonly name: string;
  readonly nodes: readonly GraphNode[];
}

const graphs: readonly GraphCase[] = [
  {
    name: 'disconnected components and a zero duration task',
    nodes: [
      { key: 'a', duration: 2, blockedBy: [] },
      { key: 'b', duration: 0, blockedBy: ['a'] },
      { key: 'c', duration: 4, blockedBy: [] },
      { key: 'd', duration: 1, blockedBy: ['c'] },
      { key: 'e', duration: 1, blockedBy: [] },
    ],
  },
  {
    name: 'branching join with a shared blocker',
    nodes: [
      { key: 'root', duration: 1, blockedBy: [] },
      { key: 'left', duration: 4, blockedBy: ['root'] },
      { key: 'right', duration: 2, blockedBy: ['root'] },
      {
        key: 'join',
        duration: 3,
        blockedBy: ['right', 'left'],
        readiness: 'Blocked',
        readinessNote: 'Preserve this note',
      },
      { key: 'tail', duration: 0, blockedBy: ['join'] },
      { key: 'alone', duration: 7, blockedBy: [] },
    ],
  },
  {
    name: 'equal duration paths use the full key sequence',
    nodes: [
      { key: 'a', duration: 1, blockedBy: [] },
      { key: 'b', duration: 0, blockedBy: ['a'] },
      { key: 'aa', duration: 1, blockedBy: [] },
      { key: 'z', duration: 1, blockedBy: ['b', 'aa'] },
    ],
  },
  {
    name: 'multiple equal sinks and zero only component',
    nodes: [
      { key: 'x', duration: 3, blockedBy: [] },
      { key: 'y', duration: 2, blockedBy: ['x'] },
      { key: 'm', duration: 3, blockedBy: [] },
      { key: 'n', duration: 2, blockedBy: ['m'] },
      { key: 'zero', duration: 0, blockedBy: [] },
    ],
  },
];

const compareKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const comparePath = (a: readonly string[], b: readonly string[]): number => {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const difference = compareKey(a[index]!, b[index]!);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
};

/** Enumerates every root-to-sink path; independent of the production DP algorithm. */
function enumerateCriticalPath(nodes: readonly GraphNode[]) {
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  const successors = new Map(nodes.map((node) => [node.key, [] as string[]]));
  for (const node of nodes) {
    for (const blocker of node.blockedBy) successors.get(blocker)!.push(node.key);
  }
  let best: { duration: number; path: string[] } | undefined;
  const visit = (key: string, duration: number, path: string[]) => {
    const node = byKey.get(key)!;
    const nextDuration = duration + node.duration!;
    const nextPath = [...path, key];
    if (successors.get(key)!.length === 0) {
      const candidate = { duration: nextDuration, path: nextPath };
      if (
        !best ||
        candidate.duration > best.duration ||
        (candidate.duration === best.duration && comparePath(candidate.path, best.path) < 0)
      )
        best = candidate;
      return;
    }
    for (const next of successors.get(key)!) visit(next, nextDuration, nextPath);
  };
  for (const node of nodes) {
    if (node.blockedBy.length === 0) visit(node.key, 0, []);
  }
  return best ?? { duration: 0, path: [] };
}

function proposed(node: GraphNode): ProposedItem {
  return {
    key: node.key,
    priority: 'P2',
    readiness: node.readiness ?? 'Ready',
    ...(node.readinessNote === undefined ? {} : { readinessNote: node.readinessNote }),
    size: 'M',
    blockedBy: [...node.blockedBy],
    duration: node.duration,
  };
}

function planInput(nodes: readonly GraphNode[]): TriagedPlanInput {
  const withIssueKeys = nodes.map((node) => ({
    ...node,
    key: node.key.startsWith('issue:') ? node.key : `issue:${node.key}`,
    blockedBy: node.blockedBy.map((key) => (key.startsWith('issue:') ? key : `issue:${key}`)),
  }));
  const taskIds = withIssueKeys.map((node) => node.key.slice('issue:'.length));
  return {
    hierarchy: {
      scopeIssue: { id: 'scope', title: 'Oracle scope' },
      releases: [],
      candidates: [
        { id: 'epic', title: 'Oracle epic', level: 'epic', parent: 'scope' },
        { id: 'feature', title: 'Oracle feature', level: 'feature', parent: 'epic' },
        ...taskIds.map((id) => ({
          id,
          title: `Task ${id}`,
          level: 'task' as const,
          parent: 'feature',
        })),
      ],
    },
    triage: [
      proposed({ key: 'issue:scope', duration: 0, blockedBy: [] }),
      proposed({ key: 'issue:epic', duration: 0, blockedBy: [] }),
      proposed({ key: 'issue:feature', duration: 0, blockedBy: [] }),
      ...withIssueKeys.map(proposed),
    ],
    requirements: [],
    taskMappings: taskIds.map((id, index) => ({
      issueKey: `issue:${id}`,
      taskKey: `TASK-${String(index + 1).padStart(2, '0')}`,
    })),
    coverageTasks: taskIds.map((_, index) => ({
      key: `TASK-${String(index + 1).padStart(2, '0')}`,
      requirements: [],
    })),
  };
}

describe('triaged plan critical path enumeration oracle', () => {
  it('matches exhaustive paths for bounded graphs and preserves invariants under input permutations', () => {
    for (const graph of graphs) {
      const base = planInput(graph.nodes);
      const expected = enumerateCriticalPath(
        base.triage.map(({ key, duration, blockedBy }) => ({ key, duration, blockedBy })),
      );
      const variants: TriagedPlanInput[] = [
        base,
        {
          ...base,
          hierarchy: { ...base.hierarchy, candidates: [...base.hierarchy.candidates].reverse() },
          triage: [...base.triage].reverse().map((item) => ({
            ...item,
            blockedBy: [...item.blockedBy].reverse(),
          })),
        },
        {
          ...base,
          hierarchy: {
            ...base.hierarchy,
            candidates: [...base.hierarchy.candidates].sort((a, b) => compareKey(a.id, b.id)),
          },
          triage: [...base.triage]
            .sort((a, b) => compareKey(a.key, b.key))
            .map((item) => ({
              ...item,
              blockedBy: [...item.blockedBy].sort(compareKey),
            })),
        },
      ];
      const expectedResult = {
        status: 'complete',
        duration: expected.duration,
        path: expected.path,
      };
      for (const [variantIndex, variant] of variants.entries()) {
        const result = buildTriagedPlan(variant);
        expect(
          result.criticalPath,
          `graph ${graph.name}, variant ${variantIndex}: ${JSON.stringify(graph.nodes)}`,
        ).toEqual(expectedResult);
        expect(result.triage.find((item) => item.key === 'issue:join')?.readinessNote).toBe(
          graph.nodes.some((node) => node.key === 'join') ? 'Preserve this note' : undefined,
        );
      }
    }
  });

  it('returns incomplete when a disconnected component lacks duration and keeps readiness notes', () => {
    const nodes: GraphNode[] = [
      { key: 'issue:a', duration: 5, blockedBy: [] },
      { key: 'issue:b', duration: 2, blockedBy: ['issue:a'] },
      {
        key: 'issue:elsewhere',
        duration: undefined,
        blockedBy: [],
        readiness: 'Blocked',
        readinessNote: 'Waiting for an external decision',
      },
    ];
    const result = buildTriagedPlan(planInput(nodes));
    expect(result.criticalPath).toEqual({
      status: 'incomplete',
      missingDurations: ['issue:elsewhere'],
    });
    expect(result.triage.find((item) => item.key === 'issue:elsewhere')).toMatchObject({
      readiness: 'Blocked',
      readinessNote: 'Waiting for an external decision',
    });
  });

  it('rejects dependency cycles, missing task mappings, and unsafe path sums', () => {
    const base = planInput([
      { key: 'issue:a', duration: Number.MAX_SAFE_INTEGER, blockedBy: [] },
      { key: 'issue:b', duration: 1, blockedBy: ['issue:a'] },
    ]);
    const cycle: TriagedPlanInput = {
      ...base,
      triage: base.triage.map((item) =>
        item.key === 'issue:a' ? { ...item, blockedBy: ['issue:b'] } : item,
      ),
    };
    expect(() => buildTriagedPlan(cycle), JSON.stringify(cycle.triage)).toThrow(/cycle/i);

    const missingMapping: TriagedPlanInput = {
      ...base,
      triage: base.triage.map((item) => ({ ...item, duration: 1 })),
      taskMappings: base.taskMappings.filter((mapping) => mapping.issueKey !== 'issue:b'),
      coverageTasks: base.coverageTasks.filter((task) => task.key !== 'TASK-02'),
    };
    expect(() => buildTriagedPlan(missingMapping), JSON.stringify(missingMapping)).toThrow(
      /missing.*mapping/i,
    );

    expect(() => buildTriagedPlan(base), JSON.stringify(base.triage)).toThrow(/safe integer/i);
  });
});
