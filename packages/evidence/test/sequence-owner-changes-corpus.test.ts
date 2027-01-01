import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationSequenceOwnership,
  type MigrationSequenceOwnershipDiagnostic,
  type SequenceDefinition,
} from '../src/migration-sequence-ownership.js';
import type { MigrationSource } from '../src/migration-column-delta.js';

type Case = {
  id: string;
  label: 'clean' | 'defect';
  sources: MigrationSource[];
  before: SequenceDefinition[];
  after: SequenceDefinition[];
  expected: MigrationSequenceOwnershipDiagnostic[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/sequence-owner-changes-v1/corpus.json', import.meta.url),
);
const diagnosticKey = (diagnostic: MigrationSequenceOwnershipDiagnostic) =>
  JSON.stringify([
    diagnostic.code,
    diagnostic.sequence,
    diagnostic.beforeOwner,
    diagnostic.afterOwnership,
    diagnostic.sources,
  ]);

function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('sequence owner changes corpus v1', () => {
  it('matches hand-labeled PR cases and scores exact diagnostics within each PR', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'pr-101-explicit-removal',
      'pr-102-owner-transfers',
      'pr-103-retained-owner-clean',
      'pr-104-unknown-head-owner',
    ]);
    expect(corpus.cases.map(({ label }) => label)).toEqual(['defect', 'defect', 'clean', 'clean']);

    const results = corpus.cases.map((item) => {
      const result = compareMigrationSequenceOwnership({
        sources: item.sources,
        before: { complete: true, sequences: item.before },
        after: { complete: true, sequences: item.after },
      });
      expect(result.diagnostics, item.id).toEqual(item.expected);
      return {
        expected: item.expected.map(diagnosticKey),
        actual: result.diagnostics.map(diagnosticKey),
      };
    });
    const perPrScores = results.map(({ expected, actual }) => score(expected, actual));
    const expected = results.flatMap(({ expected: labels }) => labels);
    const actual = results.flatMap(({ actual: predictions }) => predictions);
    const aggregate = score(expected, actual);
    console.info('Sequence owner changes exact scores', { perPrScores, aggregate });
    expect(aggregate).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const unknownCase = corpus.cases.find(({ id }) => id === 'pr-104-unknown-head-owner');
    expect(
      unknownCase?.expected.filter(({ code }) => code === 'sequence-ownership-lost'),
    ).toHaveLength(1);
    expect(
      unknownCase?.expected.filter(({ code }) => code === 'sequence-ownership-inconclusive'),
    ).toHaveLength(1);
    const confirmedRemovals = corpus.cases
      .flatMap(({ expected: diagnostics }) => diagnostics)
      .filter(({ code }) => code === 'sequence-ownership-lost').length;
    expect(confirmedRemovals).toBe(2);

    const duplicateAndDrop = [...actual];
    duplicateAndDrop.push(actual[0]!);
    duplicateAndDrop.splice(duplicateAndDrop.indexOf(actual[1]!), 1);
    expect(score(expected, duplicateAndDrop)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
  });
});
