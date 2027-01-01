import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  validateRetryPolicies,
  type RetryDiagnostic,
  type RetryPolicyRecord,
  type ErrorClassification,
  type RetrySource,
} from '../src/retry-policy-validation.js';

type Label = { code: RetryDiagnostic['code']; sources: readonly RetrySource[] };
type CorpusCase = {
  id: string;
  input: { policies: RetryPolicyRecord[]; classifications: ErrorClassification[] };
  expected: Label[];
};
const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/retry-classification-corpus-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  schemaVersion: number;
  corpusId: string;
  validatorVersion: string;
  cases: CorpusCase[];
};
const sourceKey = (source: RetrySource) =>
  JSON.stringify([source.repository, source.revision, source.path, source.line]);
const diagnosticKey = (item: Label) => JSON.stringify([item.code, item.sources.map(sourceKey)]);

// Match each observation to one remaining label; duplicate observations count separately.
function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index === -1) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}
const confirmedKeys = (items: readonly Label[]) =>
  items.filter((item) => item.code !== 'unknown').map(diagnosticKey);
const unknownKeys = (items: readonly Label[]) =>
  items.filter((item) => item.code === 'unknown').map(diagnosticKey);

describe('retry classification corpus v1', () => {
  it('compares complete labels and scores confirmed violations separately from unknowns', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('retry-classification-corpus-v1');
    expect(corpus.validatorVersion).toBe('1.0.0');
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'conflicting-terminal-retry',
        'repaired-terminal-retry',
        'unbounded-policy',
        'absent-source-information',
        'same-error-name-independent-valid-policies',
        'moved-policy-line-terminal-retry',
        'repaired-moved-policy-line',
        'unknown-classification-separate-from-clean',
      ].sort(),
    );

    const expectedConfirmed: string[] = [];
    const actualConfirmed: string[] = [];
    const expectedUnknown: string[] = [];
    const actualUnknown: string[] = [];
    let expectedCleanCases = 0;
    let actualCleanCases = 0;
    for (const item of corpus.cases) {
      const diagnostics = validateRetryPolicies(item.input).diagnostics;
      const actual = diagnostics.map(({ code, sources }) => ({ code, sources }));
      expect(actual.map(diagnosticKey).sort(), item.id).toEqual(
        item.expected.map(diagnosticKey).sort(),
      );
      if (item.expected.length === 0) expectedCleanCases++;
      if (actual.length === 0) actualCleanCases++;
      expectedConfirmed.push(...confirmedKeys(item.expected));
      actualConfirmed.push(...confirmedKeys(actual));
      expectedUnknown.push(...unknownKeys(item.expected));
      actualUnknown.push(...unknownKeys(actual));
    }

    const confirmed = score(expectedConfirmed, actualConfirmed);
    const unknown = score(expectedUnknown, actualUnknown);
    console.info('confirmed violation diagnostic scores', {
      ...confirmed,
      expectedDenominator: expectedConfirmed.length,
      actualDenominator: actualConfirmed.length,
    });
    console.info('unknown diagnostic counts', {
      expected: expectedUnknown.length,
      actual: actualUnknown.length,
    });
    console.info('clean case counts', { expected: expectedCleanCases, actual: actualCleanCases });
    expect(confirmed).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect({
      expectedDenominator: expectedConfirmed.length,
      actualDenominator: actualConfirmed.length,
    }).toEqual({ expectedDenominator: 4, actualDenominator: 4 });
    expect(unknown).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect({ expected: expectedCleanCases, actual: actualCleanCases }).toEqual({
      expected: 3,
      actual: 3,
    });

    const perturbed = [...expectedConfirmed];
    perturbed[0] = JSON.stringify(['terminal-retry', ['moved-policy-location']]);
    expect(score(perturbed, actualConfirmed)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 3 / 4,
      recall: 3 / 4,
    });
  });
});
