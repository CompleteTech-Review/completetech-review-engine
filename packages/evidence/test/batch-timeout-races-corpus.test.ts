import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { reviewQueueBatchFillTime } from '../src/queue-batch-fill-time.js';

type Label = {
  scope: string;
  name: string;
  revision: string;
  code: string;
  earliestFullBatchMilliseconds?: string;
  accumulatedStrictlyBeforeTimeout?: string;
};
type Case = {
  id: string;
  kind: 'seeded' | 'clean';
  queues: unknown[];
  expected: Label[];
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/batch-timeout-races-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-timeout-one-ms-before-fill',
  'seeded-exact-fill-timeout-tie',
  'clean-fill-one-ms-before-timeout',
  'minimum-size-one-including-zero-timeout',
  'same-queue-name-distinct-scopes',
  'incomplete-settings',
  'large-product-exact-decimal',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(observation));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function evaluate(item: Case): Label[] {
  return reviewQueueBatchFillTime({ queues: item.queues }).observations.map((observation) => ({
    scope: observation.queue.scope,
    name: observation.queue.name,
    revision: observation.revision,
    code: observation.code,
    ...(observation.earliestFullBatchMilliseconds === undefined
      ? {}
      : { earliestFullBatchMilliseconds: observation.earliestFullBatchMilliseconds }),
    ...(observation.accumulatedStrictlyBeforeTimeout === undefined
      ? {}
      : { accumulatedStrictlyBeforeTimeout: observation.accumulatedStrictlyBeforeTimeout }),
  }));
}

describe('queue batch timeout race corpus v1', () => {
  it('matches hand-labeled seeded and clean cases one to one and measures precision and recall', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let falsePositives = 0;
    let misses = 0;
    let seededCases = 0;
    let cleanCases = 0;

    for (const item of corpus.cases) {
      if (item.kind === 'seeded') seededCases++;
      else cleanCases++;
      const measured = score(evaluate(item), item.expected);
      expect(measured.falsePositives, `${item.id}: extra observations`).toBe(0);
      expect(measured.misses, `${item.id}: missed labels`).toBe(0);
      truePositives += measured.truePositives;
      falsePositives += measured.falsePositives;
      misses += measured.misses;
    }

    const precisionDenominator = truePositives + falsePositives;
    const recallDenominator = truePositives + misses;
    const precision = truePositives / precisionDenominator;
    const recall = truePositives / recallDenominator;
    console.info('batch timeout races corpus scores', {
      truePositives,
      falsePositives,
      misses,
      precision: `${truePositives}/${precisionDenominator}`,
      recall: `${truePositives}/${recallDenominator}`,
      seededCases,
      cleanCases,
    });
    expect({ truePositives, falsePositives, misses }).toEqual({
      truePositives: 9,
      falsePositives: 0,
      misses: 0,
    });
    expect({ precisionDenominator, recallDenominator, precision, recall }).toEqual({
      precisionDenominator: 9,
      recallDenominator: 9,
      precision: 1,
      recall: 1,
    });
    expect({ seededCases, cleanCases }).toEqual({ seededCases: 5, cleanCases: 2 });
  });

  it('demonstrates that an incorrect expected label lowers both scores', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'seeded-exact-fill-timeout-tie')!;
    const [correct] = item.expected;
    expect(correct).toBeDefined();
    const perturbed = [{ ...correct!, code: 'batch-before-timeout' }];
    const measured = score(evaluate(item), perturbed);
    expect(measured).toEqual({ truePositives: 0, falsePositives: 1, misses: 1 });
    expect(measured.truePositives / (measured.truePositives + measured.falsePositives)).toBe(0);
    expect(measured.truePositives / (measured.truePositives + measured.misses)).toBe(0);
  });
});
