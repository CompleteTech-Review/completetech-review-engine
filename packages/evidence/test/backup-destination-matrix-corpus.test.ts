import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  reviewBackupDestinationCoverage,
  type BackupDestinationCoverageInput,
  type BackupDestinationCoverageReport,
} from '../src/backup-destination-coverage.js';

type GapLabel = { hostId: string; path: string; repositoryId: string };
type ExpectedSource = {
  hostId: string;
  path: string;
  status: string;
  coveredSomewhere: boolean;
  destinations: { repositoryId: string; status: string }[];
};
type CorpusCase = BackupDestinationCoverageInput & {
  id: string;
  expected: ExpectedSource[];
  confirmedGaps: GapLabel[];
  unavailable: boolean;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/backup-destination-matrix-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const gapKey = (gap: GapLabel) => JSON.stringify([gap.hostId, gap.path, gap.repositoryId]);
const actualGaps = (report: BackupDestinationCoverageReport): GapLabel[] =>
  report.sources.flatMap((source) =>
    source.destinations
      .filter((destination) => destination.status !== 'covered' && destination.status !== 'unknown')
      .map((destination) => ({
        hostId: source.hostId,
        path: source.path,
        repositoryId: destination.repositoryId,
      })),
  );

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = unmatched.indexOf(observation);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('backup destination matrix corpus v1', () => {
  it('checks exact case coverage, full status matrices, and independently labeled gaps', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'absent-destination-while-sibling-covered',
        'disabled-only-job',
        'exclusion-patterns-across-destinations',
        'fully-covered-multiple-sources',
        'incomplete-inventory-and-unknown-job',
        'restored-job',
        'unrelated-host-shares-path',
      ].sort(),
    );

    const expectedGaps: string[] = [];
    const observedGaps: string[] = [];
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      const report = reviewBackupDestinationCoverage({
        inventoryComplete: item.inventoryComplete,
        requiredSources: item.requiredSources,
        requiredRepositoryIds: item.requiredRepositoryIds,
        jobs: item.jobs,
      });
      expect(
        report.sources.map(({ hostId, path, status, coveredSomewhere, destinations }) => ({
          hostId,
          path,
          status,
          coveredSomewhere,
          destinations: destinations.map(({ repositoryId, status: destinationStatus }) => ({
            repositoryId,
            status: destinationStatus,
          })),
        })),
        item.id,
      ).toEqual(item.expected);

      if (item.unavailable) {
        unavailableCases++;
        expect(
          item.expected.every((source) => source.status === 'unknown'),
          item.id,
        ).toBe(true);
        expect(item.confirmedGaps, item.id).toEqual([]);
        expect(actualGaps(report), item.id).toEqual([]);
        continue;
      }

      const independentlyAuthored = item.confirmedGaps.map(gapKey);
      const observed = actualGaps(report).map(gapKey);
      expect(observed, `${item.id}: host/path/repository gaps`).toEqual(independentlyAuthored);
      expectedGaps.push(...independentlyAuthored);
      observedGaps.push(...observed);
    }

    const metrics = score(expectedGaps, observedGaps);
    console.info('Backup destination matrix confirmed-gap scores', {
      ...metrics,
      unavailableCases,
    });
    expect(metrics).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toBe(1);

    const deliberatelyWrongLabel = [...observedGaps];
    deliberatelyWrongLabel[0] = gapKey({
      hostId: 'wrong-host',
      path: '/srv/database',
      repositoryId: 'repo-copper',
    });
    expect(score(expectedGaps, deliberatelyWrongLabel)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
  });
});
