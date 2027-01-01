import { describe, expect, it } from 'vitest';
import {
  PipelineRunHistoryError,
  projectPipelineRunHistory,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import { assessPipelineAttemptCoverage } from '../src/pipeline-attempt-coverage.js';

const SCOPE: PipelineRunScope = {
  repositoryId: 42,
  headSha: 'c'.repeat(40),
};

const CI_WORKFLOW = '.github/workflows/ci.yml';
const DEPLOY_WORKFLOW = '.github/workflows/deploy.yml';
const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const MAX_SAFE_BIGINT = BigInt(MAX_SAFE);

function makeRecord(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    repositoryId: SCOPE.repositoryId,
    headSha: SCOPE.headSha,
    workflowId: CI_WORKFLOW,
    runId: 1001,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

/**
 * Independent BigInt oracle for missing attempt counts from observed records.
 * Computes exact missing totals without relying on Number arithmetic or iterating absent ordinals.
 */
function oracleMissingTotals(projection: PipelineRunHistoryProjection): {
  readonly totalObserved: bigint;
  readonly totalMissing: bigint;
  readonly byWorkflow: ReadonlyMap<string, { observed: bigint; missing: bigint }>;
} {
  let totalObserved = 0n;
  let totalMissing = 0n;
  const byWorkflow = new Map<string, { observed: bigint; missing: bigint }>();

  for (const workflow of projection.workflows) {
    let wfObserved = 0n;
    let wfMissing = 0n;

    for (const run of workflow.runs) {
      const ordinals = [...new Set(run.attempts.map((a) => BigInt(a.attempt)))].sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0,
      );
      let expectedNext = 1n;
      for (const ordinal of ordinals) {
        if (ordinal > expectedNext) {
          wfMissing += ordinal - expectedNext;
        }
        expectedNext = ordinal + 1n;
      }
      wfObserved += BigInt(ordinals.length);
    }

    byWorkflow.set(workflow.workflowId, { observed: wfObserved, missing: wfMissing });
    totalObserved += wfObserved;
    totalMissing += wfMissing;
  }

  return { totalObserved, totalMissing, byWorkflow };
}

function expectSizeLimitFailure(projection: PipelineRunHistoryProjection): void {
  const snapshot = structuredClone(projection);
  let thrown: unknown;
  let returned: unknown = undefined;

  try {
    returned = assessPipelineAttemptCoverage(projection);
  } catch (error) {
    thrown = error;
  }

  expect(returned).toBeUndefined();
  expect(thrown).toBeInstanceOf(PipelineRunHistoryError);
  expect((thrown as PipelineRunHistoryError).reason).toBe('size_limit');
  expect(projection).toEqual(snapshot);
}

describe('assessPipelineAttemptCoverage safe total bounds', () => {
  it('accepts exact Number.MAX_SAFE_INTEGER missing attempts across multiple sparse runs in one workflow', () => {
    // Run 1001: single attempt at 4_503_599_627_370_496 -> 4_503_599_627_370_495 missing
    // Run 1002: single attempt at 4_503_599_627_370_497 -> 4_503_599_627_370_496 missing
    // Total missing: 9_007_199_254_740_991 === Number.MAX_SAFE_INTEGER
    const halfFloor = Math.floor(MAX_SAFE / 2); // 4_503_599_627_370_495
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ runId: 1001, attempt: halfFloor + 1 }),
        makeRecord({ runId: 1002, attempt: halfFloor + 2 }),
      ],
    });

    const oracle = oracleMissingTotals(projection);
    expect(oracle.totalMissing).toBe(MAX_SAFE_BIGINT);

    const report = assessPipelineAttemptCoverage(projection);
    expect(report.observedAttemptCount).toBe(Number(oracle.totalObserved));
    expect(report.missingAttemptCount).toBe(Number(oracle.totalMissing));
    expect(Number.isSafeInteger(report.missingAttemptCount)).toBe(true);
    expect(report.hasAttemptGaps).toBe(true);

    const [workflow] = report.workflows;
    expect(workflow!.observedAttemptCount).toBe(2);
    expect(workflow!.missingAttemptCount).toBe(MAX_SAFE);
    expect(Number.isSafeInteger(workflow!.missingAttemptCount)).toBe(true);
    expect(workflow!.runs[0]!.missingIntervals).toEqual([{ start: 1, end: halfFloor }]);
    expect(workflow!.runs[1]!.missingIntervals).toEqual([{ start: 1, end: halfFloor + 1 }]);
  });

  it('throws size_limit when missing attempts overflow within one workflow', () => {
    // 4_503_599_627_370_496 + 4_503_599_627_370_496 = MAX_SAFE + 1
    const halfFloor = Math.floor(MAX_SAFE / 2);
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ runId: 1001, attempt: halfFloor + 2 }),
        makeRecord({ runId: 1002, attempt: halfFloor + 2 }),
      ],
    });

    const oracle = oracleMissingTotals(projection);
    expect(oracle.totalMissing).toBe(MAX_SAFE_BIGINT + 1n);
    expectSizeLimitFailure(projection);
  });

  it('accepts exact Number.MAX_SAFE_INTEGER missing attempts split across workflows', () => {
    const firstGap = 5_000_000_000_000_000;
    const secondGap = MAX_SAFE - firstGap;
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
      records: [
        makeRecord({ workflowId: CI_WORKFLOW, runId: 1001, attempt: firstGap + 1 }),
        makeRecord({ workflowId: DEPLOY_WORKFLOW, runId: 2001, attempt: secondGap + 1 }),
      ],
    });

    const oracle = oracleMissingTotals(projection);
    expect(oracle.totalMissing).toBe(MAX_SAFE_BIGINT);

    const report = assessPipelineAttemptCoverage(projection);
    expect(report.observedAttemptCount).toBe(Number(oracle.totalObserved));
    expect(report.missingAttemptCount).toBe(Number(oracle.totalMissing));
    expect(Number.isSafeInteger(report.missingAttemptCount)).toBe(true);

    for (const wf of report.workflows) {
      const expected = oracle.byWorkflow.get(wf.workflowId)!;
      expect(wf.observedAttemptCount).toBe(Number(expected.observed));
      expect(wf.missingAttemptCount).toBe(Number(expected.missing));
      expect(Number.isSafeInteger(wf.missingAttemptCount)).toBe(true);
    }
  });

  it('throws size_limit when missing attempts overflow across workflows', () => {
    const firstGap = 5_000_000_000_000_000;
    const secondGap = MAX_SAFE - firstGap + 1;
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
      records: [
        makeRecord({ workflowId: CI_WORKFLOW, runId: 1001, attempt: firstGap + 1 }),
        makeRecord({ workflowId: DEPLOY_WORKFLOW, runId: 2001, attempt: secondGap + 1 }),
      ],
    });

    const oracle = oracleMissingTotals(projection);
    expect(oracle.totalMissing).toBe(MAX_SAFE_BIGINT + 1n);
    expectSizeLimitFailure(projection);
  });

  it('deduplicates replayed rows so exact boundary totals are not inflated into overflow', () => {
    const halfFloor = Math.floor(MAX_SAFE / 2);
    const run1 = makeRecord({ runId: 1001, attempt: halfFloor + 1 });
    const run2 = makeRecord({ runId: 1002, attempt: halfFloor + 2 });

    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [run1, { ...run1 }, run2, { ...run2 }, { ...run2 }],
    });

    expect(projection.deduplicatedCount).toBe(3);

    const oracle = oracleMissingTotals(projection);
    expect(oracle.totalMissing).toBe(MAX_SAFE_BIGINT);

    const report = assessPipelineAttemptCoverage(projection);
    expect(report.observedAttemptCount).toBe(2);
    expect(report.missingAttemptCount).toBe(MAX_SAFE);
  });

  it('produces identical bounded results and compact intervals for reordered records', () => {
    const run1Low = makeRecord({
      workflowId: CI_WORKFLOW,
      runId: 1001,
      attempt: 1_000_000_000_000_001,
      conclusion: 'failure',
    });
    const run1High = makeRecord({
      workflowId: CI_WORKFLOW,
      runId: 1001,
      attempt: 3_000_000_000_000_003,
      conclusion: 'success',
    });
    const run2 = makeRecord({
      workflowId: DEPLOY_WORKFLOW,
      runId: 2001,
      attempt: 2_000_000_000_000_002,
      conclusion: 'timed_out',
    });

    const forward = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
      records: [run1Low, run1High, run2],
    });
    const reversed = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [DEPLOY_WORKFLOW, CI_WORKFLOW],
      records: [run2, run1High, run1Low],
    });

    const oracle = oracleMissingTotals(forward);
    const reportForward = assessPipelineAttemptCoverage(forward);
    const reportReversed = assessPipelineAttemptCoverage(reversed);

    expect(reportForward).toEqual(reportReversed);
    expect(reportForward.observedAttemptCount).toBe(Number(oracle.totalObserved));
    expect(reportForward.missingAttemptCount).toBe(Number(oracle.totalMissing));
    expect(reportForward.workflows[0]!.runs[0]!.missingIntervals).toEqual([
      { start: 1, end: 1_000_000_000_000_000 },
      { start: 1_000_000_000_000_002, end: 3_000_000_000_000_002 },
    ]);
  });

  it('preserves pending attempts and truncated pages at the safe boundary and rejects overflow', () => {
    const firstGap = 4_000_000_000_000_000;
    const exactSecondGap = MAX_SAFE - firstGap;

    const validProjection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
      records: [
        makeRecord({
          workflowId: CI_WORKFLOW,
          runId: 1001,
          attempt: firstGap + 1,
          status: 'in_progress',
          conclusion: null,
        }),
        makeRecord({
          workflowId: DEPLOY_WORKFLOW,
          runId: 2001,
          attempt: exactSecondGap + 1,
          status: 'completed',
          conclusion: 'success',
        }),
      ],
      truncated: true,
    });

    const report = assessPipelineAttemptCoverage(validProjection);
    expect(report.truncated).toBe(true);
    expect(report.status).toBe('incomplete');
    expect(report.hasPendingLatestAttempt).toBe(true);
    expect(report.hasAttemptGaps).toBe(true);
    expect(report.missingAttemptCount).toBe(MAX_SAFE);
    expect(report.workflows[0]!.runs[0]!.state).toBe('pending');
    expect(report.workflows[0]!.runs[0]!.conclusion).toBeNull();

    const overflowProjection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
      records: [
        makeRecord({
          workflowId: CI_WORKFLOW,
          runId: 1001,
          attempt: firstGap + 1,
          status: 'waiting',
          conclusion: null,
        }),
        makeRecord({
          workflowId: DEPLOY_WORKFLOW,
          runId: 2001,
          attempt: exactSecondGap + 2,
          status: 'completed',
          conclusion: 'success',
        }),
      ],
      truncated: true,
    });

    expectSizeLimitFailure(overflowProjection);
  });

  it('reports zero missing attempts for an ordinary complete history matching the oracle', () => {
    const projection = projectPipelineRunHistory({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
      records: [
        makeRecord({ workflowId: CI_WORKFLOW, runId: 1001, attempt: 1, conclusion: 'failure' }),
        makeRecord({ workflowId: CI_WORKFLOW, runId: 1001, attempt: 2, conclusion: 'success' }),
        makeRecord({ workflowId: DEPLOY_WORKFLOW, runId: 2001, attempt: 1, conclusion: 'success' }),
      ],
    });

    const oracle = oracleMissingTotals(projection);
    expect(oracle.totalObserved).toBe(3n);
    expect(oracle.totalMissing).toBe(0n);

    const report = assessPipelineAttemptCoverage(projection);
    expect(report.status).toBe('completed');
    expect(report.truncated).toBe(false);
    expect(report.hasAbsentWorkflows).toBe(false);
    expect(report.hasPendingLatestAttempt).toBe(false);
    expect(report.hasAttemptGaps).toBe(false);
    expect(report.observedAttemptCount).toBe(3);
    expect(report.missingAttemptCount).toBe(0);
  });
});
