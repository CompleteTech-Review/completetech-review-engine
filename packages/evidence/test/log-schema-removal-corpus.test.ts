import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareStructuredLogContracts,
  type StructuredLogSchemaDeltaDiagnostic,
  type StructuredLogSchemaDeltaInput,
} from '../src/structured-log-schema-delta.js';

type CorpusCase = StructuredLogSchemaDeltaInput & {
  id: string;
  description: string;
  expected: StructuredLogSchemaDeltaDiagnostic[];
  unscored?: boolean;
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/log-schema-removal-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

const expectedCaseIds = [
  'seeded-remove-event-and-sibling-field',
  'corrected-seeded-retains-additions',
  'independent-clean-reorder-and-optional-addition',
  'incomplete-inventory-unscored',
];

function diagnosticKey(value: StructuredLogSchemaDeltaDiagnostic): string {
  switch (value.code) {
    case 'inconclusive':
      return JSON.stringify([value.code]);
    case 'removed-event':
      return JSON.stringify([value.code, value.event]);
    case 'removed-required-field':
    case 'required-became-optional':
    case 'required-became-nullable':
      return JSON.stringify([value.code, value.event, value.field]);
    case 'changed-field-type':
      return JSON.stringify([
        value.code,
        value.event,
        value.field,
        value.beforeType,
        value.afterType,
      ]);
  }
}

function score(
  expected: readonly StructuredLogSchemaDeltaDiagnostic[],
  observed: readonly StructuredLogSchemaDeltaDiagnostic[],
) {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = diagnosticKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }

  let truePositives = 0;
  let falsePositives = 0;
  for (const item of observed) {
    const key = diagnosticKey(item);
    const count = remaining.get(key) ?? 0;
    if (count === 0) falsePositives++;
    else {
      truePositives++;
      if (count === 1) remaining.delete(key);
      else remaining.set(key, count - 1);
    }
  }

  const falseNegatives = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives === 0
        ? null
        : truePositives / (truePositives + falsePositives),
    recall:
      truePositives + falseNegatives === 0
        ? null
        : truePositives / (truePositives + falseNegatives),
  };
}

describe('structured log schema removal fictional corpus', () => {
  it('replays fixed cases against independent event, field and diagnostic labels', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      const result = compareStructuredLogContracts(example);
      expect(result.evidenceCeiling).toBe('static_tool');
      if (example.unscored) {
        expect(result.status).toBe('inconclusive');
        expect(result.diagnostics).toEqual([{ code: 'inconclusive' }]);
        continue;
      }

      expect(result.status).toBe('complete');
      expect(
        score(example.expected, result.diagnostics),
        `${example.id}: labels must match each observed diagnostic once`,
      ).toEqual({
        truePositives: example.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: example.expected.length ? 1 : null,
        recall: example.expected.length ? 1 : null,
      });
    }
  });

  it('rejects a perturbed label and reports local precision, recall and unscored cases', () => {
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-remove-event-and-sibling-field')!;
    const observed = compareStructuredLogContracts(seeded).diagnostics;
    expect(observed).toEqual([
      { code: 'removed-required-field', event: 'job.finish', field: 'status' },
      { code: 'removed-event', event: 'job.finished' },
    ]);

    const changedLabel = seeded.expected.map((item) =>
      item.code === 'removed-event' ? { ...item, event: 'job.finish' } : item,
    );
    expect(score(changedLabel, observed)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });

    const measured = corpus.cases.filter(({ unscored }) => !unscored);
    const observations = measured.flatMap(
      (example) => compareStructuredLogContracts(example).diagnostics,
    );
    const labels = measured.flatMap(({ expected }) => expected);
    expect(score(labels, observations)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(corpus.cases.filter(({ unscored }) => unscored).map(({ id }) => id)).toEqual([
      'incomplete-inventory-unscored',
    ]);
  });
});
