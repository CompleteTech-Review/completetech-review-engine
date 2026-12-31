import { describe, expect, it } from 'vitest';
import {
  assessVeleroRestoreHookBudgets,
  type VeleroRestoreHookBudgetInput,
} from '../src/velero-restore-hook-budget.js';

const hook = (name: string, timeoutMs: number | undefined, line: number) => ({
  name,
  ...(timeoutMs === undefined ? {} : { timeoutMs }),
  source: { file: 'config/restore.yaml', line },
});
const workload = (
  name: string,
  deadlineMs: number,
  groups: VeleroRestoreHookBudgetInput['workloads'][number]['groups'],
  scope: 'resolved' | 'unresolved' = 'resolved',
) => ({ kind: 'Deployment', namespace: 'team-a', name, scope, deadlineMs, groups });
const run = (input: VeleroRestoreHookBudgetInput) => assessVeleroRestoreHookBudgets(input);

describe('assessVeleroRestoreHookBudgets', () => {
  it('reports exact equality as within budget and includes deterministic source attribution', () => {
    const report = run({
      workloads: [
        workload('api', 500, [
          { scheduling: 'sequential', hooks: [hook('a', 200, 4), hook('b', 300, 8)] },
        ]),
      ],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'within-budget',
      deadlineMs: 500,
      declaredUpperBoundMs: '500',
      remainingMs: 0,
      evidenceLevel: 'static_tool',
    });
  });

  it('reports the first exceeding hook and remaining allowance before it across ordered groups', () => {
    const report = run({
      workloads: [
        workload('api', 700, [
          { scheduling: 'sequential', hooks: [hook('same', 250, 2), hook('next', 300, 3)] },
          { scheduling: 'sequential', hooks: [hook('same', 200, 4)] },
        ]),
      ],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'possible-overrun',
      declaredUpperBoundMs: '750',
      excessMs: 50,
      firstExceedingHook: {
        name: 'same',
        timeoutMs: 200,
        remainingBeforeHookMs: 150,
        source: { file: 'config/restore.yaml', line: 4 },
      },
    });
    expect(report.assessments[0]?.observedRestoreFailure).toBe(false);
  });

  it('uses caller ordering and does not merge hooks with the same name', () => {
    const forward = run({
      workloads: [
        workload('api', 500, [
          { scheduling: 'sequential', hooks: [hook('x', 400, 1), hook('x', 200, 2)] },
        ]),
      ],
    });
    const reversed = run({
      workloads: [
        workload('api', 500, [
          { scheduling: 'sequential', hooks: [hook('x', 200, 2), hook('x', 400, 1)] },
        ]),
      ],
    });
    expect(forward.assessments[0]?.firstExceedingHook).toMatchObject({
      source: { line: 2 },
      remainingBeforeHookMs: 100,
    });
    expect(reversed.assessments[0]?.firstExceedingHook).toMatchObject({
      source: { line: 1 },
      remainingBeforeHookMs: 300,
    });
  });

  it('keeps empty groups at zero and treats missing durations, parallel groups and unresolved scope as unknown', () => {
    const report = run({
      workloads: [
        workload('empty', 0, [{ scheduling: 'sequential', hooks: [] }]),
        workload('missing', 100, [{ scheduling: 'sequential', hooks: [hook('a', undefined, 1)] }]),
        workload('parallel', 100, [{ scheduling: 'parallel', hooks: [hook('a', 10, 2)] }]),
        workload('unresolved', 100, [], 'unresolved'),
      ],
    });
    expect(
      report.assessments.map(({ status, uncertaintyReasons }) => [status, uncertaintyReasons]),
    ).toEqual([
      ['within-budget', []],
      ['unknown', ['missing-hook-timeout']],
      ['unknown', ['unsupported-parallel-scheduling']],
      ['unknown', ['unresolved-workload-scope']],
    ]);
  });

  it('marks overflow unknown without rounding', () => {
    const report = run({
      workloads: [
        workload('overflow', Number.MAX_SAFE_INTEGER, [
          {
            scheduling: 'sequential',
            hooks: [
              hook(Number.MAX_SAFE_INTEGER.toString(), Number.MAX_SAFE_INTEGER, 1),
              hook('b', 1, 2),
            ],
          },
        ]),
      ],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['duration-overflow'],
    });
  });

  it('validates malformed and incomplete normalized inputs', () => {
    for (const input of [
      {},
      {
        workloads: [
          workload('api', 1, [{ scheduling: 'sequential', hooks: [hook('bad name', 1, 1)] }]),
        ],
      },
      { workloads: [workload('api', -1, [])] },
      { workloads: [workload('api', 1, [{ scheduling: 'sequential', hooks: [hook('a', 1, 0)] }])] },
      { workloads: [workload('api', 1, [{ scheduling: 'sequential', hooks: new Array(1) }])] },
    ]) {
      expect(() => run(input as VeleroRestoreHookBudgetInput)).toThrow(
        /^invalid normalized input$/,
      );
    }
  });
});
