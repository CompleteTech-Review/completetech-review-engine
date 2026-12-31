import type { ScopingCorpus } from './scoping-corpus.js';
import { compareScopingReleases, type ScopeReleaseTolerance } from './scope-release-comparison.js';
import { scoreScopingReplay, type ScopingReplay } from './scoping-score.js';

const MAX_RELEASES = 100;

export interface ScopingReleaseHistoryInput {
  rubricId: string;
  corpus: ScopingCorpus;
  tolerance: ScopeReleaseTolerance;
  releases: { release: string; replay: ScopingReplay }[];
}

type ScopingReleaseHistoryMetric = {
  score: number | null;
  numerator: number;
  denominator: number;
};

function invalid(): never {
  throw new Error('Invalid scoping release history');
}

function identifier(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 200
  );
}

/** Report an ordered, bounded sequence of fictional corpus release replays. */
export function buildScopingReleaseHistory(input: ScopingReleaseHistoryInput) {
  if (
    !input ||
    !identifier(input.rubricId) ||
    !input.corpus ||
    !Array.isArray(input.releases) ||
    input.releases.length < 1 ||
    input.releases.length > MAX_RELEASES
  )
    invalid();

  const identities = new Set<string>();
  const releases = input.releases.map(({ release, replay }) => {
    if (!identifier(release) || identities.has(release)) invalid();
    identities.add(release);
    const report = scoreScopingReplay(input.corpus, replay);
    const aggregate = report.aggregate;
    return {
      release,
      metrics: {
        contradictionsCaught: {
          score: aggregate.contradictionsCaught,
          numerator: aggregate.contradictionsCount,
          denominator: aggregate.contradictionsExpected,
        },
        requirementCoverage: {
          score: aggregate.requirementCoverage,
          numerator: aggregate.requirementsCovered,
          denominator: aggregate.requirementsExpected,
        },
        roundsToCompletion: {
          score: aggregate.meanRoundsToCompletion,
          numerator: report.cases.reduce((sum, item) => sum + (item.roundsToCompletion ?? 0), 0),
          denominator: input.corpus.cases.length,
        },
      } satisfies Record<string, ScopingReleaseHistoryMetric>,
    };
  });

  const comparisons = input.releases.slice(1).map((candidate, index) => {
    const baseline = input.releases[index]!;
    const comparison = compareScopingReleases({
      baselineRelease: baseline.release,
      candidateRelease: candidate.release,
      rubricId: input.rubricId,
      corpus: input.corpus,
      baseline: baseline.replay,
      candidate: candidate.replay,
      tolerance: input.tolerance,
    });
    return {
      baselineRelease: comparison.baselineRelease,
      candidateRelease: comparison.candidateRelease,
      metrics: {
        contradictionsCaught: {
          change: comparison.metrics.contradictionsCaught.change,
          result: comparison.metrics.contradictionsCaught.result,
        },
        requirementCoverage: {
          change: comparison.metrics.requirementCoverage.change,
          result: comparison.metrics.requirementCoverage.result,
        },
        roundsToCompletion: {
          change: comparison.metrics.roundsToCompletion.change,
          result: comparison.metrics.roundsToCompletion.result,
        },
      },
      result: comparison.result,
    };
  });

  return {
    version: 1 as const,
    rubricId: input.rubricId,
    fixtureVersion: input.corpus.version,
    tolerance: input.tolerance,
    releases,
    comparisons,
  };
}
