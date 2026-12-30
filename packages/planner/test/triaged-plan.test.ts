import { describe, expect, it } from 'vitest';
import {
  buildTriagedPlan,
  type TaskCoverageMapping,
  type TriagedPlanInput,
} from '../src/triaged-plan.js';
import type { ProposedItem } from '../src/plan-triage.js';

const triageItem = (
  key: string,
  duration: number | undefined,
  blockedBy: string[] = [],
  overrides: Partial<ProposedItem> = {},
): ProposedItem => ({
  key,
  priority: 'P2',
  readiness: 'Ready',
  size: 'M',
  blockedBy,
  duration,
  ...overrides,
});

function createBranchedInput(): TriagedPlanInput {
  return {
    hierarchy: {
      scopeIssue: { id: 'scope', title: 'Planner Feature' },
      releases: [
        { id: 'r2', title: 'Release 2' },
        { id: 'r1', title: 'Release 1' },
      ],
      candidates: [
        { id: 't3', title: 'Run matrix', level: 'task', parent: 'f2' },
        { id: 'f2', title: 'Verification', level: 'feature', parent: 'e2', release: 'r2' },
        { id: 'e2', title: 'Operations', level: 'epic', parent: 'scope' },
        { id: 't2', title: 'Build triage', level: 'task', parent: 'f1', release: 'r2' },
        { id: 't1', title: 'Build hierarchy', level: 'task', parent: 'f1', release: 'r1' },
        { id: 'f1', title: 'Core plan', level: 'feature', parent: 'e1', release: 'r1' },
        { id: 'e1', title: 'Generation', level: 'epic', parent: 'scope', release: 'r1' },
      ],
    },
    triage: [
      triageItem('issue:t3', 2, ['issue:t2']),
      triageItem('issue:t2', 5, ['issue:t1'], {
        priority: 'P1',
        readiness: 'Blocked',
        readinessNote: 'Waiting on hierarchy',
      }),
      triageItem('issue:t1', 3),
      triageItem('issue:f2', 1, ['issue:t3']),
      triageItem('issue:f1', 0, ['issue:t1']),
      triageItem('issue:e2', 1, ['issue:f2']),
      triageItem('issue:e1', 0, ['issue:f1']),
      triageItem('issue:scope', 0, ['issue:e1', 'issue:e2']),
    ],
    requirements: [
      { key: 'REQ-01', status: 'decided' },
      { key: 'REQ-02', status: 'decided' },
      { key: 'REQ-03', status: 'proposed' },
    ],
    taskMappings: [
      { issueKey: 'issue:t3', taskKey: 'TASK-03' },
      { issueKey: 'issue:t1', taskKey: 'TASK-01' },
      { issueKey: 'issue:t2', taskKey: 'TASK-02' },
    ],
    coverageTasks: [
      {
        key: 'TASK-03',
        requirements: [],
        operationalNeed: { specialist: 'TestPilot', description: 'Run verification matrix' },
      },
      { key: 'TASK-02', requirements: ['REQ-02', 'REQ-03'] },
      { key: 'TASK-01', requirements: ['REQ-01'] },
    ],
  };
}

