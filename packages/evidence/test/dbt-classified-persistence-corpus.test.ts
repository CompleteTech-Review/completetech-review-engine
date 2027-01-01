import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  projectDbtRetentionMaterializationPaths,
  type DbtRetentionMaterializationWitness as Witness,
} from '../src/dbt-retention-materialization-paths.js';

type Case = {
  id: string;
  input: Parameters<typeof projectDbtRetentionMaterializationPaths>[0];
  expected: { witnesses: Witness[] };
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/dbt-classified-persistence-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { version: number; cases: Case[] };

function score(actual: readonly Witness[], expected: readonly Witness[]) {
  const unmatched = [...expected];
  for (const witness of actual) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(witness, label));
    if (index >= 0) unmatched.splice(index, 1);
  }
  const truePositives = expected.length - unmatched.length;
  return { truePositives, extras: actual.length - truePositives, misses: unmatched.length };
}

describe('dbt classified persistence corpus v1', () => {
  it('replays every case and scores complete witnesses one to one within each case', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, expected }) => [id, expected.witnesses.length])).toEqual([
      ['seeded-branches', 2],
      ['corrected-branches', 0],
      ['tied-routes', 2],
      ['package-twins', 1],
      ['missing-observations', 0],
    ]);

    const totals = { truePositives: 0, extras: 0, misses: 0 };
    for (const { id, input, expected } of corpus.cases) {
      const result = projectDbtRetentionMaterializationPaths(input);
      expect(result.inventoryId, id).toBe(input.inventoryId);
      expect(result.evidenceLevel, id).toBe('model_inferred');
      expect(result.diagnostics, id).toEqual([]);
      for (const witness of result.witnesses) {
        expect(witness.evidenceLevel, id).toBe('model_inferred');
        expect(witness.classificationInventoryId, id).toBe(input.inventoryId);
      }
      if (id === 'missing-observations') {
        expect(result.witnesses, id).toEqual([]);
        continue;
      }

      const counts = score(result.witnesses, expected.witnesses);
      expect(counts, id).toEqual({
        truePositives: expected.witnesses.length,
        extras: 0,
        misses: 0,
      });
      totals.truePositives += counts.truePositives;
      totals.extras += counts.extras;
      totals.misses += counts.misses;
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    console.info('dbt classified persistence v1', { ...totals, precision, recall });
    expect(totals).toEqual({ truePositives: 5, extras: 0, misses: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('retains the labeled route for each source when dependency order reverses', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'tied-routes')!;
    const nodes = input.nodes.map((node) => ({
      ...node,
      depends_on: { nodes: [...node.depends_on!.nodes!].reverse() },
    }));
    const result = projectDbtRetentionMaterializationPaths({ ...input, nodes });
    expect(result.witnesses).toEqual(expected.witnesses);
  });

  it('charges a miss and an extra for a substituted classification or route', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'tied-routes')!;
    const actual = projectDbtRetentionMaterializationPaths(input).witnesses;
    const balances = expected.witnesses[0]!;
    const contacts = expected.witnesses[1]!;
    const substitutions = [
      { ...balances, classificationIds: contacts.classificationIds },
      {
        ...balances,
        nodeIds: balances.nodeIds.map((id) => (id === 'model.ops.east' ? 'model.ops.west' : id)),
      },
    ];
    for (const substitute of substitutions) {
      expect(score(actual, [substitute, contacts])).toEqual({
        truePositives: 1,
        extras: 1,
        misses: 1,
      });
    }
    expect(score([...actual, actual[0]!], expected.witnesses)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 0,
    });
  });
});
