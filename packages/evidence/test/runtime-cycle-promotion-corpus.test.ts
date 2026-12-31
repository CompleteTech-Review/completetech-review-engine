import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { IMPORT_CYCLE_DELTA_VERSION } from '../src/import-cycle-delta.js';
import {
  analyzeImportRuntimeCyclePromotions,
  IMPORT_RUNTIME_CYCLE_PROMOTION_VERSION,
  type ImportRuntimeCyclePromotion,
  type ImportRuntimeCyclePromotionInput,
  type ImportRuntimeSnapshot,
} from '../src/import-runtime-cycle-promotion.js';

type Label = Omit<ImportRuntimeCyclePromotion, 'witness'>;
type CorpusCase = {
  id: string;
  input: ImportRuntimeCyclePromotionInput;
} & (
  { category: 'scored'; expected: Label[] } | { category: 'unavailable'; expectedError: string }
);

const path = new URL(
  '../../../fixtures/evaluation/runtime-cycle-promotion-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: CorpusCase[] };
const scored = corpus.cases.filter((item) => item.category === 'scored');
const unavailable = corpus.cases.filter((item) => item.category === 'unavailable');

function reverse(snapshot: ImportRuntimeSnapshot) {
  return { modules: [...snapshot.modules].reverse(), edges: [...snapshot.edges].reverse() };
}

function validWitness(
  { modules, witness }: Pick<ImportRuntimeCyclePromotion, 'modules' | 'witness'>,
  head: ImportRuntimeSnapshot,
) {
  return (
    witness.length >= 2 &&
    witness[0] === witness.at(-1) &&
    witness.every((node) => modules.includes(node)) &&
    witness
      .slice(1)
      .every((target, i) =>
        head.edges.some(
          (edge) =>
            edge.usage === 'value' && edge.importer === witness[i] && edge.target === target,
        ),
      )
  );
}

function score<T>(expected: readonly T[], actual: readonly T[]) {
  const remaining = [...expected];
  for (const item of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, item));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function components(id: string, cycles: readonly Label[]) {
  return cycles.map(({ status, modules, promotedEdges }) => ({
    id,
    status,
    modules,
    promotedEdges,
  }));
}

function ownedEdges(labels: ReturnType<typeof components>) {
  return labels.flatMap(({ id, status, modules, promotedEdges }) =>
    promotedEdges.map((edge) => ({ id, status, modules, edge })),
  );
}

describe('ArchGuard runtime cycle promotion corpus v1', () => {
  it('pins the version and unique case IDs by scoring category', () => {
    expect(corpus.version).toBe(1);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
    expect(scored.map(({ id }) => id).sort()).toEqual([
      'both-edges-promoted',
      'fresh-value-edge',
      'independent-components',
      'mixed-edge-in-new-cycle',
      'mixed-edge-survives',
      'one-edge-still-type-only',
      'removed-cycle',
      'repeated-head-locations',
    ]);
    expect(unavailable.map(({ id }) => id)).toEqual(['unresolved-head-import']);
    expect(scored.length + unavailable.length).toBe(corpus.cases.length);
  });

  it('rejects unavailable evidence outside both denominators', () => {
    for (const { input, expectedError } of unavailable) {
      const original = structuredClone(input);
      expect(expectedError).toBe('invalid import runtime cycle promotion input');
      expect(() => analyzeImportRuntimeCyclePromotions(input)).toThrow(new Error(expectedError));
      expect(input).toStrictEqual(original);
    }
  });

  it('scores exact components and their promoted edges one to one across complete pairs', () => {
    const expected = scored.flatMap(({ id, expected }) => components(id, expected));
    const actual = scored.flatMap(({ id, input, expected }) => {
      const original = structuredClone(input);
      const result = analyzeImportRuntimeCyclePromotions(input);
      expect(input, id).toStrictEqual(original);
      expect(result.adapterVersion, id).toBe(IMPORT_RUNTIME_CYCLE_PROMOTION_VERSION);
      expect(result.validatorVersion, id).toBe(IMPORT_CYCLE_DELTA_VERSION);
      expect(result.evidenceCeiling, id).toBe('static_tool');
      for (const cycle of result.cycles) {
        expect(validWitness(cycle, input.head), id).toBe(true);
      }

      const reordered = { base: reverse(input.base), head: reverse(input.head) };
      const beforeReplay = structuredClone(reordered);
      expect(analyzeImportRuntimeCyclePromotions(reordered), id).toStrictEqual(result);
      expect(reordered, id).toStrictEqual(beforeReplay);
      const observed = components(id, result.cycles);
      expect(score(components(id, expected), observed), id).toMatchObject({ extras: 0, misses: 0 });
      return observed;
    });

    expect(score(expected, actual)).toEqual({
      truePositives: 8,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(ownedEdges(expected), ownedEdges(actual))).toEqual({
      truePositives: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects open, out-of-component and type-only witness paths', () => {
    const { input } = scored.find((item) => item.id === 'independent-components')!;
    const modules = ['a', 'b'];
    expect(validWitness({ modules, witness: ['a', 'b'] }, input.head)).toBe(false);
    expect(validWitness({ modules, witness: ['c', 'd', 'c'] }, input.head)).toBe(false);
    // The only return edge from d to a is a type import.
    expect(
      validWitness(
        {
          modules: ['a', 'b', 'c', 'd'],
          witness: ['a', 'b', 'c', 'd', 'a'],
        },
        input.head,
      ),
    ).toBe(false);
  });

  it('counts a promotion assigned to the wrong component as one miss and one extra', () => {
    const { id, input, expected } = scored.find((item) => item.id === 'independent-components')!;
    const labels = ownedEdges(components(id, expected));
    const actual = ownedEdges(components(id, analyzeImportRuntimeCyclePromotions(input).cycles));
    const wrong = labels.map((label, i) =>
      i === 0 ? { ...label, modules: labels[1]!.modules } : label,
    );
    expect(score(wrong, actual)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
    expect(score(labels, [actual[0]!, actual[0]!])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