describe('triaged plan composition', () => {
  it('assembles a branched hierarchy with releases, operational tasks, ordered triage, critical path and coverage', () => {
    const input = createBranchedInput();
    const before = JSON.stringify(input);

    const result = buildTriagedPlan(input);

    expect(result.hierarchy).toEqual({
      milestones: [
        { key: 'milestone:r1', title: 'Release 1' },
        { key: 'milestone:r2', title: 'Release 2' },
      ],
      issues: [
        { key: 'issue:scope', title: 'Planner Feature', level: 'program' },
        {
          key: 'issue:e1',
          title: 'Generation',
          level: 'epic',
          parent: 'issue:scope',
          milestone: 'milestone:r1',
        },
        {
          key: 'issue:f1',
          title: 'Core plan',
          level: 'feature',
          parent: 'issue:e1',
          milestone: 'milestone:r1',
        },
        {
          key: 'issue:t1',
          title: 'Build hierarchy',
          level: 'task',
          parent: 'issue:f1',
          milestone: 'milestone:r1',
        },
        {
          key: 'issue:t2',
          title: 'Build triage',
          level: 'task',
          parent: 'issue:f1',
          milestone: 'milestone:r2',
        },
        { key: 'issue:e2', title: 'Operations', level: 'epic', parent: 'issue:scope' },
        {
          key: 'issue:f2',
          title: 'Verification',
          level: 'feature',
          parent: 'issue:e2',
          milestone: 'milestone:r2',
        },
        { key: 'issue:t3', title: 'Run matrix', level: 'task', parent: 'issue:f2' },
      ],
    });

    expect(result.triage.map((item) => item.key)).toEqual([
      'issue:e1',
      'issue:e2',
      'issue:f1',
      'issue:f2',
      'issue:scope',
      'issue:t1',
      'issue:t2',
      'issue:t3',
    ]);

    expect(result.criticalPath).toEqual({
      status: 'complete',
      duration: 12,
      path: ['issue:t1', 'issue:t2', 'issue:t3', 'issue:f2', 'issue:e2', 'issue:scope'],
    });

    expect(result.taskMappings).toEqual([
      { issueKey: 'issue:t1', taskKey: 'TASK-01' },
      { issueKey: 'issue:t2', taskKey: 'TASK-02' },
      { issueKey: 'issue:t3', taskKey: 'TASK-03' },
    ]);

    expect(result.coverage).toEqual({
      missingRequirements: [],
      untracedTasks: [],
      invalidKeys: [],
      unknownReferences: [],
      duplicateRequirements: [],
      duplicateTasks: [],
      duplicateReferences: [],
      summary:
        'Coverage: 2/2 decided requirements covered; 0 untraced tasks; 0 reference problems.',
      eligibleForApproval: true,
    });

    expect(JSON.stringify(input)).toBe(before);
  });

  it('produces identical output when inputs are reordered', () => {
    const input = createBranchedInput();
    const expected = buildTriagedPlan(input);

    const reordered: TriagedPlanInput = {
      hierarchy: {
        scopeIssue: input.hierarchy.scopeIssue,
        releases: [...input.hierarchy.releases].reverse(),
        candidates: [...input.hierarchy.candidates].reverse(),
      },
      triage: [...input.triage].reverse().map((item) => ({
        ...item,
        blockedBy: [...item.blockedBy].reverse(),
      })),
      requirements: [...input.requirements].reverse(),
      taskMappings: [...input.taskMappings].reverse(),
      coverageTasks: [...input.coverageTasks].reverse().map((task) => ({
        ...task,
        requirements: [...task.requirements].reverse(),
      })),
    };

    expect(buildTriagedPlan(reordered)).toEqual(expected);
  });

  it('retains missing durations and uncovered decided requirements in returned diagnostics', () => {
    const input = createBranchedInput();
    const incomplete: TriagedPlanInput = {
      ...input,
      triage: input.triage.map((item) =>
        item.key === 'issue:t2' ? { ...item, duration: undefined } : item,
      ),
      coverageTasks: input.coverageTasks.map((task) =>
        task.key === 'TASK-02' ? { ...task, requirements: ['REQ-03'] } : task,
      ),
    };

    const result = buildTriagedPlan(incomplete);

    expect(result.criticalPath).toEqual({
      status: 'incomplete',
      missingDurations: ['issue:t2'],
    });
    expect(result.coverage.missingRequirements).toEqual(['REQ-02']);
    expect(result.coverage.eligibleForApproval).toBe(false);
    expect(result.coverage.summary).toBe(
      'Coverage: 1/2 decided requirements covered; 0 untraced tasks; 0 reference problems.',
    );
  });

  it('accepts an empty plan containing only the scope issue', () => {
    const result = buildTriagedPlan({
      hierarchy: {
        scopeIssue: { id: 'scope', title: 'Empty Scope' },
        releases: [],
        candidates: [],
      },
      triage: [triageItem('issue:scope', 0)],
      requirements: [],
      taskMappings: [],
      coverageTasks: [],
    });

    expect(result.hierarchy.issues).toEqual([
      { key: 'issue:scope', title: 'Empty Scope', level: 'program' },
    ]);
    expect(result.taskMappings).toEqual([]);
    expect(result.criticalPath).toEqual({
      status: 'complete',
      duration: 0,
      path: ['issue:scope'],
    });
    expect(result.coverage.eligibleForApproval).toBe(true);
  });

  it('rejects a dependency cycle in triage', () => {
    const input = createBranchedInput();
    const cyclic: TriagedPlanInput = {
      ...input,
      triage: input.triage.map((item) =>
        item.key === 'issue:t1' ? { ...item, blockedBy: ['issue:t3'] } : item,
      ),
    };

    expect(() => buildTriagedPlan(cyclic)).toThrow(/cycle/i);
  });

  it('rejects a hierarchy cycle', () => {
    const input = createBranchedInput();
    const cyclicHierarchy: TriagedPlanInput = {
      ...input,
      hierarchy: {
        ...input.hierarchy,
        candidates: [
          { id: 'a', title: 'A', level: 'feature', parent: 'b' },
          { id: 'b', title: 'B', level: 'epic', parent: 'a' },
        ],
      },
      triage: [triageItem('issue:scope', 0), triageItem('issue:a', 1), triageItem('issue:b', 1)],
      taskMappings: [],
      coverageTasks: [],
    };

    expect(() => buildTriagedPlan(cyclicHierarchy)).toThrow(/invalid parent level|cyclic|cycle/i);
  });

  it('rejects missing, orphan and duplicate triage entries', () => {
    const input = createBranchedInput();

    const missingTriage: TriagedPlanInput = {
      ...input,
      triage: input.triage.filter((item) => item.key !== 'issue:t1'),
    };
    expect(() => buildTriagedPlan(missingTriage)).toThrow(/missing triage/i);

    const orphanTriage: TriagedPlanInput = {
      ...input,
      triage: [...input.triage, triageItem('issue:orphan', 1)],
    };
    expect(() => buildTriagedPlan(orphanTriage)).toThrow(/unknown|orphan/i);

    const duplicateTriage: TriagedPlanInput = {
      ...input,
      triage: [...input.triage, triageItem('issue:t1', 3)],
    };
    expect(() => buildTriagedPlan(duplicateTriage)).toThrow(/duplicate|unique/i);
  });

  it('rejects a falsely covered requirement attached to an absent task', () => {
    const input = createBranchedInput();
    const falsified: TriagedPlanInput = {
      ...input,
      requirements: [...input.requirements, { key: 'REQ-04', status: 'decided' }],
      coverageTasks: [...input.coverageTasks, { key: 'TASK-99', requirements: ['REQ-04'] }],
    };

    expect(() => buildTriagedPlan(falsified)).toThrow(/absent task|orphan|unknown/i);
  });

  it('rejects missing, duplicate and untranslated coverage task entries', () => {
    const input = createBranchedInput();

    expect(() =>
      buildTriagedPlan({
        ...input,
        coverageTasks: input.coverageTasks.filter((task) => task.key !== 'TASK-01'),
      }),
    ).toThrow(/missing coverage/i);

    expect(() =>
      buildTriagedPlan({
        ...input,
        coverageTasks: [...input.coverageTasks, { key: 'TASK-01', requirements: ['REQ-01'] }],
      }),
    ).toThrow(/duplicate coverage/i);

    expect(() =>
      buildTriagedPlan({
        ...input,
        coverageTasks: input.coverageTasks.map((task) =>
          task.key === 'TASK-01' ? { ...task, key: 'issue:t1' } : task,
        ),
      }),
    ).toThrow(/absent task|unknown|orphan|invalid/i);
  });

  it('rejects orphan, duplicate, ambiguous, missing and non-task mappings', () => {
    const input = createBranchedInput();

    const cases: { name: string; mappings: TaskCoverageMapping[]; pattern: RegExp }[] = [
      {
        name: 'missing mapping for a hierarchy task',
        mappings: input.taskMappings.filter((m) => m.issueKey !== 'issue:t3'),
        pattern: /missing.*mapping/i,
      },
      {
        name: 'orphan issue key in mapping',
        mappings: [...input.taskMappings, { issueKey: 'issue:ghost', taskKey: 'TASK-04' }],
        pattern: /unknown|orphan/i,
      },
      {
        name: 'reference to an epic',
        mappings: [...input.taskMappings, { issueKey: 'issue:e1', taskKey: 'TASK-04' }],
        pattern: /non-task/i,
      },
      {
        name: 'reference to a feature',
        mappings: [...input.taskMappings, { issueKey: 'issue:f1', taskKey: 'TASK-04' }],
        pattern: /non-task/i,
      },
      {
        name: 'reference to the program scope issue',
        mappings: [...input.taskMappings, { issueKey: 'issue:scope', taskKey: 'TASK-04' }],
        pattern: /non-task/i,
      },
      {
        name: 'duplicate issueKey mapping',
        mappings: [...input.taskMappings, { issueKey: 'issue:t1', taskKey: 'TASK-04' }],
        pattern: /duplicate|ambiguous/i,
      },
      {
        name: 'exact duplicate mapping',
        mappings: [...input.taskMappings, { issueKey: 'issue:t1', taskKey: 'TASK-01' }],
        pattern: /duplicate|ambiguous/i,
      },
      {
        name: 'ambiguous taskKey reused by two hierarchy tasks',
        mappings: input.taskMappings.map((m) =>
          m.issueKey === 'issue:t2' ? { ...m, taskKey: 'TASK-01' } : m,
        ),
        pattern: /ambiguous|duplicate/i,
      },
      {
        name: 'malformed coverage task key',
        mappings: input.taskMappings.map((m) =>
          m.issueKey === 'issue:t1' ? { ...m, taskKey: 'bad-task' } : m,
        ),
        pattern: /invalid.*task key/i,
      },
    ];

    for (const testCase of cases) {
      expect(
        () => buildTriagedPlan({ ...input, taskMappings: testCase.mappings }),
        testCase.name,
      ).toThrow(testCase.pattern);
    }
  });
});
