import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareBorgArchiveRegressions } from '../src/borg-archive-regressions.js';
import type {
  BorgArchiveRegressionRevision,
  BorgArchiveRegressionsReport,
} from '../src/borg-archive-regressions.js';
import type { RequiredBorgArchiveSeries } from '../src/borg-archive-coverage.js';

type Expected = Pick<
  BorgArchiveRegressionsReport,
  'regressions' | 'uncertainSelectors' | 'diagnostics'
>;
type CorpusCase = {
  id: string;
  description: string;
  requiredSeries: RequiredBorgArchiveSeries[];
  previous: BorgArchiveRegressionRevision;
  head: BorgArchiveRegressionRevision;
  expected: Expected;
};

const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/borg-retention-crossings-v1/corpus.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as { version: number; corpusId: string; cases: CorpusCase[] };

const canonical = (finding: Expected['regressions'][number]) =>
  JSON.stringify([
    finding.repository,
    finding.series,
    finding.archiveSelector,
    finding.interval,
    finding.previousSources,
    finding.headSources,
  ]);

function score(expected: string[], predicted: string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const item of predicted) {
    const match = remaining.indexOf(item);
    if (match < 0) falsePositives += 1;
    else {
      truePositives += 1;
      remaining.splice(match, 1);
    }
  }
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives),
    recall:
      truePositives + falseNegatives === 0 ? 1 : truePositives / (truePositives + falseNegatives),
  };
}

describe('Borg retention crossing corpus v1', () => {
  it('replays the complete case inventory, exact results, and per-PR scoped scores', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('borg-retention-crossings-v1');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'daily-count-crosses-floor-with-weekly-sibling',
      'complete-disappearance',
      'changed-selector-is-separately-uncertain',
      'incomplete-head-suppresses-regression',
      'unchanged-shortfall-is-not-new-regression',
      'healthy-clean-control',
    ]);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const expectedByCase = new Map<string, string[]>();
    const predictedByCase = new Map<string, string[]>();
    for (const fixture of corpus.cases) {
      const result = compareBorgArchiveRegressions({
        requiredSeries: fixture.requiredSeries,
        previous: fixture.previous,
        head: fixture.head,
      });
      expect(
        {
          regressions: result.regressions,
          uncertainSelectors: result.uncertainSelectors,
          diagnostics: result.diagnostics,
        },
        fixture.id,
      ).toEqual(fixture.expected);

      const expectedKeys = fixture.expected.regressions.map(canonical);
      const predictedKeys = result.regressions.map(canonical);
      expectedByCase.set(fixture.id, expectedKeys);
      predictedByCase.set(fixture.id, predictedKeys);
      expect(score(expectedKeys, predictedKeys), fixture.id).toEqual({
        truePositives: expectedKeys.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
      });
    }

    const expected = [...expectedByCase.values()].flat();
    const predicted = [...predictedByCase.values()].flat();
    expect(score(expected, predicted)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });

    const duplicate = [...predicted, predicted[0]!];
    expect(score(expected, duplicate)).toMatchObject({
      truePositives: 3,
      falsePositives: 1,
      precision: 0.75,
      recall: 1,
    });
    expect(score(expected, predicted.slice(1))).toMatchObject({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 1,
      precision: 1,
      recall: 2 / 3,
    });
  });
});
