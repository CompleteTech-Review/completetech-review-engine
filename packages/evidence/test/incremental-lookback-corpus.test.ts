import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareDbtIncrementalPredicateWindows } from '../src/dbt-incremental-predicate-window.js';

type Finding = {
  code: string;
  model_id: string;
  event_time_column: string;
  required_minutes: number;
  configured_minutes: number;
  evidenceLevel: 'model_inferred';
};
type Diagnostic = {
  code: string;
  model_id?: string;
  side?: 'base' | 'head';
  reason?: string;
  evidenceLevel: 'model_inferred';
};
type Case = {
  id: string;
  scoreable: boolean;
  base: { complete: boolean; models: unknown[] };
  head: { complete: boolean; models: unknown[] };
  expectedFindings: Finding[];
  expectedDiagnostics: Diagnostic[];
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/incremental-lookback-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { schemaVersion: number; corpusId: string; checkerVersion: string; cases: Case[] };

const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

function score(expected: readonly Finding[], actual: readonly Finding[]) {
  const remaining = [...actual];
  let truePositives = 0;
  for (const label of expected) {
    const index = remaining.findIndex((observation) => stable(observation) === stable(label));
    if (index !== -1) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = remaining.length;
  const misses = expected.length - truePositives;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + misses),
  };
}

function replay(testCase: Case) {
  return compareDbtIncrementalPredicateWindows({
    base: testCase.base as never,
    head: testCase.head as never,
  });
}

describe('incremental predicate lookback evaluation corpus', () => {
  it('replays independent labels with normalized quantities and explanation categories', () => {
    expect(corpus).toMatchObject({
      schemaVersion: 1,
      corpusId: 'incremental-lookback-corpus-v1',
      checkerVersion: '1.0.0',
    });
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const scoreable: Finding[] = [];
    const actualScoreable: Finding[] = [];
    let unavailableCases = 0;
    const diagnosticCategories = new Map<string, number>();
    for (const testCase of corpus.cases) {
      const result = replay(testCase);
      expect(result.findings, `${testCase.id} findings`).toEqual(testCase.expectedFindings);
      expect(result.diagnostics, `${testCase.id} diagnostics`).toEqual(
        testCase.expectedDiagnostics,
      );
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.validatorVersion).toBe(corpus.checkerVersion);
      if (testCase.scoreable) {
        expect(result.diagnostics, `${testCase.id} must be comparable`).toEqual([]);
        scoreable.push(...testCase.expectedFindings);
        actualScoreable.push(...result.findings);
      } else {
        unavailableCases += 1;
        for (const diagnostic of result.diagnostics) {
          diagnosticCategories.set(
            diagnostic.code,
            (diagnosticCategories.get(diagnostic.code) ?? 0) + 1,
          );
        }
      }
    }

    expect(score(scoreable, actualScoreable)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toBe(6);
    expect(Object.fromEntries(diagnosticCategories)).toEqual({
      'event-time-column-changed': 1,
      'incomplete-inventory': 1,
      'non-incremental-model': 1,
      'unresolved-window': 2,
      'incomparable-time-basis': 1,
    });
  });

  it('rejects a deliberately incorrect independent finding label one to one', () => {
    const expected = corpus.cases.flatMap(({ scoreable, expectedFindings }) =>
      scoreable ? expectedFindings : [],
    );
    const actual = corpus.cases.flatMap((testCase) =>
      testCase.scoreable ? replay(testCase).findings : [],
    );
    const wrong = expected.map((label) => ({
      ...label,
      configured_minutes: label.configured_minutes + 1,
    }));
    expect(score(wrong, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
