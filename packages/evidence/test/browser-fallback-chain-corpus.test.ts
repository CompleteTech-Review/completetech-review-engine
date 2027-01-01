import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkBrowserFeatureFallbacks,
  type BrowserFeatureFallbackInput,
} from '../src/browser-feature-fallbacks.js';

type GapLabel = {
  usageId: string;
  pathId: string;
  target: { browser: string; version: string };
  status: 'incompatible';
};
type UnavailableLabel = GapLabel & {
  feature: string;
  reason: string;
};
type CorpusCase = BrowserFeatureFallbackInput & {
  id: string;
  usages: (BrowserFeatureFallbackInput['usages'][number] & { id: string })[];
  expectedGaps: GapLabel[];
  unavailable: UnavailableLabel[];
};
type Corpus = { version: number; cases: CorpusCase[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/browser-fallback-chain-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredCaseIds = [
  'target-specific-alternative-paths',
  'different-targets-cannot-combine-path-halves',
  'direct-partial-flagged-missing-and-conflicting-support',
  'revision-mismatch-keeps-table-results-unavailable',
];

function sameGap(left: GapLabel, right: GapLabel): boolean {
  return (
    left.usageId === right.usageId &&
    left.pathId === right.pathId &&
    left.target.browser === right.target.browser &&
    left.target.version === right.target.version &&
    left.status === right.status
  );
}

function score(expected: readonly GapLabel[], actual: readonly GapLabel[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = unmatched.findIndex((label) => sameGap(label, observation));
    if (index < 0) continue;
    truePositives++;
    unmatched.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('browser fallback chain corpus v1', () => {
  it('matches table-established incompatibilities one to one and reports unavailable evidence separately', () => {
    const corpus = loadCorpus();
    const expected: GapLabel[] = [];
    const actual: GapLabel[] = [];
    const unavailable: UnavailableLabel[] = [];

    for (const item of corpus.cases) {
      const { id, expectedGaps, unavailable: caseUnavailable, ...input } = item;
      const result = checkBrowserFeatureFallbacks(input);
      expect(result.provenance.tableRevisionMatches, `${id}: expected revision`).toBe(
        id !== 'revision-mismatch-keeps-table-results-unavailable',
      );

      const observations: GapLabel[] = [];
      for (const [usageIndex] of item.usages.entries()) {
        const usageResult = result.usages[usageIndex]!;
        for (const path of usageResult.incompatiblePaths) {
          expect(path.target, `${id}: incompatible path needs an exact target`).not.toBeNull();
          observations.push({
            usageId: item.usages[usageIndex]!.id,
            pathId: path.id,
            target: path.target!,
            status: 'incompatible',
          });
        }
        for (const path of usageResult.unresolvedPaths) {
          expect(path.status, `${id}: unresolved paths do not score as gaps`).toBe('unresolved');
        }
      }
      expect(score(expectedGaps, observations), `${id}: independently authored labels`).toEqual({
        truePositives: expectedGaps.length,
        falsePositives: 0,
        misses: 0,
        precision: expectedGaps.length ? 1 : null,
        recall: expectedGaps.length ? 1 : null,
      });

      if (id === 'direct-partial-flagged-missing-and-conflicting-support') {
        expect(result.usages[0]?.primary).toMatchObject([
          { feature: 'css.direct', status: 'supported', reason: 'table-supported' },
        ]);
      }
      if (id === 'revision-mismatch-keeps-table-results-unavailable') {
        expect(result.provenance.tableRevisionMatches).toBe(false);
        expect(result.usages[0]?.incompatiblePaths).toHaveLength(0);
      }

      for (const label of caseUnavailable) {
        const usageIndex = item.usages.findIndex(
          (usage: CorpusCase['usages'][number]) => usage.id === label.usageId,
        );
        const path = result.usages[usageIndex]?.unresolvedPaths.find(
          (candidate) =>
            candidate.id === label.pathId &&
            candidate.target?.browser === label.target.browser &&
            candidate.target.version === label.target.version,
        );
        expect(path, `${id}: unavailable label has unresolved path`).toBeDefined();
        expect(
          path?.diagnostics.some(
            (diagnostic) =>
              diagnostic.feature === label.feature &&
              (id === 'revision-mismatch-keeps-table-results-unavailable' ||
                diagnostic.reason === label.reason),
          ),
          `${id}: unavailable evidence identity and reason`,
        ).toBe(true);
      }
      expected.push(...expectedGaps);
      actual.push(...observations);
      unavailable.push(...caseUnavailable);
    }

    const measured = score(expected, actual);
    console.info('table-established browser fallback gaps', measured);
    console.info('unavailable browser fallback labels (excluded from scoring)', unavailable.length);
    expect(measured).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toHaveLength(5);
  });

  it('does not match a deliberately wrong independent label', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'target-specific-alternative-paths')!;
    const { expectedGaps, ...input } = item;
    const result = checkBrowserFeatureFallbacks(input);
    const actual = result.usages.flatMap((usage, index) =>
      usage.incompatiblePaths.map((path) => ({
        usageId: item.usages[index]!.id,
        pathId: path.id,
        target: path.target!,
        status: 'incompatible' as const,
      })),
    );
    const wrongLabel = [{ ...expectedGaps[0]!, pathId: 'wrong-path' }];
    expect(score(wrongLabel, actual)).toEqual({
      truePositives: 0,
      falsePositives: 2,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
