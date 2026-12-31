import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareCargoImpactPaths, type CargoImpactMetadata } from '../src/cargo-impact-paths.js';

type Label = { module: string; kind: 'direct' | 'indirect'; chain: string[] };
type Case = {
  id: string;
  targetMemberId: string;
  base: CargoImpactMetadata;
  head: CargoImpactMetadata;
  labels: Label[];
  unavailable?: string;
  revisions?: { corrected: Label[]; deliberatelyWrong: Label[] };
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/cargo-workspace-impact-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { schemaVersion: number; corpusId: string; cases: Case[] };

const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...actual];
  let truePositives = 0;
  for (const label of expected) {
    const index = remaining.findIndex((observation) => stable(observation) === stable(label));
    if (index >= 0) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = remaining.length;
  const misses = expected.length - truePositives;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + misses),
  };
}

function observe(testCase: Case, head = testCase.head): Label[] {
  return compareCargoImpactPaths({
    targetMemberId: testCase.targetMemberId,
    base: testCase.base,
    head,
  }).dependencies.map((item) => ({ ...item, chain: [...item.chain] }));
}

describe('Cargo workspace impact evaluation corpus', () => {
  it('measures exact retained caller labels and corrected and wrong revisions one to one', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('cargo-workspace-impact-corpus-v1');
    const completeCases = corpus.cases.filter((testCase) => !testCase.unavailable);
    expect(completeCases.map((testCase) => testCase.id)).toEqual([
      'new-callers-tied-paths-external-and-cycle',
    ]);

    let truePositives = 0;
    let falsePositives = 0;
    let misses = 0;
    for (const testCase of completeCases) {
      const actual = observe(testCase);
      expect(score(testCase.labels, actual)).toEqual({
        truePositives: testCase.labels.length,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
      truePositives += score(testCase.labels, actual).truePositives;
      falsePositives += score(testCase.labels, actual).falsePositives;
      misses += score(testCase.labels, actual).misses;

      expect(testCase.revisions?.corrected).toBeDefined();
      expect(score(testCase.revisions!.corrected, actual)).toMatchObject({
        truePositives: 6,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
      expect(score(testCase.revisions!.deliberatelyWrong, actual)).toMatchObject({
        truePositives: 5,
        falsePositives: 1,
        misses: 1,
        precision: 5 / 6,
        recall: 5 / 6,
      });
    }
    expect({ truePositives, falsePositives, misses }).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
    });
    expect(truePositives / (truePositives + falsePositives)).toBe(1);
    expect(truePositives / (truePositives + misses)).toBe(1);
  });

  it('keeps exact shortest witnesses and conclusions stable when dependency arrays are shuffled', () => {
    const testCase = corpus.cases.find(
      (entry) => entry.id === 'new-callers-tied-paths-external-and-cycle',
    )!;
    const shuffled = {
      ...testCase.head,
      resolve: {
        nodes: [...testCase.head.resolve!.nodes]
          .reverse()
          .map((node) => ({ ...node, deps: [...node.deps!].reverse() })),
      },
    };
    expect(observe(testCase, shuffled)).toEqual(observe(testCase));
    expect(observe(testCase)).toContainEqual({
      module: 'tiedCaller',
      kind: 'indirect',
      chain: ['tiedCaller', 'left', 'target'],
    });
  });

  it('marks changed retained module identity unavailable and withholds impact conclusions', () => {
    const testCase = corpus.cases.find((entry) => entry.unavailable);
    expect(testCase).toBeDefined();
    const result = compareCargoImpactPaths({
      targetMemberId: testCase!.targetMemberId,
      base: testCase!.base,
      head: testCase!.head,
    });
    expect(result).toMatchObject({
      complete: false,
      dependencies: [],
      diagnostics: [{ code: 'module_identity_changed', memberId: 'pkg-caller' }],
    });
    expect(testCase!.labels).toEqual([]);
  });
});
