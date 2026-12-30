import { presentReviewQuote } from '@ctr/core';
import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  type CheckRunCreateRequest,
  type CheckRunRecord,
  type CheckRunUpdateRequest,
  type CheckRunWriter,
} from '../src/check-run.js';
import {
  executeOfflineLargePrReview,
  type OfflineLargePrSnapshot,
} from '../src/large-pr-offline.js';
import {
  executeQuotedOfflineLargePrReview,
  type QueuedEstimateConfirmationRequest,
} from '../src/quote-before-mock-execution.js';

const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);
const origin = 'https://app.example.test';
const runId = 'run-quote-before-mock-001';
const detailsUrl = `${origin}/dashboard/runs/${runId}`;
const fixedNow = () => new Date('2026-12-30T12:00:00.000Z');

function makeReview(overrides: Partial<{ headSha: string }> = {}) {
  return {
    tenantId: 'tenant-1',
    repository: 'org/repo',
    pullRequestNumber: 42,
    headSha: overrides.headSha ?? headSha,
  };
}

function makeSnapshot(
  additions = 6,
  deletions = 4,
  content: string | null = 'export const ok = true;\n',
): OfflineLargePrSnapshot {
  return {
    headSha,
    files: [{ filename: 'src/feature.ts', additions, deletions, content }],
  };
}

