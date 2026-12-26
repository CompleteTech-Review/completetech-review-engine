import { describe, expect, it } from 'vitest';
import {
  FeedbackPrecisionError,
  scoreFeedbackPrecision,
  scoreFeedbackPrecisionSeries,
} from '../src/index.js';

const findings = [
  { findingId: 'f1', reviewRunId: 'run-1', agentId: 'dataguard' },
  { findingId: 'f2', reviewRunId: 'run-1', agentId: 'dataguard' },
  { findingId: 'f3', reviewRunId: 'run-1', agentId: 'dataguard' },
  { findingId: 'f4', reviewRunId: 'run-1', agentId: 'apiwarden' },
  { findingId: 'f5', reviewRunId: 'run-2', agentId: 'apiwarden' },
];

let sequence = 0;
function signal(findingId: string, kind: string, minute: number, extra: object = {}) {
  sequence++;
  return {
    findingId,
    reviewRunId: findingId === 'f5' ? 'run-2' : 'run-1',
    kind,
    source: 'api',
    actorType: 'user',
    actorId: 'github:7',
    occurredAt: `2026-11-03T12:${String(minute).padStart(2, '0')}:00.000Z`,
    idempotencyKey: `k-${sequence}`,
    ...extra,
  };
}

describe('per-agent precision from feedback signals', () => {
  it('uses the latest decisive user signal per finding and groups by the finding agent', () => {
    const result = scoreFeedbackPrecision(findings, [
      signal('f1', 'resolve', 1),
      signal('f1', 'reopen', 2), // clears the earlier resolve
      signal('f2', 'thumbs_down', 3),
      signal('f2', 'suggestion_applied', 4), // later verdict wins
      signal('f3', 'override', 5), // recorded but not scored
      signal('f4', 'false_positive', 1),
      signal('f5', 'thumbs_up', 1, { actorType: 'github_app' }), // not developer judgement
    ]);
    expect(result).toEqual([
      {
        agentId: 'apiwarden',
        findings: 2,
        accepted: 0,
        rejected: 1,
        undetermined: 1,
        precision: 0,
      },
      {
        agentId: 'dataguard',
        findings: 3,
        accepted: 1,
        rejected: 0,
        undetermined: 2,
        precision: 1,
      },
    ]);
  });

  it('orders by time, not input order, and reports null precision without verdicts', () => {
    const result = scoreFeedbackPrecision(findings.slice(0, 1), [
      signal('f1', 'dismiss', 9),
      signal('f1', 'thumbs_up', 1),
    ]);
    expect(result[0]).toMatchObject({ accepted: 0, rejected: 1, precision: 0 });
    expect(scoreFeedbackPrecision(findings.slice(0, 1), [])[0]?.precision).toBeNull();
  });

  it('counts a redelivered signal once', () => {
    const resolve = signal('f1', 'resolve', 1);
    const result = scoreFeedbackPrecision(findings.slice(0, 1), [resolve, { ...resolve }]);
    expect(result[0]?.accepted).toBe(1);
  });

  it.each([
    ['github_review_thread', 'resolve', 'dismiss'],
    ['github_review', 'override', 'thumbs_up'],
  ])('scores a %s redelivery at its earliest receipt time', (source, kind, laterKind) => {
    const first = signal('f1', kind, 1, { source });
    const later = signal('f1', laterKind, 5);
    const redelivered = { ...first, occurredAt: '2026-11-03T12:09:00.000Z' };
    const expected =
      laterKind === 'dismiss' ? { accepted: 0, rejected: 1 } : { accepted: 1, rejected: 0 };
    for (const order of [
      [first, later, redelivered],
      [redelivered, later, first],
    ]) {
      const result = scoreFeedbackPrecision(findings.slice(0, 1), order);
      expect(result[0]).toMatchObject(expected);
    }
  });

  it.each([
    ['api', 'resolve'],
    ['github_reaction', 'thumbs_up'],
    ['github_suggestion', 'suggestion_applied'],
  ])('rejects conflicting event timestamps from %s', (source, kind) => {
    const first = signal('f1', kind, 1, { source });
    const conflict = { ...first, occurredAt: '2026-11-03T12:09:00.000Z' };
    expect(() => scoreFeedbackPrecision(findings, [first, conflict])).toThrow(
      'idempotency_conflict',
    );
  });

  it('keeps an earlier reaction verdict when a later reopen withdraws a thread resolution', () => {
    const one = findings.slice(0, 1);
    const thumbsDown = signal('f1', 'thumbs_down', 1, { source: 'github_reaction' });
    const thread = { source: 'github_review_thread' };
    // A: the resolve came from an app (not scored), then a human reopened the thread.
    const appResolve = signal('f1', 'resolve', 2, { ...thread, actorType: 'github_app' });
    const reopen = signal('f1', 'reopen', 3, thread);
    expect(scoreFeedbackPrecision(one, [thumbsDown, appResolve, reopen])[0]).toMatchObject({
      accepted: 0,
      rejected: 1,
      undetermined: 0,
    });
    expect(scoreFeedbackPrecision(one, [thumbsDown, reopen])[0]).toMatchObject({ rejected: 1 });
    // B: a human resolve then reopen falls back to the earlier reaction.
    const resolve = signal('f1', 'resolve', 2, thread);
    expect(scoreFeedbackPrecision(one, [reopen, resolve, thumbsDown])[0]).toMatchObject({
      accepted: 0,
      rejected: 1,
      undetermined: 0,
    });
    // A later resolve after the reopen is again the latest decisive signal.
    const resolveAgain = signal('f1', 'resolve', 4, thread);
    expect(
      scoreFeedbackPrecision(one, [thumbsDown, resolve, reopen, resolveAgain])[0],
    ).toMatchObject({ accepted: 1, rejected: 0 });
    // A reaction after the resolution still wins; reopen does not withdraw it.
    const thumbsUp = signal('f1', 'thumbs_up', 5, { source: 'github_reaction' });
    const lateReopen = signal('f1', 'reopen', 6, thread);
    expect(
      scoreFeedbackPrecision(one, [resolve, thumbsDown, resolveAgain, thumbsUp, lateReopen])[0],
    ).toMatchObject({ accepted: 1, rejected: 0 });
    // Without any other decisive signal a reopen leaves the finding undetermined.
    expect(scoreFeedbackPrecision(one, [resolve, reopen])[0]).toMatchObject({ undetermined: 1 });
  });

  it('does not score review-dismissal overrides as rejections', () => {
    const one = findings.slice(0, 1);
    const override = signal('f1', 'override', 2, { source: 'github_review' });
    expect(scoreFeedbackPrecision(one, [override])[0]).toMatchObject({
      accepted: 0,
      rejected: 0,
      undetermined: 1,
      precision: null,
    });
    // An override neither replaces nor clears an earlier verdict.
    expect(
      scoreFeedbackPrecision(one, [signal('f1', 'suggestion_applied', 1), override])[0],
    ).toMatchObject({ accepted: 1, rejected: 0 });
  });

  it('treats the same instant in different serializations as one signal', () => {
    const one = findings.slice(0, 1);
    for (const [source, kind] of [
      ['github_reaction', 'thumbs_up'],
      ['api', 'resolve'],
      ['github_suggestion', 'suggestion_applied'],
    ] as const) {
      const first = signal('f1', kind, 1, { source, occurredAt: '2026-11-03T12:01:00Z' });
      for (const occurredAt of [
        '2026-11-03T12:01:00.000Z',
        '2026-11-03T12:01:00.000000Z',
        '2026-11-03T14:01:00+02:00',
        '2026-11-03T07:01:00.0-05:00',
      ]) {
        expect(scoreFeedbackPrecision(one, [first, { ...first, occurredAt }])[0]).toMatchObject({
          accepted: 1,
        });
      }
    }
  });

  it('still distinguishes sub-millisecond instants and rejects invalid instants', () => {
    const first = signal('f1', 'thumbs_up', 1, { occurredAt: '2026-11-03T12:01:00.0001Z' });
    expect(() =>
      scoreFeedbackPrecision(findings, [
        first,
        { ...first, occurredAt: '2026-11-03T12:01:00.0002Z' },
      ]),
    ).toThrow('idempotency_conflict');
    expect(() =>
      scoreFeedbackPrecision(findings, [{ ...first, occurredAt: '2026-02-30T12:00:00Z' }]),
    ).toThrow(FeedbackPrecisionError);
  });

  it('fails closed on malformed finding identities', () => {
    const valid = { findingId: 'f1', reviewRunId: 'run-1', agentId: 'dataguard' };
    const invalid: unknown[] = [
      null,
      undefined,
      {},
      ...(['findingId', 'reviewRunId', 'agentId'] as const).flatMap((field) => [
        { ...valid, [field]: null },
        { ...valid, [field]: undefined },
        { ...valid, [field]: 123 },
        { ...valid, [field]: {} },
      ]),
      { ...valid, findingId: 'x'.repeat(201) },
      { ...valid, reviewRunId: 'x'.repeat(201) },
    ];
    for (const finding of invalid) {
      const input = [finding] as Parameters<typeof scoreFeedbackPrecision>[0];
      expect(() => scoreFeedbackPrecision(input, [])).toThrow(FeedbackPrecisionError);
      expect(() => scoreFeedbackPrecision(input, [])).toThrow(
        new FeedbackPrecisionError('finding'),
      );
    }
  });

  it('keeps validated finding attribution stable when a signal getter mutates the input', () => {
    const finding = { findingId: 'f1', reviewRunId: 'run-1', agentId: 'dataguard', extra: true };
    const feedback = {
      ...signal('f1', 'resolve', 1),
      get findingId() {
        finding.findingId = 'changed';
        finding.reviewRunId = 'changed';
        finding.agentId = 'changed';
        return 'f1';
      },
    };
    expect(scoreFeedbackPrecision([finding], [feedback])).toEqual([
      {
        agentId: 'dataguard',
        findings: 1,
        accepted: 1,
        rejected: 0,
        undetermined: 0,
        precision: 1,
      },
    ]);
  });

  it('fails closed on signals not linked to a known finding or with conflicting keys', () => {
    const fail = (signals: unknown[], reason: string, input = findings) => {
      expect(() => scoreFeedbackPrecision(input, signals)).toThrow(FeedbackPrecisionError);
      expect(() => scoreFeedbackPrecision(input, signals)).toThrow(reason);
    };
    fail([signal('missing', 'resolve', 1)], 'unknown_finding');
    fail([signal('f1', 'resolve', 1, { reviewRunId: 'run-2' })], 'review_run_mismatch');
    fail([signal('f1', 'resolve', 1, { findingId: undefined })], 'signal');
    fail([signal('f1', 'resolve', 1, { actorType: 'agent' })], 'signal');
    const first = signal('f1', 'resolve', 1);
    fail([first, { ...first, kind: 'dismiss' }], 'idempotency_conflict');
    fail([], 'duplicate_finding', [findings[0]!, findings[0]!]);
    fail([], 'finding', [{ findingId: 'f9', reviewRunId: 'run-1', agentId: '' }]);
  });
});

