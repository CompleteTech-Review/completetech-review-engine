import { describe, expect, it } from 'vitest';
import { FeedbackPrecisionError } from '../src/feedback-precision.js';
import {
  scoreFeedbackPrecisionPublicationCohorts,
  type FeedbackFindingPublication,
  type FeedbackRunPublication,
} from '../src/feedback-publication-cohorts.js';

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
});