function createRecordingHarness(options?: {
  onConfirm?: (
    request: QueuedEstimateConfirmationRequest,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  onReadHead?: (
    context: Readonly<{ runId: string; expectedHeadSha: string }>,
    signal?: AbortSignal,
  ) => Promise<string>;
}) {
  const events: string[] = [];
  const createRequests: CheckRunCreateRequest[] = [];
  const updateRequests: CheckRunUpdateRequest[] = [];
  const confirmRequests: QueuedEstimateConfirmationRequest[] = [];
  const headChecks: Array<Readonly<{ runId: string; expectedHeadSha: string }>> = [];
  const executedSnapshots: OfflineLargePrSnapshot[] = [];
  let current: CheckRunRecord | undefined;

  const writer: CheckRunWriter = {
    create(request) {
      events.push('check.create');
      createRequests.push(request);
      current = {
        id: 101,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      };
      return Promise.resolve(current);
    },
    get(id) {
      events.push('check.get');
      if (!current || current.id !== id) throw new Error('missing check run');
      return Promise.resolve(current);
    },
    update(id, request) {
      events.push(`check.update.${request.status}`);
      updateRequests.push(request);
      current = {
        id,
        name: AGGREGATE_CHECK_NAME,
        headSha,
        externalId: `run:${runId}`,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
        detailsUrl: request.details_url,
      };
      return Promise.resolve(current);
    },
  };

  const confirmQueuedEstimate = async (
    request: QueuedEstimateConfirmationRequest,
    signal?: AbortSignal,
  ) => {
    events.push('confirm');
    confirmRequests.push(request);
    if (options?.onConfirm) return options.onConfirm(request, signal);
    return true;
  };

  const readCurrentHead = async (
    context: Readonly<{ runId: string; expectedHeadSha: string }>,
    signal?: AbortSignal,
  ) => {
    events.push('head.read');
    headChecks.push(context);
    if (options?.onReadHead) return options.onReadHead(context, signal);
    return headSha;
  };

  const executeReview: typeof executeOfflineLargePrReview = async (
    snapshot,
    review,
    maxChangedLinesAuto,
    decision,
  ) => {
    events.push('review.execute');
    executedSnapshots.push(snapshot);
    return executeOfflineLargePrReview(snapshot, review, maxChangedLinesAuto, decision);
  };

  return {
    events,
    createRequests,
    updateRequests,
    confirmRequests,
    headChecks,
    executedSnapshots,
    writer,
    confirmQueuedEstimate,
    readCurrentHead,
    executeReview,
  };
}

describe('executeQuotedOfflineLargePrReview', () => {
  it('runs full mock review at the exact threshold in the required event order', async () => {
    const harness = createRecordingHarness();
    const snapshot = makeSnapshot(6, 4);

    const result = await executeQuotedOfflineLargePrReview({
      writer: harness.writer,
      dashboardOrigin: origin,
      runId,
      snapshot,
      review: makeReview(),
      presetDepthFactor: 2,
      maxChangedLinesAuto: 10,
      confirmQueuedEstimate: harness.confirmQueuedEstimate,
      readCurrentHead: harness.readCurrentHead,
      executeReview: harness.executeReview,
      now: fixedNow,
    });

    const expectedQuote = {
      formulaVersion: 1 as const,
      additions: 6,
      deletions: 4,
      presetDepthFactor: 2,
      reviewUnits: 20,
    };

    expect(harness.events).toEqual([
      'check.create',
      'confirm',
      'head.read',
      'check.get',
      'check.update.in_progress',
      'review.execute',
    ]);
    expect(harness.createRequests[0]).toEqual({
      name: AGGREGATE_CHECK_NAME,
      head_sha: headSha,
      status: 'queued',
      external_id: `run:${runId}`,
      details_url: detailsUrl,
      output: presentReviewQuote(expectedQuote, 10),
    });
    expect(harness.confirmRequests[0]).toEqual({
      runId,
      headSha,
      checkRunId: 101,
      detailsUrl,
      quote: expectedQuote,
      maxChangedLinesAuto: 10,
      reviewMode: 'full',
    });
    expect(harness.headChecks[0]).toEqual({ runId, expectedHeadSha: headSha });
    expect(result.status).toBe('executed');
    expect(result.mode).toBe('full');
    expect(result.changedLines).toBe(10);
    expect(result.quote).toEqual(expectedQuote);
    if (result.status === 'executed') {
      expect(result.execution.mode).toBe('full');
      if (result.execution.mode === 'full') {
        expect(result.execution.review.headSha).toBe(headSha);
      }
    }
  });

  it('keeps an oversized snapshot summary-only without an explicit decision', async () => {
    const harness = createRecordingHarness();
    const snapshot = makeSnapshot(7, 4, null);

    const result = await executeQuotedOfflineLargePrReview({
      writer: harness.writer,
      dashboardOrigin: origin,
      runId,
      snapshot,
      review: makeReview(),
      presetDepthFactor: 2,
      maxChangedLinesAuto: 10,
      confirmQueuedEstimate: harness.confirmQueuedEstimate,
      readCurrentHead: harness.readCurrentHead,
      executeReview: harness.executeReview,
      now: fixedNow,
    });

    expect(harness.events).toEqual([
      'check.create',
      'confirm',
      'head.read',
      'check.get',
      'check.update.in_progress',
      'review.execute',
    ]);
    expect(harness.confirmRequests[0]?.reviewMode).toBe('summary-only');
    expect(result.status).toBe('executed');
    expect(result.mode).toBe('summary-only');
    if (result.status === 'executed') {
      expect(result.execution).toEqual({
        mode: 'summary-only',
        headSha,
        changedLines: 11,
        filesChanged: 1,
        additions: 7,
        deletions: 4,
        requiredReview: 'incomplete',
      });
    }
  });

  it('runs full mock review for an oversized snapshot with a head-bound explicit approval', async () => {
    const harness = createRecordingHarness();
    const snapshot = makeSnapshot(7, 4, 'export const explicit = true;\n');

    const result = await executeQuotedOfflineLargePrReview({
      writer: harness.writer,
      dashboardOrigin: origin,
      runId,
      snapshot,
      review: makeReview(),
      presetDepthFactor: 1,
      maxChangedLinesAuto: 10,
      decision: { headSha, approved: true },
      confirmQueuedEstimate: harness.confirmQueuedEstimate,
      readCurrentHead: harness.readCurrentHead,
      executeReview: harness.executeReview,
      now: fixedNow,
    });

    expect(harness.confirmRequests[0]?.reviewMode).toBe('full');
    expect(result.status).toBe('executed');
    expect(result.mode).toBe('full');
    if (result.status === 'executed') {
      expect(result.execution.mode).toBe('full');
    }
  });

  it('keeps an oversized snapshot summary-only when explicit approval is for another head or non-boolean', async () => {
    for (const decision of [
      { headSha: otherHeadSha, approved: true },
      { headSha, approved: 'yes' as unknown as boolean },
    ]) {
      const harness = createRecordingHarness();
      const result = await executeQuotedOfflineLargePrReview({
        writer: harness.writer,
        dashboardOrigin: origin,
        runId,
        snapshot: makeSnapshot(7, 4),
        review: makeReview(),
        presetDepthFactor: 1,
        maxChangedLinesAuto: 10,
        decision,
        confirmQueuedEstimate: harness.confirmQueuedEstimate,
        readCurrentHead: harness.readCurrentHead,
        executeReview: harness.executeReview,
        now: fixedNow,
      });

      expect(result.status).toBe('executed');
      expect(result.mode).toBe('summary-only');
    }
  });

  it('blocks execution when confirmation returns false or throws', async () => {
    for (const onConfirm of [
      async () => false,
      async () => 'yes' as unknown as boolean,
      async () => {
        throw new Error('confirmation store unavailable');
      },
    ]) {
      const harness = createRecordingHarness({ onConfirm });
      const result = await executeQuotedOfflineLargePrReview({
        writer: harness.writer,
        dashboardOrigin: origin,
        runId,
        snapshot: makeSnapshot(6, 4),
        review: makeReview(),
        presetDepthFactor: 1,
        maxChangedLinesAuto: 10,
        confirmQueuedEstimate: harness.confirmQueuedEstimate,
        readCurrentHead: harness.readCurrentHead,
        executeReview: harness.executeReview,
        now: fixedNow,
      });

      expect(result.status).toBe('blocked');
      if (result.status === 'blocked') {
        expect(result.reason).toBe('confirmation_failed');
      }
      expect(harness.events).toEqual(['check.create', 'confirm']);
      expect(harness.updateRequests).toEqual([]);
      expect(harness.executedSnapshots).toEqual([]);
    }
  });

  it('blocks execution when the current head changes during the wait', async () => {
    const harness = createRecordingHarness({
      onReadHead: async () => otherHeadSha,
    });

    const result = await executeQuotedOfflineLargePrReview({
      writer: harness.writer,
      dashboardOrigin: origin,
      runId,
      snapshot: makeSnapshot(6, 4),
      review: makeReview(),
      presetDepthFactor: 1,
      maxChangedLinesAuto: 10,
      confirmQueuedEstimate: harness.confirmQueuedEstimate,
      readCurrentHead: harness.readCurrentHead,
      executeReview: harness.executeReview,
      now: fixedNow,
    });

    expect(result.status).toBe('blocked');
    if (result.status === 'blocked') {
      expect(result.reason).toBe('head_changed');
      expect(result.currentHeadSha).toBe(otherHeadSha);
    }
    expect(harness.events).toEqual(['check.create', 'confirm', 'head.read']);
    expect(harness.updateRequests).toEqual([]);
    expect(harness.executedSnapshots).toEqual([]);
  });

  it('blocks execution when cancelled during confirmation wait', async () => {
    const controller = new AbortController();
    const harness = createRecordingHarness({
      onConfirm: async () => {
        controller.abort();
        return true;
      },
    });

    const result = await executeQuotedOfflineLargePrReview({
      writer: harness.writer,
      dashboardOrigin: origin,
      runId,
      snapshot: makeSnapshot(6, 4),
      review: makeReview(),
      presetDepthFactor: 1,
      maxChangedLinesAuto: 10,
      confirmQueuedEstimate: harness.confirmQueuedEstimate,
      readCurrentHead: harness.readCurrentHead,
      executeReview: harness.executeReview,
      signal: controller.signal,
      now: fixedNow,
    });

    expect(result.status).toBe('blocked');
    if (result.status === 'blocked') {
      expect(result.reason).toBe('cancelled');
    }
    expect(harness.events).toEqual(['check.create', 'confirm']);
    expect(harness.updateRequests).toEqual([]);
    expect(harness.executedSnapshots).toEqual([]);
  });

  it('blocks execution when cancelled before start after head recheck', async () => {
    const controller = new AbortController();
    const harness = createRecordingHarness({
      onReadHead: async () => {
        controller.abort();
        return headSha;
      },
    });

    const result = await executeQuotedOfflineLargePrReview({
      writer: harness.writer,
      dashboardOrigin: origin,
      runId,
      snapshot: makeSnapshot(6, 4),
      review: makeReview(),
      presetDepthFactor: 1,
      maxChangedLinesAuto: 10,
      confirmQueuedEstimate: harness.confirmQueuedEstimate,
      readCurrentHead: harness.readCurrentHead,
      executeReview: harness.executeReview,
      signal: controller.signal,
      now: fixedNow,
    });

    expect(result.status).toBe('blocked');
    if (result.status === 'blocked') {
      expect(result.reason).toBe('cancelled');
    }
    expect(harness.events).toEqual(['check.create', 'confirm', 'head.read']);
    expect(harness.updateRequests).toEqual([]);
    expect(harness.executedSnapshots).toEqual([]);
  });

  it('does not allow caller edits during the wait to alter reviewed files, counts, or decision', async () => {
    const mutableFile = {
      filename: 'src/original.ts',
      additions: 6,
      deletions: 4,
      content: 'export const original = true;\n',
    };
    const mutableSnapshot = {
      headSha,
      files: [mutableFile],
    };
    const mutableReview = makeReview();
    const mutableDecision = { headSha, approved: false };

    const harness = createRecordingHarness({
      onConfirm: async (request) => {
        mutableFile.filename = 'src/tampered.ts';
        mutableFile.additions = 999;
        mutableFile.deletions = 888;
        mutableFile.content = 'export const tampered = true;\n';
        mutableSnapshot.files.push({
          filename: 'src/injected.ts',
          additions: 500,
          deletions: 0,
          content: 'export const injected = true;\n',
        });
        mutableSnapshot.headSha = otherHeadSha;
        mutableReview.headSha = otherHeadSha;
        mutableDecision.approved = true;
        expect(Object.isFrozen(request)).toBe(true);
        expect(Object.isFrozen(request.quote)).toBe(true);
        return true;
      },
    });

    const result = await executeQuotedOfflineLargePrReview({
      writer: harness.writer,
      dashboardOrigin: origin,
      runId,
      snapshot: mutableSnapshot,
      review: mutableReview,
      presetDepthFactor: 2,
      maxChangedLinesAuto: 10,
      decision: mutableDecision,
      confirmQueuedEstimate: harness.confirmQueuedEstimate,
      readCurrentHead: harness.readCurrentHead,
      executeReview: harness.executeReview,
      now: fixedNow,
    });

    expect(result.status).toBe('executed');
    expect(result.changedLines).toBe(10);
    expect(result.quote).toEqual({
      formulaVersion: 1,
      additions: 6,
      deletions: 4,
      presetDepthFactor: 2,
      reviewUnits: 20,
    });
    expect(harness.executedSnapshots[0]).toEqual({
      headSha,
      files: [
        {
          filename: 'src/original.ts',
          additions: 6,
          deletions: 4,
          content: 'export const original = true;\n',
        },
      ],
    });
  });

  it('rejects mismatched heads and invalid inputs before creating any check run', async () => {
    const harness = createRecordingHarness();

    await expect(
      executeQuotedOfflineLargePrReview({
        writer: harness.writer,
        dashboardOrigin: origin,
        runId,
        snapshot: makeSnapshot(6, 4),
        review: makeReview({ headSha: otherHeadSha }),
        presetDepthFactor: 1,
        maxChangedLinesAuto: 10,
        confirmQueuedEstimate: harness.confirmQueuedEstimate,
        readCurrentHead: harness.readCurrentHead,
        executeReview: harness.executeReview,
        now: fixedNow,
      }),
    ).rejects.toThrow('Snapshot head mismatch');

    await expect(
      executeQuotedOfflineLargePrReview({
        writer: harness.writer,
        dashboardOrigin: origin,
        runId,
        snapshot: makeSnapshot(6, 4),
        review: makeReview(),
        presetDepthFactor: 1,
        maxChangedLinesAuto: -0,
        confirmQueuedEstimate: harness.confirmQueuedEstimate,
        readCurrentHead: harness.readCurrentHead,
        executeReview: harness.executeReview,
        now: fixedNow,
      }),
    ).rejects.toThrow(RangeError);

    expect(harness.events).toEqual([]);
  });

  it('does not create a check run when already aborted before entry', async () => {
    const controller = new AbortController();
    controller.abort();
    const harness = createRecordingHarness();

    await expect(
      executeQuotedOfflineLargePrReview({
        writer: harness.writer,
        dashboardOrigin: origin,
        runId,
        snapshot: makeSnapshot(6, 4),
        review: makeReview(),
        presetDepthFactor: 1,
        maxChangedLinesAuto: 10,
        confirmQueuedEstimate: harness.confirmQueuedEstimate,
        readCurrentHead: harness.readCurrentHead,
        executeReview: harness.executeReview,
        signal: controller.signal,
        now: fixedNow,
      }),
    ).rejects.toThrow();

    expect(harness.events).toEqual([]);
  });
});
