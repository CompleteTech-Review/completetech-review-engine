import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { assert, describe, expect, it } from 'vitest';
import type { ViewProjection } from '../src/migration-view-output-delta.js';
import {
  compareMigrationViewOutputOrder,
  type MigrationViewOutputOrderDiagnostic as Diagnostic,
  type MigrationViewOutputOrderInput,
} from '../src/migration-view-output-order.js';

interface Example {
  id: string;
  input: MigrationViewOutputOrderInput;
}

interface Corpus {
  version: number;
  corpusId: string;
  cases: (Example & { expected: Diagnostic[] })[];
  incompleteProjections: (Example & { expectedError: string })[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/view-projection-ordinals-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;

function example(id: string) {
  const entry = corpus.cases.find((item) => item.id === id);
  assert.isDefined(entry, id);
  return entry;
}

function orderedNames({ columns }: ViewProjection) {
  return columns.toSorted((a, b) => a.ordinal - b.ordinal).map(({ name }) => name);
}

// Consume each full label once within its case. Column and source order are significant.
function score(expected: readonly Diagnostic[], actual: readonly Diagnostic[]) {
  const remaining = [...expected];
  let matches = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index === -1) continue;
    remaining.splice(index, 1);
    matches++;
  }
  return { truePositives: matches, misses: remaining.length, extras: actual.length - matches };
}

describe('DataGuard view projection ordinals corpus v1', () => {
  it('pins the version and the exact set of scored cases', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('view-projection-ordinals-corpus-v1');
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'cyclic-permutation',
      'leading-insertion',
      'middle-removal',
      'same-outputs-across-schemas',
      'trailing-addition',
      'unchanged-ordinals',
    ]);
  });

  it('retains the same named outputs in both schemas and distinguishes the control edits', () => {
    const { before, after } = example('same-outputs-across-schemas').input;
    const original = ['last_name', 'first_name', 'email'];
    const extended = [...original, 'phone'];
    for (const { views } of [before, after]) {
      expect(views.map(({ schema }) => schema).sort()).toEqual(['archive', 'public']);
      for (const view of views) {
        expect(view.view).toBe('contact_card');
        expect(orderedNames(view)).toEqual(extended);
      }
    }

    // A no-op would also yield zero diagnostics for the rotation, removal and append.
    for (const [id, previous, next] of [
      ['cyclic-permutation', original, ['first_name', 'email', 'last_name']],
      ['leading-insertion', original, ['contact_id', ...original]],
      ['middle-removal', extended, ['last_name', 'email', 'phone']],
      ['trailing-addition', original, extended],
    ] as const) {
      const { input } = example(id);
      expect(input.before.views.map(orderedNames), id).toEqual([previous]);
      expect(input.after.views.map(orderedNames), id).toEqual([next]);
    }
  });

  it('rejects incomplete projections on either side outside the scored cases', () => {
    expect(corpus.incompleteProjections.map(({ id }) => id).sort()).toEqual([
      'incomplete-after',
      'incomplete-before',
    ]);
    for (const { id, input, expectedError } of corpus.incompleteProjections) {
      expect(input.before.views[0]!.complete, id).toBe(id !== 'incomplete-before');
      expect(input.after.views[0]!.complete, id).toBe(id !== 'incomplete-after');
      expect(expectedError).toBe('incomplete projection');
      expect(() => compareMigrationViewOutputOrder(input), id).toThrow(new Error(expectedError));
    }
  });

  it('scores exact diagnostics with sorted source attribution on complete projections', () => {
    const totals = { truePositives: 0, misses: 0, extras: 0 };
    for (const { id, input, expected } of corpus.cases) {
      const result = compareMigrationViewOutputOrder(input);
      expect(result.provenance, id).toEqual({
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      });
      const counts = score(expected, result.diagnostics);
      expect.soft(counts, id).toEqual({ truePositives: expected.length, misses: 0, extras: 0 });
      totals.truePositives += counts.truePositives;
      totals.misses += counts.misses;
      totals.extras += counts.extras;
    }

    const { truePositives, extras, misses } = totals;
    const metrics = {
      ...totals,
      precision: truePositives / (truePositives + extras),
      recall: truePositives / (truePositives + misses),
    };
    console.info('View projection ordinals v1', {
      ...metrics,
      complete: corpus.cases.length,
      unscored: corpus.incompleteProjections.length,
    });
    expect(metrics).toEqual({ truePositives: 3, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it('charges one miss and one extra for a substituted label, even with two same-named views', () => {
    const { input, expected } = example('same-outputs-across-schemas');
    const actual = compareMigrationViewOutputOrder(input).diagnostics;
    expect(expected).toHaveLength(2);
    const first = expected[0]!;
    const second = expected[1]!;
    const substitutions = [
      { ...first, view: second.view },
      { ...first, view: { ...first.view, view: 'other_card' } },
      { ...first, earliestPosition: first.earliestPosition + 1 },
      { ...first, displacedColumns: first.displacedColumns.toReversed() },
      { ...first, displacedColumns: first.displacedColumns.slice(1) },
      { ...first, sources: input.sources },
      { ...first, sources: first.sources.slice(1) },
      second,
    ];
    for (const substitute of substitutions) {
      expect(score([substitute, second], actual)).toEqual({
        truePositives: 1,
        misses: 1,
        extras: 1,
      });
    }
  });
});
