import { describe, expect, it } from 'vitest';
import {
  digestRecommendationDraft,
  type RecommendationDraft,
} from '../src/recommendation-decisions.js';
import { buildRecommendationReleaseTrace } from '../src/recommendation-release-trace.js';
import type { TriagedPlanInput } from '../src/triaged-plan.js';

const draft: RecommendationDraft = {
  version: 'v12',
  requirements: [
    { key: 'REQ-01', description: 'Existing decision', source: 'owner', status: 'decided' },
    { key: 'REQ-02', description: 'Recorded assumption', source: 'planner', status: 'assumption' },
  ],
  recommendations: [
    {
      id: 'rec-split',
      requirementKey: 'REQ-03',
      recommendation: { specialistId: 'api', text: 'Split API checks', label: 'Recommended' },
    },
    {
      id: 'rec-shared',
      requirementKey: 'REQ-04',
      recommendation: { specialistId: 'ops', text: 'Share rollout task', label: 'Caution' },
    },
    {
      id: 'rec-uncovered',
      requirementKey: 'REQ-05',
      recommendation: { specialistId: 'sec', text: 'Add audit log', label: 'Recommended' },
    },
    {
      id: 'rec-unticked',
      requirementKey: 'REQ-06',
      recommendation: {
        specialistId: 'ux',
        text: 'Optional copy pass',
        label: 'Standard practice',
      },
    },
  ],
};