describe('feedback precision series', () => {
  const inputs = [
    {
      findingId: 'f1',
      reviewRunId: 'run-1',
      agentId: 'dataguard',
      modelProvenance: {
        reviewRunId: 'run-1',
        provider: 'vendor',
        model: 'model',
        modelRevision: 'v1',
      },
    },
    {
      findingId: 'f2',
      reviewRunId: 'run-2',
      agentId: 'dataguard',
      modelProvenance: {
        reviewRunId: 'run-2',
        provider: 'vendor',
        model: 'model',
        modelRevision: 'v1',
      },
    },
    {
      findingId: 'f3',
      reviewRunId: 'run-3',
      agentId: 'dataguard',
      modelProvenance: {
        reviewRunId: 'run-3',
        provider: 'vendor',
        model: 'model',
        modelRevision: 'v2',
      },
    },
    { findingId: 'f4', reviewRunId: 'run-4', agentId: 'dataguard' },
  ];
  const runs = [
    { reviewRunId: 'run-1', preset: 'fast' },
    { reviewRunId: 'run-2', preset: 'deep' },
    { reviewRunId: 'run-3', preset: 'fast' },
  ];
  const boundaries = ['2026-11-03T12:02:00Z', '2026-11-03T12:04:00Z'];
  it('groups snapshots by trusted run identity, preserving reopens and missing dimensions', () => {
    const signals = [
      signal('f1', 'resolve', 1),
      signal('f1', 'reopen', 3),
      signal('f2', 'thumbs_down', 1, { reviewRunId: 'run-2' }),
      signal('f3', 'thumbs_up', 1, { reviewRunId: 'run-3' }),
    ];
    const result = scoreFeedbackPrecisionSeries(inputs, signals, runs, boundaries);
    expect(result).toHaveLength(8);
    expect(result.filter((row) => row.preset === 'fast' && row.modelRevision === 'v1')).toEqual([
      expect.objectContaining({ asOf: boundaries[0], accepted: 1, undetermined: 0, precision: 1 }),
      expect.objectContaining({
        asOf: boundaries[1],
        accepted: 0,
        undetermined: 1,
        precision: null,
      }),
    ]);
    expect(result.filter((row) => row.preset === null)).toHaveLength(2);
    expect(result.filter((row) => row.preset === 'deep')[0]).toMatchObject({
      rejected: 1,
      precision: 0,
    });
    expect(result.filter((row) => row.modelRevision === 'v2')[0]).toMatchObject({ accepted: 1 });
    expect(
      scoreFeedbackPrecisionSeries(
        [...inputs].reverse(),
        [...signals].reverse(),
        [...runs].reverse(),
        [...boundaries].reverse(),
      ),
    ).toEqual(result);
  });

  it('rejects inconsistent metadata, signals, and boundaries', () => {
    expect(() => scoreFeedbackPrecisionSeries(inputs, [], [...runs, runs[0]!], boundaries)).toThrow(
      'duplicate_run',
    );
    expect(() =>
      scoreFeedbackPrecisionSeries(
        inputs,
        [],
        [{ ...runs[0]!, reviewRunId: 'unknown' }],
        boundaries,
      ),
    ).toThrow('unknown_run');
    expect(() =>
      scoreFeedbackPrecisionSeries(
        inputs,
        [signal('f1', 'resolve', 1, { reviewRunId: 'run-2' })],
        runs,
        boundaries,
      ),
    ).toThrow('review_run_mismatch');
    expect(() => scoreFeedbackPrecisionSeries(inputs, [], runs, ['bad'])).toThrow(
      FeedbackPrecisionError,
    );
    expect(() =>
      scoreFeedbackPrecisionSeries(
        [{ ...inputs[0]!, modelProvenance: { reviewRunId: 'run-1', modelRevision: '' } }],
        [],
        [],
        boundaries,
      ),
    ).toThrow('provenance');
    expect(() =>
      scoreFeedbackPrecisionSeries(inputs, [], runs, [boundaries[0]!, '2026-11-03T14:02:00+02:00']),
    ).toThrow('duplicate_boundary');
  });
  it('attributes different models within the same run to their own findings', () => {
    const cohort = [
      {
        findingId: 'f1',
        reviewRunId: 'run-1',
        agentId: 'one',
        modelProvenance: {
          reviewRunId: 'run-1',
          provider: 'vendor',
          model: 'A',
          modelRevision: '1',
        },
      },
      {
        findingId: 'f2',
        reviewRunId: 'run-1',
        agentId: 'two',
        modelProvenance: {
          reviewRunId: 'run-1',
          provider: 'vendor',
          model: 'B',
          modelRevision: '2',
        },
      },
    ];
    expect(
      scoreFeedbackPrecisionSeries(
        cohort,
        [signal('f1', 'resolve', 1), signal('f2', 'thumbs_down', 1)],
        [{ reviewRunId: 'run-1', preset: 'fast' }],
        boundaries.slice(0, 1),
      ),
    ).toEqual([
      expect.objectContaining({
        agentId: 'one',
        preset: 'fast',
        model: 'A',
        modelRevision: '1',
        accepted: 1,
      }),
      expect.objectContaining({
        agentId: 'two',
        preset: 'fast',
        model: 'B',
        modelRevision: '2',
        rejected: 1,
      }),
    ]);
    expect(() =>
      scoreFeedbackPrecisionSeries(
        [{ ...cohort[0]!, modelProvenance: { reviewRunId: 'another', model: 'A' } }],
        [],
        [],
        boundaries,
      ),
    ).toThrow('provenance');
  });

  it('preserves seconds and fractions when UTC crosses into an expanded year', () => {
    const rows = scoreFeedbackPrecisionSeries(inputs.slice(0, 1), [], runs.slice(0, 1), [
      '9999-12-31T23:59:01.123400-01:00',
      '9999-12-31T23:59:00-01:00',
    ]);
    expect(rows.map((row) => row.asOf)).toEqual([
      '+010000-01-01T00:59:00Z',
      '+010000-01-01T00:59:01.1234Z',
    ]);
  });

  it('rejects oversized findings and signals before reading entries even without boundaries', () => {
    const oversized = new Proxy(new Array(100_001), {
      get(target, key, receiver) {
        if (key !== 'length') throw new Error('read an entry');
        return Reflect.get(target, key, receiver);
      },
    });
    expect(() => scoreFeedbackPrecisionSeries(oversized, [], [], [])).toThrow('too_many');
    expect(() => scoreFeedbackPrecisionSeries([], oversized, [], [])).toThrow('too_many');
  });
});
