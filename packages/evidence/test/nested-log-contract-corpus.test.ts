import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareStructuredLogNestedFields,
  type StructuredLogNestedFieldsDiagnostic,
  type StructuredLogNestedFieldsInput,
} from '../src/structured-log-nested-fields.js';

interface Case {
  id: string;
  invalid?: boolean;
  input: StructuredLogNestedFieldsInput;
  expected: StructuredLogNestedFieldsDiagnostic[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/nested-log-contract-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const expectedIds = [
  'evolving-contract-breaking-fields',
  'repaired-contract-clean',
  'reordered-contract-clean',
  'malformed-contract-input',
  'overdeep-contract-input',
];
const key = (item: unknown) => JSON.stringify(item);

function score(expected: readonly unknown[], actual: readonly unknown[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => key(label) === key(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('SignalWatch nested log contract corpus v1', () => {
  it('scores independently labeled evolution and clean revision controls one to one', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const expected: StructuredLogNestedFieldsDiagnostic[] = [];
    const actual: StructuredLogNestedFieldsDiagnostic[] = [];
    let cleanControls = 0;
    let invalidInputs = 0;
    for (const item of corpus.cases) {
      if (item.invalid) {
        expect(() => compareStructuredLogNestedFields(item.input), item.id).toThrow(
          'invalid input',
        );
        invalidInputs++;
        continue;
      }
      const result = compareStructuredLogNestedFields(item.input);
      expect(result.status, `${item.id}: comparison status`).toBe('complete');
      expect(score(item.expected, result.diagnostics).extras, `${item.id}: extras`).toBe(0);
      expect(score(item.expected, result.diagnostics).misses, `${item.id}: misses`).toBe(0);
      if (item.expected.length === 0) cleanControls++;
      expected.push(...item.expected);
      actual.push(...result.diagnostics);
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(cleanControls).toBe(2);
    expect(invalidInputs).toBe(2);

    const changedLabel = expected.map((label, index) =>
      index === 0 && 'event' in label ? { ...label, path: ['wrong', ...label.path] } : label,
    );
    expect(score(changedLabel, actual)).toEqual({
      truePositives: 4,
      extras: 1,
      misses: 1,
      precision: 0.8,
      recall: 0.8,
    });
  });
});
