import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reviewQueueRetentionDrainFit } from '../src/queue-retention-drain-fit.js';

interface CorpusCase {
  readonly id: string;
  readonly snapshot: Record<string, unknown>;
  readonly capacity: Record<string, unknown>;
  readonly expected: Record<string, unknown>;
  readonly shortfallLabel: boolean | null;
  readonly unavailable: boolean;
}

interface Corpus {
  readonly version: number;
  readonly cases: readonly CorpusCase[];
}

const corpus = JSON.parse(
  readFileSync(
    resolve(
      import.meta.dirname,
      '../../../fixtures/evaluation/queue-lifetime-corpus-v1/corpus.json',
    ),
    'utf8',
  ),
) as Corpus;

function scoreShortfallLabels(actual: ReadonlySet<string>, expected: ReadonlySet<string>) {
  const truePositives = [...actual].filter((id) => expected.has(id)).length;
  const falsePositives = [...actual].filter((id) => !expected.has(id)).length;
  const misses = [...expected].filter((id) => !actual.has(id)).length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + misses),
  };
}

describe('queue retention drain fit synthetic corpus', () => {
  it('replays each independent case with exact duration and attribution checks', () => {
    expect(corpus.version).toBe(1);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const predictedShortfalls = new Set<string>();
    const expectedShortfalls = new Set<string>();
    const unavailable: string[] = [];

    for (const entry of corpus.cases) {
      const result = reviewQueueRetentionDrainFit({
        snapshot: entry.snapshot,
        capacity: entry.capacity,
      });
      const snapshot = entry.snapshot as {
        queue: { scope: string; name: string };
        revision: string;
      };

      expect(result).toMatchObject(entry.expected);
      expect(result.queue).toEqual(snapshot.queue);
      expect(result.revision).toBe(snapshot.revision);
      expect(result.evidenceLevel).toBe('model_inferred');
      if (result.code === 'projected-shortfall') predictedShortfalls.add(entry.id);
      if (entry.shortfallLabel === true) expectedShortfalls.add(entry.id);
      if (entry.unavailable) unavailable.push(entry.id);
      expect(entry.unavailable).toBe(entry.shortfallLabel === null);
    }

    expect(unavailable.sort()).toEqual(['missing-capacity', 'unknown-age']);
    expect(scoreShortfallLabels(predictedShortfalls, expectedShortfalls)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('matches labels one to one and rejects a deliberately wrong label', () => {
    const expectedShortfalls = new Set(
      corpus.cases.filter((entry) => entry.shortfallLabel === true).map(({ id }) => id),
    );
    const wrongPredictions = new Set(expectedShortfalls);
    wrongPredictions.delete('safe-input-bigint-intermediate');
    wrongPredictions.add('exact-fit');

    expect(scoreShortfallLabels(wrongPredictions, expectedShortfalls)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
