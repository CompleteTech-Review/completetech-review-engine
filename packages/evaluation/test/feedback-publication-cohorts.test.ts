import { describe, expect, it } from 'vitest';
import { FeedbackPrecisionError } from '../src/feedback-precision.js';
import {
  scoreFeedbackPrecisionPublicationCohorts,
  type FeedbackFindingPublication,
  type FeedbackRunPublication,
} from '../src/feedback-publication-cohorts.js';
import { scoreFeedbackPrecisionSeries } from '../src/feedback-precision.js';

const run = { reviewRunId: 'run-1', preset: 'fast' };
const runPublication: FeedbackRunPublication = {
  reviewRunId: 'run-1',
  publishedAt: '2026-11-03T12:00:00Z',
};
const finding = (findingId: string) => ({
  findingId,
  reviewRunId: 'run-1',
  agentId: 'reviewer',
});
const findingPublication = (
  findingId: string,
  publishedAt: string,
): FeedbackFindingPublication => ({ findingId, publishedAt });
const signal = (findingId: string, kind: string, occurredAt: string, idempotencyKey: string) => ({
  findingId,
  reviewRunId: 'run-1',
  kind,
  source: 'api',
  actorType: 'user',
  actorId: 'github:7',
  occurredAt,
  idempotencyKey,
});

