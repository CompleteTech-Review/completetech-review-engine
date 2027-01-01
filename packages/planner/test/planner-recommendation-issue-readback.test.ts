import { describe, expect, it } from 'vitest';
import {
  digestRecommendationDraft,
  type RecommendationDraft,
} from '../src/recommendation-decisions.js';
import {
  digestRecommendationSelection,
  reconcileRecommendationIssueReadback,
  type RecommendationPlanBinding,
} from '../src/planner-recommendation-issue-readback.js';
import type { DiffEntry } from '../src/plan-object-diff.js';
import type { ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { TriagedPlanInput } from '../src/triaged-plan.js';

const draft: RecommendationDraft = {
  version: 'd7',
  requirements: [{ key: 'REQ-01', description: 'Base', source: 'owner', status: 'decided' }],
  recommendations: [
    {
      id: 'rec-shared',
      requirementKey: 'REQ-02',
      recommendation: { specialistId: 'api', text: 'API', label: 'Recommended' },
    },
    {
      id: 'rec-many',
      requirementKey: 'REQ-03',
      recommendation: { specialistId: 'ops', text: 'Ops', label: 'Caution' },
    },
    {
      id: 'rec-missing',
      requirementKey: 'REQ-04',
      recommendation: { specialistId: 'ux', text: 'UX', label: 'Standard practice' },
    },
    {
      id: 'rec-unticked',
      requirementKey: 'REQ-05',
      recommendation: { specialistId: 'db', text: 'DB', label: 'Recommended' },
    },
  ],
};
const selection = {
  version: draft.version,
  digest: digestRecommendationDraft(draft),
  checkedIds: ['rec-many', 'rec-shared', 'rec-missing'],
};
const binding: RecommendationPlanBinding = {
  recommendationVersion: draft.version,
  recommendationDigest: selection.digest,
  selectionDigest: digestRecommendationSelection(selection),
  planVersion: 3,
  planDigest: 'plan-digest-3',
};
const receiptBinding = {
  repository: 'org/repo',
  session: 's1',
  version: 3,
  digest: binding.planDigest,
};
const triage = (key: string) => ({
  key,
  priority: 'P2' as const,
  readiness: 'Ready' as const,
  size: 'M' as const,
  blockedBy: [],
});
function hierarchy(): Omit<TriagedPlanInput, 'requirements'> {
  return {
    hierarchy: {
      scopeIssue: { id: 'program', title: 'Program' },
      releases: [],
      candidates: [
        { id: 'epic', title: 'Epic', level: 'epic', parent: 'program' },
        { id: 'feature', title: 'Feature', level: 'feature', parent: 'epic' },
        { id: 'task-a', title: 'A', level: 'task', parent: 'feature' },
        { id: 'task-b', title: 'B', level: 'task', parent: 'feature' },
        { id: 'task-c', title: 'C', level: 'task', parent: 'feature' },
      ],
    },
    triage: [
      'issue:program',
      'issue:epic',
      'issue:feature',
      'issue:task-a',
      'issue:task-b',
      'issue:task-c',
    ].map(triage),
    taskMappings: [
      { taskKey: 'TASK-01', issueKey: 'issue:task-a' },
      { taskKey: 'TASK-02', issueKey: 'issue:task-b' },
      { taskKey: 'TASK-03', issueKey: 'issue:task-c' },
    ],
    coverageTasks: [
      { key: 'TASK-01', requirements: ['REQ-02', 'REQ-03'] },
      { key: 'TASK-02', requirements: ['REQ-02', 'REQ-03'] },
      { key: 'TASK-03', requirements: ['REQ-01'] },
    ],
  };
}
const roster: DiffEntry[] = [
  { key: 'issue:task-a', digest: 'a', action: 'create' },
  { key: 'issue:task-b', digest: 'b', action: 'no_op', id: 'existing-b' },
  { key: 'issue:task-c', digest: 'c', action: 'create' },
];
function evidence(entries = roster): ReceiptEvidence[] {
  return entries.flatMap((entry, index) => [
    ...(entry.action === 'no_op'
      ? []
      : [{ binding: receiptBinding, key: entry.key, type: 'begin_write' as const, atMs: index }]),
    {
      binding: receiptBinding,
      key: entry.key,
      type: 'read_back' as const,
      observation: {
        key: entry.key,
        digest: entry.digest,
        id: entry.action === 'no_op' ? entry.id : `created-${index}`,
      },
    },
  ]);
}
const input = () => ({
  draft,
  selection,
  hierarchy: hierarchy(),
  binding,
  approvedObjects: roster,
  receiptBinding,
  evidence: evidence(),
});

describe('recommendation issue readback reconciliation', () => {
  it('attributes shared and multiple tasks only after verified readback, including an existing task', () => {
    const result = reconcileRecommendationIssueReadback(input());
    expect(result.recommendationDigest).toBe(selection.digest);
    expect(result.planDigest).toBe('plan-digest-3');
    expect(result.acceptedRecommendations.map((item) => item.recommendationId)).toEqual([
      'rec-shared',
      'rec-many',
      'rec-missing',
    ]);
    expect(
      result.acceptedRecommendations[0]?.verifiedTasks.map((task) => [
        task.taskKey,
        task.issueId,
        task.action,
      ]),
    ).toEqual([
      ['TASK-01', 'created-0', 'create'],
      ['TASK-02', 'existing-b', 'no_op'],
    ]);
    expect(result.acceptedRecommendations[1]?.verifiedTasks).toHaveLength(2);
    expect(result.uncoveredRequirements).toEqual([
      { requirementKey: 'REQ-04', recommendationId: 'rec-missing' },
    ]);
    expect(result.pendingTaskReadbacks).toEqual([]);
    expect(result.untickedRecommendationIds).toEqual(['rec-unticked']);
  });

  it('reports missing coverage and pending task readbacks without counting proposals', () => {
    const partial = evidence().slice(0, 2);
    const result = reconcileRecommendationIssueReadback({ ...input(), evidence: partial });
    expect(result.pendingTaskReadbacks).toEqual([
      {
        recommendationId: 'rec-shared',
        requirementKey: 'REQ-02',
        taskKey: 'TASK-02',
        issueKey: 'issue:task-b',
      },
      {
        recommendationId: 'rec-many',
        requirementKey: 'REQ-03',
        taskKey: 'TASK-02',
        issueKey: 'issue:task-b',
      },
    ]);
    expect(
      result.acceptedRecommendations
        .flatMap((item) => item.verifiedTasks)
        .map((task) => task.taskKey),
    ).toEqual(['TASK-01', 'TASK-01']);
  });

  it('is stable when hierarchy, roster and coverage input ordering changes', () => {
    const base = reconcileRecommendationIssueReadback(input());
    const changed = input();
    expect(
      reconcileRecommendationIssueReadback({
        ...changed,
        hierarchy: {
          ...changed.hierarchy,
          hierarchy: {
            ...changed.hierarchy.hierarchy,
            candidates: [...changed.hierarchy.hierarchy.candidates].reverse(),
          },
          triage: [...changed.hierarchy.triage].reverse(),
          taskMappings: [...changed.hierarchy.taskMappings].reverse(),
          coverageTasks: [...changed.hierarchy.coverageTasks].reverse(),
        },
        approvedObjects: [...changed.approvedObjects].reverse(),
      }),
    ).toEqual(base);
  });

  it('rejects changed selection, stale receipt binding and a missing approved task', () => {
    expect(() =>
      reconcileRecommendationIssueReadback({
        ...input(),
        selection: { ...selection, checkedIds: ['rec-shared'] },
      }),
    ).toThrow(/binding mismatch/i);
    expect(() =>
      reconcileRecommendationIssueReadback({
        ...input(),
        evidence: evidence().map((event) => ({
          ...event,
          binding: { ...receiptBinding, digest: 'stale' },
        })),
      }),
    ).toThrow(/binding/i);
    expect(() =>
      reconcileRecommendationIssueReadback({
        ...input(),
        approvedObjects: roster.filter((entry) => entry.key !== 'issue:task-b'),
        evidence: [],
      }),
    ).toThrow(/missing approved task/i);
  });
});
