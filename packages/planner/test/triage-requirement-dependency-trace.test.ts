import { describe, expect, it } from 'vitest';
import { buildTriageRequirementDependencyTrace } from '../src/triage-requirement-dependency-trace.js';
import type { TriagedPlanInput } from '../src/triaged-plan.js';
import type { ProposedItem } from '../src/plan-triage.js';

const item = (
  key: string,
  duration: number | undefined,
  blockedBy: string[] = [],
): ProposedItem => ({
  key,
  priority: 'P2',
  readiness: 'Ready',
  size: 'M',
  blockedBy,
  duration,
});

function input(): TriagedPlanInput {
  const task = (id: string, parent: string) => ({ id, title: id, level: 'task' as const, parent });
  const hierarchy: TriagedPlanInput['hierarchy'] = {
    scopeIssue: { id: 'scope', title: 'Plan' },
    releases: [],
    candidates: [
      { id: 'feature', title: 'Feature', level: 'feature', parent: 'epic' },
      { id: 'epic', title: 'Epic', level: 'epic', parent: 'scope' },
      task('shared', 'feature'),
      task('parallel-a', 'feature'),
      task('parallel-b', 'feature'),
      task('specialist', 'feature'),
    ],
  };
  return {
    hierarchy,
    triage: [
      item('issue:scope', 0, ['issue:epic']),
      item('issue:epic', 0, ['issue:feature']),
      item('issue:feature', 0, [
        'issue:shared',
        'issue:parallel-a',
        'issue:parallel-b',
        'issue:specialist',
      ]),
      item('issue:shared', 2),
      item('issue:parallel-a', 5),
      item('issue:parallel-b', 5),
      item('issue:specialist', 10),
    ],
    requirements: [
      { key: 'REQ-01', status: 'decided' },
      { key: 'REQ-02', status: 'decided' },
      { key: 'REQ-03', status: 'decided' },
      { key: 'REQ-04', status: 'decided' },
      { key: 'REQ-05', status: 'proposed' },
    ],
    taskMappings: [
      { issueKey: 'issue:shared', taskKey: 'TASK-01' },
      { issueKey: 'issue:parallel-a', taskKey: 'TASK-02' },
      { issueKey: 'issue:parallel-b', taskKey: 'TASK-03' },
      { issueKey: 'issue:specialist', taskKey: 'TASK-04' },
    ],
    coverageTasks: [
      { key: 'TASK-01', requirements: ['REQ-01', 'REQ-02'] },
      { key: 'TASK-02', requirements: ['REQ-02'] },
      { key: 'TASK-03', requirements: ['REQ-03'] },
      {
        key: 'TASK-04',
        requirements: [],
        operationalNeed: { specialist: 'SRE', description: 'Operate' },
      },
    ],
  };
}

describe('triage requirement dependency trace', () => {
  it('maps decided requirements through shared tasks to issue keys and the selected tied path', () => {
    const result = buildTriageRequirementDependencyTrace(input());

    expect(result.criticalPath).toEqual({
      status: 'complete',
      duration: 10,
      path: ['issue:specialist', 'issue:feature', 'issue:epic', 'issue:scope'],
    });
    expect(result.requirements).toEqual([
      {
        requirementKey: 'REQ-01',
        coverageTaskKeys: ['TASK-01'],
        issueKeys: ['issue:shared'],
        pathIssueKeys: [],
        pathIntersection: 'empty',
      },
      {
        requirementKey: 'REQ-02',
        coverageTaskKeys: ['TASK-01', 'TASK-02'],
        issueKeys: ['issue:parallel-a', 'issue:shared'],
        pathIssueKeys: [],
        pathIntersection: 'empty',
      },
      {
        requirementKey: 'REQ-03',
        coverageTaskKeys: ['TASK-03'],
        issueKeys: ['issue:parallel-b'],
        pathIssueKeys: [],
        pathIntersection: 'empty',
      },
      {
        requirementKey: 'REQ-04',
        coverageTaskKeys: [],
        issueKeys: [],
        pathIssueKeys: [],
        pathIntersection: 'empty',
      },
    ]);
    expect(result.requirements.some((entry) => entry.issueKeys.includes('issue:specialist'))).toBe(
      false,
    );
  });

  it('reports all tied task branches when they are themselves on a selected path', () => {
    const source = input();
    const tied: TriagedPlanInput = {
      ...source,
      triage: source.triage.map((entry) =>
        entry.key === 'issue:specialist' ? { ...entry, duration: 5 } : entry,
      ),
      coverageTasks: source.coverageTasks.map((coverage) =>
        coverage.key === 'TASK-02' || coverage.key === 'TASK-03'
          ? { ...coverage, requirements: ['REQ-01'] }
          : coverage,
      ),
    };
    const result = buildTriageRequirementDependencyTrace(tied);
    expect(result.criticalPath).toEqual({
      status: 'complete',
      duration: 5,
      path: ['issue:parallel-a', 'issue:feature', 'issue:epic', 'issue:scope'],
    });
    expect(result.requirements[0]).toMatchObject({
      coverageTaskKeys: ['TASK-01', 'TASK-02', 'TASK-03'],
      issueKeys: ['issue:parallel-a', 'issue:parallel-b', 'issue:shared'],
      pathIssueKeys: ['issue:parallel-a'],
      pathIntersection: 'intersects',
    });
  });

  it('distinguishes missing durations from a complete path with no covered task on it', () => {
    const source = input();
    const incomplete = {
      ...source,
      triage: source.triage.map((entry) =>
        entry.key === 'issue:parallel-b' ? { ...entry, duration: undefined } : entry,
      ),
    };
    const result = buildTriageRequirementDependencyTrace(incomplete);
    expect(result.criticalPath).toEqual({
      status: 'incomplete',
      missingDurations: ['issue:parallel-b'],
    });
    expect(result.requirements[0]).toMatchObject({
      requirementKey: 'REQ-01',
      issueKeys: ['issue:shared'],
      pathIssueKeys: [],
      pathIntersection: 'unavailable',
    });
    expect(result.requirements[3]).toMatchObject({
      requirementKey: 'REQ-04',
      coverageTaskKeys: [],
      issueKeys: [],
      pathIntersection: 'unavailable',
    });
  });

  it('rejects mismatched task mappings through buildTriagedPlan validation', () => {
    const source = input();
    const mismatched = {
      ...source,
      taskMappings: source.taskMappings.map((mapping) =>
        mapping.issueKey === 'issue:shared' ? { ...mapping, taskKey: 'TASK-99' } : mapping,
      ),
    };
    expect(() => buildTriageRequirementDependencyTrace(mismatched)).toThrow(
      /missing coverage|absent task/i,
    );
  });
});
