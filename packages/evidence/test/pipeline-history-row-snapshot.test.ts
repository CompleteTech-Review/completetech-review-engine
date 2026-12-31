import { describe, expect, it } from 'vitest';
import {
  projectPipelineRunHistory,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';

const SCOPE: PipelineRunScope = {
  repositoryId: 42,
  headSha: 'a'.repeat(40),
};
const CI = '.github/workflows/ci.yml';
const DEPLOY = '.github/workflows/deploy.yml';

function record(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    ...SCOPE,
    workflowId: CI,
    runId: 101,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function changingRecord(): PipelineRunHistoryRecord {
  const values: Record<string, unknown> = {
    ...record({ attempt: 2 }),
    workflowId: CI,
    runId: 101,
    attempt: 2,
  };
  const reads = new Map<string, number>();
  return new Proxy(values, {
    get(target, property, receiver) {
      if (typeof property !== 'string' || !(property in target))
        return Reflect.get(target, property, receiver);
      const count = reads.get(property) ?? 0;
      reads.set(property, count + 1);
      if (property === 'workflowId' && count > 0) return DEPLOY;
      if (property === 'runId' && count > 0) return 202;
      if (property === 'attempt' && count > 0) return 9;
      return Reflect.get(target, property, receiver);
    },
  }) as unknown as PipelineRunHistoryRecord;
}

describe('projectPipelineRunHistory row snapshots', () => {
  it('uses one captured set of record scalars for validation, grouping, and latest attempt', () => {
    const changing = changingRecord();
    const plain = record({ attempt: 2 });
    const projected = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI, DEPLOY],
      records: [record({ attempt: 1 }), changing],
    });
    const expected = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI, DEPLOY],
      records: [record({ attempt: 1 }), plain],
    });

    expect(projected).toEqual(expected);
    expect(projected.workflows.map(({ workflowId, runs }) => [workflowId, runs.length])).toEqual([
      [CI, 1],
      [DEPLOY, 0],
    ]);
    expect(projected.workflows[0]!.runs[0]!.latestAttempt.attempt).toBe(2);
    expect(Object.isFrozen(projected.workflows[0]!.runs[0]!.attempts)).toBe(true);
  });

  it('snapshots repository and head once and counts stale and unrelated rows from that snapshot', () => {
    const values = record({ headSha: 'b'.repeat(40), workflowId: DEPLOY });
    const reads = new Map<string, number>();
    const changing = new Proxy(values, {
      get(target, property, receiver) {
        if (property === 'repositoryId' || property === 'headSha') {
          const name = String(property);
          const count = reads.get(name) ?? 0;
          reads.set(name, count + 1);
          if (count > 0) return property === 'headSha' ? SCOPE.headSha : 999;
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const projected = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI],
      records: [changing],
    });

    expect(projected.ignoredOtherHeadCount).toBe(1);
    expect(projected.ignoredUnrelatedWorkflowCount).toBe(0);
    expect(reads).toEqual(
      new Map([
        ['repositoryId', 1],
        ['headSha', 1],
      ]),
    );
  });

  it('validates stale and unrelated status/conclusion pairs before excluding them', () => {
    for (const row of [
      record({ headSha: 'b'.repeat(40), status: 'completed', conclusion: null }),
      record({ workflowId: DEPLOY, status: 'queued', conclusion: 'success' }),
    ]) {
      expect(() =>
        projectPipelineRunHistory({ scope: SCOPE, workflowIds: [CI], records: [row] }),
      ).toThrowError('Pipeline run history invalid_input');
    }
  });

  it('preserves exact replay counts and frozen ordering with reused objects', () => {
    const reused = record({ attempt: 2 });
    const projected = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI],
      records: [reused, record({ attempt: 1 }), reused],
    });

    expect(projected.deduplicatedCount).toBe(1);
    expect(projected.workflows[0]!.runs[0]!.attempts.map(({ attempt }) => attempt)).toEqual([1, 2]);
    expect(Object.isFrozen(projected.workflows[0]!.runs)).toBe(true);
    expect(Object.isFrozen(projected.workflows[0]!.runs[0]!.attempts)).toBe(true);
  });
});
