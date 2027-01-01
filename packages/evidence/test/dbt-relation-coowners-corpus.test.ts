import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  detectDbtModelAliasCollisions,
  type DbtRelationModel,
} from '../src/dbt-model-alias-collisions.js';

type Relation = readonly [database: string, schema: string, identifier: string];
type Label = { relation: Relation; models: readonly [string, string] };
type InventoryChange = { before: DbtRelationModel[]; after: DbtRelationModel[] };
type Case = InventoryChange & { id: string; expected: Label[] };

const path = new URL(
  '../../../fixtures/evaluation/dbt-relation-coowners-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: Case[] };

function relationOf(model: DbtRelationModel | undefined): Relation | undefined {
  if (!model?.enabled || model.materialization === 'ephemeral') return;
  const { database, schema, identifier } = model;
  if (database !== null && schema !== null && identifier !== null) {
    return [database, schema, identifier];
  }
}

// Deliberately compare each pair directly. Small inventories allow a linear lookup
// for each prior model, independent of the detector's grouping and counting logic.
function directPairs({ before, after }: InventoryChange): Label[] {
  const prior = (id: string) => relationOf(before.find((model) => model.unique_id === id));
  const labels: Label[] = [];
  for (const left of after) {
    const relation = relationOf(left);
    if (!relation) continue;
    for (const right of after) {
      if (left.unique_id >= right.unique_id || !isDeepStrictEqual(relationOf(right), relation))
        continue;
      if (
        isDeepStrictEqual(prior(left.unique_id), relation) &&
        isDeepStrictEqual(prior(right.unique_id), relation)
      )
        continue;
      labels.push({ relation, models: [left.unique_id, right.unique_id] });
    }
  }
  return labels;
}

function labelsOf(result: ReturnType<typeof detectDbtModelAliasCollisions>): Label[] {
  return result.collisions.flatMap(({ database, schema, identifier, new_pairs }) =>
    new_pairs.map((models): Label => ({ relation: [database, schema, identifier], models })),
  );
}

function score(replays: { expected: Label[]; actual: Label[] }[]) {
  let truePositives = 0;
  let precisionDenominator = 0;
  let recallDenominator = 0;
  for (const { expected, actual } of replays) {
    precisionDenominator += actual.length;
    recallDenominator += expected.length;
    const remaining = [...expected];
    for (const label of actual) {
      const index = remaining.findIndex((candidate) => isDeepStrictEqual(candidate, label));
      if (index < 0) continue;
      remaining.splice(index, 1);
      truePositives++;
    }
  }
  return {
    truePositives,
    extras: precisionDenominator - truePositives,
    misses: recallDenominator - truePositives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('dbt relation co-owners corpus v1', () => {
  it('pins the version and the seeded and clean inventories', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'both-move',
      'corrected-split',
      'disabled',
      'ephemeral',
      'newly-enabled',
      'quoted-boundaries',
      'quoted-distinct',
      'third-owner',
      'three-way',
      'unchanged-pair',
      'unresolved-identifiers',
    ]);
  });

  it.each(corpus.cases)(
    '$id matches direct pair comparison and preserves attribution under permutation',
    ({ before, after, expected }) => {
      const direct = directPairs({ before, after });
      expect(expected).toHaveLength(direct.length);
      for (const label of direct) expect(expected).toContainEqual(label);

      const result = detectDbtModelAliasCollisions({ before, after });
      expect(result.validatorVersion).toBe('1.0.0');
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.omitted_pair_count).toBe(0);
      expect(labelsOf(result)).toStrictEqual(expected);
      if (!expected.length) expect(result.collisions).toEqual([]);

      for (const input of [
        { before: before.toReversed(), after },
        { before, after: after.toReversed() },
        { before: before.toReversed(), after: after.toReversed() },
      ]) {
        expect(detectDbtModelAliasCollisions(input)).toStrictEqual(result);
      }
    },
  );

  it('checks every transition between the small after inventories against direct pairs', () => {
    for (const { id: from, after: before } of corpus.cases) {
      for (const { id: to, after } of corpus.cases) {
        const actual = labelsOf(detectDbtModelAliasCollisions({ before, after }));
        const expected = directPairs({ before, after });
        expect(actual, `${from} to ${to}`).toEqual(expect.arrayContaining(expected));
        expect(actual, `${from} to ${to}`).toHaveLength(expected.length);
      }
    }
  });

  it('scores each case separately and reports pair-level precision and recall', () => {
    const totals = score(
      corpus.cases.map(({ before, after, expected }) => ({
        expected,
        actual: labelsOf(detectDbtModelAliasCollisions({ before, after })),
      })),
    );
    console.info('dbt relation co-owner pairs v1', totals);
    expect(totals).toEqual({
      truePositives: 9,
      extras: 0,
      misses: 0,
      precisionDenominator: 9,
      recallDenominator: 9,
      precision: 1,
      recall: 1,
    });
  });

  it('loses both incident pairs when one of three model labels changes package', () => {
    const { before, after, expected } = corpus.cases.find(({ id }) => id === 'three-way')!;
    const actual = labelsOf(detectDbtModelAliasCollisions({ before, after }));
    const relabel = (id: string) => (id === 'model.west.orders' ? 'model.wrong.orders' : id);
    const changed = expected.map(({ relation, models: [left, right] }): Label => ({
      relation,
      models: [relabel(left), relabel(right)],
    }));
    expect(score([{ expected: changed, actual }])).toEqual({
      truePositives: 1,
      extras: 2,
      misses: 2,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1 / 3,
      recall: 1 / 3,
    });
  });

  it('rejects swapped relation tuples even when their dotted display is identical', () => {
    const { before, after, expected } = corpus.cases.find(({ id }) => id === 'quoted-boundaries')!;
    const actual = labelsOf(detectDbtModelAliasCollisions({ before, after }));
    const first = expected[0]!;
    const second = expected[1]!;
    expect(first.relation).not.toEqual(second.relation);
    expect(first.relation.join('.')).toBe(second.relation.join('.'));
    const swapped = [
      { ...first, relation: second.relation },
      { ...second, relation: first.relation },
    ];
    expect(score([{ expected: swapped, actual }])).toMatchObject({
      truePositives: 0,
      extras: 2,
      misses: 2,
    });
    expect(score([{ expected, actual: [...actual, actual[0]!] }])).toMatchObject({
      truePositives: 2,
      extras: 1,
      misses: 0,
    });
  });
});
