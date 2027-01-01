import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkPrometheusVectorMatchLabels,
  type PrometheusExpressionInventory,
} from '../src/prometheus-vector-match-labels.js';

type DiagnosticLabel = {
  ruleset: string;
  group: string;
  kind: 'alert' | 'recording';
  name: string;
  matchId: string;
  side: 'left' | 'right';
  label: string;
};
type UnassessedLabel = {
  ruleset: string;
  group: string;
  kind: 'alert' | 'recording';
  name: string;
  matchId: string;
  reason: string;
  snapshot: 'base' | 'head';
  side?: 'left' | 'right';
};
type CorpusCase = {
  id: string;
  description: string;
  base: PrometheusExpressionInventory;
  head: PrometheusExpressionInventory;
  expected: DiagnosticLabel[];
  expectedUnassessed?: UnassessedLabel[];
};
const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/vector-match-operands-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function diagnosticKey(value: DiagnosticLabel): string {
  return JSON.stringify([
    value.ruleset,
    value.group,
    value.kind,
    value.name,
    value.matchId,
    value.side,
    value.label,
  ]);
}

function unassessedKey(value: UnassessedLabel): string {
  return JSON.stringify([
    value.ruleset,
    value.group,
    value.kind,
    value.name,
    value.matchId,
    value.reason,
    value.snapshot,
    value.side ?? null,
  ]);
}

function oneToOneMatch<T>(
  expected: readonly T[],
  observed: readonly T[],
  key: (item: T) => string,
) {
  if (expected.length !== observed.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const itemKey = key(item);
    remaining.set(itemKey, (remaining.get(itemKey) ?? 0) + 1);
  }
  for (const item of observed) {
    const itemKey = key(item);
    const count = remaining.get(itemKey) ?? 0;
    if (!count) return false;
    if (count === 1) remaining.delete(itemKey);
    else remaining.set(itemKey, count - 1);
  }
  return remaining.size === 0;
}

function matchedCount<T>(expected: readonly T[], observed: readonly T[], key: (item: T) => string) {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const itemKey = key(item);
    remaining.set(itemKey, (remaining.get(itemKey) ?? 0) + 1);
  }
  let matched = 0;
  for (const item of observed) {
    const itemKey = key(item);
    const count = remaining.get(itemKey) ?? 0;
    if (!count) continue;
    matched += 1;
    if (count === 1) remaining.delete(itemKey);
    else remaining.set(itemKey, count - 1);
  }
  return matched;
}

const expectedCaseIds = [
  'left-only-loss',
  'right-only-loss',
  'simultaneous-losses',
  'newly-introduced-match',
  'unrelated-output-label-removal',
  'already-absent-in-base',
  'same-name-distinct-rule-kinds',
  'dynamic-and-independent-definite-loss',
];

describe('SignalWatch vector match operand corpus', () => {
  it('matches independently labeled diagnostics and unassessed evidence one to one', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      const result = checkPrometheusVectorMatchLabels({ base: example.base, head: example.head });
      expect(
        oneToOneMatch(example.expected, result.diagnostics, diagnosticKey),
        `${example.id}: diagnostics match by rule identity, match, side and label`,
      ).toBe(true);
      expect(
        oneToOneMatch(example.expectedUnassessed ?? [], result.unassessed, unassessedKey),
        `${example.id}: unassessed evidence is preserved independently`,
      ).toBe(true);
      expect(result.status).toBe(example.expectedUnassessed?.length ? 'partial' : 'compared');
    }
  });

  it('scores exact matches one to one and reports clean-case false positives', () => {
    const measured = corpus.cases.map((example) => ({
      example,
      result: checkPrometheusVectorMatchLabels({ base: example.base, head: example.head }),
    }));
    const expectedCount = measured.reduce((sum, { example }) => sum + example.expected.length, 0);
    const truePositives = measured.reduce(
      (sum, { example, result }) =>
        sum + matchedCount(example.expected, result.diagnostics, diagnosticKey),
      0,
    );
    const falsePositives = measured.reduce(
      (sum, { example, result }) =>
        sum +
        result.diagnostics.length -
        matchedCount(example.expected, result.diagnostics, diagnosticKey),
      0,
    );
    const falseNegatives = expectedCount - truePositives;
    const cleanCaseFalsePositives = measured
      .filter(({ example }) => example.expected.length === 0)
      .reduce((sum, { result }) => sum + result.diagnostics.length, 0);

    expect({
      truePositives,
      falsePositives,
      falseNegatives,
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      cleanCaseFalsePositives,
    }).toEqual({
      truePositives: 8,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      cleanCaseFalsePositives: 0,
    });
  });

  it('keeps a dynamic operand unassessed while crediting the independent definite loss', () => {
    const example = corpus.cases.find(({ id }) => id === 'dynamic-and-independent-definite-loss')!;
    const result = checkPrometheusVectorMatchLabels({ base: example.base, head: example.head });
    expect(result.status).toBe('partial');
    expect(result.diagnostics.map(diagnosticKey)).toEqual(example.expected.map(diagnosticKey));
    expect(result.unassessed.map(unassessedKey)).toEqual(
      (example.expectedUnassessed ?? []).map(unassessedKey),
    );
  });
});
