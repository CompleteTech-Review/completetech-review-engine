import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareCloneBlockGrowth,
  type CloneBlockGrowthObservation,
  type CloneBlockGrowthSettings,
  type CloneBlockGrowthSnapshot,
} from '../src/clone-block-growth.js';

type ExpectedObservation = CloneBlockGrowthObservation;
type CorpusCase = {
  id: string;
  headSettings?: CloneBlockGrowthSettings;
  base: Omit<CloneBlockGrowthSnapshot, 'settings'>;
  head: Omit<CloneBlockGrowthSnapshot, 'settings'>;
  expected: ExpectedObservation[];
  incomparable?: 'missing-coverage' | 'detector-settings-mismatch';
};
type Corpus = {
  version: number;
  corpusId: string;
  settings: CloneBlockGrowthSettings;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/clone-growth-corpus-v1/corpus.json', import.meta.url),
);
const labelKey = (item: Pick<ExpectedObservation, 'occurrenceId' | 'status'>) =>
  JSON.stringify([item.occurrenceId, item.status]);

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = unmatched.indexOf(label);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('CleanCode clone growth corpus v1 replay', () => {
  it('checks occurrence labels, inclusive lengths and head locations, then scores exact labels', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('clone-growth-corpus-v1');
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'equal-shrinkage',
        'growth-attributed-to-one-changed-endpoint',
        'incomplete-detector-output-incomparable',
        'inserted-lines-move-occurrence',
        'new-and-removed-pairs-are-not-growth',
        'settings-mismatch-incomparable',
        'two-occurrences-same-files-reversed-endpoints',
      ].sort(),
    );

    const expectedLabels: string[] = [];
    const actualLabels: string[] = [];
    const incomparableCases: string[] = [];
    for (const item of corpus.cases) {
      const result = compareCloneBlockGrowth({
        base: { ...item.base, settings: corpus.settings },
        head: { ...item.head, settings: item.headSettings ?? corpus.settings },
      });
      if (item.incomparable) {
        incomparableCases.push(item.id);
        expect(result, item.id).toEqual({
          status: 'incomparable',
          reason: item.incomparable,
          observations: [],
        });
        continue;
      }

      expect(result.status, item.id).toBe('comparable');
      if (result.status !== 'comparable') throw new Error(`${item.id}: expected comparable result`);
      expect(
        result.observations,
        `${item.id}: independent inclusive lengths and head locations`,
      ).toEqual(item.expected);
      expectedLabels.push(...item.expected.map(labelKey));
      actualLabels.push(...result.observations.map(labelKey));
    }

    const metrics = score(expectedLabels, actualLabels);
    console.info('Clone growth corpus exact-label scores', { ...metrics, incomparableCases });
    expect(metrics).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(incomparableCases).toEqual([
      'settings-mismatch-incomparable',
      'incomplete-detector-output-incomparable',
    ]);
    expect(expectedLabels).toHaveLength(5);

    const deliberatelyWrongLabel = [...actualLabels];
    deliberatelyWrongLabel[0] = labelKey({ occurrenceId: 'service-copy-1', status: 'shrinkage' });
    expect(score(expectedLabels, deliberatelyWrongLabel)).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 1,
      precision: 0.8,
      recall: 0.8,
    });
  });
});
