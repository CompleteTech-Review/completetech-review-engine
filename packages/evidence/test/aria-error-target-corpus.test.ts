import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  inspectAriaErrorMessageLinks,
  type AriaErrorMessageDocument,
  type AriaErrorMessageObservation,
  type AriaErrorMessageResult,
} from '../src/aria-error-message-links.js';

interface CorpusCase {
  id: string;
  documents: AriaErrorMessageDocument[];
  expectedResults: AriaErrorMessageResult[];
  expectedObservations: AriaErrorMessageObservation[];
  unavailable?: boolean;
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/aria-error-target-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'scope-and-validity-matrix',
  'dynamically-populated-document',
  'incomplete-tree',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(
  actual: readonly AriaErrorMessageObservation[],
  expected: readonly AriaErrorMessageObservation[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(observation));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('ARIA error target corpus v1', () => {
  it('matches exact observations and result labels while separating unavailable evidence', () => {
    const corpus = loadCorpus();
    const scoreTotal = { truePositives: 0, extras: 0, misses: 0 };
    let definiteDefects = 0;
    let unavailableReferences = 0;

    for (const item of corpus.cases) {
      const actual = inspectAriaErrorMessageLinks({ documents: item.documents });
      expect(actual.results, `${item.id}: exact control outcomes`).toEqual(item.expectedResults);
      expect(actual.observations.length, `${item.id}: one observation per defect`).toBe(
        item.expectedObservations.length,
      );
      if (item.unavailable) {
        expect(actual.observations, `${item.id}: no definite defect`).toEqual([]);
        expect(actual.results.every(({ status }) => status === 'unknown')).toBe(true);
        unavailableReferences += actual.results.length;
        continue;
      }
      const measured = score(actual.observations, item.expectedObservations);
      expect(measured.extras, `${item.id}: extra labels`).toBe(0);
      expect(measured.misses, `${item.id}: missed labels`).toBe(0);
      scoreTotal.truePositives += measured.truePositives;
      scoreTotal.extras += measured.extras;
      scoreTotal.misses += measured.misses;
      definiteDefects += item.expectedObservations.length;
    }

    const precision = scoreTotal.truePositives / (scoreTotal.truePositives + scoreTotal.extras);
    const recall = scoreTotal.truePositives / (scoreTotal.truePositives + scoreTotal.misses);
    console.info('ARIA error target corpus scores', {
      ...scoreTotal,
      definiteDefects,
      unavailableReferences,
      precision,
      recall,
    });
    expect(scoreTotal).toEqual({ truePositives: 3, extras: 0, misses: 0 });
    expect(definiteDefects).toBe(3);
    expect(unavailableReferences).toBe(2);
  });

  it('rejects a label assigned to the wrong control even when totals match', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(({ id }) => id === 'scope-and-validity-matrix')!;
    const actual = inspectAriaErrorMessageLinks({ documents: seeded.documents });
    const wrongLocation = seeded.expectedObservations.map((observation, index) =>
      index === 0
        ? { ...observation, location: { ...observation.location, line: 999 } }
        : observation,
    );
    expect(wrongLocation).toHaveLength(actual.observations.length);
    expect(score(actual.observations, wrongLocation)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 1,
    });
  });
});
