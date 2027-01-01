import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufDefaultChanges,
  type ProtobufDefaultDiagnostic,
  type ProtobufDefaultInventory,
} from '../src/protobuf-default-changes.js';

type Case = {
  id: string;
  status: 'compared' | 'inconclusive';
  before: ProtobufDefaultInventory;
  after: ProtobufDefaultInventory;
  expected: ProtobufDefaultDiagnostic[];
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/protobuf-default-value-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'boolean-default-changes',
  'integer-default-changes-with-shared-number',
  'string-default-changes',
  'explicit-nonzero-default-removed',
  'explicit-effective-zero-added',
  'restored-revision-has-no-default-change',
  'incomplete-inventory-keeps-available-label-inconclusive',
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
  actual: readonly ProtobufDefaultDiagnostic[],
  expected: readonly ProtobufDefaultDiagnostic[],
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
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  return corpus;
}

describe('protobuf default value corpus v1', () => {
  it('replays each fictional inventory with exact one-to-one diagnostic matching', () => {
    const corpus = loadCorpus();
    const complete = { truePositives: 0, extras: 0, misses: 0 };
    let completeCases = 0;
    let inconclusiveCases = 0;
    let inconclusiveDiagnostics = 0;

    for (const item of corpus.cases) {
      const result = diffProtobufDefaultChanges({ before: item.before, after: item.after });
      expect(result.status, `${item.id}: status`).toBe(item.status);
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (item.status === 'inconclusive') {
        inconclusiveCases++;
        inconclusiveDiagnostics += item.expected.length;
      } else {
        completeCases++;
        complete.truePositives += measured.truePositives;
        complete.extras += measured.extras;
        complete.misses += measured.misses;
      }
    }

    const precision = complete.truePositives / (complete.truePositives + complete.extras);
    const recall = complete.truePositives / (complete.truePositives + complete.misses);
    console.info('protobuf default corpus complete-comparison scores', {
      ...complete,
      precision,
      recall,
      completeCases,
      inconclusiveCases,
      inconclusiveDiagnostics,
    });
    expect(completeCases).toBe(6);
    expect(inconclusiveCases).toBe(1);
    expect(inconclusiveDiagnostics).toBe(2);
    expect(complete).toEqual({ truePositives: 5, extras: 0, misses: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('scores an altered expected identity as both a miss and an extra', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'boolean-default-changes')!;
    const actual = diffProtobufDefaultChanges({
      before: item.before,
      after: item.after,
    }).diagnostics;
    const changedIdentity = item.expected.map((diagnostic) => ({
      ...diagnostic,
      fieldNumber: diagnostic.fieldNumber! + 1,
    }));

    expect(score(actual, changedIdentity)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