describe('feedback precision publication cohorts', () => {
  it('excludes later findings from earlier denominators and includes exact publication boundaries', () => {
    const rows = scoreFeedbackPrecisionPublicationCohorts(
      [finding('early'), finding('later')],
      [
        signal('early', 'resolve', '2026-11-03T12:01:00Z', 'early-verdict'),
        signal('later', 'thumbs_down', '2026-11-03T12:02:00Z', 'later-verdict'),
      ],
      [run],
      [runPublication],
      [
        findingPublication('early', '2026-11-03T12:00:01Z'),
        findingPublication('later', '2026-11-03T12:03:00Z'),
      ],
      ['2026-11-03T12:03:00Z', '2026-11-03T12:02:00Z'],
    );

    expect(rows).toEqual([
      expect.objectContaining({ asOf: '2026-11-03T12:02:00Z', findings: 1, accepted: 1 }),
      expect.objectContaining({ asOf: '2026-11-03T12:03:00Z', findings: 2, rejected: 1 }),
    ]);
  });

  it('waits for both run and finding publication and preserves reopened verdicts', () => {
    const rows = scoreFeedbackPrecisionPublicationCohorts(
      [finding('f1')],
      [
        signal('f1', 'resolve', '2026-11-03T12:01:00Z', 'resolve'),
        signal('f1', 'reopen', '2026-11-03T12:04:00Z', 'reopen'),
      ],
      [run],
      [{ reviewRunId: 'run-1', publishedAt: '2026-11-03T12:02:00Z' }],
      [findingPublication('f1', '2026-11-03T12:03:00Z')],
      ['2026-11-03T12:03:00Z', '2026-11-03T12:04:00Z'],
    );
    expect(
      rows.map(({ findings, accepted, undetermined }) => [findings, accepted, undetermined]),
    ).toEqual([
      [1, 1, 0],
      [1, 0, 1],
    ]);
  });

  it('compares publication instants across offsets and fractional precision', () => {
    const rows = scoreFeedbackPrecisionPublicationCohorts(
      [finding('f1')],
      [],
      [run],
      [{ reviewRunId: 'run-1', publishedAt: '2026-11-03T14:00:00.000000+02:00' }],
      [findingPublication('f1', '2026-11-03T12:00:00.123400Z')],
      ['2026-11-03T07:00:00-05:00', '2026-11-03T12:00:00.1234Z'],
    );
    expect(rows.map(({ findings }) => findings)).toEqual([1]);
    expect(rows.map(({ asOf }) => asOf)).toEqual(['2026-11-03T12:00:00.1234Z']);
  });

  it('requires one publication identity per run and finding', () => {
    expect(() =>
      scoreFeedbackPrecisionPublicationCohorts(
        [finding('f1')],
        [],
        [run],
        [],
        [findingPublication('f1', '2026-11-03T12:00:00Z')],
        ['2026-11-03T12:01:00Z'],
      ),
    ).toThrow('missing_run_publication');
    expect(() =>
      scoreFeedbackPrecisionPublicationCohorts(
        [finding('f1')],
        [],
        [run],
        [runPublication],
        [],
        ['2026-11-03T12:01:00Z'],
      ),
    ).toThrow('missing_finding_publication');
  });

  it('scores findings without optional run metadata only after their run is published', () => {
    const findings = [finding('f1'), { ...finding('f2'), reviewRunId: 'run-2' }];
    const publications = [
      runPublication,
      { reviewRunId: 'run-2', publishedAt: '2026-11-03T12:02:00Z' },
    ];
    const findingPublications = findings.map(({ findingId }) =>
      findingPublication(findingId, '2026-11-03T12:00:00Z'),
    );
    const rows = scoreFeedbackPrecisionPublicationCohorts(
      findings,
      [signal('f1', 'resolve', '2026-11-03T12:00:30Z', 'resolve')],
      [run],
      publications,
      findingPublications,
      ['2026-11-03T12:01:00Z', '2026-11-03T12:02:00Z'],
    );
    expect(rows).toEqual([
      expect.objectContaining({ asOf: '2026-11-03T12:02:00Z', preset: null, findings: 1 }),
      expect.objectContaining({
        asOf: '2026-11-03T12:01:00Z',
        preset: 'fast',
        findings: 1,
        accepted: 1,
      }),
      expect.objectContaining({
        asOf: '2026-11-03T12:02:00Z',
        preset: 'fast',
        findings: 1,
        accepted: 1,
      }),
    ]);
    expect(() =>
      scoreFeedbackPrecisionPublicationCohorts(
        findings,
        [],
        [run],
        [runPublication],
        findingPublications,
        [],
      ),
    ).toThrow('missing_run_publication');
    expect(() =>
      scoreFeedbackPrecisionPublicationCohorts(
        [finding('f1')],
        [],
        [],
        [],
        [findingPublications[0]!],
        [],
      ),
    ).toThrow('missing_run_publication');
    const withoutMetadata = scoreFeedbackPrecisionPublicationCohorts(
      [finding('f1')],
      [signal('f1', 'resolve', '2026-11-03T12:00:30Z', 'resolve')],
      [],
      [runPublication],
      [findingPublications[0]!],
      ['2026-11-03T12:01:00Z'],
    );
    expect(withoutMetadata).toEqual([
      expect.objectContaining({ preset: null, findings: 1, accepted: 1 }),
    ]);
  });

  it('validates signals for findings that are not yet published', () => {
    expect(() =>
      scoreFeedbackPrecisionPublicationCohorts(
        [finding('future')],
        [signal('missing', 'resolve', '2026-11-03T12:01:00Z', 'bad')],
        [run],
        [runPublication],
        [findingPublication('future', '2026-11-03T12:09:00Z')],
        ['2026-11-03T12:02:00Z'],
      ),
    ).toThrow('unknown_finding');
  });

  it('keeps unknown model dimensions as null and rejects malformed publication times', () => {
    const unknownModel = {
      ...finding('f1'),
      modelProvenance: { reviewRunId: 'run-1', provider: 'vendor' },
    };
    const rows = scoreFeedbackPrecisionPublicationCohorts(
      [unknownModel],
      [],
      [run],
      [runPublication],
      [findingPublication('f1', '2026-11-03T12:00:00Z')],
      ['2026-11-03T12:01:00Z'],
    );
    expect(rows[0]).toMatchObject({ provider: 'vendor', model: null, modelRevision: null });
    expect(() =>
      scoreFeedbackPrecisionPublicationCohorts(
        [finding('f1')],
        [],
        [run],
        [{ reviewRunId: 'run-1', publishedAt: 'bad' }],
        [findingPublication('f1', '2026-11-03T12:00:00Z')],
        ['2026-11-03T12:01:00Z'],
      ),
    ).toThrow(FeedbackPrecisionError);
  });

  it('rejects accessor-backed evidence before it can change between validation and filtering', () => {
    let reads = 0;
    const unstableFinding = {
      reviewRunId: 'run-1',
      agentId: 'reviewer',
      get findingId() {
        reads++;
        return reads === 1 ? 'f1' : 'f2';
      },
      modelProvenance: {
        reviewRunId: 'run-1',
        provider: 'vendor',
        model: 'model',
        get modelRevision() {
          reads++;
          return reads === 1 ? 'rev-a' : 'rev-b';
        },
      },
    };
    expect(() =>
      scoreFeedbackPrecisionPublicationCohorts(
        [unstableFinding],
        [],
        [run],
        [runPublication],
        [findingPublication('f1', '2026-11-03T12:00:00Z')],
        ['2026-11-03T12:01:00Z'],
      ),
    ).toThrow('unsupported_input');
    expect(reads).toBe(0);
  });

  it('matches independent per-boundary series across fractional publications and reordered redeliveries', () => {
    const findings = [finding('early'), finding('late')];
    const signals = [
      {
        ...signal('early', 'resolve', '2026-11-03T12:00:00.900000Z', 'delivery'),
        source: 'github_review_thread',
      },
      {
        ...signal('early', 'resolve', '2026-11-03T12:00:00.100000Z', 'delivery'),
        source: 'github_review_thread',
      },
      signal('late', 'thumbs_down', '2026-11-03T12:00:01Z', 'late-verdict'),
    ];
    const runs = [run];
    const runPublications = [runPublication];
    const findingPublications = [
      findingPublication('early', '2026-11-03T12:00:00Z'),
      findingPublication('late', '2026-11-03T12:00:00.5000000001Z'),
    ];
    const boundaries = ['2026-11-03T12:00:00.5Z', '2026-11-03T12:00:00.5000000001Z'];
    const rows = scoreFeedbackPrecisionPublicationCohorts(
      findings,
      signals,
      runs,
      runPublications,
      findingPublications,
      boundaries,
    );
    const expected = boundaries.flatMap((boundary, index) => {
      const eligible = index === 0 ? findings.slice(0, 1) : findings;
      const ids = new Set(eligible.map(({ findingId }) => findingId));
      const eligibleSignals = signals.filter((item) => ids.has(item.findingId));
      return scoreFeedbackPrecisionSeries(eligible, eligibleSignals, runs, [boundary]);
    });
    expect(rows).toEqual(expected);
    expect(rows.map(({ asOf, findings: count }) => [asOf, count])).toEqual([
      ['2026-11-03T12:00:00.5Z', 1],
      ['2026-11-03T12:00:00.5000000001Z', 2],
    ]);
    expect(rows[0]?.accepted).toBe(1);
  });
});
