import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  detectDesignTokenScaleReversals,
  type DesignTokenScaleOrderInput,
  type DesignTokenScaleOrderResult,
  type DesignTokenScaleReversalDiagnostic,
} from '../src/design-token-scale-order.js';

type Case = {
  id: string;
  input: DesignTokenScaleOrderInput;
  expected: DesignTokenScaleOrderResult;
};
type Label = { caseId: string; witness: DesignTokenScaleReversalDiagnostic };

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

const path = new URL(
  '../../../fixtures/evaluation/scale-order-reversals-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: Case[] };
const runs = corpus.cases.map(({ id, input, expected }) => ({
  id,
  expected,
  actual: detectDesignTokenScaleReversals(input),
}));
const expected = runs.flatMap(({ id, expected }) =>
  expected.reversals.map((witness) => ({ caseId: id, witness })),
);
const actual = runs.flatMap(({ id, actual }) =>
  actual.reversals.map((witness) => ({ caseId: id, witness })),
);

describe('VisualGuard scale order reversal corpus v1', () => {
  it('keeps the seeded, clean and unassessed PRs distinct', () => {
    expect(corpus.version).toBe(1);
    expect(
      runs.map(({ id, expected }) => [id, expected.reversals.length, expected.unassessed.length]),
    ).toEqual([
      ['dark-tie-and-inversion', 2, 0],
      ['light-inversion', 1, 0],
      ['proportional-resize', 0, 0],
      ['preexisting-tie', 0, 0],
      ['unresolved-middle-alias', 0, 2],
    ]);
  });

  it.each(runs)('matches the complete result for $id', ({ actual, expected }) => {
    expect(actual).toStrictEqual(expected);
  });

  it('scores only reversal witnesses across PRs', () => {
    const measured = score(expected, actual);
    console.info('Scale order reversal scores', measured);
    expect(measured).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts one miss and one extra when a resolved value changes', () => {
    const changed = structuredClone(expected);
    const inversion = changed.find(({ caseId }) => caseId === 'light-inversion')!;
    const { after } = inversion.witness;
    inversion.witness = {
      ...inversion.witness,
      after: { ...after, lower: { ...after.lower, value: after.lower.value + 1 } },
    };
    expect(score(changed, actual)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });

  it('consumes each match once and never borrows a witness from another PR', () => {
    const label = expected[0]!;
    const duplicate = actual[0]!;
    const otherPR = { ...label, caseId: 'proportional-resize' };
    expect(score([label, label, otherPR], [duplicate, duplicate, duplicate])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
