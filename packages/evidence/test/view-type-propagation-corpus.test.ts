import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  traceMigrationViewTypeLineage,
  type MigrationViewTypeLineageInput,
  type ViewOutputIdentity,
} from '../src/migration-view-type-lineage.js';

interface CorpusCase {
  readonly id: string;
  readonly category: 'determinate-with-uncertainty' | 'clean' | 'uncertain';
  readonly changedColumn: MigrationViewTypeLineageInput['changedColumn'];
  readonly sources: MigrationViewTypeLineageInput['sources'];
  readonly projections: MigrationViewTypeLineageInput['projections'];
  readonly limits?: MigrationViewTypeLineageInput['limits'];
  readonly expectedOutputs: readonly ViewOutputIdentity[];
  readonly expectedUncertainties: readonly unknown[];
  readonly permutation?: 'reverse';
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/view-type-propagation-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function qualified(output: ViewOutputIdentity): string {
  return canonical(output);
}

function scoreExact(
  expected: readonly ViewOutputIdentity[],
  actual: readonly ViewOutputIdentity[],
) {
  const remaining = expected.map(qualified);
  let truePositives = 0;
  for (const output of actual) {
    const index = remaining.indexOf(qualified(output));
    if (index >= 0) {
      remaining.splice(index, 1);
      truePositives++;
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : 1,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : 1,
  };
}

function replay(item: CorpusCase) {
  return traceMigrationViewTypeLineage({
    changedColumn: item.changedColumn,
    sources: item.sources,
    projections: item.projections,
    ...(item.limits ? { limits: item.limits } : {}),
  });
}

describe('view type propagation evaluation corpus v1', () => {
  it('matches independently labeled outputs, witnesses, uncertainty, and edge permutations', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'clean-sibling-column',
      'depth-exhaustion-is-unknown',
      'renamed-diamond-and-boundaries',
    ]);

    for (const item of corpus.cases) {
      const result = replay(item);
      expect(
        result.diagnostics.map(({ output }) => output),
        item.id,
      ).toEqual(item.expectedOutputs);
      expect(result.uncertainties, item.id).toEqual(item.expectedUncertainties);

      const expectedKeys = item.expectedOutputs.map(qualified);
      expect(new Set(expectedKeys).size, `${item.id}: expected qualified outputs are unique`).toBe(
        expectedKeys.length,
      );
      for (const diagnostic of result.diagnostics) {
        expect(diagnostic.code, item.id).toBe('view-output-type-lineage');
        expect(diagnostic.witness.length, item.id).toBeGreaterThan(0);
        expect(diagnostic.witness[0]?.from, item.id).toEqual({
          kind: 'table',
          ...item.changedColumn.column,
        });
        for (let index = 1; index < diagnostic.witness.length; index++) {
          expect(diagnostic.witness[index]?.from, item.id).toEqual({
            kind: 'view',
            ...diagnostic.witness[index - 1]?.to,
          });
        }
        expect(diagnostic.witness.at(-1)?.to, item.id).toEqual(diagnostic.output);
        for (const step of diagnostic.witness) {
          expect(step.kind, item.id).toBe('passthrough');
          expect(item.projections.edges).toContainEqual(step);
        }
      }

      if (item.permutation === 'reverse') {
        const reversed = replay({
          ...item,
          projections: { ...item.projections, edges: [...item.projections.edges].reverse() },
        });
        expect(reversed).toEqual(result);
      }
    }

    const scoredCases = corpus.cases.filter((item) => item.category !== 'uncertain');
    const expected = scoredCases.flatMap((item) => item.expectedOutputs);
    const actual = scoredCases.flatMap((item) =>
      replay(item).diagnostics.map(({ output }) => output),
    );
    expect(scoreExact(expected, actual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const depthCase = corpus.cases.find((item) => item.category === 'uncertain');
    expect(depthCase).toBeDefined();
    expect(replay(depthCase!).status).toBe('uncertain');
    expect(depthCase?.id).not.toContain('clean');
  });
});
