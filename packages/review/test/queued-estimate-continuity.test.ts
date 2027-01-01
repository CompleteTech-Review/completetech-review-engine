import { presentReviewQuote, type ReviewUnitCalculationV1 } from '@ctr/core';
import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  CheckRunLifecycleError,
  createAggregateCheckLifecycle,
  type CheckRunCreateRequest,
  type CheckRunRecord,
  type CheckRunUpdateRequest,
  type CheckRunWriter,
} from '../src/check-run.js';

const runId = '0123456789abcdef0123456789abcdef';
const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);
const detailsUrl = `https://app.example.test/dashboard/runs/${runId}`;
const quote: ReviewUnitCalculationV1 = {
  formulaVersion: 1,
  additions: 6,
  deletions: 4,
  presetDepthFactor: 2,
  reviewUnits: 20,
};
const estimate = { runId, headSha, quote, maxChangedLinesAuto: 10 };
const finalOutput = {
  title: AGGREGATE_CHECK_NAME,
  summary: 'Final composed result',
  text: 'The provisional estimate has been replaced by this review result.',
};
const composed = {
  runId,
  check: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: headSha,
    status: 'completed' as const,
    conclusion: 'success' as const,
    output: finalOutput,
  },
};

type Call =
  | { kind: 'create'; request: CheckRunCreateRequest }
  | { kind: 'update'; id: number; request: CheckRunUpdateRequest };

function recordingWriter() {
  const calls: Call[] = [];
  const reads: number[] = [];
  let record: CheckRunRecord | undefined;
  let failRead = false;
  const writer: CheckRunWriter = {
    async create(request) {
      calls.push({ kind: 'create', request });
      record = {
        id: 91,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: request.status,
        conclusion: null,
        detailsUrl: request.details_url,
      };
      return record;
    },
    async get(id) {
      reads.push(id);
      if (failRead) throw new Error('resume read unavailable');
      if (!record || record.id !== id) throw new Error('unknown check run');
      return record;
    },
    async update(id, request) {
      calls.push({ kind: 'update', id, request });
      if (!record || record.id !== id) throw new Error('unknown check run');
      record = {
        ...record,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
      };
      return record;
    },
  };
  return {
    writer,
    calls,
    reads,
    failNextRead() {
      failRead = true;
    },
  };
}

const fixedClock = () => new Date('2026-11-17T12:00:00.000Z');

function lifecycle(
  writer: CheckRunWriter,
  existing?: { id: number; status: 'queued' | 'in_progress' },
) {
  return createAggregateCheckLifecycle(writer, {
    runId,
    headSha,
    dashboardOrigin: 'https://app.example.test',
    now: fixedClock,
    queuedEstimate: estimate,
    ...(existing ? { existing } : {}),
  });
}

describe('queued estimate continuity through aggregate lifecycle restart', () => {
  it.each([
    ['at the automatic line limit', 10],
    ['one line over the automatic line limit', 9],
  ])('keeps the bound estimate through each resume boundary (%s)', async (_label, limit) => {
    const { writer, calls, reads } = recordingWriter();
    const provisional = presentReviewQuote(quote, limit);

    const firstWorker = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: 'https://app.example.test',
      now: fixedClock,
      queuedEstimate: { ...estimate, maxChangedLinesAuto: limit },
    });
    const acceptedQueued = await firstWorker.queue();
    expect(acceptedQueued).toMatchObject({
      id: 91,
      status: 'queued',
      headSha,
      externalId: `run:${runId}`,
      detailsUrl,
    });
    expect(calls[0]).toEqual({
      kind: 'create',
      request: {
        name: AGGREGATE_CHECK_NAME,
        head_sha: headSha,
        status: 'queued',
        external_id: `run:${runId}`,
        details_url: detailsUrl,
        output: provisional,
      },
    });

    const afterQueueRestart = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: 'https://app.example.test',
      now: fixedClock,
      existing: { id: acceptedQueued.id, status: acceptedQueued.status },
      queuedEstimate: { ...estimate, maxChangedLinesAuto: limit },
    });
    const acceptedInProgress = await afterQueueRestart.start();
    expect(acceptedInProgress).toMatchObject({ id: 91, status: 'in_progress', detailsUrl });
    expect(calls[1]).toEqual({
      kind: 'update',
      id: 91,
      request: {
        status: 'in_progress',
        started_at: '2026-11-17T12:00:00.000Z',
        details_url: detailsUrl,
      },
    });

    const afterStartRestart = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: 'https://app.example.test',
      now: fixedClock,
      existing: { id: acceptedInProgress.id, status: acceptedInProgress.status },
      queuedEstimate: { ...estimate, maxChangedLinesAuto: limit },
    });
    await expect(
      afterStartRestart.complete({ ...composed, runId: 'different-run' }),
    ).rejects.toMatchObject({
      reason: 'configuration',
    });
    expect(calls).toHaveLength(2);

    const completed = await afterStartRestart.complete(composed);
    expect(completed).toMatchObject({
      id: 91,
      status: 'completed',
      conclusion: 'success',
      detailsUrl,
    });
    expect(calls[2]).toEqual({
      kind: 'update',
      id: 91,
      request: {
        status: 'completed',
        conclusion: 'success',
        completed_at: '2026-11-17T12:00:00.000Z',
        details_url: detailsUrl,
        output: finalOutput,
      },
    });
    expect(
      calls[2]!.kind === 'update' && calls[2]!.request.status === 'completed'
        ? calls[2]!.request.output
        : undefined,
    ).not.toEqual(provisional);
    expect(reads).toEqual([91, 91]);
  });

  it.each([
    ['different run', { runId: 'other-run', headSha, quote, maxChangedLinesAuto: 10 }],
    ['different head', { runId, headSha: otherHeadSha, quote, maxChangedLinesAuto: 10 }],
  ])('rejects an estimate bound to a %s before create', (_label, queuedEstimate) => {
    const { writer, calls } = recordingWriter();
    expect(() =>
      createAggregateCheckLifecycle(writer, {
        runId,
        headSha,
        dashboardOrigin: 'https://app.example.test',
        queuedEstimate,
      }),
    ).toThrow(CheckRunLifecycleError);
    expect(calls).toEqual([]);
  });

  it('does not update when the read during resume fails', async () => {
    const { writer, calls, reads, failNextRead } = recordingWriter();
    const original = lifecycle(writer);
    const queued = await original.queue();
    const resumed = lifecycle(writer, { id: queued.id, status: 'queued' });
    failNextRead();

    await expect(resumed.start()).rejects.toThrow('resume read unavailable');
    expect(reads).toEqual([queued.id]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.kind).toBe('create');
  });
});
