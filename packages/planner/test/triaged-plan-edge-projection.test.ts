import { describe, expect, it } from 'vitest';
import {
  projectTriagedPlanEdges,
  type TriagedPlanEdgeProjectionInput,
} from '../src/triaged-plan-edge-projection.js';

function input(): TriagedPlanEdgeProjectionInput {
  const ids = ['scope', 'e1', 'f1', 't1', 't2', 'e2', 'f2', 't3'];
  return {
    repository: 'owner/repo',
    identities: ids.map((id) => ({ key: `issue:${id}`, id: `ID-${id}` })),
    inventory: { repository: 'owner/repo', complete: true, edges: [] },
    plan: {
      hierarchy: {
        scopeIssue: { id: 'scope', title: 'Program' },
        releases: [
          { id: 'r2', title: 'Release 2' },
          { id: 'r1', title: 'Release 1' },
        ],
        candidates: [
          { id: 'e1', title: 'Epic 1', level: 'epic', parent: 'scope', release: 'r1' },
          { id: 'f1', title: 'Feature 1', level: 'feature', parent: 'e1', release: 'r1' },
          { id: 't1', title: 'Task 1', level: 'task', parent: 'f1', release: 'r1' },
          { id: 't2', title: 'Task 2', level: 'task', parent: 'f1', release: 'r2' },
          { id: 'e2', title: 'Epic 2', level: 'epic', parent: 'scope', release: 'r2' },
          { id: 'f2', title: 'Feature 2', level: 'feature', parent: 'e2', release: 'r2' },
          { id: 't3', title: 'Task 3', level: 'task', parent: 'f2', release: 'r2' },
        ],
      },
      triage: ids.map((id) => ({
        key: `issue:${id}`,
        priority: 'P2' as const,
        readiness: 'Ready' as const,
        size: 'M' as const,
        blockedBy: id === 't3' ? ['issue:t1'] : [],
        duration: 1,
      })),
      requirements: [],
      taskMappings: [
        { issueKey: 'issue:t1', taskKey: 'TASK-01' },
        { issueKey: 'issue:t2', taskKey: 'TASK-02' },
        { issueKey: 'issue:t3', taskKey: 'TASK-03' },
      ],
      coverageTasks: [
        { key: 'TASK-01', requirements: [] },
        { key: 'TASK-02', requirements: [] },
        { key: 'TASK-03', requirements: [] },
      ],
    },
  };
}

describe('triaged plan edge projection', () => {
  it('projects hierarchy and cross-feature blockers deterministically and keeps the scope as Program', () => {
    const proposal = input();
    const expected = projectTriagedPlanEdges(proposal);
    expect(expected).toContainEqual({ kind: 'sub_issue', from: 'ID-scope', to: 'ID-e1' });
    expect(expected).toContainEqual({ kind: 'sub_issue', from: 'ID-scope', to: 'ID-e2' });
    expect(expected).toContainEqual({ kind: 'blocked_by', from: 'ID-t3', to: 'ID-t1' });
    expect(expected).toHaveLength(8);

    const shuffled: TriagedPlanEdgeProjectionInput = {
      ...proposal,
      identities: [...proposal.identities].reverse(),
      plan: {
        ...proposal.plan,
        hierarchy: {
          ...proposal.plan.hierarchy,
          releases: [...proposal.plan.hierarchy.releases].reverse(),
          candidates: [...proposal.plan.hierarchy.candidates].reverse(),
        },
        triage: [...proposal.plan.triage].reverse(),
        taskMappings: [...proposal.plan.taskMappings].reverse(),
        coverageTasks: [...proposal.plan.coverageTasks].reverse(),
      },
    };
    expect(projectTriagedPlanEdges(shuffled)).toEqual(expected);
  });

  it('returns only missing links from a partial inventory and an empty batch after full replay', () => {
    const proposal = input();
    const all = projectTriagedPlanEdges(proposal);
    const partial = { ...proposal, inventory: { ...proposal.inventory, edges: all.slice(0, 3) } };
    const remaining = projectTriagedPlanEdges(partial);
    expect(remaining).toEqual(all.slice(3));
    const replay = { ...proposal, inventory: { ...proposal.inventory, edges: all } };
    expect(projectTriagedPlanEdges(replay)).toEqual([]);
  });

  it('rejects unknown endpoints, a conflicting existing parent, and a combined observed/planned cycle', () => {
    const original = input();
    const missing = {
      ...original,
      identities: original.identities.filter(({ key }) => key !== 'issue:t3'),
    };
    expect(() => projectTriagedPlanEdges(missing)).toThrow(/endpoint/i);

    const parentInput = input();
    const parent = {
      ...parentInput,
      inventory: {
        ...parentInput.inventory,
        edges: [{ kind: 'sub_issue' as const, from: 'ID-e2', to: 'ID-f1' }],
      },
    };
    expect(() => projectTriagedPlanEdges(parent)).toThrow(/parent/i);

    const cycleInput = input();
    const cycle = {
      ...cycleInput,
      inventory: {
        ...cycleInput.inventory,
        edges: [{ kind: 'blocked_by' as const, from: 'ID-t1', to: 'ID-t3' }],
      },
    };
    expect(() => projectTriagedPlanEdges(cycle)).toThrow(/cycle/i);
  });

  it('requires the complete inventory to match the caller repository', () => {
    const proposal = input();
    expect(() => projectTriagedPlanEdges({ ...proposal, repository: 'other/repo' })).toThrow(
      /repository/i,
    );
    expect(() =>
      projectTriagedPlanEdges({
        ...proposal,
        inventory: { ...proposal.inventory, complete: false } as never,
      }),
    ).toThrow(/complete/i);
  });
});
