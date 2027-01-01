import { describe, expect, it } from 'vitest';
import {
  checkPlanCoverage,
  type CoverageRequirement,
  type CoverageTask,
} from '../src/plan-coverage.js';
import type { ProposedItem } from '../src/plan-triage.js';
import {
  digestRecommendationDraft,
  type RecommendationDraft,
} from '../src/recommendation-decisions.js';
import { projectRecommendationTaskTrace } from '../src/recommendation-task-trace.js';
import { buildTriagedPlan, type TriagedPlanInput } from '../src/triaged-plan.js';

const decided: CoverageRequirement = { key: 'REQ-01', status: 'decided' };
const proposed: CoverageRequirement = { key: 'REQ-02', status: 'proposed' };
const task = (key: string, requirements: string[]): CoverageTask => ({ key, requirements });

const triageItem = (key: string, duration: number, blockedBy: string[] = []): ProposedItem => ({
  key,
  priority: 'P2',
  readiness: 'Ready',
  size: 'M',
  blockedBy,
  duration,
});

function createTriagedInput(requirements: readonly CoverageRequirement[]): TriagedPlanInput {
  return {
    hierarchy: {
      scopeIssue: { id: 'scope', title: 'Planner Feature' },
      releases: [{ id: 'r1', title: 'Release 1' }],
      candidates: [
        { id: 't1', title: 'Implement check', level: 'task', parent: 'f1', release: 'r1' },
        { id: 't2', title: 'Run matrix', level: 'task', parent: 'f1', release: 'r1' },
        { id: 'f1', title: 'Coverage', level: 'feature', parent: 'e1', release: 'r1' },
        { id: 'e1', title: 'Generation', level: 'epic', parent: 'scope', release: 'r1' },
      ],
    },
    triage: [
      triageItem('issue:t1', 2),
      triageItem('issue:t2', 1),
      triageItem('issue:f1', 0, ['issue:t1', 'issue:t2']),
      triageItem('issue:e1', 0, ['issue:f1']),
      triageItem('issue:scope', 0, ['issue:e1']),
    ],
    requirements,
    taskMappings: [
      { issueKey: 'issue:t1', taskKey: 'TASK-01' },
      { issueKey: 'issue:t2', taskKey: 'TASK-02' },
    ],
    coverageTasks: [
      { key: 'TASK-01', requirements: ['REQ-01', 'REQ-03'] },
      {
        key: 'TASK-02',
        requirements: [],
        operationalNeed: { specialist: 'TestPilot', description: 'Run verification matrix' },
      },
    ],
  };
}

const malformedStatuses: readonly Readonly<{ label: string; value: unknown }>[] = [
  { label: 'missing', value: undefined },
  { label: 'null', value: null },
  { label: 'empty', value: '' },
  { label: 'whitespace', value: '   ' },
  { label: 'misspelled', value: 'decidd' },
  { label: 'uppercase', value: 'DECIDED' },
  { label: 'padded', value: ' decided ' },
  { label: 'assumption', value: 'assumption' },
  { label: 'number', value: 1 },
];

describe('coverage requirement status validation', () => {
  it.each(malformedStatuses)(
    'rejects $label requirement status in checkPlanCoverage without exposing requirement text',
    ({ value }) => {
      const secretText = 'private-requirement-text';
      const malformed = {
        key: 'REQ-03',
        status: value,
        text: secretText,
      } as unknown as CoverageRequirement;

      let caught: unknown;
      try {
        checkPlanCoverage([malformed], [task('TASK-01', ['REQ-03'])]);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toBe('Invalid requirement status');
      expect(message).not.toContain('REQ-03');
      expect(message).not.toContain(secretText);
      if (typeof value === 'string' && value.trim().length > 0) {
        expect(message).not.toContain(value);
      }
    },
  );

  it.each(malformedStatuses)(
    'rejects $label status mixed with valid requirements even when a task has a valid trace or operational need',
    ({ value }) => {
      const malformed = {
        key: 'REQ-03',
        status: value,
        text: 'sensitive-detail',
      } as unknown as CoverageRequirement;

      const tasks: CoverageTask[] = [
        { key: 'TASK-01', requirements: ['REQ-01', 'REQ-03'] },
        {
          key: 'TASK-02',
          requirements: [],
          operationalNeed: { specialist: 'TestPilot', description: 'Run verification matrix' },
        },
      ];

      expect(() => checkPlanCoverage([decided, proposed, malformed], tasks)).toThrow(
        'Invalid requirement status',
      );
      expect(() => buildTriagedPlan(createTriagedInput([decided, proposed, malformed]))).toThrow(
        'Invalid requirement status',
      );
    },
  );

  it('rejects a status that mutates between reads via a getter', () => {
    let reads = 0;
    const unstable = {
      key: 'REQ-01',
      get status() {
        reads += 1;
        return reads === 1 ? 'decided' : 'decidd';
      },
    } as unknown as CoverageRequirement;

    expect(checkPlanCoverage([unstable], [task('TASK-01', ['REQ-01'])]).eligibleForApproval).toBe(
      true,
    );
    expect(reads).toBe(1);
  });

  it('keeps proposed requirements optional and traceable and preserves duplicate and unknown diagnostics', () => {
    const result = checkPlanCoverage(
      [decided, decided, proposed],
      [task('TASK-01', ['REQ-01', 'REQ-01', 'REQ-02', 'REQ-99'])],
    );
    expect(result.duplicateRequirements).toEqual(['REQ-01']);
    expect(result.duplicateReferences).toEqual([{ task: 'TASK-01', key: 'REQ-01' }]);
    expect(result.unknownReferences).toEqual([{ task: 'TASK-01', key: 'REQ-99' }]);
    expect(result.missingRequirements).toEqual(['REQ-01']);
    expect(result.untracedTasks).toEqual([]);
    expect(result.eligibleForApproval).toBe(false);

    const proposedOnly = checkPlanCoverage([proposed], [task('TASK-01', ['REQ-02'])]);
    expect(proposedOnly.eligibleForApproval).toBe(true);
    expect(proposedOnly.summary).toBe(
      'Coverage: 0/0 decided requirements covered; 0 untraced tasks; 0 reference problems.',
    );
  });

  it('keeps valid recommendation projections excluding assumptions before coverage', () => {
    const draft: RecommendationDraft = {
      version: 'v1',
      requirements: [
        { key: 'REQ-01', description: 'Decided item', source: 'answer', status: 'decided' },
        { key: 'REQ-02', description: 'Proposed item', source: 'answer', status: 'proposed' },
        {
          key: 'REQ-03',
          description: 'Operator assumption',
          source: 'operator',
          status: 'assumption',
        },
      ],
      recommendations: [
        {
          id: 'rec-1',
          requirementKey: 'REQ-04',
          recommendation: { specialistId: 'alpha', text: 'Add validation', label: 'Recommended' },
        },
      ],
    };
    const selection = {
      version: draft.version,
      digest: digestRecommendationDraft(draft),
      checkedIds: ['rec-1'],
    };

    const result = projectRecommendationTaskTrace(draft, selection, [
      { key: 'TASK-01', requirements: ['REQ-01', 'REQ-04'] },
    ]);

    expect(result.assumptions).toEqual([draft.requirements[2]]);
    expect(result.coverage.eligibleForApproval).toBe(true);
    expect(result.coverage.summary).toBe(
      'Coverage: 2/2 decided requirements covered; 0 untraced tasks; 0 reference problems.',
    );
  });
});
