import { describe, expect, it } from 'vitest';
import {
  digestRecommendationDraft,
  type RecommendationDraft,
} from '../src/recommendation-decisions.js';
import { buildRecommendationHierarchyBinding } from '../src/recommendation-hierarchy-binding.js';
import type { TriagedPlanInput } from '../src/triaged-plan.js';

const draft: RecommendationDraft = {
  version: 'v7',
  requirements: [
    { key: 'REQ-01', description: 'Existing decision', source: 'owner', status: 'decided' },
    { key: 'REQ-02', description: 'Assumption', source: 'planner', status: 'assumption' },
  ],
  recommendations: [
    {
      id: 'rec-a',
      requirementKey: 'REQ-03',
      recommendation: { specialistId: 'api', text: 'Add API tests', label: 'Recommended' },
    },
    {
      id: 'rec-b',
      requirementKey: 'REQ-04',
      recommendation: { specialistId: 'ops', text: 'Add rollout checks', label: 'Caution' },
    },
    {
      id: 'rec-c',
      requirementKey: 'REQ-05',
      recommendation: { specialistId: 'ux', text: 'Review copy', label: 'Standard practice' },
    },
  ],
};

const selection = (checkedIds: string[]) => ({
  version: draft.version,
  digest: digestRecommendationDraft(draft),
  checkedIds,
});

const triage = (key: string) => ({
  key,
  priority: 'P2' as const,
  readiness: 'Ready' as const,
  size: 'M' as const,
  blockedBy: [],
  duration: 1,
});

function plan(): Omit<TriagedPlanInput, 'requirements'> {
  return {
    hierarchy: {
      scopeIssue: { id: 'program', title: 'Scope' },
      releases: [{ id: 'r1', title: 'Release 1' }],
      candidates: [
        { id: 'task-b', title: 'Second task', level: 'task', parent: 'feature', release: 'r1' },
        { id: 'epic', title: 'Epic', level: 'epic', parent: 'program' },
        { id: 'task-a', title: 'First task', level: 'task', parent: 'feature' },
        { id: 'feature', title: 'Feature', level: 'feature', parent: 'epic' },
      ],
    },
    triage: ['issue:program', 'issue:epic', 'issue:feature', 'issue:task-a', 'issue:task-b'].map(
      triage,
    ),
    taskMappings: [
      { issueKey: 'issue:task-b', taskKey: 'TASK-02' },
      { issueKey: 'issue:task-a', taskKey: 'TASK-01' },
    ],
    coverageTasks: [
      { key: 'TASK-02', requirements: ['REQ-03', 'REQ-04'] },
      { key: 'TASK-01', requirements: ['REQ-01', 'REQ-03'] },
    ],
  };
}

describe('recommendation hierarchy binding', () => {
  it('binds one decision spanning tasks to sorted mapped issues, parent chain and release', () => {
    const result = buildRecommendationHierarchyBinding({
      draft,
      selection: selection(['rec-a', 'rec-b']),
      plan: plan(),
    });
    expect(result.plan.coverage.missingRequirements).toEqual([]);
    expect(result.plan.coverage.duplicateRequirements).toEqual([]);
    expect(result.acceptedRecommendations).toEqual([
      {
        recommendationId: 'rec-a',
        requirementKey: 'REQ-03',
        tasks: [
          {
            taskKey: 'TASK-01',
            issueKey: 'issue:task-a',
            parentChain: ['issue:task-a', 'issue:feature', 'issue:epic', 'issue:program'],
            releases: [],
          },
          {
            taskKey: 'TASK-02',
            issueKey: 'issue:task-b',
            parentChain: ['issue:task-b', 'issue:feature', 'issue:epic', 'issue:program'],
            releases: [{ key: 'milestone:r1', title: 'Release 1' }],
          },
        ],
      },
      {
        recommendationId: 'rec-b',
        requirementKey: 'REQ-04',
        tasks: [
          {
            taskKey: 'TASK-02',
            issueKey: 'issue:task-b',
            parentChain: ['issue:task-b', 'issue:feature', 'issue:epic', 'issue:program'],
            releases: [{ key: 'milestone:r1', title: 'Release 1' }],
          },
        ],
      },
    ]);
  });

  it('keeps declined recommendations proposed, excludes assumptions, and is stable under candidate reorder', () => {
    const input = plan();
    const expected = buildRecommendationHierarchyBinding({
      draft,
      selection: selection(['rec-a', 'rec-c']),
      plan: input,
    });
    expect(expected.plan.coverage.missingRequirements).toEqual(['REQ-05']);
    expect(expected.uncoveredDecisions).toEqual([
      { recommendationId: 'rec-c', requirementKey: 'REQ-05' },
    ]);
    expect(expected.plan.coverage.summary).toContain('2/3 decided requirements covered');
    const reordered = {
      ...input,
      hierarchy: { ...input.hierarchy, candidates: [...input.hierarchy.candidates].reverse() },
      triage: [...input.triage].reverse(),
      taskMappings: [...input.taskMappings].reverse(),
      coverageTasks: [...input.coverageTasks].reverse(),
    };
    expect(
      buildRecommendationHierarchyBinding({
        draft,
        selection: selection(['rec-a', 'rec-c']),
        plan: reordered,
      }),
    ).toEqual(expected);
    expect(expected.plan.coverage.duplicateRequirements).toEqual([]);
    expect(expected.plan.coverage.missingRequirements).not.toContain('REQ-04');
  });

  it('rejects stale selections, missing mappings and mapping collisions', () => {
    const base = plan();
    expect(() =>
      buildRecommendationHierarchyBinding({
        draft,
        selection: { ...selection(['rec-a']), version: 'v6' },
        plan: base,
      }),
    ).toThrow('invalid or stale selection');
    expect(() =>
      buildRecommendationHierarchyBinding({
        draft,
        selection: selection(['rec-a']),
        plan: {
          ...base,
          taskMappings: base.taskMappings.filter(({ taskKey }) => taskKey !== 'TASK-02'),
        },
      }),
    ).toThrow(/missing.*mapping/i);
    expect(() =>
      buildRecommendationHierarchyBinding({
        draft,
        selection: selection(['rec-a']),
        plan: {
          ...base,
          taskMappings: base.taskMappings.map((mapping) => ({ ...mapping, taskKey: 'TASK-01' })),
        },
      }),
    ).toThrow(/ambiguous.*mapping|duplicate task mapping/i);
  });
});
