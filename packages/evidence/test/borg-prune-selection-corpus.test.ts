import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  reviewBorgPruneCoverage,
  type BorgPruneCoverageInput,
  type BorgPruneSeriesAssessment,
} from '../src/borg-prune-coverage.js';

type CorpusCase = {
  id: string;
  input: BorgPruneCoverageInput;
  expectedLostSeriesIds: string[];
  expectedAssessments: Record<string, Partial<BorgPruneSeriesAssessment>>;
  expectedMovedSources?: BorgPruneSeriesAssessment['sources'];
  expectedUnknownReasons?: string[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/borg-prune-selection-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function score(expected: readonly string[], predicted: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const label of predicted) {
    const index = unmatched.indexOf(label);
    if (index === -1) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = predicted.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: predicted.length ? truePositives / predicted.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('Borg prune selection corpus v1', () => {
  it('replays stable series labels, uncertainty and source attribution', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      corpusId: string;
      cases: CorpusCase[];
      negativeControl: { expected: string[]; predicted: string[] };
    };
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('borg-prune-selection-corpus-v1');
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      ['moved-series-rule-left-behind', 'unknown-membership-and-incomplete-selection'].sort(),
    );

    const expectedLabels: string[] = [];
    const predictedLabels: string[] = [];
    for (const item of corpus.cases) {
      const report = reviewBorgPruneCoverage(item.input);
      const predicted = report.finalRuleLosses.map(({ seriesId }) => seriesId);
      expect(predicted, `${item.id}: exact lost series identities`).toEqual(
        item.expectedLostSeriesIds,
      );
      for (const [seriesId, expected] of Object.entries(item.expectedAssessments)) {
        expect(
          report.assessments.find((assessment) => assessment.seriesId === seriesId),
        ).toMatchObject(expected);
      }
      if (item.expectedMovedSources) {
        expect(report.assessments.find(({ seriesId }) => seriesId === 'moved-db')?.sources).toEqual(
          item.expectedMovedSources,
        );
      }
      if (item.expectedUnknownReasons) {
        expect(report.unknownSelections.map(({ reason }) => reason)).toEqual(
          item.expectedUnknownReasons,
        );
        expect(report.finalRuleLosses).toEqual([]);
        expect(report.uncertainSeries.map(({ seriesId }) => seriesId)).toEqual(['uncertain-db']);
      }
      expectedLabels.push(...item.expectedLostSeriesIds);
      predictedLabels.push(...predicted);
    }

    expect(score(expectedLabels, predictedLabels)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(corpus.negativeControl.expected, corpus.negativeControl.predicted)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
