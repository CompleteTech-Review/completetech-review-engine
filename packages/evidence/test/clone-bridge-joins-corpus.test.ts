import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { CloneBlockSnapshot } from '../src/clone-block-regressions.js';
import { detectCloneFamilyJoins, type CloneFamilyJoin } from '../src/clone-family-joining.js';

interface CorpusCase {
  id: string;
  input: Parameters<typeof detectCloneFamilyJoins>[0];
  expected: CloneFamilyJoin[];
}

interface AttributedJoin {
  pr: string;
  join: CloneFamilyJoin;
}

const corpusPath = new URL(
  '../../../fixtures/evaluation/clone-bridge-joins-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

function reverseEndpoints(snapshot: CloneBlockSnapshot): CloneBlockSnapshot {
  return {
    ...snapshot,
    pairs: snapshot.pairs.map(({ first, second }) => ({ first: second, second: first })),
  };
}

function labels({ id, expected }: CorpusCase): AttributedJoin[] {
  return expected.map((join) => ({ pr: id, join }));
}

function observations({ id, input }: CorpusCase): AttributedJoin[] {
  return detectCloneFamilyJoins(input).joins.map((join) => ({ pr: id, join }));
}

function score(expected: AttributedJoin[], actual: AttributedJoin[]) {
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

describe('CleanCode clone bridge joins corpus v1', () => {
  it('pins the PRs and their label counts', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, expected }) => [id, expected.length]).sort()).toEqual([
      ['bridge-outside-changed-lines', 0],
      ['changed-bridge', 1],
      ['internal-shortcut', 0],
      ['reversed-duplicate-bridge', 1],
      ['reversed-existing-pair', 0],
      ['two-independent-joins', 2],
    ]);
  });

  it.each(corpus.cases)(
    'preserves exact pair and family attribution for $id',
    ({ input, expected }) => {
      const result = detectCloneFamilyJoins(input);
      expect(result).toStrictEqual({
        complete: true,
        evidenceCeiling: 'static_tool',
        joins: expected,
      });
      const reversed = detectCloneFamilyJoins({
        ...input,
        base: reverseEndpoints(input.base),
        head: reverseEndpoints(input.head),
      });
      expect(reversed).toStrictEqual(result);
    },
  );

  it('scores each labeled join once within its PR', () => {
    const measured = score(corpus.cases.flatMap(labels), corpus.cases.flatMap(observations));
    console.info('Clone bridge join scores', measured);
    expect(measured).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('cannot substitute a duplicate for the other join in the same PR', () => {
    const item = corpus.cases.find(({ id }) => id === 'two-independent-joins')!;
    const first = observations(item)[0]!;
    expect(score(labels(item), [first, first])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('gives no credit for moving a correct join to a different PR', () => {
    const source = corpus.cases.find(({ id }) => id === 'changed-bridge')!;
    const destination = corpus.cases.find(({ id }) => id === 'bridge-outside-changed-lines')!;
    const expected = labels(source);
    const actual = observations(source);
    expect(actual).toStrictEqual(expected);
    const moved = actual.map((result) => ({ ...result, pr: destination.id }));
    expect(score(expected, moved)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
