import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareLogConsumerFieldCooccurrence,
  type LogConsumerFieldCooccurrenceDiagnostic,
  type LogConsumerFieldCooccurrenceInput,
} from '../src/log-consumer-field-cooccurrence.js';

type LabeledDiagnostic = Exclude<LogConsumerFieldCooccurrenceDiagnostic, { code: 'inconclusive' }>;
interface CorpusCase {
  id: string;
  revision: string;
  input: LogConsumerFieldCooccurrenceInput;
  expected: LogConsumerFieldCooccurrenceDiagnostic[];
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/log-variant-combination-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'split-overlapping-consumer-pairs',
  'restored-combined-variant',
  'nullable-existing-and-identical-names-on-other-event',
  'incomplete-inventory',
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

function score(
  actual: readonly LogConsumerFieldCooccurrenceDiagnostic[],
  expected: readonly LogConsumerFieldCooccurrenceDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('log variant combination corpus v1', () => {
  it('replays the hand-labeled identities and reports complete-case precision and recall', () => {
    const corpus = loadCorpus();
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let unavailableCases = 0;

    for (const item of corpus.cases) {
      const result = compareLogConsumerFieldCooccurrence(item.input);
      const expectedStatus = item.expected.some(({ code }) => code === 'inconclusive')
        ? 'inconclusive'
        : 'complete';
      expect(result.status, `${item.id}: comparison status`).toBe(expectedStatus);
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (expectedStatus === 'inconclusive') {
        unavailableCases++;
      } else {
        totals.truePositives += measured.truePositives;
        totals.extras += measured.extras;
        totals.misses += measured.misses;
      }
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    console.info('log variant combination complete-comparison scores', {
      ...totals,
      precision,
      recall,
      unavailableCases,
    });
    expect(totals).toEqual({ truePositives: 3, extras: 0, misses: 0 });
    expect(unavailableCases).toBe(1);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('keeps matched combinations unchanged when consumer and field order changes', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'split-overlapping-consumer-pairs')!;
    const expected = compareLogConsumerFieldCooccurrence(item.input).diagnostics;
    const permutedInput: LogConsumerFieldCooccurrenceInput = {
      ...item.input,
      before: {
        ...item.input.before,
        contract: {
          ...item.input.before.contract,
          events: [...item.input.before.contract.events].reverse().map((event) => ({
            ...event,
            variants: [...event.variants].reverse().map((variant) => ({
              ...variant,
              fields: [...variant.fields].reverse(),
            })),
          })),
        },
      },
      after: {
        ...item.input.after,
        contract: {
          ...item.input.after.contract,
          events: [...item.input.after.contract.events].reverse().map((event) => ({
            ...event,
            variants: [...event.variants].reverse().map((variant) => ({
              ...variant,
              fields: [...variant.fields].reverse(),
            })),
          })),
        },
      },
      consumers: [...item.input.consumers].reverse().map((consumer) => ({
        ...consumer,
        combinations: [...consumer.combinations].reverse().map((combination) => ({
          ...combination,
          fields: [...combination.fields].reverse(),
        })),
      })),
    };
    expect(compareLogConsumerFieldCooccurrence(permutedInput).diagnostics).toEqual(expected);
    expect(score(expected, item.expected)).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a corrupted full identity as one extra and one miss', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'split-overlapping-consumer-pairs')!;
    const actual = compareLogConsumerFieldCooccurrence(item.input).diagnostics;
    const [firstLabel, ...otherLabels] = item.expected as [
      LabeledDiagnostic,
      ...LabeledDiagnostic[],
    ];
    expect(
      score(actual, [{ ...firstLabel, schemaVersion: 'consumer-v0' }, ...otherLabels]),
    ).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
