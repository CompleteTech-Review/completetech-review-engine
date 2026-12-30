import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareCruiserBoundaries,
  type CruiserBoundaryComparisonInput,
} from '../src/cruiser-boundary-comparison.js';
import type { ImportBoundaryViolationDelta } from '../src/import-boundary-delta.js';

type CorpusCase = CruiserBoundaryComparisonInput & {
  readonly id: string;
  readonly expected: readonly ImportBoundaryViolationDelta[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/cruiser-boundary-corpus-v1/corpus.json', import.meta.url),
);
const expectedIds = [
  'seeded-shared-edge-and-repair',
  'corrected-seeded-boundaries',
  'reordered-modules-stable-labels',
  'independent-clean-revisions',
  'clean-head-with-persistent-debt',
  'missing-local-target-base',
  'missing-local-target-head',
  'extraction-gap-base',
  'extraction-gap-head',
];
const key = (item: ImportBoundaryViolationDelta) => JSON.stringify(item);

function score(
  expected: readonly ImportBoundaryViolationDelta[],
  actual: readonly ImportBoundaryViolationDelta[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => key(label) === key(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ArchGuard cruiser boundary corpus v1', () => {
  it('matches independently authored labels and reports local scores', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const expected: ImportBoundaryViolationDelta[] = [];
    const actual: ImportBoundaryViolationDelta[] = [];
    const unscored: string[] = [];
    for (const item of corpus.cases) {
      const result = compareCruiserBoundaries(item);
      expect(result.evidenceCeiling, item.id).toBe('static_tool');
      if (!result.complete) {
        unscored.push(item.id);
        expect(result.violations, item.id).toEqual([]);
        continue;
      }
      const caseScore = score(item.expected, result.violations);
      expect(caseScore.extras, `${item.id}: extra labels`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing labels`).toBe(0);
      expected.push(...item.expected);
      actual.push(...result.violations);
    }

    expect(unscored.sort()).toEqual([
      'extraction-gap-base',
      'extraction-gap-head',
      'missing-local-target-base',
      'missing-local-target-head',
    ]);
    const totals = score(expected, actual);
    console.info('cruiser boundary labeled-case scores', totals);
    console.info('cruiser boundary unscored cases', unscored);
    expect(totals).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps extraction gaps separate by revision and rejects a perturbed label', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { cases: CorpusCase[] };
    for (const id of ['missing-local-target-base', 'missing-local-target-head']) {
      const item = corpus.cases.find((candidate) => candidate.id === id)!;
      const result = compareCruiserBoundaries(item);
      expect(result.complete, id).toBe(false);
      expect(result.incompleteReasons, id).toEqual(
        id.endsWith('-base')
          ? { base: ['local_target_not_in_repository'], head: [] }
          : { base: [], head: ['local_target_not_in_repository'] },
      );
    }
    for (const id of ['extraction-gap-base', 'extraction-gap-head']) {
      const item = corpus.cases.find((candidate) => candidate.id === id)!;
      const result = compareCruiserBoundaries(item);
      expect(result.incompleteReasons, id).toEqual(
        id.endsWith('-base')
          ? { base: ['extraction_incomplete'], head: [] }
          : { base: [], head: ['extraction_incomplete'] },
      );
    }

    const seeded = corpus.cases.find((item) => item.id === 'seeded-shared-edge-and-repair')!;
    const result = compareCruiserBoundaries(seeded);
    const changed = seeded.expected.map((label, index) =>
      index === 0 ? { ...label, rule: 'changed-rule-label' } : label,
    );
    expect(score(changed, result.violations)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
