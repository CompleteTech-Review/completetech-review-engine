import { describe, expect, it } from 'vitest';
import {
  FeedbackPrecisionError,
  scoreFeedbackPrecision,
  scoreFeedbackPrecisionSeries,
} from '../src/index.js';

const boundary = '2026-11-03T12:02:00Z';
const baseFinding = { findingId: 'f1', reviewRunId: 'run-1', agentId: 'agent' };
const baseSignal = {
  findingId: 'f1',
  reviewRunId: 'run-1',
  kind: 'thumbs_up',
  source: 'api',
  actorType: 'user',
  actorId: 'user-1',
  occurredAt: '2026-11-03T12:01:00Z',
  idempotencyKey: 'signal-1',
};

describe('feedback precision series attribution snapshots', () => {
  it('reads finding and run attribution getters once and groups from those values', () => {
    let providerReads = 0;
    let modelReads = 0;
    let revisionReads = 0;
    let runReads = 0;
    const finding = {
      ...baseFinding,
      modelProvenance: {
        reviewRunId: 'run-1',
        get provider() {
          return ++providerReads === 1 ? 'vendor' : 'changed';
        },
        get model() {
          return ++modelReads === 1 ? 'model-a' : 'changed';
        },
        get modelRevision() {
          return ++revisionReads === 1 ? 'rev-1' : 'changed';
        },
      },
    };
    const run = {
      get reviewRunId() {
        return ++runReads === 1 ? 'run-1' : 'unknown';
      },
      preset: 'fast',
    };
    expect(scoreFeedbackPrecisionSeries([finding], [baseSignal], [run], [boundary])).toEqual([
      expect.objectContaining({
        provider: 'vendor',
        model: 'model-a',
        modelRevision: 'rev-1',
        preset: 'fast',
        accepted: 1,
      }),
    ]);
    expect([providerReads, modelReads, revisionReads, runReads]).toEqual([1, 1, 1, 1]);
  });

  it('keeps earlier attribution when reading a later record mutates its source metadata', () => {
    const firstProvenance = { reviewRunId: 'run-1', provider: 'vendor', model: 'first' };
    const first = { ...baseFinding, modelProvenance: firstProvenance };
    const later = {
      findingId: 'f2',
      reviewRunId: 'run-1',
      agentId: 'agent',
      get modelProvenance() {
        firstProvenance.model = 'mutated';
        return { reviewRunId: 'run-1', provider: 'vendor', model: 'second' };
      },
    };
    const rows = scoreFeedbackPrecisionSeries(
      [first, later],
      [],
      [{ reviewRunId: 'run-1' }],
      [boundary],
    );
    expect(rows.map(({ model }) => model)).toEqual(['first', 'second']);
  });

  it('preserves missing dimensions and separates models within one run', () => {
    const rows = scoreFeedbackPrecisionSeries(
      [
        baseFinding,
        {
          findingId: 'f2',
          reviewRunId: 'run-1',
          agentId: 'agent',
          modelProvenance: { reviewRunId: 'run-1', provider: 'vendor', model: 'model-b' },
        },
      ],
      [],
      [{ reviewRunId: 'run-1', preset: null }],
      [boundary],
    );
    expect(rows).toEqual([
      expect.objectContaining({ provider: null, model: null, modelRevision: null, findings: 1 }),
      expect.objectContaining({
        provider: 'vendor',
        model: 'model-b',
        modelRevision: null,
        findings: 1,
      }),
    ]);
  });

  it('rejects duplicate runs and sparse input collections with FeedbackPrecisionError', () => {
    expect(() =>
      scoreFeedbackPrecisionSeries(
        [baseFinding],
        [],
        [{ reviewRunId: 'run-1' }, { reviewRunId: 'run-1' }],
        [],
      ),
    ).toThrow('duplicate_run');
    const sparseFindings = new Array(1);
    const sparseSignals = new Array(1);
    const sparseRuns = new Array(1);
    const sparseBoundaries = new Array(1);
    expect(() => scoreFeedbackPrecisionSeries(sparseFindings, [], [], [])).toThrow(
      FeedbackPrecisionError,
    );
    expect(() => scoreFeedbackPrecisionSeries([], sparseSignals, [], [])).toThrow(
      FeedbackPrecisionError,
    );
    expect(() => scoreFeedbackPrecisionSeries([baseFinding], [], sparseRuns, [])).toThrow(
      FeedbackPrecisionError,
    );
    expect(() => scoreFeedbackPrecisionSeries([], [], [], sparseBoundaries)).toThrow(
      FeedbackPrecisionError,
    );
  });

  it('matches ordinary scoring at every inclusive boundary', () => {
    const signals = [
      { ...baseSignal, occurredAt: '2026-11-03T12:01:00Z' },
      { ...baseSignal, idempotencyKey: 'signal-2', occurredAt: boundary, kind: 'thumbs_down' },
      {
        ...baseSignal,
        idempotencyKey: 'signal-3',
        occurredAt: '2026-11-03T12:03:00Z',
        kind: 'resolve',
      },
    ];
    const boundaries = ['2026-11-03T12:00:00Z', boundary, '2026-11-03T12:04:00Z'];
    const rows = scoreFeedbackPrecisionSeries(
      [baseFinding],
      signals,
      [{ reviewRunId: 'run-1' }],
      boundaries,
    );
    for (let index = 0; index < boundaries.length; index++) {
      const visible = signals.filter((signal) => signal.occurredAt <= boundaries[index]!);
      expect(rows[index]).toMatchObject({
        ...scoreFeedbackPrecision([baseFinding], visible)[0],
        asOf: boundaries[index],
      });
    }
  });
});
