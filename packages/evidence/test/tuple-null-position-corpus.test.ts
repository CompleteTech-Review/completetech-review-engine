import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareModelTuplePositionNullability,
  type ModelTuplePositionPathSegment,
} from '../src/model-tuple-position-nullability.js';

interface Label {
  code: 'removed-null-alternative';
  path: readonly ModelTuplePositionPathSegment[];
}

type Observation = Label & { caseId: string };

interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  prefixItems?: Schema[];
}

interface CorpusCase {
  id: string;
  kind: 'seeded' | 'clean' | 'inconclusive';
  before: Schema;
  after: Schema;
  expected: Label[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/tuple-null-position-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

// Check the fixture invariant independently of the hand-labeled paths.
function nullableSlots(schema: Schema): number {
  const slots = schema.prefixItems ?? [];
  const here = slots.filter(({ type }) => Array.isArray(type) && type.includes('null'));
  const children = [...slots, ...Object.values(schema.properties ?? {})];
  return here.length + children.reduce((sum, child) => sum + nullableSlots(child), 0);
}

function score(expected: readonly Observation[], actual: readonly Observation[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function replay() {
  const expected: Observation[] = [];
  const actual: Observation[] = [];
  for (const { id, kind, before, after, expected: labels } of corpus.cases) {
    const result = compareModelTuplePositionNullability(before, after);
    expect(result.evidenceLevel, id).toBe('model_inferred');
    if (kind === 'inconclusive') {
      expect(result.status, id).toBe('inconclusive');
      expect(result.diagnostics, id).toStrictEqual([
        { code: 'inconclusive', evidenceLevel: 'model_inferred' },
      ]);
      continue;
    }

    expect(result.status, id).toBe('complete');
    if (kind === 'clean') expect.soft(result.diagnostics, id).toEqual([]);
    expected.push(...labels.map((label) => ({ caseId: id, ...label })));
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic.evidenceLevel, id).toBe('model_inferred');
      if (diagnostic.code !== 'removed-null-alternative') {
        throw new Error(`Unexpected diagnostic in ${id}`);
      }
      actual.push({ caseId: id, code: diagnostic.code, path: diagnostic.path });
    }
  }
  return { expected, actual };
}

describe('ModelGuard tuple null position corpus v1', () => {
  it('keeps the number of nullable slots constant in every seeded pair', () => {
    expect(corpus.version).toBe(1);
    const ids = corpus.cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(corpus.cases.filter(({ kind }) => kind === 'seeded')).toHaveLength(4);
    expect(corpus.cases.filter(({ kind }) => kind === 'clean')).toHaveLength(5);
    expect(corpus.cases.filter(({ kind }) => kind === 'inconclusive')).toHaveLength(2);
    for (const { id, kind, before, after, expected } of corpus.cases) {
      if (kind === 'seeded') {
        expect(expected.length, id).toBeGreaterThan(0);
        expect(nullableSlots(before), id).toBe(nullableSlots(after));
      } else {
        expect(expected, id).toEqual([]);
      }
    }
  });

  it('scores every supported removal once by case, code and full typed path', () => {
    const { expected, actual } = replay();
    const measured = score(expected, actual);
    console.info('Tuple null removals', measured);
    expect(measured).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('penalizes swapping property "0" and tuple index 0 between cases', () => {
    const { expected, actual } = replay();
    // Both paths read 0.1 if segment kinds are discarded.
    const scrambled = actual.map((observation) => {
      const first = observation.path[0];
      if (observation.caseId === 'nested-pairs' && first?.kind === 'tuple' && first.index === 0) {
        return { ...observation, caseId: 'numeric-siblings' };
      }
      if (observation.caseId === 'numeric-siblings') {
        return { ...observation, caseId: 'nested-pairs' };
      }
      return observation;
    });
    expect(score(expected, scrambled)).toEqual({
      truePositives: 4,
      falsePositives: 2,
      falseNegatives: 2,
      precision: 4 / 6,
      recall: 4 / 6,
    });
  });

  it('lowers only precision when an extra copy of a correct observation is added', () => {
    const { expected, actual } = replay();
    expect(score(expected, [...actual, actual[0]!])).toEqual({
      truePositives: 6,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 6 / 7,
      recall: 1,
    });
  });

  it('counts a duplicated slot as an extra observation and misses the displaced slot', () => {
    const { expected, actual } = replay();
    const duplicated = actual.map((observation): Observation =>
      observation.caseId === 'adjacent-strings'
        ? { ...observation, path: [{ kind: 'tuple', index: 0 }] }
        : observation,
    );
    expect(score(expected, duplicated)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
  });
});