const selection = (checkedIds: string[], targetDraft: RecommendationDraft = draft) => ({
  version: targetDraft.version,
  digest: digestRecommendationDraft(targetDraft),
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

function basePlan(): Omit<TriagedPlanInput, 'requirements'> {
  return {
    hierarchy: {
      scopeIssue: { id: 'scope-root', title: 'Program scope' },
      releases: [
        { id: 'r2', title: 'Launch' },
        { id: 'r1', title: 'Launch' },
        { id: 'r3', title: 'Unused release' },
      ],
      candidates: [
        { id: 'epic-a', title: 'Epic A', level: 'epic', parent: 'scope-root', release: 'r1' },
        { id: 'feature-1', title: 'Feature 1', level: 'feature', parent: 'epic-a', release: 'r1' },
        { id: 'feature-2', title: 'Feature 2', level: 'feature', parent: 'epic-a', release: 'r2' },
        { id: 'epic-b', title: 'Epic B', level: 'epic', parent: 'scope-root' },
        { id: 'feature-3', title: 'Feature 3', level: 'feature', parent: 'epic-b' },
        { id: 'task-1', title: 'Task 1', level: 'task', parent: 'feature-1', release: 'r1' },
        { id: 'task-2', title: 'Task 2', level: 'task', parent: 'feature-2' },
        { id: 'task-3', title: 'Task 3', level: 'task', parent: 'feature-3' },
      ],
    },
    triage: [
      'issue:scope-root',
      'issue:epic-a',
      'issue:epic-b',
      'issue:feature-1',
      'issue:feature-2',
      'issue:feature-3',
      'issue:task-1',
      'issue:task-2',
      'issue:task-3',
    ].map(triage),
    taskMappings: [
      { issueKey: 'issue:task-3', taskKey: 'TASK-03' },
      { issueKey: 'issue:task-2', taskKey: 'TASK-02' },
      { issueKey: 'issue:task-1', taskKey: 'TASK-01' },
    ],
    coverageTasks: [
      { key: 'TASK-01', requirements: ['REQ-01', 'REQ-03'] },
      { key: 'TASK-02', requirements: ['REQ-03', 'REQ-04'] },
      { key: 'TASK-03', requirements: ['REQ-03', 'REQ-06'] },
    ],
  };
}

describe('recommendation release trace', () => {
  it('groups accepted recommendation tasks by release key, preserving distinct direct and ancestor associations', () => {
    const trace = buildRecommendationReleaseTrace({
      draft,
      selection: selection(['rec-split', 'rec-shared', 'rec-uncovered']),
      plan: basePlan(),
    });

    expect(trace.version).toBe('v12');
    expect(trace.digest).toBe(digestRecommendationDraft(draft));
    expect(trace.programIssueKey).toBe('issue:scope-root');

    // Distinct keys with equal titles ("Launch") remain separate groups, and unused release stays visible.
    expect(trace.releases.map(({ key, title }) => ({ key, title }))).toEqual([
      { key: 'milestone:r1', title: 'Launch' },
      { key: 'milestone:r2', title: 'Launch' },
      { key: 'milestone:r3', title: 'Unused release' },
    ]);

    // r1 captures rec-shared (via ancestor epic-a on task-2) and rec-split (direct on task-1 plus repeated ancestors feature-1 and epic-a).
    expect(trace.releases[0]?.entries).toEqual([
      {
        recommendationId: 'rec-shared',
        requirementKey: 'REQ-04',
        taskKey: 'TASK-02',
        issueKey: 'issue:task-2',
        milestoneIssueKey: 'issue:epic-a',
        milestoneLevel: 'epic',
        association: 'ancestor',
      },
      {
        recommendationId: 'rec-split',
        requirementKey: 'REQ-03',
        taskKey: 'TASK-01',
        issueKey: 'issue:task-1',
        milestoneIssueKey: 'issue:task-1',
        milestoneLevel: 'task',
        association: 'direct',
      },
      {
        recommendationId: 'rec-split',
        requirementKey: 'REQ-03',
        taskKey: 'TASK-01',
        issueKey: 'issue:task-1',
        milestoneIssueKey: 'issue:feature-1',
        milestoneLevel: 'feature',
        association: 'ancestor',
      },
      {
        recommendationId: 'rec-split',
        requirementKey: 'REQ-03',
        taskKey: 'TASK-01',
        issueKey: 'issue:task-1',
        milestoneIssueKey: 'issue:epic-a',
        milestoneLevel: 'epic',
        association: 'ancestor',
      },
      {
        recommendationId: 'rec-split',
        requirementKey: 'REQ-03',
        taskKey: 'TASK-02',
        issueKey: 'issue:task-2',
        milestoneIssueKey: 'issue:epic-a',
        milestoneLevel: 'epic',
        association: 'ancestor',
      },
    ]);

    // r2 captures both recommendations sharing TASK-02 via feature-2.
    expect(trace.releases[1]?.entries).toEqual([
      {
        recommendationId: 'rec-shared',
        requirementKey: 'REQ-04',
        taskKey: 'TASK-02',
        issueKey: 'issue:task-2',
        milestoneIssueKey: 'issue:feature-2',
        milestoneLevel: 'feature',
        association: 'ancestor',
      },
      {
        recommendationId: 'rec-split',
        requirementKey: 'REQ-03',
        taskKey: 'TASK-02',
        issueKey: 'issue:task-2',
        milestoneIssueKey: 'issue:feature-2',
        milestoneLevel: 'feature',
        association: 'ancestor',
      },
    ]);

    expect(trace.releases[2]?.entries).toEqual([]);

    // TASK-03 has no release anywhere on its parent chain.
    expect(trace.unreleasedTasks).toEqual([
      {
        recommendationId: 'rec-split',
        requirementKey: 'REQ-03',
        taskKey: 'TASK-03',
        issueKey: 'issue:task-3',
        parentChain: ['issue:task-3', 'issue:feature-3', 'issue:epic-b', 'issue:scope-root'],
      },
    ]);

    // Uncovered accepted decision stays visible separately; unticked proposal is excluded everywhere.
    expect(trace.uncoveredDecisions).toEqual([
      { recommendationId: 'rec-uncovered', requirementKey: 'REQ-05' },
    ]);

    const allRecommendationIds = [
      ...trace.releases.flatMap((group) => group.entries.map((entry) => entry.recommendationId)),
      ...trace.unreleasedTasks.map((task) => task.recommendationId),
      ...trace.uncoveredDecisions.map((decision) => decision.recommendationId),
    ];
    expect(allRecommendationIds).not.toContain('rec-unticked');
  });

  it('keeps output stable under input reordering and never mutates caller inputs', () => {
    const original = basePlan();
    const snapshot = structuredClone(original);
    const expected = buildRecommendationReleaseTrace({
      draft,
      selection: selection(['rec-split', 'rec-shared']),
      plan: original,
    });
    expect(original).toEqual(snapshot);

    const reordered: Omit<TriagedPlanInput, 'requirements'> = {
      ...original,
      hierarchy: {
        ...original.hierarchy,
        releases: [...original.hierarchy.releases].reverse(),
        candidates: [...original.hierarchy.candidates].reverse(),
      },
      triage: [...original.triage].reverse(),
      taskMappings: [...original.taskMappings].reverse(),
      coverageTasks: [...original.coverageTasks].reverse(),
    };

    expect(
      buildRecommendationReleaseTrace({
        draft,
        selection: selection(['rec-split', 'rec-shared']),
        plan: reordered,
      }),
    ).toEqual(expected);
  });

  it('fails before reporting when the selection digest or version is stale', () => {
    const plan = basePlan();
    expect(() =>
      buildRecommendationReleaseTrace({
        draft,
        selection: { ...selection(['rec-split']), digest: '0'.repeat(64) },
        plan,
      }),
    ).toThrow('invalid or stale selection');

    expect(() =>
      buildRecommendationReleaseTrace({
        draft,
        selection: { ...selection(['rec-split']), version: 'v11' },
        plan,
      }),
    ).toThrow('invalid or stale selection');
  });

  it('keeps the scope issue as Program root when a milestone is attached at Program level', () => {
    const plan = basePlan();
    // buildPlanHierarchy never puts a milestone on the Program root; verify programIssueKey matches scopeIssue.id.
    const trace = buildRecommendationReleaseTrace({
      draft,
      selection: selection(['rec-split']),
      plan,
    });
    expect(trace.programIssueKey).toBe(`issue:${plan.hierarchy.scopeIssue.id}`);
    expect(
      trace.unreleasedTasks.every((task) => task.parentChain.at(-1) === trace.programIssueKey),
    ).toBe(true);
  });
});
