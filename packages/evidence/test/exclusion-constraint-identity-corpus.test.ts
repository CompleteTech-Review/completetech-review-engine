import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationExclusionConstraints,
  type MigrationExclusionConstraintDiagnostic as Diagnostic,
  type MigrationExclusionConstraintsInput,
} from '../src/migration-exclusion-constraints.js';

interface Case extends MigrationExclusionConstraintsInput {
  id: string;
  kind: 'seeded' | 'clean' | 'inconclusive';
  revisions: { base: string; head: string };
  expected: Diagnostic[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/exclusion-constraint-identity-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: Case[] };

type Observation = Pick<Case, 'id' | 'revisions'> & { diagnostic: Diagnostic };

function score(expected: Observation[], observed: Observation[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of observed) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: observed.length - truePositives,
    falseNegatives: remaining.length,
    precision: truePositives / observed.length,
    recall: truePositives / expected.length,
  };
}

function replay({ before, after, sources }: Case) {
  return compareMigrationExclusionConstraints({ before, after, sources });
}

function measure() {
  const measured = corpus.cases.filter(({ kind }) => kind !== 'inconclusive');
  const expected = measured.flatMap(({ id, revisions, expected }) =>
    expected.map((diagnostic) => ({ id, revisions, diagnostic })),
  );
  const observed = measured.flatMap((item) =>
    replay(item).diagnostics.map((diagnostic) => ({
      id: item.id,
      revisions: item.revisions,
      diagnostic,
    })),
  );
  return { expected, observed };
}

describe('DataGuard exclusion constraint identity corpus v1', () => {
  it('keeps the labeled revisions and controls distinct', () => {
    expect(corpus.version).toBe(1);
    expect(
      corpus.cases.map(({ id, kind, revisions }) => [id, kind, revisions.base, revisions.head]),
    ).toEqual([
      ['range-operator', 'seeded', 'range-v1', 'range-v2a'],
      ['expression-order', 'seeded', 'range-v1', 'range-v2b'],
      ['effective-predicate', 'seeded', 'range-v1', 'range-v2c'],
      ['remove-one-schema', 'seeded', 'range-v1', 'range-v2d'],
      ['inventory-order', 'clean', 'range-v1', 'range-v2e'],
      ['unchanged-pair', 'clean', 'range-v1', 'range-v2f'],
      ['absent-predicate', 'inconclusive', 'range-v1', 'range-v2g'],
      ['blank-predicate', 'inconclusive', 'range-partial-v1', 'range-v2h'],
    ]);
  });

  it('distinguishes a single operator edit, pair order and inventory order in the inputs', () => {
    const byId = (id: string) => corpus.cases.find((item) => item.id === id)!;
    const [east, west] = byId('range-operator').before.constraints;
    const [room, range] = east!.elements!;
    expect(range).toEqual({
      expressionIdentity: 'during:tsrange:v1',
      operatorIdentity: 'pg_catalog.&&',
    });
    expect(west).toEqual({ ...east, schema: 'west', predicateIdentity: 'all_rows:v1' });
    for (const item of corpus.cases.filter(({ revisions }) => revisions.base === 'range-v1')) {
      expect(item.before.constraints, item.id).toEqual([east, west]);
    }
    expect(byId('range-operator').after.constraints).toEqual([
      west,
      { ...east, elements: [room, { ...range, operatorIdentity: 'pg_catalog.=' }] },
    ]);
    expect(byId('expression-order').after.constraints).toEqual([
      east,
      { ...west, elements: [range, room] },
    ]);
    expect(byId('inventory-order').after.constraints).toEqual([west, east]);
  });

  it.each(corpus.cases)('$id reports exactly the labeled diagnostic and source', (item) => {
    const result = replay(item);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toStrictEqual(item.expected);
    if (item.kind === 'clean') expect(result.diagnostics).toEqual([]);
    if (item.kind === 'inconclusive') {
      expect(result.diagnostics).toMatchObject([
        { code: 'exclusion-constraint-inconclusive', reason: 'unknown-predicate' },
      ]);
    }
  });

  it('scores all seeded and clean revisions, leaving unknown predicates unscored', () => {
    const { expected, observed } = measure();
    const metrics = score(expected, observed);
    console.info('Exclusion constraint identity v1', metrics);
    expect(metrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('loses both elements matches when their schema attribution is swapped', () => {
    const { expected, observed } = measure();
    const scrambled = observed.map((item) => {
      const { diagnostic } = item;
      if (
        diagnostic.code !== 'exclusion-constraint-changed' ||
        !diagnostic.changed.includes('elements')
      )
        return item;
      return {
        ...item,
        diagnostic: { ...diagnostic, schema: diagnostic.schema === 'east' ? 'west' : 'east' },
      };
    });
    expect(score(expected, scrambled)).toEqual({
      truePositives: 2,
      falsePositives: 2,
      falseNegatives: 2,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('cannot reuse a label when one observation is duplicated and another is missing', () => {
    const { expected, observed } = measure();
    const duplicate = [observed[0]!, observed[0]!, ...observed.slice(2)];
    expect(score(expected, duplicate)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
