import { describe, expect, it } from 'vitest';
import {
  PIPELINE_CANCEL_REPLACEMENT_MAX_CHAIN_LENGTH,
  PIPELINE_CANCEL_REPLACEMENT_MAX_LINKS,
  assessPipelineCancelReplacements,
  type PipelineRunReplacementLink,
} from '../src/pipeline-cancel-replacement.js';
import {
  PipelineRunHistoryError,
  type PipelineRunHistoryRecord,
  type PipelineRunScope,
} from '../src/pipeline-run-history.js';

const REPOSITORY_ID = 42;
const HEAD_SHA = 'a'.repeat(40);
const OTHER_HEAD_SHA = 'b'.repeat(40);
const SCOPE: PipelineRunScope = { repositoryId: REPOSITORY_ID, headSha: HEAD_SHA };

const CI_WORKFLOW = '.github/workflows/ci.yml';
const SECURITY_WORKFLOW = '.github/workflows/security.yml';
const UNRELATED_WORKFLOW = '.github/workflows/docs.yml';

function makeRecord(overrides: Partial<PipelineRunHistoryRecord> = {}): PipelineRunHistoryRecord {
  return {
    repositoryId: REPOSITORY_ID,
    headSha: HEAD_SHA,
    workflowId: CI_WORKFLOW,
    runId: 100,
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function makeLink(overrides: Partial<PipelineRunReplacementLink> = {}): PipelineRunReplacementLink {
  return {
    repositoryId: REPOSITORY_ID,
    headSha: HEAD_SHA,
    workflowId: CI_WORKFLOW,
    replacedRunId: 100,
    replacementRunId: 200,
    ...overrides,
  };
}

describe('assessPipelineCancelReplacements', () => {
  it('follows a chain of cancellations to a completed successful replacement without assuming numeric order', () => {
    const result = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, SECURITY_WORKFLOW],
      records: [
        makeRecord({ runId: 500, conclusion: 'cancelled' }),
        makeRecord({ runId: 300, conclusion: 'cancelled' }),
        makeRecord({ runId: 100, conclusion: 'success' }),
        makeRecord({ workflowId: SECURITY_WORKFLOW, runId: 200, conclusion: 'success' }),
      ],
      replacementLinks: [
        makeLink({ replacedRunId: 500, replacementRunId: 300 }),
        makeLink({ replacedRunId: 300, replacementRunId: 100 }),
      ],
    });

    expect(result.evidenceMode).toBe('static_context');
    expect(result.status).toBe('clear');
    expect(result.unreplacedWorkflowIds).toEqual([]);
    expect(result.unresolvedWorkflowIds).toEqual([]);

    const ci = result.workflows.find((w) => w.workflowId === CI_WORKFLOW)!;
    expect(ci.status).toBe('replaced');
    expect(ci.hasUnreplacedCancellation).toBe(false);
    expect(ci.hasUnresolvedCancellation).toBe(false);
    expect(ci.cancelledRuns).toEqual([
      {
        workflowId: CI_WORKFLOW,
        runId: 300,
        latestAttempt: { attempt: 1, status: 'completed', conclusion: 'cancelled' },
        outcome: 'completed_success',
        unresolvedReason: null,
        chainRunIds: [300, 100],
        terminalRun: {
          workflowId: CI_WORKFLOW,
          runId: 100,
          state: 'completed',
          conclusion: 'success',
          latestAttempt: { attempt: 1, status: 'completed', conclusion: 'success' },
        },
      },
      {
        workflowId: CI_WORKFLOW,
        runId: 500,
        latestAttempt: { attempt: 1, status: 'completed', conclusion: 'cancelled' },
        outcome: 'completed_success',
        unresolvedReason: null,
        chainRunIds: [500, 300, 100],
        terminalRun: {
          workflowId: CI_WORKFLOW,
          runId: 100,
          state: 'completed',
          conclusion: 'success',
          latestAttempt: { attempt: 1, status: 'completed', conclusion: 'success' },
        },
      },
    ]);
  });

  it('does not treat a successful unrelated run as replacing a cancelled run', () => {
    const result = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ runId: 100, conclusion: 'cancelled' }),
        makeRecord({ runId: 999, conclusion: 'success' }),
      ],
      replacementLinks: [],
    });

    expect(result.status).toBe('unreplaced');
    expect(result.unreplacedWorkflowIds).toEqual([CI_WORKFLOW]);
    expect(result.unresolvedWorkflowIds).toEqual([]);
    expect(result.workflows[0]!.cancelledRuns).toEqual([
      {
        workflowId: CI_WORKFLOW,
        runId: 100,
        latestAttempt: { attempt: 1, status: 'completed', conclusion: 'cancelled' },
        outcome: 'no_known_successor',
        unresolvedReason: null,
        chainRunIds: [100],
        terminalRun: null,
      },
    ]);
  });

  it('distinguishes unsuccessful terminal replacement and pending successor', () => {
    const result = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, SECURITY_WORKFLOW],
      records: [
        makeRecord({ workflowId: CI_WORKFLOW, runId: 10, conclusion: 'cancelled' }),
        makeRecord({ workflowId: CI_WORKFLOW, runId: 20, conclusion: 'failure' }),
        makeRecord({ workflowId: SECURITY_WORKFLOW, runId: 30, conclusion: 'cancelled' }),
        makeRecord({
          workflowId: SECURITY_WORKFLOW,
          runId: 40,
          status: 'in_progress',
          conclusion: null,
        }),
      ],
      replacementLinks: [
        makeLink({ workflowId: CI_WORKFLOW, replacedRunId: 10, replacementRunId: 20 }),
        makeLink({ workflowId: SECURITY_WORKFLOW, replacedRunId: 30, replacementRunId: 40 }),
      ],
    });

    expect(result.status).toBe('unreplaced');
    expect(result.unreplacedWorkflowIds).toEqual([CI_WORKFLOW, SECURITY_WORKFLOW]);

    const ci = result.workflows.find((w) => w.workflowId === CI_WORKFLOW)!;
    expect(ci.cancelledRuns[0]!.outcome).toBe('completed_unsuccessful');
    expect(ci.cancelledRuns[0]!.terminalRun?.conclusion).toBe('failure');

    const security = result.workflows.find((w) => w.workflowId === SECURITY_WORKFLOW)!;
    expect(security.cancelledRuns[0]!.outcome).toBe('pending_successor');
    expect(security.cancelledRuns[0]!.terminalRun?.state).toBe('pending');
  });

  it('classifies a chain ending in another cancelled run without merging distinct runs', () => {
    const result = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ runId: 10, conclusion: 'cancelled' }),
        makeRecord({ runId: 20, conclusion: 'cancelled' }),
      ],
      replacementLinks: [makeLink({ replacedRunId: 10, replacementRunId: 20 })],
    });

    expect(result.status).toBe('unreplaced');
    expect(result.unreplacedWorkflowIds).toEqual([CI_WORKFLOW]);

    const cancelledRuns = result.workflows[0]!.cancelledRuns;
    expect(cancelledRuns.map((entry) => [entry.runId, entry.outcome, entry.chainRunIds])).toEqual([
      [10, 'completed_unsuccessful', [10, 20]],
      [20, 'no_known_successor', [20]],
    ]);
  });

  it('uses the latest attempt of the replacement run without merging retries across runs', () => {
    const recovered = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ runId: 10, attempt: 1, conclusion: 'cancelled' }),
        makeRecord({ runId: 20, attempt: 1, conclusion: 'failure' }),
        makeRecord({ runId: 20, attempt: 2, conclusion: 'success' }),
      ],
      replacementLinks: [makeLink({ replacedRunId: 10, replacementRunId: 20 })],
    });

    expect(recovered.status).toBe('clear');
    expect(recovered.workflows[0]!.cancelledRuns[0]).toMatchObject({
      runId: 10,
      outcome: 'completed_success',
      terminalRun: {
        runId: 20,
        conclusion: 'success',
        latestAttempt: { attempt: 2, status: 'completed', conclusion: 'success' },
      },
    });

    const regressed = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ runId: 10, attempt: 1, conclusion: 'cancelled' }),
        makeRecord({ runId: 20, attempt: 1, conclusion: 'success' }),
        makeRecord({ runId: 20, attempt: 2, conclusion: 'timed_out' }),
      ],
      replacementLinks: [makeLink({ replacedRunId: 10, replacementRunId: 20 })],
    });

    expect(regressed.status).toBe('unreplaced');
    expect(regressed.workflows[0]!.cancelledRuns[0]).toMatchObject({
      runId: 10,
      outcome: 'completed_unsuccessful',
      terminalRun: {
        runId: 20,
        conclusion: 'timed_out',
        latestAttempt: { attempt: 2, status: 'completed', conclusion: 'timed_out' },
      },
    });
  });

  it('does not treat a retried cancelled run itself as needing replacement once its latest attempt succeeds', () => {
    const result = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ runId: 10, attempt: 1, conclusion: 'cancelled' }),
        makeRecord({ runId: 10, attempt: 2, conclusion: 'success' }),
      ],
    });

    expect(result.status).toBe('clear');
    expect(result.workflows[0]!.status).toBe('no_cancellations');
    expect(result.workflows[0]!.cancelledRuns).toEqual([]);
  });

  it('reports dangling links (including cross-workflow targets) as unresolved', () => {
    const result = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, SECURITY_WORKFLOW],
      records: [
        makeRecord({ workflowId: CI_WORKFLOW, runId: 10, conclusion: 'cancelled' }),
        makeRecord({ workflowId: SECURITY_WORKFLOW, runId: 20, conclusion: 'success' }),
      ],
      replacementLinks: [
        makeLink({ workflowId: CI_WORKFLOW, replacedRunId: 10, replacementRunId: 20 }),
      ],
    });

    expect(result.status).toBe('unresolved');
    expect(result.unresolvedWorkflowIds).toEqual([CI_WORKFLOW]);
    expect(result.workflows.find((w) => w.workflowId === CI_WORKFLOW)!.cancelledRuns[0]).toEqual({
      workflowId: CI_WORKFLOW,
      runId: 10,
      latestAttempt: { attempt: 1, status: 'completed', conclusion: 'cancelled' },
      outcome: 'unresolved',
      unresolvedReason: 'dangling_link',
      chainRunIds: [10],
      terminalRun: null,
    });
  });

  it('reports forks as unresolved without choosing an arbitrary successor', () => {
    const result = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ runId: 10, conclusion: 'cancelled' }),
        makeRecord({ runId: 20, conclusion: 'success' }),
        makeRecord({ runId: 30, conclusion: 'failure' }),
      ],
      replacementLinks: [
        makeLink({ replacedRunId: 10, replacementRunId: 20 }),
        makeLink({ replacedRunId: 10, replacementRunId: 30 }),
      ],
    });

    expect(result.status).toBe('unresolved');
    expect(result.unresolvedWorkflowIds).toEqual([CI_WORKFLOW]);
    expect(result.workflows[0]!.cancelledRuns[0]).toMatchObject({
      runId: 10,
      outcome: 'unresolved',
      unresolvedReason: 'fork',
      chainRunIds: [10],
      terminalRun: null,
    });
  });

  it('reports cycles as unresolved without looping forever', () => {
    const result = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records: [
        makeRecord({ runId: 10, conclusion: 'cancelled' }),
        makeRecord({ runId: 20, conclusion: 'cancelled' }),
      ],
      replacementLinks: [
        makeLink({ replacedRunId: 10, replacementRunId: 20 }),
        makeLink({ replacedRunId: 20, replacementRunId: 10 }),
      ],
    });

    expect(result.status).toBe('unresolved');
    expect(result.unresolvedWorkflowIds).toEqual([CI_WORKFLOW]);
    expect(result.workflows[0]!.cancelledRuns).toEqual([
      {
        workflowId: CI_WORKFLOW,
        runId: 10,
        latestAttempt: { attempt: 1, status: 'completed', conclusion: 'cancelled' },
        outcome: 'unresolved',
        unresolvedReason: 'cycle',
        chainRunIds: [10, 20, 10],
        terminalRun: null,
      },
      {
        workflowId: CI_WORKFLOW,
        runId: 20,
        latestAttempt: { attempt: 1, status: 'completed', conclusion: 'cancelled' },
        outcome: 'unresolved',
        unresolvedReason: 'cycle',
        chainRunIds: [20, 10, 20],
        terminalRun: null,
      },
    ]);
  });

  it('leaves truncated histories unresolved even when a successful link chain is observed', () => {
    const result = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      truncated: true,
      records: [
        makeRecord({ runId: 10, conclusion: 'cancelled' }),
        makeRecord({ runId: 20, conclusion: 'success' }),
      ],
      replacementLinks: [makeLink({ replacedRunId: 10, replacementRunId: 20 })],
    });

    expect(result.truncated).toBe(true);
    expect(result.historyStatus).toBe('incomplete');
    expect(result.status).toBe('unresolved');
    expect(result.unresolvedWorkflowIds).toEqual([CI_WORKFLOW]);
    expect(result.unreplacedWorkflowIds).toEqual([]);
    expect(result.workflows[0]!.cancelledRuns[0]).toMatchObject({
      runId: 10,
      outcome: 'unresolved',
      unresolvedReason: 'truncated_history',
      chainRunIds: [10, 20],
    });
  });

  it('bounds chain traversal depth', () => {
    const chainLength = PIPELINE_CANCEL_REPLACEMENT_MAX_CHAIN_LENGTH + 2;
    const records: PipelineRunHistoryRecord[] = [];
    const replacementLinks: PipelineRunReplacementLink[] = [];
    for (let i = 1; i <= chainLength; i += 1) {
      records.push(
        makeRecord({
          runId: i,
          conclusion: i === chainLength ? 'success' : 'cancelled',
        }),
      );
      if (i < chainLength) {
        replacementLinks.push(makeLink({ replacedRunId: i, replacementRunId: i + 1 }));
      }
    }

    const result = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW],
      records,
      replacementLinks,
    });

    expect(result.status).toBe('unresolved');
    const first = result.workflows[0]!.cancelledRuns.find((entry) => entry.runId === 1)!;
    expect(first.outcome).toBe('unresolved');
    expect(first.unresolvedReason).toBe('chain_limit_exceeded');
    expect(first.chainRunIds).toHaveLength(PIPELINE_CANCEL_REPLACEMENT_MAX_CHAIN_LENGTH + 1);
  });

  it('produces identical output across input permutations and deduplicates identical links', () => {
    const records = [
      makeRecord({ workflowId: CI_WORKFLOW, runId: 30, conclusion: 'success' }),
      makeRecord({ workflowId: CI_WORKFLOW, runId: 10, conclusion: 'cancelled' }),
      makeRecord({ workflowId: CI_WORKFLOW, runId: 20, conclusion: 'cancelled' }),
      makeRecord({ workflowId: SECURITY_WORKFLOW, runId: 40, conclusion: 'cancelled' }),
      makeRecord({ workflowId: SECURITY_WORKFLOW, runId: 50, conclusion: 'failure' }),
      makeRecord({ headSha: OTHER_HEAD_SHA, runId: 90, conclusion: 'cancelled' }),
      makeRecord({ workflowId: UNRELATED_WORKFLOW, runId: 91, conclusion: 'cancelled' }),
    ];
    const links = [
      makeLink({ workflowId: CI_WORKFLOW, replacedRunId: 10, replacementRunId: 20 }),
      makeLink({ workflowId: CI_WORKFLOW, replacedRunId: 20, replacementRunId: 30 }),
      makeLink({ workflowId: CI_WORKFLOW, replacedRunId: 20, replacementRunId: 30 }),
      makeLink({ workflowId: SECURITY_WORKFLOW, replacedRunId: 40, replacementRunId: 50 }),
      makeLink({ headSha: OTHER_HEAD_SHA, replacedRunId: 90, replacementRunId: 99 }),
      makeLink({ workflowId: UNRELATED_WORKFLOW, replacedRunId: 91, replacementRunId: 92 }),
    ];

    const forward = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [CI_WORKFLOW, SECURITY_WORKFLOW],
      records,
      replacementLinks: links,
    });
    const reversed = assessPipelineCancelReplacements({
      scope: SCOPE,
      workflowIds: [SECURITY_WORKFLOW, CI_WORKFLOW],
      records: [...records].reverse(),
      replacementLinks: [...links].reverse(),
    });

    expect(reversed).toEqual(forward);
    expect(forward.deduplicatedLinkCount).toBe(1);
    expect(forward.ignoredOtherHeadLinkCount).toBe(1);
    expect(forward.ignoredUnrelatedWorkflowLinkCount).toBe(1);
  });

  it('rejects cross-repository links, self-links, and oversized link arrays', () => {
    expect(() =>
      assessPipelineCancelReplacements({
        scope: SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: [makeRecord({ runId: 10, conclusion: 'cancelled' })],
        replacementLinks: [
          makeLink({ repositoryId: 999, replacedRunId: 10, replacementRunId: 20 }),
        ],
      }),
    ).toThrow(PipelineRunHistoryError);

    expect(() =>
      assessPipelineCancelReplacements({
        scope: SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: [makeRecord({ runId: 10, conclusion: 'cancelled' })],
        replacementLinks: [makeLink({ replacedRunId: 10, replacementRunId: 10 })],
      }),
    ).toThrow(PipelineRunHistoryError);

    const oversized = Array.from({ length: PIPELINE_CANCEL_REPLACEMENT_MAX_LINKS + 1 }, (_, i) =>
      makeLink({ replacedRunId: i + 1, replacementRunId: i + 1000 }),
    );
    expect(() =>
      assessPipelineCancelReplacements({
        scope: SCOPE,
        workflowIds: [CI_WORKFLOW],
        records: [makeRecord({ runId: 10, conclusion: 'cancelled' })],
        replacementLinks: oversized,
      }),
    ).toThrow(PipelineRunHistoryError);
  });
});
