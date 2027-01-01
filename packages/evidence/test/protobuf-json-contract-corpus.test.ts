import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { diffProtobufFieldCardinality } from '../src/protobuf-field-cardinality.js';
import { diffProtobufJsonNameChanges } from '../src/protobuf-json-name-changes.js';

type Observation = {
  kind: string;
  fullName: string;
  fieldNumber: number;
  beforeSource?: { file: string; line: number };
  afterSource?: { file: string; line: number };
};
type CorpusCase = {
  id: string;
  before: {
    json: Parameters<typeof diffProtobufJsonNameChanges>[0]['before'];
    cardinality: Parameters<typeof diffProtobufFieldCardinality>[0]['before'];
  };
  after: {
    json: Parameters<typeof diffProtobufJsonNameChanges>[0]['after'];
    cardinality: Parameters<typeof diffProtobufFieldCardinality>[0]['after'];
  };
  expected: Observation[];
};
const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/protobuf-json-contract-corpus-v1/corpus.json', import.meta.url),
);
const expectedIds = [
  'retained-number-json-and-cardinality-change',
  'explicit-json-name-override-preserves-spelling',
  'same-number-in-distinct-messages',
  'removed-field',
  'restored-descriptors',
];
const identity = (item: Observation) => `${item.fullName}\0${item.fieldNumber}\0${item.kind}`;

function observe(item: CorpusCase): Observation[] {
  const json = diffProtobufJsonNameChanges({ before: item.before.json, after: item.after.json });
  const cardinality = diffProtobufFieldCardinality({
    before: item.before.cardinality,
    after: item.after.cardinality,
  });
  expect(json.status, `${item.id}: JSON inventory status`).toBe('compared');
  expect(cardinality.status, `${item.id}: cardinality inventory status`).toBe('compared');
  return [
    ...json.diagnostics
      .filter((diagnostic) => diagnostic.code === 'changed-json-name')
      .map((diagnostic) => ({
        kind: diagnostic.code,
        fullName: diagnostic.fullName,
        fieldNumber: diagnostic.fieldNumber,
        beforeSource: diagnostic.beforeSource,
        afterSource: diagnostic.afterSource,
      })),
    ...cardinality.diagnostics
      .filter((diagnostic) => diagnostic.code === 'changed-field-cardinality')
      .map((diagnostic) => ({
        kind: diagnostic.code,
        fullName: diagnostic.fullName,
        fieldNumber: diagnostic.fieldNumber,
        beforeSource: diagnostic.beforeSource,
        afterSource: diagnostic.afterSource,
      })),
  ];
}

function score(expected: readonly Observation[], actual: readonly Observation[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => identity(label) === identity(item));
    if (index < 0) continue;
    expect(item.beforeSource).toEqual(remaining[index]!.beforeSource);
    expect(item.afterSource).toEqual(remaining[index]!.afterSource);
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

describe('ReleaseGuard protobuf JSON contract corpus v1', () => {
  it('scores paired descriptor observations and keeps clean controls explicit', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const expected: Observation[] = [];
    const actual: Observation[] = [];
    for (const item of corpus.cases) {
      const observed = observe(item);
      expect(score(item.expected, observed).extras, `${item.id}: extras`).toBe(0);
      expect(score(item.expected, observed).misses, `${item.id}: misses`).toBe(0);
      expected.push(...item.expected);
      actual.push(...observed);
    }
    const measured = score(expected, actual);
    console.info('protobuf JSON contract observations', measured);
    expect(measured).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const cleanCases = corpus.cases.filter((item) => item.expected.length === 0);
    expect(cleanCases.map(({ id }) => id).sort()).toEqual([
      'explicit-json-name-override-preserves-spelling',
      'removed-field',
      'restored-descriptors',
    ]);

    const changedLabel = [{ ...expected[0]!, fullName: 'acme.v1.Mislabeled' }];
    expect(score(changedLabel, [expected[0]!])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
