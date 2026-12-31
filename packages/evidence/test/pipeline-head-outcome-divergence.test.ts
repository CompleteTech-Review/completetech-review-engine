import { describe, expect, it } from 'vitest';
import { projectPipelineHeadOutcomeDivergence } from '../src/pipeline-head-outcome-divergence.js';
import {
  PipelineRunHistoryError,
  type PipelineRunConclusion,
  type PipelineRunHistoryRecord,
  type PipelineRunHistoryRequest,
} from '../src/pipeline-run-history.js';

const scope = { repositoryId: 42, headSha: 'a'.repeat(40) };
const oldHead = 'b'.repeat(40);
const ci = '.github/workflows/ci.yml';
const deploy = '.github/workflows/deploy.yml';

function record(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    ...scope,
    workflowId: ci,
    runId: 10,
    attempt: 1,
    status: 'completed',
    conclusion: 'failure',
    ...overrides,
  };
}

function project(
  records: readonly PipelineRunHistoryRecord[],
  workflowIds = [ci],
  truncated = false,
) {
  return projectPipelineHeadOutcomeDivergence({ scope, workflowIds, records, truncated });
}

const failure = record();
const retry = record({ attempt: 2, conclusion: 'success' });
const independent = record({ runId: 2 });
const pending = record({ attempt: 3, status: 'in_progress', conclusion: null });

