import { describe, expect, it } from 'vitest';
import { previewDraftCoverage } from '../src/draft-coverage-preview.js';
import {
  buildRecommendationHierarchyBinding,
  type RecommendationHierarchyBindingInput,
} from '../src/recommendation-hierarchy-binding.js';
import {
  digestRecommendationDraft,
  type RecommendationDraft,
  type RecommendationSelection,
} from '../src/recommendation-decisions.js';
import type { CoverageTask } from '../src/plan-coverage.js';
import type { TriagedPlanInput } from '../src/triaged-plan.js';

const draft: RecommendationDraft = {
  version: 'v1',
  requirements: [
    { key: 'REQ-01', description: 'Existing decision', source: 'owner', status: 'decided' },
    { key: 'REQ-02', description: 'Proposed item', source: 'planner', status: 'proposed' },
    { key: 'REQ-03', description: 'Assumption', source: 'planner', status: 'assumption' },
  ],
  recommendations: [
    {
      id: 'rec-no-task',
      requirementKey: 'REQ-04',
      recommendation: { specialistId: 'api', text: 'Add API tests', label: 'Recommended' },
    },
    {
      id: 'rec-shared',
      requirementKey: 'REQ-05',
      recommendation: { specialistId: 'ops', text: 'Add shared checks', label: 'Caution' },
    },
  ],
};

const tasks: readonly CoverageTask[] = [
  { key: 'TASK-01', requirements: ['REQ-01', 'REQ-05'] },
  { key: 'TASK-02', requirements: ['REQ-05'] },
  {
    key: 'TASK-03',
    requirements: [],
    operationalNeed: { specialist: 'release-ops', description: 'Run release checklist' },
  },
];

const triage = (key: string) => ({
  key,
  priority: 'P2' as const,
  readiness: 'Ready' as const,
  size: 'M' as const,
  blockedBy: [],
  duration: 1,
});

function hierarchyPlan(): Omit<TriagedPlanInput, 'requirements'> {
  return {
    hierarchy: {
      scopeIssue: { id: 'program', title: 'Scope' },
      releases: [{ id: 'r1', title: 'Release 1' }],
      candidates: [
        { id: 'task-01', title: 'Task 1', level: 'task', parent: 'feature' },
        { id: 'task-02', title: 'Task 2', level: 'task', parent: 'feature' },
        { id: 'task-03', title: 'Task 3', level: 'task', parent: 'feature' },
        { id: 'feature', title: 'Feature', level: 'feature', parent: 'epic' },
        { id: 'epic', title: 'Epic', level: 'epic', parent: 'program' },
      ],
    },
    triage: [
      'issue:program',
      'issue:epic',
      'issue:feature',
      'issue:task-01',
      'issue:task-02',
      'issue:task-03',
    ].map(triage),
    // TASK-02 is deliberately mapped to task-03 to verify the hierarchy binding
    // follows the supplied key mapping instead of inferring identity from position.
    taskMappings: [
      { issueKey: 'issue:task-01', taskKey: 'TASK-01' },
      { issueKey: 'issue:task-03', taskKey: 'TASK-02' },
      { issueKey: 'issue:task-02', taskKey: 'TASK-03' },
    ],
    coverageTasks: tasks,
  };
}

function selection(
  checkedIds: string[],
  source: RecommendationDraft = draft,
): RecommendationSelection {
  return {
    version: source.version,
    digest: digestRecommendationDraft(source),
    checkedIds,
  };
}

function runBoth(source: RecommendationDraft, chosen: RecommendationSelection) {
  const plan: RecommendationHierarchyBindingInput['plan'] = hierarchyPlan();
  const preview = previewDraftCoverage(source, chosen, tasks);
  const binding = buildRecommendationHierarchyBinding({ draft: source, selection: chosen, plan });
  return { preview, binding };
}

