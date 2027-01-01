import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationGeneratedSourceLoss,
  type MigrationGeneratedSourceLossDiagnostic as Diagnostic,
  type MigrationGeneratedSourceLossInput as Input,
} from '../src/migration-generated-source-loss.js';

type Revision = { id: string; base: string; head: string; input: Input };
type Corpus = {
  version: number;
  cases: (Revision & { expected: Diagnostic[] })[];
  unsupported: (Revision & { error: string })[];
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/generated-column-source-lineage-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;

// Consume each full diagnostic once, including the optional mapped identity and sorted sources.
function score(expected: readonly Diagnostic[], observed: readonly Diagnostic[]) {
  const remaining = [...expected];
  for (const diagnostic of observed) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: observed.length - truePositives,
    falseNegatives: remaining.length,
  };
}

describe('generated column source lineage corpus v1', () => {
  it('pins the fictional revisions and the positive and clean label counts', () => {
    expect(corpus.version).toBe(1);
    expect(
      corpus.cases.map(({ id, base, head, expected }) => [id, base, head, expected.length]),
    ).toEqual([
      ['shared-loss', 'parts-v1', 'items-v1', 2],
      ['partial-replacement', 'parts-v1', 'items-v2', 1],
      ['corrected-replacement', 'parts-v1', 'items-v3', 0],
      ['coordinated-renames', 'parts-v1', 'items-v4', 0],
      ['unchanged-identity', 'bins-v1', 'bins-v2', 1],
    ]);
  });

  it('scores exact diagnostics within each revision and measures precision and recall', () => {
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const { id, input, expected } of corpus.cases) {
      const result = analyzeMigrationGeneratedSourceLoss(input);
      expect(result.provenance, id).toEqual({
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      });
      const counts = score(expected, result.diagnostics);
      expect(counts, id).toEqual({
        truePositives: expected.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
      truePositives += counts.truePositives;
      falsePositives += counts.falsePositives;
      falseNegatives += counts.falseNegatives;
    }

    expect({
      truePositives,
      falsePositives,
      falseNegatives,
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
    }).toEqual({ truePositives: 4, falsePositives: 0, falseNegatives: 0, precision: 1, recall: 1 });
  });

  it('counts one wrong mapped identity as both a miss and an extra', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'shared-loss')!;
    const { diagnostics } = analyzeMigrationGeneratedSourceLoss(input);
    const wrong = expected.map((label, index) =>
      index === 0 ? { ...label, renamedTo: expected[1]!.renamedTo! } : label,
    );
    expect(score(wrong, diagnostics)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });

  it('cannot match duplicate labels or observations twice', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'partial-replacement')!;
    const { diagnostics } = analyzeMigrationGeneratedSourceLoss(input);
    expect(score([...expected, ...expected], diagnostics)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
    });
    expect(score(expected, [...diagnostics, ...diagnostics])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
    });
  });

  it('rejects ambiguous or incomplete inputs outside the scored cases', () => {
    expect(corpus.unsupported.map(({ id, error }) => [id, error])).toEqual([
      ['ambiguous-table', 'conflicting table rename'],
      ['ambiguous-column', 'conflicting column rename'],
      ['incomplete-dependencies', 'incomplete dependency inventory'],
    ]);
    for (const { id, input, error } of corpus.unsupported) {
      expect(() => analyzeMigrationGeneratedSourceLoss(input), id).toThrow(new Error(error));
    }
  });
});
