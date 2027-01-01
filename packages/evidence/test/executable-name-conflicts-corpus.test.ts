import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareReleaseBinNameCollisions,
  type CompareReleaseBinNameCollisionsInput,
  type ReleaseBinCollisionRecord,
  type ReleaseBinNameCollisionsResult,
} from '../src/release-bin-name-collisions.js';

type CorpusCase = {
  id: string;
  input: CompareReleaseBinNameCollisionsInput;
  expected: ReleaseBinNameCollisionsResult;
};
type Label = { caseId: string; witness: ReleaseBinCollisionRecord };

const path = new URL(
  '../../../fixtures/evaluation/executable-name-conflicts-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: CorpusCase[] };
const runs = corpus.cases.map(({ id, input, expected }) => ({
  id,
  expected,
  actual: compareReleaseBinNameCollisions(input),
}));

function labels(source: 'expected' | 'actual', category: 'newCollisions' | 'persistingCollisions') {
  return runs.flatMap((run) =>
    run[source][category].map((witness) => ({ caseId: run.id, witness })),
  );
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  for (const observed of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observed));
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

describe('ReleaseGuard executable name conflicts corpus v1', () => {
  it('retains every synthetic PR and its labeled outcomes', () => {
    expect(corpus.version).toBe(1);
    expect(
      runs.map(({ id, expected }) => [
        id,
        expected.newCollisions.length,
        expected.persistingCollisions.length,
        expected.targetChanges.length,
      ]),
    ).toEqual([
      ['second-provider', 1, 0, 0],
      ['unrelated-consumers', 0, 0, 0],
      ['single-provider-target-edit', 0, 0, 1],
      ['existing-collision', 0, 1, 0],
      ['resolved-collision', 0, 0, 0],
      ['third-provider-in-one-group', 1, 1, 0],
    ]);
  });

  it.each(runs)('matches the complete result for $id', ({ expected, actual }) => {
    expect(actual).toStrictEqual(expected);
  });

  it.each(['newCollisions', 'persistingCollisions'] as const)(
    'scores %s separately',
    (category) => {
      const result = score(labels('expected', category), labels('actual', category));
      console.info(category, result);
      expect(result).toEqual({
        truePositives: 2,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
    },
  );

  it('counts a substituted incumbent provider as one miss and one extra', () => {
    const expected = labels('expected', 'newCollisions');
    const changed = expected.map(({ caseId, witness }) => {
      if (caseId !== 'second-provider') return { caseId, witness };
      const afterProviders = witness.afterProviders.map((provider) =>
        provider.packageName === '@atlas/cli'
          ? { ...provider, packageName: '@other/cli' }
          : provider,
      );
      return { caseId, witness: { ...witness, afterProviders } };
    });
    expect(score(changed, labels('actual', 'newCollisions'))).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('matches a witness only once and only in its own PR', () => {
    const expected = labels('expected', 'newCollisions');
    const actual = labels('actual', 'newCollisions');
    expect(score(expected, [...actual, ...actual])).toEqual({
      truePositives: 2,
      falsePositives: 2,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
    const misplaced = actual.map((label) => ({ ...label, caseId: 'unrelated-consumers' }));
    expect(score(expected, misplaced)).toEqual({
      truePositives: 0,
      falsePositives: 2,
      misses: 2,
      precision: 0,
      recall: 0,
    });
  });
});
