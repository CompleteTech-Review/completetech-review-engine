import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareLogConsumerContracts,
  type LogConsumerContractsDiagnostic,
  type LogConsumerContractsInput,
} from '../src/log-consumer-contracts.js';

type LabeledDiagnostic = Exclude<LogConsumerContractsDiagnostic, { code: 'inconclusive' }>;
interface CorpusCase {
  id: string;
  revision: string;
  input: LogConsumerContractsInput;
  expected: LogConsumerContractsDiagnostic[];
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/log-consumer-impact-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'remove-latency-field',
  'make-latency-nullable',
  'delete-request-event',
  'stale-consumer-version-existing-mismatch',
  'incomplete-consumer-inventory',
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
  actual: readonly LogConsumerContractsDiagnostic[],
  expected: readonly LogConsumerContractsDiagnostic[],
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

describe('log consumer impact corpus v1', () => {
  it('replays every revision through the real comparator and scores exact labels', () => {
    const corpus = loadCorpus();
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let unavailable = 0;

    for (const item of corpus.cases) {
      const result = compareLogConsumerContracts(item.input);
      const expectedStatus = item.expected.some(({ code }) => code === 'inconclusive')
        ? 'inconclusive'
        : 'complete';
      expect(result.status, `${item.id}: comparison status`).toBe(expectedStatus);
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (expectedStatus === 'inconclusive') {
        unavailable++;
      } else {
        totals.truePositives += measured.truePositives;
        totals.extras += measured.extras;
        totals.misses += measured.misses;
      }
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    console.info('log consumer contract complete-comparison scores', {
      ...totals,
      precision,
      recall,
      unavailableCases: unavailable,
    });
    expect(totals).toEqual({ truePositives: 5, extras: 0, misses: 0 });
    expect(unavailable).toBe(1);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('counts a correct diagnostic attributed to the wrong consumer as an extra and a miss', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'remove-latency-field')!;
    const actual = compareLogConsumerContracts(item.input).diagnostics;
    const [label] = item.expected as [LabeledDiagnostic];
    expect(score(actual, [{ ...label, consumerId: 'audit_sink' }])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
