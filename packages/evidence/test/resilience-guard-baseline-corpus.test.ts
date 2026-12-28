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

type Label = { code: 'terminal-retry' | 'unknown'; sources: RetrySource[] };
type Case = {
  id: string;
  input: { policies: RetryPolicyRecord[]; classifications: ErrorClassification[] };
  expected: Label[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/resilience-guard-baseline-v1/corpus.json', import.meta.url),
);
const key = (source: RetrySource | undefined) =>
  source
    ? JSON.stringify([source.repository, source.revision, source.path, source.line])
    : 'missing';

// Multisets count repeated diagnostics separately, including at the same policy location.
function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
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
const terminalLocations = (labels: readonly { code: string; sources: readonly RetrySource[] }[]) =>
  labels.filter((item) => item.code === 'terminal-retry').map((item) => key(item.sources[0]));
const fullKey = (item: { code: string; sources: readonly RetrySource[] }) =>
  JSON.stringify([item.code, item.sources.map(key)]);

describe('ResilienceGuard baseline corpus v1', () => {
  it('runs every independently labeled case and reports location scores', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.length).toBeGreaterThan(0);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      ['before', 'new-terminal', 'corrected', 'unrelated', 'unknown', 'multiple'].sort(),
    );
    const expected: string[] = [];
    const actual: string[] = [];
    let unknownExpected = 0;
    let unknownActual = 0;
    for (const item of corpus.cases) {
      const diagnostics: readonly RetryDiagnostic[] = validateRetryPolicies(item.input).diagnostics;
      expect(diagnostics.map(fullKey).sort(), item.id).toEqual(item.expected.map(fullKey).sort());
      expected.push(...terminalLocations(item.expected));
      actual.push(...terminalLocations(diagnostics));
      unknownExpected += item.expected.filter((d) => d.code === 'unknown').length;
      unknownActual += diagnostics.filter((d) => d.code === 'unknown').length;
    }
    const result = score(expected, actual);
    console.info('terminal-retry location scores', result, { unknownExpected, unknownActual });
    expect(result).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect({ unknownExpected, unknownActual }).toEqual({ unknownExpected: 2, unknownActual: 2 });
    // Move one independently supplied label: one false positive and one miss must appear.
    const perturbed = [...expected];
    perturbed[0] = 'perturbed-policy-location';
    expect(score(perturbed, actual)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
