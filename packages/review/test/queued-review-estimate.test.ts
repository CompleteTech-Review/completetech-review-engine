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
import type { DryRunPayload } from '../src/publisher.js';

const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);
const origin = 'https://app.example.test';
const runId = '0123456789abcdef0123456789abcdef';
const detailsUrl = `${origin}/dashboard/runs/${runId}`;
const fixed = () => new Date('2026-11-17T12:00:00.000Z');

type Call =
  | { kind: 'create'; request: CheckRunCreateRequest }
  | { kind: 'update'; id: number; request: CheckRunUpdateRequest };

function recordingWriter() {
  let current: CheckRunRecord | undefined;
  const calls: Call[] = [];
  const writer: CheckRunWriter = {
    create(request) {
      calls.push({ kind: 'create', request });
      current = {
        id: 77,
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
      if (!current || current.id !== id) throw new Error('missing record');
      return Promise.resolve(current);
    },
    update(id, request) {
      calls.push({ kind: 'update', id, request });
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
  return { writer, calls };
}

const completedPayload: Pick<DryRunPayload, 'runId' | 'check'> = {
  runId,
  check: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: headSha,
    status: 'completed',
    conclusion: 'success',
    output: { title: AGGREGATE_CHECK_NAME, summary: 'No blocking findings', text: 'final body' },
  },
};

describe('queued review estimate on aggregate check creation', () => {
  it('omits output when no estimate is supplied', async () => {
    const { writer, calls } = recordingWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: fixed,
    });

    await lifecycle.queue();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      kind: 'create',
      request: {
        name: AGGREGATE_CHECK_NAME,
        head_sha: headSha,
        status: 'queued',
        external_id: `run:${runId}`,
        details_url: detailsUrl,
      },
    });
    expect(calls[0]!.kind === 'create' && 'output' in calls[0]!.request).toBe(false);
  });

  it('matches presentReviewQuote at and above the automatic line limit and preserves completion behavior', async () => {
    const quote: ReviewUnitCalculationV1 = {
      formulaVersion: 1,
      additions: 6,
      deletions: 4,
      presetDepthFactor: 2,
      reviewUnits: 20,
    };

    for (const maxChangedLinesAuto of [10, 9]) {
      const { writer, calls } = recordingWriter();
      const lifecycle = createAggregateCheckLifecycle(writer, {
        runId,
        headSha,
        dashboardOrigin: origin,
        now: fixed,
        queuedEstimate: { runId, headSha, quote, maxChangedLinesAuto },
      });

      await lifecycle.queue();
      await lifecycle.start();
      const done = await lifecycle.complete(completedPayload);

      const expected = presentReviewQuote(quote, maxChangedLinesAuto);
      expect(calls[0]).toEqual({
        kind: 'create',
        request: {
          name: AGGREGATE_CHECK_NAME,
          head_sha: headSha,
          status: 'queued',
          external_id: `run:${runId}`,
          details_url: detailsUrl,
          output: expected,
        },
      });
      expect(calls[1]).toEqual({
        kind: 'update',
        id: 77,
        request: {
          status: 'in_progress',
          started_at: '2026-11-17T12:00:00.000Z',
          details_url: detailsUrl,
        },
      });
      expect(calls[2]).toEqual({
        kind: 'update',
        id: 77,
        request: {
          status: 'completed',
          conclusion: 'success',
          completed_at: '2026-11-17T12:00:00.000Z',
          details_url: detailsUrl,
          output: completedPayload.check.output,
        },
      });
      expect(done).toMatchObject({ id: 77, status: 'completed', conclusion: 'success' });
    }
  });

  it('copies the estimate before queuing so later caller mutation cannot change the queued output', async () => {
    const quote = {
      formulaVersion: 1 as const,
      additions: 6,
      deletions: 4,
      presetDepthFactor: 2,
      reviewUnits: 20,
    };
    const estimate = { runId, headSha, quote, maxChangedLinesAuto: 10 };
    const { writer, calls } = recordingWriter();
    const lifecycle = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      now: fixed,
      queuedEstimate: estimate,
    });

    quote.additions = 999;
    quote.reviewUnits = 1998;
    estimate.maxChangedLinesAuto = 1;
    estimate.headSha = otherHeadSha;

    await lifecycle.queue();

    expect(calls[0]!.kind).toBe('create');
    if (calls[0]!.kind === 'create') {
      expect(calls[0]!.request.output).toEqual(
        presentReviewQuote(
          { formulaVersion: 1, additions: 6, deletions: 4, presetDepthFactor: 2, reviewUnits: 20 },
          10,
        ),
      );
    }
  });

  it.each([
    [
      'stale head',
      {
        runId,
        headSha: otherHeadSha,
        quote: {
          formulaVersion: 1 as const,
          additions: 1,
          deletions: 1,
          presetDepthFactor: 1,
          reviewUnits: 2,
        },
        maxChangedLinesAuto: 10,
      },
    ],
    [
      'mismatched run',
      {
        runId: 'other-run-id',
        headSha,
        quote: {
          formulaVersion: 1 as const,
          additions: 1,
          deletions: 1,
          presetDepthFactor: 1,
          reviewUnits: 2,
        },
        maxChangedLinesAuto: 10,
      },
    ],
    [
      'inconsistent review units',
      {
        runId,
        headSha,
        quote: {
          formulaVersion: 1 as const,
          additions: 6,
          deletions: 4,
          presetDepthFactor: 2,
          reviewUnits: 21,
        },
        maxChangedLinesAuto: 10,
      },
    ],
    [
      'wrong formula version',
      {
        runId,
        headSha,
        quote: {
          formulaVersion: 2 as unknown as 1,
          additions: 6,
          deletions: 4,
          presetDepthFactor: 2,
          reviewUnits: 20,
        },
        maxChangedLinesAuto: 10,
      },
    ],
    [
      'negative automatic line limit',
      {
        runId,
        headSha,
        quote: {
          formulaVersion: 1 as const,
          additions: 1,
          deletions: 1,
          presetDepthFactor: 1,
          reviewUnits: 2,
        },
        maxChangedLinesAuto: -1,
      },
    ],
    [
      'negative zero automatic line limit',
      {
        runId,
        headSha,
        quote: {
          formulaVersion: 1 as const,
          additions: 1,
          deletions: 1,
          presetDepthFactor: 1,
          reviewUnits: 2,
        },
        maxChangedLinesAuto: -0,
      },
    ],
  ])('rejects %s without calling the writer', (_label, queuedEstimate) => {
    const { writer, calls } = recordingWriter();
    expect(() =>
      createAggregateCheckLifecycle(writer, {
        runId,
        headSha,
        dashboardOrigin: origin,
        now: fixed,
        queuedEstimate,
      }),
    ).toThrow(CheckRunLifecycleError);
    expect(calls).toEqual([]);
  });
});
