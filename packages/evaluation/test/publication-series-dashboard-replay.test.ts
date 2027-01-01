import { describe, expect, it } from 'vitest';
import fixture from '../../../fixtures/evaluation/publication-series-dashboard-replay-v1/fixture.json' with { type: 'json' };
import { scoreFeedbackPrecisionPublicationCohorts } from '../src/feedback-publication-cohorts.js';

describe('publication series dashboard replay fixture', () => {
  it('reproduces the expected publication-cohort series rows', () => {
    const rows = scoreFeedbackPrecisionPublicationCohorts(
      fixture.findings,
      fixture.trustedInputSignals,
      fixture.runs,
      fixture.runPublications,
      fixture.findingPublications,
      fixture.boundaries,
    );

    expect(rows).toEqual(fixture.expectedPoints);
  });

  it('never lets a future finding contribute to an earlier row', () => {
    const firstBoundary = fixture.boundaries[0]!;
    const earlierRows = scoreFeedbackPrecisionPublicationCohorts(
      fixture.findings,
      fixture.trustedInputSignals,
      fixture.runs,
      fixture.runPublications,
      fixture.findingPublications,
      fixture.boundaries,
    ).filter((row) => row.asOf === firstBoundary);

    const earlyFindings = fixture.findings.filter(
      (finding) =>
        finding.findingId === 'finding-r1-early' ||
        finding.findingId === 'finding-r1-noverdict' ||
        finding.findingId === 'finding-r2-later-reject',
    );
    const earlyIds = new Set(earlyFindings.map((finding) => finding.findingId));
    const earlyRunIds = new Set(earlyFindings.map((finding) => finding.reviewRunId));
    const earlyRowsWithoutFuture = scoreFeedbackPrecisionPublicationCohorts(
      earlyFindings,
      fixture.trustedInputSignals.filter((signal) => earlyIds.has(signal.findingId)),
      fixture.runs.filter((run) => earlyRunIds.has(run.reviewRunId)),
      fixture.runPublications.filter((publication) => earlyRunIds.has(publication.reviewRunId)),
      fixture.findingPublications.filter((publication) => earlyIds.has(publication.findingId)),
      [firstBoundary],
    );

    expect(earlierRows).toEqual(earlyRowsWithoutFuture);
    expect(earlierRows.some((row) => row.agentId === 'style-reviewer')).toBe(false);
    expect(earlierRows.find((row) => row.modelRevision === 'rev-1')?.findings).toBe(2);
    expect(earlierRows.find((row) => row.modelRevision === 'rev-2')?.findings).toBe(1);
  });
});