describe('draft coverage and generated hierarchy consistency', () => {
  it('matches independently enumerated preview and hierarchy coverage when selections change', () => {
    const withMissingAcceptedItem = runBoth(draft, selection(['rec-no-task', 'rec-shared']));
    const { preview, binding } = withMissingAcceptedItem;

    // Decided set is REQ-01 plus the two selected recommendations. TASK-01 and
    // TASK-02 cover REQ-05; REQ-04 has no task. The proposed item and assumption
    // do not enter the denominator, while TASK-03 is traced by its operational need.
    const expectedLine =
      'Coverage: 2/3 decided requirements covered; 0 untraced tasks; 0 reference problems.';
    expect(preview.excerpt.split('\n').filter((line) => line.startsWith('Coverage: '))).toEqual([
      expectedLine,
    ]);
    expect(preview.coverage.summary).toBe(expectedLine);
    expect(preview.coverage.missingRequirements).toEqual(['REQ-04']);
    expect(preview.coverage.eligibleForApproval).toBe(false);
    expect(preview.acceptedRecommendationTasks).toEqual([
      { recommendationId: 'rec-no-task', requirementKey: 'REQ-04', taskKeys: [] },
      {
        recommendationId: 'rec-shared',
        requirementKey: 'REQ-05',
        taskKeys: ['TASK-01', 'TASK-02'],
      },
    ]);
    expect(binding.plan.coverage.summary).toBe(expectedLine);
    expect(binding.plan.coverage.missingRequirements).toEqual(['REQ-04']);
    expect(binding.plan.coverage.eligibleForApproval).toBe(false);
    expect(binding.uncoveredDecisions).toEqual([
      { recommendationId: 'rec-no-task', requirementKey: 'REQ-04' },
    ]);
    expect(
      binding.acceptedRecommendations.map(({ recommendationId, tasks: bound }) => ({
        recommendationId,
        taskKeys: bound.map(({ taskKey }) => taskKey),
        issueKeys: bound.map(({ issueKey }) => issueKey),
      })),
    ).toEqual([
      { recommendationId: 'rec-no-task', taskKeys: [], issueKeys: [] },
      {
        recommendationId: 'rec-shared',
        taskKeys: ['TASK-01', 'TASK-02'],
        issueKeys: ['issue:task-01', 'issue:task-03'],
      },
    ]);

    const changedSelection = runBoth(draft, selection(['rec-shared']));
    const greenLine =
      'Coverage: 2/2 decided requirements covered; 0 untraced tasks; 0 reference problems.';
    expect(changedSelection.preview.coverage.summary).toBe(greenLine);
    expect(
      changedSelection.preview.excerpt.split('\n').filter((line) => line.startsWith('Coverage: ')),
    ).toEqual([greenLine]);
    expect(changedSelection.preview.coverage.missingRequirements).toEqual([]);
    expect(changedSelection.preview.coverage.eligibleForApproval).toBe(true);
    expect(changedSelection.binding.plan.coverage.summary).toBe(greenLine);
    expect(changedSelection.binding.plan.coverage.missingRequirements).toEqual([]);
    expect(changedSelection.binding.plan.coverage.eligibleForApproval).toBe(true);
    expect(changedSelection.binding.uncoveredDecisions).toEqual([]);
    expect(changedSelection.binding.acceptedRecommendations).toHaveLength(1);
    expect(changedSelection.binding.acceptedRecommendations[0]?.recommendationId).toBe(
      'rec-shared',
    );
  });

  it('rejects the formerly green selection after a draft revision', () => {
    const greenSelection = selection(['rec-shared']);
    const green = runBoth(draft, greenSelection);
    expect(green.preview.coverage.eligibleForApproval).toBe(true);
    expect(green.binding.plan.coverage.eligibleForApproval).toBe(true);

    const revisedDraft: RecommendationDraft = {
      ...draft,
      version: 'v2',
      requirements: draft.requirements.map((requirement) =>
        requirement.key === 'REQ-01'
          ? { ...requirement, description: 'Revised existing decision' }
          : requirement,
      ),
    };
    expect(() => previewDraftCoverage(revisedDraft, greenSelection, tasks)).toThrow(
      'invalid or stale selection',
    );
    expect(() =>
      buildRecommendationHierarchyBinding({
        draft: revisedDraft,
        selection: greenSelection,
        plan: hierarchyPlan(),
      }),
    ).toThrow('invalid or stale selection');

    const revisedSelection = selection(['rec-shared'], revisedDraft);
    const revised = runBoth(revisedDraft, revisedSelection);
    expect(revised.preview.version).toBe('v2');
    expect(revised.preview.digest).toBe(revised.binding.digest);
    expect(revised.preview.coverage.summary).toBe(
      'Coverage: 2/2 decided requirements covered; 0 untraced tasks; 0 reference problems.',
    );
    expect(revised.binding.plan.coverage.summary).toBe(revised.preview.coverage.summary);
  });
});
