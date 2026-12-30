import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  inspectAriaRelationshipTargets,
  type AriaRelationshipInput,
  type AriaRelationshipResult,
} from '../src/aria-relationship-targets.js';

type Defect = Pick<
  AriaRelationshipResult,
  'document' | 'treeScope' | 'attribute' | 'token' | 'location'
>;
type CorpusCase = { id: string; documents: AriaRelationshipInput['documents']; expected: Defect[] };
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/aria-target-corpus-v1/corpus.json', import.meta.url),
);

function defectKey(defect: Defect): string {
  return JSON.stringify([
    defect.document,
    defect.treeScope,
    defect.attribute,
    defect.token,
    defect.location.path,
    defect.location.line,
    defect.location.column ?? null,
  ]);
}

function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ARIA relationship target corpus v1', () => {
  it('inspects every versioned fixture and scores exact independently labeled defects', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    const requiredIds = [
      'seeded-revision',
      'corrected-revision',
      'independent-clean-copy-change',
      'independent-clean-layout-change',
    ];
    const ids = corpus.cases.map(({ id }) => id);
    expect(ids.every((id) => id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...requiredIds].sort());

    const expected: string[] = [];
    const actual: string[] = [];
    const unknownCases: string[] = [];
    for (const item of corpus.cases) {
      const result = inspectAriaRelationshipTargets({ documents: item.documents });
      const predicted = result.results
        .filter(({ status }) => status === 'missing' || status === 'duplicate')
        .map(defectKey);
      expect(result.observations).toHaveLength(predicted.length);
      expected.push(...item.expected.map(defectKey));
      actual.push(...predicted);
      if (result.results.some(({ status }) => status === 'unknown')) unknownCases.push(item.id);
    }

    const result = score(expected, actual);
    console.info('ARIA target corpus exact scores', { ...result, unscoredCases: unknownCases });
    expect(result).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCases).toEqual(['seeded-revision', 'corrected-revision']);

    const wrongLabel = [...expected];
    wrongLabel[0] = JSON.stringify([
      'seeded-page',
      'component-a',
      'aria-labelledby',
      'wrong-token',
      'src/components/repeated.tsx',
      20,
      7,
    ]);
    expect(score(wrongLabel, actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