describe('projectPipelineHeadOutcomeDivergence', () => {
  it('attributes only the successful retry and the independent failure on the reviewed head', () => {
    const result = project([
      retry,
      failure,
      independent,
      { ...retry },
      record({ headSha: oldHead, attempt: 3 }),
      record({ workflowId: deploy, conclusion: 'neutral' }),
    ]);
    expect(result).toEqual({
      scope,
      status: 'completed',
      truncated: false,
      evidenceCeiling: 'static_tool',
      deduplicatedCount: 1,
      ignoredOtherHeadCount: 1,
      ignoredUnrelatedWorkflowCount: 1,
      divergentWorkflowIds: [ci],
      workflows: [
        {
          workflowId: ci,
          status: 'completed',
          assessment: 'divergent',
          conclusionGroups: [
            { conclusion: 'failure', runs: [{ runId: 2, attempt: 1 }] },
            { conclusion: 'success', runs: [{ runId: 10, attempt: 2 }] },
          ],
          pendingRuns: [],
        },
      ],
    });
  });

  it('cannot establish a disagreement from retries or replays of one run', () => {
    const result = project([failure, retry, failure, retry]);
    expect(result.deduplicatedCount).toBe(2);
    expect(result.divergentWorkflowIds).toEqual([]);
    expect(result.workflows[0]).toMatchObject({
      assessment: 'inconclusive',
      conclusionGroups: [{ conclusion: 'success', runs: [{ runId: 10, attempt: 2 }] }],
    });
  });

  it('a pending retry displaces all prior conclusions of its run', () => {
    const result = project([pending, independent, retry, failure, pending]);
    expect(result.status).toBe('pending');
    expect(result.divergentWorkflowIds).toEqual([]);
    expect(result.workflows[0]).toEqual({
      workflowId: ci,
      status: 'pending',
      assessment: 'inconclusive',
      conclusionGroups: [{ conclusion: 'failure', runs: [{ runId: 2, attempt: 1 }] }],
      pendingRuns: [{ runId: 10, attempt: 3, status: 'in_progress' }],
    });
  });

  it('keeps every pending status separate without hiding a completed conflict', () => {
    const statuses = ['queued', 'in_progress', 'waiting', 'requested', 'pending'] as const;
    const waiting = statuses.map((status, index) =>
      record({ runId: 20 + index, status, conclusion: null }),
    );
    const result = project([...waiting.reverse(), failure, retry, independent]);
    expect(result.status).toBe('pending');
    expect(result.divergentWorkflowIds).toEqual([ci]);
    expect(result.workflows[0]!.pendingRuns).toEqual(
      statuses.map((status, index) => ({ runId: 20 + index, attempt: 1, status })),
    );
  });

  it('distinguishes all exact conclusions, including different failure outcomes', () => {
    const conclusions: PipelineRunConclusion[] = [
      'action_required',
      'cancelled',
      'failure',
      'neutral',
      'skipped',
      'stale',
      'startup_failure',
      'success',
      'timed_out',
    ];
    const records = conclusions.map((conclusion, index) =>
      record({ conclusion, runId: 50 - index }),
    );
    const result = project(records);
    expect(result.workflows[0]!.conclusionGroups).toEqual(
      conclusions.map((conclusion, index) => ({
        conclusion,
        runs: [{ runId: 50 - index, attempt: 1 }],
      })),
    );
    expect(
      project([failure, record({ runId: 2, conclusion: 'timed_out' })]).divergentWorkflowIds,
    ).toEqual([ci]);
  });

  it('compares runs only within a workflow and lists each divergent workflow once', () => {
    const rows = [
      failure,
      independent,
      record({ workflowId: deploy, runId: 3, conclusion: 'success' }),
      record({ workflowId: deploy, runId: 4, conclusion: 'success' }),
    ];
    const separate = project(rows, [deploy, ci]);
    expect(separate.divergentWorkflowIds).toEqual([]);
    expect(separate.workflows.map(({ assessment }) => assessment)).toEqual([
      'no_observed_divergence',
      'no_observed_divergence',
    ]);
    const both = project([...rows, retry, record({ workflowId: deploy, runId: 5 })], [deploy, ci]);
    expect(both.divergentWorkflowIds).toEqual([ci, deploy]);
  });

  it('orders workflows and supporting runs deterministically across permutations', () => {
    const rows = [
      failure,
      retry,
      independent,
      record({ runId: 12 }),
      record({ workflowId: deploy, runId: 8, conclusion: 'success' }),
      record({ workflowId: deploy, runId: 7, conclusion: 'success' }),
      record({ headSha: oldHead }),
      retry,
    ];
    const result = project(rows, [deploy, ci]);
    expect(result.divergentWorkflowIds).toEqual([ci]);
    expect(result.workflows.map((workflow) => workflow.workflowId)).toEqual([ci, deploy]);
    expect(result.workflows[0]!.conclusionGroups[0]!.runs).toEqual([
      { runId: 2, attempt: 1 },
      { runId: 12, attempt: 1 },
    ]);
    expect(result.workflows[1]!.assessment).toBe('no_observed_divergence');
    for (let i = 0; i < rows.length; i++) {
      const reordered = [...rows.slice(i), ...rows.slice(0, i)].reverse();
      expect(project(reordered, [ci, deploy])).toEqual(result);
    }
  });

  it('leaves absent workflows inconclusive and keeps inventory status separate', () => {
    const missing = project([record({ headSha: oldHead })]);
    expect(missing.status).toBe('missing');
    expect(missing.divergentWorkflowIds).toEqual([]);
    expect(missing.workflows[0]).toEqual({
      workflowId: ci,
      status: 'missing',
      assessment: 'inconclusive',
      conclusionGroups: [],
      pendingRuns: [],
    });
    const partial = project([failure, retry, independent], [ci, deploy]);
    expect(partial.status).toBe('incomplete');
    expect(partial.divergentWorkflowIds).toEqual([ci]);
    expect(partial.workflows[1]).toMatchObject({ status: 'missing', assessment: 'inconclusive' });
  });

  it('withholds divergence on truncated history but retains observed sources', () => {
    const rows = [
      failure,
      retry,
      independent,
      record({ runId: 7, status: 'waiting', conclusion: null }),
    ];
    const result = project(rows, [ci, deploy], true);
    expect(result.truncated).toBe(true);
    expect(result.status).toBe('incomplete');
    expect(result.divergentWorkflowIds).toEqual([]);
    for (const workflow of result.workflows) {
      expect(workflow.status).toBe('incomplete');
      expect(workflow.assessment).toBe('inconclusive');
    }
    const observed = project(rows).workflows[0]!;
    expect(result.workflows[0]!.conclusionGroups).toEqual(observed.conclusionGroups);
    expect(result.workflows[0]!.pendingRuns).toEqual(observed.pendingRuns);
    expect(project([failure, independent], [ci], true).workflows[0]!.assessment).toBe(
      'inconclusive',
    );
  });

  it('uses one snapshot of the record list and truncation flag', () => {
    let listReads = 0;
    let flagReads = 0;
    const result = projectPipelineHeadOutcomeDivergence({
      scope,
      workflowIds: [ci],
      get records() {
        return ++listReads === 1 ? [failure, retry, independent] : [];
      },
      get truncated() {
        return ++flagReads === 1;
      },
    });
    expect(result.truncated).toBe(true);
    expect(result.workflows[0]!.conclusionGroups).toHaveLength(2);
    expect(result.divergentWorkflowIds).toEqual([]);
  });

  it('freezes the result throughout and reads source identities only once', () => {
    let reads = 0;
    const result = project([
      {
        ...retry,
        get runId() {
          return ++reads === 1 ? 10 : 77;
        },
      },
      failure,
      independent,
      record({ ...pending, runId: 4 }),
    ]);
    expect(reads).toBe(1);
    expect(result.workflows[0]!.conclusionGroups[1]!.runs).toEqual([{ runId: 10, attempt: 2 }]);
    function checkFrozen(value: unknown): void {
      if (value && typeof value === 'object') {
        expect(Object.isFrozen(value)).toBe(true);
        for (const child of Object.values(value)) checkFrozen(child);
      }
    }
    checkFrozen(result);
  });
});

