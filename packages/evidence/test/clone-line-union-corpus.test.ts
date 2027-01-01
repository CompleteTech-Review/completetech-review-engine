import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { correlateCloneBlocks, type ClonePair } from '../src/clone-block-evidence.js';
import { summarizeCloneChangedLineCoverage } from '../src/clone-changed-line-coverage.js';

interface CorpusCase {
  readonly id: string;
  readonly changedFiles: Parameters<typeof correlateCloneBlocks>[1] | null;
  readonly pairs: readonly ClonePair[] | null;
  readonly unavailable?: string;
}
interface Corpus {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly tool: { readonly toolName: string; readonly toolVersion: string; readonly tier: 0 };
  readonly cases: readonly CorpusCase[];
}
interface Tuple {
  readonly path: string;
  readonly changedLines: number;
}
interface Label {
  readonly id: string;
  readonly tuples: readonly Tuple[];
  readonly total: number;
}

const corpus = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../../fixtures/evaluation/clone-line-union-corpus-v1/corpus.json'),
    'utf8',
  ),
) as Corpus;
const labels: readonly Label[] = [
  {
    id: 'overlapping-counterparts-and-endpoint-hunk',
    tuples: [
      { path: 'src/a.ts', changedLines: 4 },
      { path: 'src/b.ts', changedLines: 3 },
      { path: 'src/c.ts', changedLines: 2 },
      { path: 'src/d.ts', changedLines: 0 },
      { path: 'src/e.ts', changedLines: 0 },
    ],
    total: 9,
  },
  {
    id: 'reversed-pair-order',
    tuples: [
      { path: 'src/x.ts', changedLines: 3 },
      { path: 'src/y.ts', changedLines: 2 },
    ],
    total: 5,
  },
  { id: 'untouched-clones', tuples: [{ path: 'src/changed.ts', changedLines: 0 }], total: 0 },
  { id: 'empty-results', tuples: [{ path: 'src/empty.ts', changedLines: 0 }], total: 0 },
];
const unavailableIds = ['incomplete-pair-evidence', 'incomplete-change-evidence'];
const provenance = {
  toolName: corpus.tool.toolName,
  toolVersion: corpus.tool.toolVersion,
  tier: corpus.tool.tier,
} as const;
const tupleKey = ({ path, changedLines }: Tuple) => JSON.stringify([path, changedLines]);

function score(expected: readonly Tuple[], observed: readonly Tuple[]) {
  const remaining = [...expected];
  let truePositive = 0;
  let falsePositive = 0;
  for (const tuple of observed) {
    const index = remaining.findIndex((label) => tupleKey(label) === tupleKey(tuple));
    if (index < 0) falsePositive++;
    else {
      truePositive++;
      remaining.splice(index, 1);
    }
  }
  return { truePositive, falsePositive, falseNegative: remaining.length };
}

describe('CleanCode clone line union evaluation corpus', () => {
  it('has exactly the independently labeled case inventory and expected union tuples', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('clone-line-union-corpus-v1');
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [...labels.map(({ id }) => id), ...unavailableIds].sort(),
    );
    for (const label of labels) {
      const testCase = corpus.cases.find(({ id }) => id === label.id)!;
      const correlation = correlateCloneBlocks(
        testCase.pairs!,
        testCase.changedFiles!,
        provenance,
        'executed',
      );
      const result = summarizeCloneChangedLineCoverage(correlation, testCase.changedFiles!);
      expect(result.status, label.id).toBe('complete');
      const observed = result.files!;
      expect(observed.map(tupleKey), label.id).toEqual(label.tuples.map(tupleKey));
      expect(result.totalChangedLines, label.id).toBe(label.total);
    }
    for (const id of unavailableIds) {
      const testCase = corpus.cases.find(({ id: caseId }) => caseId === id)!;
      const result = summarizeCloneChangedLineCoverage(
        testCase.pairs
          ? correlateCloneBlocks(
              testCase.pairs,
              testCase.changedFiles ?? [],
              provenance,
              'executed',
            )
          : undefined,
        testCase.changedFiles ?? undefined,
      );
      expect(testCase.unavailable).toBeTruthy();
      expect(result.status, id).toBe('incomplete');
      expect(result.files, id).toBeNull();
      expect(result.totalChangedLines, id).toBeNull();
    }
  });

  it('scores file/count tuples one to one, including exact totals and duplicate rejection', () => {
    let truePositive = 0;
    let falsePositive = 0;
    let falseNegative = 0;
    for (const label of labels) {
      const testCase = corpus.cases.find(({ id }) => id === label.id)!;
      const result = summarizeCloneChangedLineCoverage(
        correlateCloneBlocks(testCase.pairs!, testCase.changedFiles!, provenance, 'executed'),
        testCase.changedFiles!,
      );
      const scored = score(label.tuples, result.files!);
      truePositive += scored.truePositive;
      falsePositive += scored.falsePositive;
      falseNegative += scored.falseNegative;
    }
    expect({ truePositive, falsePositive, falseNegative }).toEqual({
      truePositive: 9,
      falsePositive: 0,
      falseNegative: 0,
    });
    expect(`${truePositive}/${truePositive + falsePositive}`).toBe('9/9');
    expect(`${truePositive}/${truePositive + falseNegative}`).toBe('9/9');
    expect(
      score(
        [{ path: 'src/a.ts', changedLines: 4 }],
        [
          { path: 'src/a.ts', changedLines: 4 },
          { path: 'src/a.ts', changedLines: 4 },
        ],
      ),
    ).toEqual({ truePositive: 1, falsePositive: 1, falseNegative: 0 });
    expect(labels.reduce((count, label) => count + label.tuples.length, 0)).toBe(9);
    expect(labels.reduce((sum, label) => sum + label.total, 0)).toBe(14);
  });
});
