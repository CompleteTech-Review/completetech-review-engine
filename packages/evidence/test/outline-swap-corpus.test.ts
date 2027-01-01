import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinExampleColumnSwaps,
  GHERKIN_EXAMPLE_COLUMN_SWAP_VERSION,
  type GherkinExampleColumnSwapDiagnostic,
  type GherkinExampleColumnSwapInput,
} from '../src/gherkin-example-column-swap.js';

type Label = Omit<GherkinExampleColumnSwapDiagnostic, 'message'>;
type Attribution = Label & { caseId: string };
type CorpusCase = {
  id: string;
  input: GherkinExampleColumnSwapInput;
  comparedBlockCount: number;
  affectedRequirements: Label['affectedRequirements'];
  expected: Label[];
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/outline-swap-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

const expectedIds = [
  'shared-target-moved-rows',
  'headers-follow-cells',
  'duplicate-vectors',
  'incomplete-beside-swap',
  'ragged-binding',
];

function score(expected: Attribution[], actual: Attribution[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, item));
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('SpecTrace outline swap corpus v1', () => {
  it('requires exactly the versioned set of unique case IDs', () => {
    expect(corpus.version).toBe(1);
    const ids = corpus.cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual([...expectedIds].sort());
  });

  it('matches each attribution once and separates unavailable evidence within a case', () => {
    const expected: Attribution[] = [];
    const actual: Attribution[] = [];
    for (const item of corpus.cases) {
      const snapshot = structuredClone(item.input);
      const result = analyzeGherkinExampleColumnSwaps(item.input);
      expect(item.input, item.id).toEqual(snapshot);
      expect(result.version).toBe(GHERKIN_EXAMPLE_COLUMN_SWAP_VERSION);
      expect(result.affectedRequirements, item.id).toEqual(item.affectedRequirements);

      const labels = item.expected.map((label) => ({ ...label, caseId: item.id }));
      const observed = result.diagnostics.map(({ message: _message, ...label }) => ({
        ...label,
        caseId: item.id,
      }));
      expect(score(labels, observed), item.id).toMatchObject({ extras: 0, misses: 0 });
      expected.push(...labels);
      actual.push(...observed);

      const count = (code: Label['code']) => labels.filter((label) => label.code === code).length;
      expect(result.summary, item.id).toEqual({
        comparedBlockCount: item.comparedBlockCount,
        swapCount: count('column_swap'),
        ambiguousSwapCount: count('ambiguous_column_swap'),
        incompleteMappingCount: count('incomplete_mapping'),
        bindingBlockedCount: count('binding_blocked'),
        evidenceLevel: 'model_inferred',
      });
    }

    const byCode = (...codes: Label['code'][]) => {
      const matches = (label: Attribution) => codes.includes(label.code);
      return score(expected.filter(matches), actual.filter(matches));
    };
    expect(byCode('column_swap')).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(byCode('ambiguous_column_swap')).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(byCode('column_swap', 'ambiguous_column_swap')).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    for (const code of ['incomplete_mapping', 'binding_blocked'] as const) {
      expect(byCode(code), code).toMatchObject({ truePositives: 1, extras: 0, misses: 0 });
    }
  });

  it.each(corpus.cases)(
    'preserves results when mappings and outlines are reordered in $id',
    ({ input }) => {
      const baseline = analyzeGherkinExampleColumnSwaps(input);
      const reordered = analyzeGherkinExampleColumnSwaps({
        ...input,
        before: [...input.before].reverse(),
        after: [...input.after].reverse(),
        authorizedTargets: [...input.authorizedTargets].reverse(),
        outlineCorrespondences: [...input.outlineCorrespondences].reverse(),
        blockCorrespondences: [...input.blockCorrespondences].reverse(),
        rowCorrespondences: [...input.rowCorrespondences].reverse(),
      });
      expect(reordered).toEqual(baseline);
    },
  );

  it('counts a misplaced attribution as a miss and an extra even with a shared target', () => {
    const item = corpus.cases.find(({ id }) => id === 'shared-target-moved-rows')!;
    const [first, second] = item.expected.map((label) => ({ ...label, caseId: item.id }));
    const sample = first!;
    const sibling = second!;
    for (const changed of [
      { ...sample, caseId: 'headers-follow-cells' },
      { ...sample, outlineId: sibling.outlineId! },
      { ...sample, blockId: sibling.blockId! },
      { ...sample, rowLocations: sibling.rowLocations! },
      { ...sample, placeholders: ['destination', 'via'] as const },
      { ...sample, affectedRequirements: sibling.affectedRequirements },
    ]) {
      expect(score([changed], [sample])).toEqual({
        truePositives: 0,
        extras: 1,
        misses: 1,
        precision: 0,
        recall: 0,
      });
    }
    expect(score([sample, sibling], [sample, sample])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
