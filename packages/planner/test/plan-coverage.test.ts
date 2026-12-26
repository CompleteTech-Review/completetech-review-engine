import { describe, expect, it } from 'vitest';
import {
  checkPlanCoverage,
  type CoverageRequirement,
  type CoverageTask,
} from '../src/plan-coverage.js';

const decided: CoverageRequirement = { key: 'REQ-01', status: 'decided' };
const proposed: CoverageRequirement = { key: 'REQ-02', status: 'proposed' };
const task = (key: string, requirements: string[]): CoverageTask => ({ key, requirements });

describe('generated plan coverage', () => {
  it('covers decided requirements with one or more tasks and has a stable summary', () => {
    const input = [task('TASK-02', ['REQ-01']), task('TASK-01', ['REQ-01', 'REQ-02'])];
    const result = checkPlanCoverage([decided, proposed], input);
    expect(result).toEqual({
      missingRequirements: [],
      untracedTasks: [],
      invalidKeys: [],
      unknownReferences: [],
      duplicateRequirements: [],
      duplicateTasks: [],
      duplicateReferences: [],
      summary:
        'Coverage: 1/1 decided requirements covered; 0 untraced tasks; 0 reference problems.',
      eligibleForApproval: true,
    });
    expect(checkPlanCoverage([proposed, decided], input.reverse())).toEqual(result);
  });

  it('does not require proposed requirements but accepts them as task traces', () => {
    expect(checkPlanCoverage([proposed], [task('TASK-01', ['REQ-02'])]).eligibleForApproval).toBe(
      true,
    );
    expect(checkPlanCoverage([proposed], []).summary).toContain('0/0 decided');
    const result = checkPlanCoverage([decided, proposed], []);
    expect(result.missingRequirements).toEqual(['REQ-01']);
    expect(result.eligibleForApproval).toBe(false);
  });

  it('separates malformed keys and unknown references and blocks even with another valid trace', () => {
    const result = checkPlanCoverage(
      [decided, { key: 'bad', status: 'decided' }],
      [task('TASK-01', ['REQ-01', 'REQ-99', 'bad-ref']), task('bad-task', [])],
    );
    expect(result.invalidKeys).toEqual([
      { kind: 'requirement', key: 'bad' },
      { kind: 'task', key: 'bad-task' },
      { kind: 'reference', key: 'bad-ref', task: 'TASK-01' },
    ]);
    expect(result.unknownReferences).toEqual([{ task: 'TASK-01', key: 'REQ-99' }]);
    expect(result.untracedTasks).toEqual(['bad-task']);
    expect(result.eligibleForApproval).toBe(false);
  });

  it('accepts documented specialist operational needs, but rejects blank or incomplete needs', () => {
    const result = checkPlanCoverage(
      [],
      [
        {
          ...task('TASK-01', []),
          operationalNeed: { specialist: 'TestPilot', description: 'Run the test matrix' },
        },
        { ...task('TASK-02', []), operationalNeed: { specialist: ' ', description: 'Work' } },
        { ...task('TASK-03', []), operationalNeed: { specialist: 'Agent', description: ' ' } },
      ],
    );
    expect(result.untracedTasks).toEqual(['TASK-02', 'TASK-03']);
    expect(result.eligibleForApproval).toBe(false);
    expect(
      checkPlanCoverage(
        [],
        [
          {
            ...task('TASK-01', []),
            operationalNeed: { specialist: 'TestPilot', description: 'Run tests' },
          },
        ],
      ).eligibleForApproval,
    ).toBe(true);
  });

  it('reports duplicate inputs without crediting ambiguous requirements', () => {
    const result = checkPlanCoverage(
      [decided, decided],
      [task('TASK-01', ['REQ-01', 'REQ-01']), task('TASK-01', [])],
    );
    expect(result.duplicateRequirements).toEqual(['REQ-01']);
    expect(result.duplicateTasks).toEqual(['TASK-01']);
    expect(result.duplicateReferences).toEqual([{ task: 'TASK-01', key: 'REQ-01' }]);
    expect(result.missingRequirements).toEqual(['REQ-01']);
    expect(result.untracedTasks).toEqual(['TASK-01']);
    expect(result.eligibleForApproval).toBe(false);
  });

  it('does not mutate input and returns repeatable sorted diagnostics', () => {
    const requirements: CoverageRequirement[] = [{ key: 'REQ-02', status: 'decided' }, decided];
    const tasks = [task('TASK-02', ['REQ-99']), task('TASK-01', ['REQ-98'])];
    const before = JSON.stringify({ requirements, tasks });
    const result = checkPlanCoverage(requirements, tasks);
    expect(result.missingRequirements).toEqual(['REQ-01', 'REQ-02']);
    expect(result.untracedTasks).toEqual(['TASK-01', 'TASK-02']);
    expect(checkPlanCoverage([...requirements].reverse(), [...tasks].reverse())).toEqual(result);
    expect(JSON.stringify({ requirements, tasks })).toBe(before);
  });

  it('returns all malformed references for large plans', () => {
    const tasks = Array.from({ length: 999 }, (_, index) =>
      task(
        `TASK-${String(index + 1).padStart(2, '0')}`,
        Array.from({ length: 150 }, (_, reference) => `REQ-${reference + 1} `),
      ),
    );
    const result = checkPlanCoverage([], tasks);
    expect(result.invalidKeys).toHaveLength(999 * 150);
    expect(result.invalidKeys[0]).toEqual({ kind: 'reference', task: 'TASK-01', key: 'REQ-1 ' });
    expect(result.invalidKeys.at(-1)).toEqual({
      kind: 'reference',
      task: 'TASK-999',
      key: 'REQ-99 ',
    });
    expect(result.summary).toBe(
      'Coverage: 0/0 decided requirements covered; 999 untraced tasks; 149850 reference problems.',
    );
    expect(result.eligibleForApproval).toBe(false);
  });
});
