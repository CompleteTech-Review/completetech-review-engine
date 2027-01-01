import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CARGO_RENAMED_EDGE_TARGETS_VERSION,
  compareCargoRenamedEdgeTargets,
  type CargoAmbiguousEdgeRecord,
  type CargoRenamedEdgeMetadata,
  type CargoRenamedEdgeSummary,
  type CargoStableMemberIdentity,
} from '../src/cargo-renamed-edge-targets.js';

type RetargetLabel = {
  fromMemberId: string;
  alias: string;
  kind: 'normal' | 'dev' | 'build';
  oldTargetMemberId: string;
  newTargetMemberId: string;
};

type CorpusCase = {
  id: string;
  category: 'defect' | 'clean' | 'ambiguous' | 'repaired';
  description: string;
  base: CargoRenamedEdgeMetadata;
  head: CargoRenamedEdgeMetadata;
  memberIdentities: CargoStableMemberIdentity[];
  labels: RetargetLabel[];
  expectedSummary: CargoRenamedEdgeSummary;
  swappedOwnerPrediction?: RetargetLabel[];
  expectedAmbiguous?: CargoAmbiguousEdgeRecord[];
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/cargo-alias-retarget-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  schemaVersion: number;
  corpusId: string;
  adapterVersion: string;
  cases: CorpusCase[];
};

function exactKey(label: RetargetLabel): string {
  return [
    label.fromMemberId,
    label.alias,
    label.kind,
    label.oldTargetMemberId,
    label.newTargetMemberId,
  ].join('\0');
}

function scoreByKey(
  expected: readonly RetargetLabel[],
  actual: readonly RetargetLabel[],
  keyFn: (label: RetargetLabel) => string,
) {
  const remaining = actual.map(keyFn);
  let truePositives = 0;
  for (const label of expected) {
    const key = keyFn(label);
    const index = remaining.indexOf(key);
    if (index >= 0) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = remaining.length;
  const misses = expected.length - truePositives;
  const precision =
    truePositives + falsePositives === 0 ? null : truePositives / (truePositives + falsePositives);
  const recall = truePositives + misses === 0 ? null : truePositives / (truePositives + misses);
  return { truePositives, falsePositives, misses, precision, recall };
}

function observeRetargets(testCase: CorpusCase, head = testCase.head): RetargetLabel[] {
  const result = compareCargoRenamedEdgeTargets({
    base: testCase.base,
    head,
    memberIdentities: testCase.memberIdentities,
  });
  return result.renamedEdges.map((edge) => ({
    fromMemberId: edge.fromMemberId,
    alias: edge.alias,
    kind: edge.kind,
    oldTargetMemberId: edge.oldTargetMemberId,
    newTargetMemberId: edge.newTargetMemberId,
  }));
}

function countAliasOccurrences(metadata: CargoRenamedEdgeMetadata, alias: string): number {
  let count = 0;
  for (const node of metadata.resolve?.nodes ?? []) {
    for (const dep of node.deps ?? []) {
      if (dep.name === alias) count += 1;
    }
  }
  return count;
}

describe('Cargo alias retarget evaluation corpus', () => {
  it('matches versioned corpus metadata and scores defect, clean, and repaired cases exactly', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('cargo-alias-retarget-corpus-v1');
    expect(corpus.adapterVersion).toBe(CARGO_RENAMED_EDGE_TARGETS_VERSION);
    expect(corpus.cases.map((entry) => entry.id)).toEqual([
      'swap-shared-alias-targets-preserving-counts',
      'version-only-bump-shared-alias',
      'target-filter-change-shared-alias',
      'ambiguous-shared-alias-resolution',
      'repaired-shared-alias-swap',
    ]);

    const scorableCases = corpus.cases.filter((entry) => entry.category !== 'ambiguous');
    let truePositives = 0;
    let falsePositives = 0;
    let misses = 0;

    for (const testCase of scorableCases) {
      const result = compareCargoRenamedEdgeTargets({
        base: testCase.base,
        head: testCase.head,
        memberIdentities: testCase.memberIdentities,
      });
      expect(result.status).toBe('compared');
      expect(result.complete).toBe(true);
      expect(result.evidenceCeiling).toBe('static_tool');
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.diagnostics).toEqual([]);
      expect(result.ambiguousEdges).toEqual([]);
      expect(result.summary).toEqual(testCase.expectedSummary);

      const actual = result.renamedEdges.map((edge) => ({
        fromMemberId: edge.fromMemberId,
        alias: edge.alias,
        kind: edge.kind,
        oldTargetMemberId: edge.oldTargetMemberId,
        newTargetMemberId: edge.newTargetMemberId,
      }));
      const exactScore = scoreByKey(testCase.labels, actual, exactKey);
      expect(exactScore.falsePositives).toBe(0);
      expect(exactScore.misses).toBe(0);
      expect(exactScore.truePositives).toBe(testCase.labels.length);

      truePositives += exactScore.truePositives;
      falsePositives += exactScore.falsePositives;
      misses += exactScore.misses;
    }

    expect({ truePositives, falsePositives, misses }).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
    });
    expect(truePositives / (truePositives + falsePositives)).toBe(1);
    expect(truePositives / (truePositives + misses)).toBe(1);
  });

  it('preserves alias counts in the target swap and proves swapped owners fool name-only scoring', () => {
    const swapCase = corpus.cases.find(
      (entry) => entry.id === 'swap-shared-alias-targets-preserving-counts',
    )!;
    expect(countAliasOccurrences(swapCase.base, 'codec')).toBe(4);
    expect(countAliasOccurrences(swapCase.head, 'codec')).toBe(4);

    const actual = observeRetargets(swapCase);
    expect(scoreByKey(swapCase.labels, actual, exactKey)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const swapped = swapCase.swappedOwnerPrediction!;
    expect(scoreByKey(swapCase.labels, swapped, (label) => label.alias)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(scoreByKey(swapCase.labels, swapped, exactKey)).toEqual({
      truePositives: 0,
      falsePositives: 2,
      misses: 2,
      precision: 0,
      recall: 0,
    });

    const shuffledHead: CargoRenamedEdgeMetadata = {
      ...swapCase.head,
      resolve: {
        nodes: [...swapCase.head.resolve!.nodes]
          .reverse()
          .map((node) => ({ ...node, deps: [...(node.deps ?? [])].reverse() })),
      },
    };
    expect(observeRetargets(swapCase, shuffledHead)).toEqual(actual);
  });

  it('reports the ambiguous shared-alias resolution without emitting retargets', () => {
    const ambiguousCase = corpus.cases.find(
      (entry) => entry.id === 'ambiguous-shared-alias-resolution',
    )!;
    const result = compareCargoRenamedEdgeTargets({
      base: ambiguousCase.base,
      head: ambiguousCase.head,
      memberIdentities: ambiguousCase.memberIdentities,
    });

    expect(result.status).toBe('compared');
    expect(result.complete).toBe(true);
    expect(result.renamedEdges).toEqual([]);
    expect(result.ambiguousEdges).toEqual(ambiguousCase.expectedAmbiguous);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous_edge_target',
        side: 'head',
        memberId: 'member:alpha',
        alias: 'codec',
      },
    ]);
    expect(result.summary).toEqual(ambiguousCase.expectedSummary);
    expect(ambiguousCase.labels).toEqual([]);
  });
});
