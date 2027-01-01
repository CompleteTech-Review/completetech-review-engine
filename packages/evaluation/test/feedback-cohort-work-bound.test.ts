import { describe, expect, it } from 'vitest';
import { scoreFeedbackPrecisionSeries } from '../src/feedback-precision.js';
import {
  scoreFeedbackPrecisionPublicationCohorts,
  type FeedbackFindingPublication,
  type FeedbackRunPublication,
} from '../src/feedback-publication-cohorts.js';

const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T12:00:00Z`;
const runPublication = (reviewRunId: string, publishedAt: string): FeedbackRunPublication => ({
  reviewRunId,
  publishedAt,
});
const findingPublication = (
  findingId: string,
  publishedAt: string,
): FeedbackFindingPublication => ({
  findingId,
  publishedAt,
});
const finding = (findingId: string, reviewRunId: string) => ({
  findingId,
  reviewRunId,
  agentId: `agent-${findingId}`,
});
const signal = (findingId: string, reviewRunId: string, idempotencyKey: string) => ({
  findingId,
  reviewRunId,
  kind: 'resolve',
  source: 'api',
  actorType: 'user',
  actorId: 'github:7',
  occurredAt: at(2),
  idempotencyKey,
});

describe('feedback cohort work bound', () => {
  it('indexes large run inventories once when only a few findings are eligible', () => {
    const findings = Array.from({ length: 240 }, (_, i) => finding(`f${i}`, `r${i}`));
    const runs = Array.from({ length: findings.length }, (_, i) => ({
      reviewRunId: `r${i}`,
      preset: i < 2 ? 'fast' : 'later',
    }));
    let metadataReads = 0;
    const countedRuns = runs.map(
      (run) =>
        new Proxy(run, {
          get(target, key, receiver) {
            if (key === 'reviewRunId') metadataReads++;
            return Reflect.get(target, key, receiver);
          },
        }),
    );
    const runPublications = findings.map(({ reviewRunId }, i) =>
      runPublication(reviewRunId, i < 2 ? at(1) : at(25)),
    );
    const boundaries = Array.from({ length: 20 }, (_, i) => at(i + 2));

    const result = scoreFeedbackPrecisionPublicationCohorts(
      findings,
      findings
        .slice(0, 2)
        .map(({ findingId, reviewRunId }) => signal(findingId, reviewRunId, `signal-${findingId}`)),
      countedRuns,
      runPublications,
      findings.map(({ findingId }) => findingPublication(findingId, at(1))),
      boundaries,
    );

    expect(result).toHaveLength(40);
    // Full validation and indexing are linear; only the two eligible run records
    // are revisited by each boundary's series call.
    expect(metadataReads).toBeLessThan(240 * 7 + boundaries.length * 5);
  });

  it('returns no rows for empty findings across many boundaries', () => {
    expect(
      scoreFeedbackPrecisionPublicationCohorts(
        [],
        [],
        [],
        [],
        [],
        Array.from(
          { length: 80 },
          (_, i) =>
            `2026-11-01T${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00Z`,
        ),
      ),
    ).toEqual([]);
  });

  it('validates malformed unused publication records before cohort filtering', () => {
    expect(() =>
      scoreFeedbackPrecisionPublicationCohorts(
        [finding('f1', 'r1')],
        [],
        [],
        [runPublication('r1', at(1)), runPublication('r1', 'invalid')],
        [findingPublication('f1', at(1))],
        [at(2)],
      ),
    ).toThrow('run_publication');
  });

  it('does not admit an early finding before its later run publication', () => {
    const rows = scoreFeedbackPrecisionPublicationCohorts(
      [finding('early-finding', 'late-run')],
      [],
      [{ reviewRunId: 'late-run', preset: 'fast' }],
      [runPublication('late-run', at(3))],
      [findingPublication('early-finding', at(1))],
      [at(2), at(3)],
    );
    expect(rows.map(({ asOf, findings: count }) => [asOf, count])).toEqual([[at(3), 1]]);
  });

  it('matches independently filtered series calls for shuffled small histories', () => {
    const allFindings = [
      { ...finding('f1', 'r1'), modelProvenance: { reviewRunId: 'r1', provider: 'p' } },
      finding('f2', 'r2'),
      finding('f3', 'r1'),
    ];
    const allSignals = [
      signal('f1', 'r1', 's1'),
      { ...signal('f2', 'r2', 's2'), kind: 'thumbs_down', occurredAt: at(4) },
    ];
    const runs = [
      { reviewRunId: 'r1', preset: 'fast' },
      { reviewRunId: 'r2', preset: null },
    ];
    const runPubs = [runPublication('r2', at(2)), runPublication('r1', at(1))];
    const findingPubs = [
      findingPublication('f3', at(2)),
      findingPublication('f1', at(1)),
      findingPublication('f2', at(3)),
    ];
    const boundaries = [at(4), at(2), at(3)];
    const actual = scoreFeedbackPrecisionPublicationCohorts(
      [...allFindings].reverse(),
      [...allSignals].reverse(),
      [...runs].reverse(),
      runPubs,
      findingPubs,
      boundaries,
    );
    const expected = boundaries
      .flatMap((boundary) => {
        const eligible = allFindings.filter(
          ({ findingId, reviewRunId }) =>
            runPubs.find((item) => item.reviewRunId === reviewRunId)!.publishedAt <= boundary &&
            findingPubs.find((item) => item.findingId === findingId)!.publishedAt <= boundary,
        );
        const ids = new Set(eligible.map(({ findingId }) => findingId));
        const eligibleRuns = new Set(eligible.map(({ reviewRunId }) => reviewRunId));
        return scoreFeedbackPrecisionSeries(
          eligible,
          allSignals.filter(({ findingId }) => ids.has(findingId)),
          runs.filter(({ reviewRunId }) => eligibleRuns.has(reviewRunId)),
          [boundary],
        );
      })
      .sort((a, b) =>
        `${a.agentId}|${a.preset}|${a.provider}|${a.model}|${a.modelRevision}|${a.asOf}`.localeCompare(
          `${b.agentId}|${b.preset}|${b.provider}|${b.model}|${b.modelRevision}|${b.asOf}`,
        ),
      );
    expect(actual).toEqual(expected);
  });
});
