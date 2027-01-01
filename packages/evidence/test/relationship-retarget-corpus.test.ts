import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareDbtRelationshipTestRetarget,
  type DbtRelationshipTestRetarget as Change,
  type DbtRelationshipTestRetargetDiagnostic as Diagnostic,
} from '../src/dbt-relationship-test-retarget.js';

type Case = {
  id: string;
  input: Parameters<typeof compareDbtRelationshipTestRetarget>[0];
  expected: { changes: Change[]; diagnostics: Diagnostic[] };
};

const fixture = new URL(
  '../../../fixtures/evaluation/relationship-retarget-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as { version: number; cases: Case[] };

function identity(change: Change) {
  return JSON.stringify([
    change.before_test_id,
    change.after_test_id,
    change.attached_node,
    change.child_column,
    change.previous.target_unique_id,
    change.previous.target_field,
    change.current.target_unique_id,
    change.current.target_field,
  ]);
}

// Consume a label once, within its own PR. Verify source locations separately.
function score(expected: readonly Change[], actual: readonly Change[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const change of actual) {
    const index = remaining.indexOf(identity(change));
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

describe('dbt relationship retarget corpus v1', () => {
  it('replays all PRs with exact source locations and side-specific diagnostics', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'same-named-packages',
      'cross-package-swap',
      'parallel-swap',
      'rename-only',
      'disabled-on-either-side',
      'unresolved-targets',
    ]);

    const totals = { truePositives: 0, extras: 0, misses: 0 };
    for (const { id, input, expected } of corpus.cases) {
      expect(input.correspondence, id).toHaveLength(2);
      const result = compareDbtRelationshipTestRetarget(input);
      expect(result.evidenceLevel, id).toBe('model_inferred');
      expect(result.diagnostics, id).toEqual(expected.diagnostics);
      const measured = score(expected.changes, result.changes);
      expect(measured, id).toEqual({
        truePositives: expected.changes.length,
        extras: 0,
        misses: 0,
      });
      for (const label of expected.changes) {
        expect(result.changes, id).toContainEqual(label);
      }
      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
    }

    const { truePositives, extras, misses } = totals;
    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('Relationship retarget transitions', { ...totals, precision, recall });
    expect(totals).toEqual({ truePositives: 6, extras: 0, misses: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('keeps the renamed checks active and excludes a disabled check on either side', () => {
    const rename = corpus.cases.find(({ id }) => id === 'rename-only')!;
    for (const pair of rename.input.correspondence) {
      expect(pair.before_test_id).not.toBe(pair.after_test_id);
    }
    for (const side of [rename.input.before, rename.input.after]) {
      expect(side.tests.every((test) => test.enabled)).toBe(true);
    }
    expect(rename.expected.changes).toEqual([]);

    const disabled = corpus.cases.find(({ id }) => id === 'disabled-on-either-side')!;
    expect(disabled.expected.changes).toEqual([]);
    const { before, after, correspondence } = disabled.input;
    expect(before.tests.map((test) => test.enabled)).toEqual([false, true]);
    expect(after.tests.map((test) => test.enabled)).toEqual([true, false]);
    // Both target edits would otherwise be reportable.
    const enabled = compareDbtRelationshipTestRetarget({
      before: { tests: before.tests.map((test) => ({ ...test, enabled: true })) },
      after: { tests: after.tests.map((test) => ({ ...test, enabled: true })) },
      correspondence,
    });
    expect(enabled.changes).toHaveLength(2);
  });

  it('misses both transitions when only a package qualifier is wrong at equal counts', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'same-named-packages')!;
    const { changes } = compareDbtRelationshipTestRetarget(input);
    expect(changes).toHaveLength(2);
    for (const key of ['before_test_id', 'after_test_id', 'attached_node'] as const) {
      const confused = changes.map((change, index) => ({
        ...change,
        [key]: changes[1 - index]![key],
      }));
      expect(confused).toHaveLength(expected.changes.length);
      expect(score(expected.changes, confused), key).toEqual({
        truePositives: 0,
        extras: 2,
        misses: 2,
      });
    }
  });

  it('distinguishes same-named parents in both revisions of the package swap', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'cross-package-swap')!;
    const { changes } = compareDbtRelationshipTestRetarget(input);
    for (const side of ['previous', 'current'] as const) {
      const confused = changes.map((change, index) => ({
        ...change,
        [side]: { ...change[side], target_unique_id: changes[1 - index]![side].target_unique_id },
      }));
      expect(score(expected.changes, confused), side).toEqual({
        truePositives: 0,
        extras: 2,
        misses: 2,
      });
    }
  });

  it('requires both target coordinates on each side and never reuses a label', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'parallel-swap')!;
    const { changes } = compareDbtRelationshipTestRetarget(input);
    const first = changes[0]!;
    const second = changes[1]!;
    for (const side of ['previous', 'current'] as const) {
      for (const key of ['target_unique_id', 'target_field'] as const) {
        const wrong = { ...first, [side]: { ...first[side], [key]: second[side][key] } };
        expect(score(expected.changes, [wrong, second]), [side, key].join('.')).toEqual({
          truePositives: 1,
          extras: 1,
          misses: 1,
        });
      }
    }
    expect(score(expected.changes, [first, first])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
    });
  });
});