describe('history admission', () => {
  const request = { scope, workflowIds: [ci], records: [failure] };
  const longest = 'x'.repeat(256);
  const inventory = [longest, ...Array.from({ length: 63 }, (_, i) => String(i))];
  const atLimit = Array.from({ length: 500 }, () => record({ workflowId: longest }));

  it('accepts the exact workflow, identifier, record and integer limits', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const result = projectPipelineHeadOutcomeDivergence({
      scope: { ...scope, repositoryId: max },
      workflowIds: inventory,
      records: atLimit.map((row) => ({ ...row, repositoryId: max, runId: max, attempt: max })),
    });
    expect(result.workflows).toHaveLength(64);
    expect(result.deduplicatedCount).toBe(499);
    expect(result.workflows[63]!.conclusionGroups).toEqual([
      { conclusion: 'failure', runs: [{ runId: max, attempt: max }] },
    ]);
  });

  it('enforces raw limits before replay or head filtering', () => {
    expect(() => project([...atLimit, record({ headSha: oldHead })], inventory)).toThrowError(
      new PipelineRunHistoryError('size_limit'),
    );
    expect(() => project([], [...inventory, ci])).toThrowError(
      new PipelineRunHistoryError('invalid_input'),
    );
    expect(() => project([], [longest + 'x'])).toThrowError(
      new PipelineRunHistoryError('invalid_input'),
    );
  });

  it('rejects invalid scope even for stale or unrelated records', () => {
    for (const badScope of [
      { ...scope, repositoryId: 0 },
      { ...scope, headSha: 'A'.repeat(40) },
      { ...scope, headSha: scope.headSha.slice(1) },
    ]) {
      expect(() =>
        projectPipelineHeadOutcomeDivergence({ ...request, scope: badScope }),
      ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
    }
    expect(() =>
      project([failure, record({ repositoryId: 43, headSha: oldHead, workflowId: deploy })]),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));
  });

  it('rejects malformed requests and validates rows before filtering', () => {
    for (const input of [
      null,
      [],
      { ...request, records: null },
      { ...request, truncated: 'false' },
      ...[[], [ci, ci], [' '], ['bad\nname'], ['\ud800']].map((workflowIds) => ({
        ...request,
        workflowIds,
      })),
      ...[
        { runId: 0 },
        { attempt: -1 },
        { runId: 1.25 },
        { attempt: Number.MAX_SAFE_INTEGER + 1 },
        { workflowId: longest + 'x' },
        { status: 'unknown' },
        { conclusion: 'passed' },
        { headSha: oldHead, conclusion: null },
        { workflowId: deploy, status: 'queued' },
      ].map((patch) => ({ ...request, records: [failure, { ...independent, ...patch }] })),
    ]) {
      expect(() =>
        projectPipelineHeadOutcomeDivergence(input as PipelineRunHistoryRequest),
      ).toThrowError(new PipelineRunHistoryError('invalid_input'));
    }
  });

  it('rejects contradictory replay and reuse of a run across expected workflows', () => {
    for (const conflict of [
      record({ conclusion: 'success' }),
      record({ status: 'queued', conclusion: null }),
      record({ workflowId: deploy, attempt: 2 }),
    ]) {
      expect(() => project([failure, conflict], [ci, deploy])).toThrowError(
        new PipelineRunHistoryError('conflicting_duplicate'),
      );
    }
  });
});
