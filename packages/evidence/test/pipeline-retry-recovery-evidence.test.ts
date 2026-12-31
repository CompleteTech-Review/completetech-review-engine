import { describe, expect, it } from 'vitest';
import {
  PIPELINE_RUN_HISTORY_MAX_RECORDS,
  PIPELINE_RUN_HISTORY_MAX_WORKFLOWS,
  PipelineRunHistoryError,
  type PipelineRunConclusion,
  type PipelineRunHistoryRecord,
  type PipelineRunHistoryRequest,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';
import { assessPipelineRetryRecoveryEvidence } from '../src/pipeline-retry-recovery-evidence.js';

const SCOPE: PipelineRunScope = {
  repositoryId: 42,
  headSha: 'a'.repeat(40),
};

const OTHER_HEAD = 'b'.repeat(40);
const CI_WORKFLOW = '.github/workflows/ci.yml';
const DEPLOY_WORKFLOW = '.github/workflows/deploy.yml';
const RELEASE_WORKFLOW = '.github/workflows/release.yml';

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

describe('assessPipelineRetryRecoveryEvidence', () => {
  it.each<PipelineRunConclusion>(['failure', 'timed_out', 'startup_failure'])(
    'confirms immediate recovery from %s to success with observed attempt numbers',
    (failureConclusion) => {
      const report = assessPipelineRetryRecoveryEvidence({
        scope: SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: [
          makeRecord({ attempt: 1, status: 'completed', conclusion: failureConclusion }),
          makeRecord({ attempt: 2, status: 'completed', conclusion: 'success' }),
        ],
      });

      expect(report.status).toBe('completed');
      expect(report.truncated).toBe(false);
      expect(report.maskedWorkflowIds).toEqual([CI_WORKFLOW]);
      expect(report.hasConfirmedRecovery).toBe(true);
      expect(report.hasAttemptGaps).toBe(false);
      expect(report.hasPendingLatestAttempt).toBe(false);
      expect(report.hasAbsentWorkflows).toBe(false);

      const [workflow] = report.workflows;
      expect(workflow!.status).toBe('completed');
      expect(workflow!.hasConfirmedRecovery).toBe(true);
      expect(workflow!.immediateRecoveryRunCount).toBe(1);
      expect(workflow!.missingHistoryRecoveryRunCount).toBe(0);
      expect(workflow!.nonFailureInterveningRecoveryRunCount).toBe(0);

      const [run] = workflow!.runs;
      expect(run).toEqual({
        workflowId: CI_WORKFLOW,
        runId: 1001,
        state: 'completed',
        conclusion: 'success',
        latestAttempt: { attempt: 2, status: 'completed', conclusion: 'success' },
        observedAttemptNumbers: [1, 2],
        observedAttemptCount: 2,
        highestObservedAttempt: 2,
        missingIntervals: [],
        missingAttemptCount: 0,
        hasAttemptGaps: false,
        earlierFailedAttemptNumbers: [1],
        earlierFailedAttempts: [{ attempt: 1, status: 'completed', conclusion: failureConclusion }],
        hasEarlierFailure: true,
        confirmedRecovery: true,
        recoveryKind: 'immediate_recovery',
        lastFailedAttemptNumber: 1,
        recoveryAttemptNumber: 2,
        interveningNonFailureAttemptNumbers: [],
        missingIntervalsBetween: [],
        hasMissingHistoryBetween: false,
      });

      expect(Object.isFrozen(report)).toBe(true);
      expect(Object.isFrozen(report.maskedWorkflowIds)).toBe(true);
      expect(Object.isFrozen(report.workflows)).toBe(true);
      expect(Object.isFrozen(workflow!.runs)).toBe(true);
      expect(Object.isFrozen(workflow!.confirmedRecoveryRuns)).toBe(true);
      expect(Object.isFrozen(run!.observedAttemptNumbers)).toBe(true);
      expect(Object.isFrozen(run!.earlierFailedAttemptNumbers)).toBe(true);
      expect(Object.isFrozen(run!.earlierFailedAttempts)).toBe(true);
      expect(Object.isFrozen(run!.earlierFailedAttempts[0])).toBe(true);
      expect(Object.isFrozen(run!.missingIntervalsBetween)).toBe(true);
      expect(Object.isFrozen(run!.interveningNonFailureAttemptNumbers)).toBe(true);
    },
  );

  it('distinguishes recovery separated by missing ordinals from immediate recovery', () => {
    const report = assessPipelineRetryRecoveryEvidence({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 4, status: 'completed', conclusion: 'success' }),
      ],
    });

    expect(report.status).toBe('completed');
    expect(report.maskedWorkflowIds).toEqual([CI_WORKFLOW]);
    expect(report.hasAttemptGaps).toBe(true);

    const [workflow] = report.workflows;
    expect(workflow!.immediateRecoveryRunCount).toBe(0);
    expect(workflow!.missingHistoryRecoveryRunCount).toBe(1);

    const [run] = workflow!.runs;
    expect(run!.confirmedRecovery).toBe(true);
    expect(run!.recoveryKind).toBe('recovery_after_missing_history');
    expect(run!.observedAttemptNumbers).toEqual([1, 4]);
    expect(run!.earlierFailedAttemptNumbers).toEqual([1]);
    expect(run!.lastFailedAttemptNumber).toBe(1);
    expect(run!.recoveryAttemptNumber).toBe(4);
    expect(run!.hasMissingHistoryBetween).toBe(true);
    expect(run!.missingIntervalsBetween).toEqual([{ start: 2, end: 3 }]);
    expect(run!.missingIntervals).toEqual([{ start: 2, end: 3 }]);
    expect(run!.conclusion).toBe('success');
  });

  it('handles intervening failures and produces identical output for reordered history', () => {
    const ordered = assessPipelineRetryRecoveryEvidence({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 2, status: 'completed', conclusion: 'timed_out' }),
        makeRecord({ attempt: 3, status: 'completed', conclusion: 'startup_failure' }),
        makeRecord({ attempt: 4, status: 'completed', conclusion: 'success' }),
      ],
    });

    const reordered = assessPipelineRetryRecoveryEvidence({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ attempt: 4, status: 'completed', conclusion: 'success' }),
        makeRecord({ attempt: 2, status: 'completed', conclusion: 'timed_out' }),
        makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 3, status: 'completed', conclusion: 'startup_failure' }),
      ],
    });

    expect(reordered).toEqual(ordered);
    const [run] = ordered.workflows[0]!.runs;
    expect(run!.confirmedRecovery).toBe(true);
    expect(run!.recoveryKind).toBe('immediate_recovery');
    expect(run!.observedAttemptNumbers).toEqual([1, 2, 3, 4]);
    expect(run!.earlierFailedAttemptNumbers).toEqual([1, 2, 3]);
    expect(run!.lastFailedAttemptNumber).toBe(3);
    expect(run!.recoveryAttemptNumber).toBe(4);
    expect(run!.hasMissingHistoryBetween).toBe(false);
    expect(run!.missingIntervalsBetween).toEqual([]);
  });

  it('reports immediate recovery between the latest failure and success while preserving earlier gaps', () => {
    const report = assessPipelineRetryRecoveryEvidence({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 3, status: 'completed', conclusion: 'startup_failure' }),
        makeRecord({ attempt: 4, status: 'completed', conclusion: 'success' }),
      ],
    });

    const [run] = report.workflows[0]!.runs;
    expect(run!.confirmedRecovery).toBe(true);
    expect(run!.recoveryKind).toBe('immediate_recovery');
    expect(run!.observedAttemptNumbers).toEqual([1, 3, 4]);
    expect(run!.earlierFailedAttemptNumbers).toEqual([1, 3]);
    expect(run!.lastFailedAttemptNumber).toBe(3);
    expect(run!.recoveryAttemptNumber).toBe(4);
    expect(run!.hasAttemptGaps).toBe(true);
    expect(run!.missingIntervals).toEqual([{ start: 2, end: 2 }]);
    expect(run!.hasMissingHistoryBetween).toBe(false);
    expect(run!.missingIntervalsBetween).toEqual([]);
  });

  it('tracks two independent runs of one workflow without mixing attempts across runs', () => {
    const report = assessPipelineRetryRecoveryEvidence({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ runId: 1001, attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ runId: 1001, attempt: 2, status: 'completed', conclusion: 'success' }),
        makeRecord({ runId: 1002, attempt: 1, status: 'completed', conclusion: 'timed_out' }),
        makeRecord({ runId: 1002, attempt: 3, status: 'completed', conclusion: 'success' }),
      ],
    });

    expect(report.status).toBe('completed');
    expect(report.maskedWorkflowIds).toEqual([CI_WORKFLOW]);
    const [workflow] = report.workflows;
    expect(workflow!.runs).toHaveLength(2);
    expect(workflow!.confirmedRecoveryRuns).toHaveLength(2);
    expect(workflow!.immediateRecoveryRunCount).toBe(1);
    expect(workflow!.missingHistoryRecoveryRunCount).toBe(1);

    const [run1, run2] = workflow!.runs;
    expect(run1!.runId).toBe(1001);
    expect(run1!.recoveryKind).toBe('immediate_recovery');
    expect(run1!.observedAttemptNumbers).toEqual([1, 2]);
    expect(run1!.hasAttemptGaps).toBe(false);

    expect(run2!.runId).toBe(1002);
    expect(run2!.recoveryKind).toBe('recovery_after_missing_history');
    expect(run2!.observedAttemptNumbers).toEqual([1, 3]);
    expect(run2!.missingIntervalsBetween).toEqual([{ start: 2, end: 2 }]);
    expect(run2!.hasAttemptGaps).toBe(true);
  });

  it('keeps a later pending attempt separate from confirmed recovery', () => {
    const report = assessPipelineRetryRecoveryEvidence({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 2, status: 'completed', conclusion: 'success' }),
        makeRecord({ attempt: 3, status: 'in_progress', conclusion: null }),
      ],
    });

    expect(report.status).toBe('pending');
    expect(report.hasPendingLatestAttempt).toBe(true);
    expect(report.hasConfirmedRecovery).toBe(false);
    expect(report.maskedWorkflowIds).toEqual([]);

    const [run] = report.workflows[0]!.runs;
    expect(run!.state).toBe('pending');
    expect(run!.conclusion).toBeNull();
    expect(run!.hasEarlierFailure).toBe(true);
    expect(run!.earlierFailedAttemptNumbers).toEqual([1]);
    expect(run!.confirmedRecovery).toBe(false);
    expect(run!.recoveryKind).toBe('pending');
    expect(run!.recoveryAttemptNumber).toBeNull();
  });

  it('keeps truncated inventory separate from confirmed recovery', () => {
    const report = assessPipelineRetryRecoveryEvidence({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 2, status: 'completed', conclusion: 'success' }),
      ],
      truncated: true,
    });

    expect(report.status).toBe('incomplete');
    expect(report.truncated).toBe(true);
    expect(report.hasConfirmedRecovery).toBe(false);
    expect(report.maskedWorkflowIds).toEqual([]);

    const [run] = report.workflows[0]!.runs;
    expect(run!.state).toBe('completed');
    expect(run!.conclusion).toBe('success');
    expect(run!.hasEarlierFailure).toBe(true);
    expect(run!.earlierFailedAttemptNumbers).toEqual([1]);
    expect(run!.confirmedRecovery).toBe(false);
    expect(run!.recoveryKind).toBe('truncated');
    expect(run!.recoveryAttemptNumber).toBeNull();
  });

  it.each<PipelineRunConclusion>(['cancelled', 'neutral', 'skipped', 'action_required', 'stale'])(
    'does not treat earlier %s before success or latest non-failure after failure as confirmed recovery',
    (nonFailureConclusion) => {
      const priorOnly = assessPipelineRetryRecoveryEvidence({
        scope: SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: [
          makeRecord({ attempt: 1, status: 'completed', conclusion: nonFailureConclusion }),
          makeRecord({ attempt: 2, status: 'completed', conclusion: 'success' }),
        ],
      });

      expect(priorOnly.hasConfirmedRecovery).toBe(false);
      expect(priorOnly.maskedWorkflowIds).toEqual([]);
      expect(priorOnly.workflows[0]!.runs[0]!.hasEarlierFailure).toBe(false);
      expect(priorOnly.workflows[0]!.runs[0]!.confirmedRecovery).toBe(false);
      expect(priorOnly.workflows[0]!.runs[0]!.recoveryKind).toBe('no_prior_failure');

      const latestNonFailure = assessPipelineRetryRecoveryEvidence({
        scope: SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: [
          makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
          makeRecord({ attempt: 2, status: 'completed', conclusion: nonFailureConclusion }),
        ],
      });

      expect(latestNonFailure.hasConfirmedRecovery).toBe(false);
      expect(latestNonFailure.maskedWorkflowIds).toEqual([]);
      const [run] = latestNonFailure.workflows[0]!.runs;
      expect(run!.conclusion).toBe(nonFailureConclusion);
      expect(run!.hasEarlierFailure).toBe(true);
      expect(run!.confirmedRecovery).toBe(false);
      expect(run!.recoveryKind).toBe('non_failure_latest');
    },
  );

  it('distinguishes an intervening non-failure attempt between failure and success', () => {
    const report = assessPipelineRetryRecoveryEvidence({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 2, status: 'completed', conclusion: 'cancelled' }),
        makeRecord({ attempt: 3, status: 'completed', conclusion: 'success' }),
      ],
    });

    const [workflow] = report.workflows;
    expect(workflow!.immediateRecoveryRunCount).toBe(0);
    expect(workflow!.missingHistoryRecoveryRunCount).toBe(0);
    expect(workflow!.nonFailureInterveningRecoveryRunCount).toBe(1);

    const [run] = workflow!.runs;
    expect(run!.confirmedRecovery).toBe(true);
    expect(run!.recoveryKind).toBe('recovery_after_non_failure');
    expect(run!.earlierFailedAttemptNumbers).toEqual([1]);
    expect(run!.interveningNonFailureAttemptNumbers).toEqual([2]);
    expect(run!.hasMissingHistoryBetween).toBe(false);
    expect(run!.missingIntervalsBetween).toEqual([]);
  });

  it('deduplicates exact duplicate rows without double counting and rejects conflicts', () => {
    const failRow = makeRecord({ attempt: 1, status: 'completed', conclusion: 'failure' });
    const passRow = makeRecord({ attempt: 2, status: 'completed', conclusion: 'success' });

    const report = assessPipelineRetryRecoveryEvidence({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [failRow, { ...failRow }, passRow, { ...passRow }],
    });

    expect(report.deduplicatedCount).toBe(2);
    const [run] = report.workflows[0]!.runs;
    expect(run!.observedAttemptCount).toBe(2);
    expect(run!.observedAttemptNumbers).toEqual([1, 2]);
    expect(run!.earlierFailedAttemptNumbers).toEqual([1]);
    expect(run!.confirmedRecovery).toBe(true);
    expect(run!.recoveryKind).toBe('immediate_recovery');

    expect(() =>
      assessPipelineRetryRecoveryEvidence({
        scope: SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: [failRow, makeRecord({ attempt: 1, status: 'completed', conclusion: 'success' })],
      }),
    ).toThrowError(new PipelineRunHistoryError('conflicting_duplicate'));
  });

  it('ignores other heads and unrelated workflows while preserving absent workflow visibility', () => {
    const report = assessPipelineRetryRecoveryEvidence({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, DEPLOY_WORKFLOW],
      records: [
        makeRecord({ headSha: OTHER_HEAD, attempt: 1, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: 2, status: 'completed', conclusion: 'success' }),
        makeRecord({
          workflowId: RELEASE_WORKFLOW,
          runId: 2001,
          attempt: 1,
          status: 'completed',
          conclusion: 'failure',
        }),
      ],
    });

    expect(report.status).toBe('incomplete');
    expect(report.ignoredOtherHeadCount).toBe(1);
    expect(report.ignoredUnrelatedWorkflowCount).toBe(1);
    expect(report.hasAbsentWorkflows).toBe(true);
    expect(report.hasConfirmedRecovery).toBe(false);
    expect(report.maskedWorkflowIds).toEqual([]);

    const ci = report.workflows.find((w) => w.workflowId === CI_WORKFLOW)!;
    const deploy = report.workflows.find((w) => w.workflowId === DEPLOY_WORKFLOW)!;
    expect(ci.runs[0]!.hasAttemptGaps).toBe(true);
    expect(ci.runs[0]!.missingIntervals).toEqual([{ start: 1, end: 1 }]);
    expect(ci.runs[0]!.hasEarlierFailure).toBe(false);
    expect(deploy.absent).toBe(true);
    expect(deploy.runs).toEqual([]);
  });

  it('handles huge safe attempt ordinals without iterating across missing ranges', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const report = assessPipelineRetryRecoveryEvidence({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ attempt: maxSafe - 2, status: 'completed', conclusion: 'failure' }),
        makeRecord({ attempt: maxSafe, status: 'completed', conclusion: 'success' }),
      ],
    });

    const [run] = report.workflows[0]!.runs;
    expect(run!.confirmedRecovery).toBe(true);
    expect(run!.recoveryKind).toBe('recovery_after_missing_history');
    expect(run!.missingIntervals).toEqual([
      { start: 1, end: maxSafe - 3 },
      { start: maxSafe - 1, end: maxSafe - 1 },
    ]);
    expect(run!.missingIntervalsBetween).toEqual([{ start: maxSafe - 1, end: maxSafe - 1 }]);
    expect(run!.hasMissingHistoryBetween).toBe(true);
  });

  it('preserves scope validation and input limits from pipeline-run-history', () => {
    expect(() =>
      assessPipelineRetryRecoveryEvidence(null as unknown as PipelineRunHistoryRequest),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));

    expect(() =>
      assessPipelineRetryRecoveryEvidence({
        scope: SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: [makeRecord({ repositoryId: 999 })],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_scope'));

    const tooManyRecords = Array.from({ length: PIPELINE_RUN_HISTORY_MAX_RECORDS + 1 }, (_, i) =>
      makeRecord({ runId: i + 1, attempt: 1 }),
    );
    expect(() =>
      assessPipelineRetryRecoveryEvidence({
        scope: SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: tooManyRecords,
      }),
    ).toThrowError(new PipelineRunHistoryError('size_limit'));

    const tooManyWorkflows = Array.from(
      { length: PIPELINE_RUN_HISTORY_MAX_WORKFLOWS + 1 },
      (_, i) => `.github/workflows/wf-${i}.yml`,
    );
    expect(() =>
      assessPipelineRetryRecoveryEvidence({
        scope: SCOPE,
        workflowIds: tooManyWorkflows,
        records: [],
      }),
    ).toThrowError(new PipelineRunHistoryError('invalid_input'));
  });
});
