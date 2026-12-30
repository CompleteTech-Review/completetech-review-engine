import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURE_TRANSITIVE_IMPACT_VERSION,
  compareArchitectureTransitiveImpact,
  type ArchitectureDependencyImpact,
  type ImportModule,
} from '../src/architecture-transitive-impact.js';

type CorpusCase = {
  id: string;
  description: string;
  target: string;
  base: ImportModule[];
  head: ImportModule[];
  labels: ArchitectureDependencyImpact[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
  invalidInputs: Array<Pick<CorpusCase, 'id' | 'target' | 'base' | 'head'>>;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/transitive-import-witness-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function identity(item: ArchitectureDependencyImpact): string {
  return JSON.stringify([item.module, item.kind, item.chain]);
}

function scoreOneToOne(
  expected: readonly ArchitectureDependencyImpact[],
  actual: readonly ArchitectureDependencyImpact[],
) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(identity(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + falseNegatives),
  };
}

function loadCorpus(): Corpus {
  const value = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(value.schemaVersion).toBe(1);
  expect(value.corpusId).toBe('transitive-import-witness-corpus-v1');
  expect(value.checkerVersion).toBe(ARCHITECTURE_TRANSITIVE_IMPACT_VERSION);
  expect(value.cases.map(({ id }) => id)).toEqual(['intermediary-diamond-cycle-and-edge-changes']);
  expect(value.invalidInputs.map(({ id }) => id)).toEqual(['dangling-head-import']);
  return value;
}

describe('architecture transitive import witness corpus v1', () => {
  it('replays exact labels, shortest witnesses, and reversed graph order', () => {
    const value = loadCorpus();
    for (const example of value.cases) {
      const result = compareArchitectureTransitiveImpact(example);
      expect(result.validatorVersion).toBe(value.checkerVersion);
      expect(result.dependencies).toEqual(example.labels);
      const reversed = compareArchitectureTransitiveImpact({
        target: example.target,
        base: [...example.base].reverse().map((record) => ({
          ...record,
          imports: [...record.imports].reverse(),
        })),
        head: [...example.head].reverse().map((record) => ({
          ...record,
          imports: [...record.imports].reverse(),
        })),
      });
      expect(reversed.dependencies).toEqual(example.labels);
    }
  });

  it('scores exact labels one to one and rejects a deliberately wrong label', () => {
    const value = loadCorpus();
    const expected = value.cases.flatMap(({ labels }) => labels);
    const actual = value.cases.flatMap(
      (example) => compareArchitectureTransitiveImpact(example).dependencies,
    );
    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 8,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });

    const wrong = expected.map((item, index) =>
      index === 0 ? { ...item, kind: 'direct' as const } : item,
    );
    expect(scoreOneToOne(wrong, actual)).toEqual({
      truePositives: 7,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 7 / 8,
      recall: 7 / 8,
    });
  });

  it('rejects dangling endpoints outside the scored population', () => {
    for (const example of loadCorpus().invalidInputs) {
      expect(() => compareArchitectureTransitiveImpact(example)).toThrow(
        'invalid normalized input',
      );
    }
  });
});
