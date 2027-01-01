import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareLogArrayElementContracts,
  type LogArrayElementContractsInput,
  type LogArrayElementDiagnostic,
} from '../src/log-array-element-contracts.js';

interface CorpusCase {
  id: string;
  input: LogArrayElementContractsInput;
  expected: LogArrayElementDiagnostic[];
}

const corpusUrl = new URL(
  '../../../fixtures/evaluation/log-array-member-contracts-corpus-v1/corpus.json',
  import.meta.url,
);

function loadCases() {
  const corpus = JSON.parse(readFileSync(corpusUrl, 'utf8')) as {
    version: number;
    cases: CorpusCase[];
  };
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
    'heterogeneous-attempts',
    'nested-member-loss',
    'optional-member-additions',
    'remove-required-jobs',
  ]);
  return corpus.cases;
}

function score(
  expected: readonly LogArrayElementDiagnostic[],
  actual: readonly LogArrayElementDiagnostic[],
) {
  const remaining = [...expected];
  let extras = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index === -1) extras++;
    else remaining.splice(index, 1);
  }
  return { truePositives: actual.length - extras, extras, misses: remaining.length };
}

describe('SignalWatch log array member contracts corpus v1', () => {
  it('scores complete revisions by exact diagnostic identity within each case', () => {
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    for (const { id, input, expected } of loadCases()) {
      const result = compareLogArrayElementContracts(input);
      expect(result.evidenceCeiling, id).toBe('static_tool');
      if (id === 'heterogeneous-attempts') {
        expect(result.status, id).toBe('inconclusive');
        expect(result.diagnostics, id).toStrictEqual(expected);
        expect(result.diagnostics, id).toMatchObject([
          { code: 'inconclusive', reason: 'heterogeneous-tuple' },
        ]);
        continue;
      }

      expect(result.status, id).toBe('complete');
      if (id === 'optional-member-additions') expect(result.diagnostics, id).toEqual([]);
      if (id === 'remove-required-jobs') {
        expect(result.diagnostics, id).toStrictEqual([
          { code: 'removed-required-field', event: 'dispatch', path: ['jobs'] },
        ]);
      }
      const counts = score(expected, result.diagnostics);
      expect(counts.extras, id).toBe(0);
      expect(counts.misses, id).toBe(0);
      totals.truePositives += counts.truePositives;
      totals.extras += counts.extras;
      totals.misses += counts.misses;
    }

    const { truePositives, extras, misses } = totals;
    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('Log array member contracts v1, complete comparisons', {
      ...totals,
      precision,
      recall,
    });
    expect(totals).toEqual({ truePositives: 4, extras: 0, misses: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it.each([
    { change: 'moving the label to the job', path: ['batch', 'jobs', '[]', 'code'] },
    { change: 'dropping one array boundary', path: ['batch', 'jobs', '[]', 'attempts', 'code'] },
  ])('counts $change as a miss and an extra', ({ path }) => {
    const item = loadCases().find(({ id }) => id === 'nested-member-loss')!;
    const actual = compareLogArrayElementContracts(item.input).diagnostics;
    const substituted = item.expected.map((label) =>
      label.code === 'changed-field-type' ? { ...label, path } : label,
    );
    expect(score(substituted, actual)).toEqual({ truePositives: 2, extras: 1, misses: 1 });
  });

  it('uses the parent removal label only once even if the diagnostic is repeated', () => {
    const item = loadCases().find(({ id }) => id === 'remove-required-jobs')!;
    const actual = compareLogArrayElementContracts(item.input).diagnostics;
    expect(score(item.expected, [...actual, ...actual])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
    });
  });
});
