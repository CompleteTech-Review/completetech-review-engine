import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { CloneBlock } from '../src/clone-block-evidence.js';
import {
  detectCloneFamilySplits,
  type CloneBlockCorrespondence,
  type CloneFamilySnapshot,
  type CloneFamilySplitDiagnostic,
} from '../src/clone-family-split.js';
import { NormalizationError } from '../src/sarif.js';

type Member = { base: string; head: string };
type Partition = { caseId: string; groups: Member[][] };
type CorpusCase = {
  id: string;
  base: CloneFamilySnapshot;
  head: CloneFamilySnapshot;
  correspondences?: CloneBlockCorrespondence[];
  expected: { baseMembers: string[]; survivingGroups: Member[][] };
};
type Rejection = {
  side: 'base' | 'head';
  origin: CloneFamilySnapshot['origin'];
  inventoryComplete: boolean;
  reason: 'invalid_input' | 'invalid_provenance';
};
type Corpus = {
  version: number;
  cases: CorpusCase[];
  rejections: Rejection[];
};

const path = new URL(
  '../../../fixtures/evaluation/clone-family-fragmentation-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as Corpus;

function coordinate({ path, start, end }: CloneBlock) {
  return `${path}:${start}-${end}`;
}

function coordinates(snapshot: CloneFamilySnapshot) {
  const endpoints = snapshot.pairs.flatMap(({ first, second }) => [first, second]);
  return new Set([...endpoints, ...(snapshot.observedBlocks ?? [])].map(coordinate));
}

// A base coordinate occurs once per partition, even when a move reuses its old location.
function partition(caseId: string, groups: Member[][]): Partition {
  const byBase = (a: Member, b: Member) => a.base.localeCompare(b.base);
  return {
    caseId,
    groups: groups.map((group) => group.toSorted(byBase)).sort((a, b) => byBase(a[0]!, b[0]!)),
  };
}

function diagnosticPartition(id: string, diagnostic: CloneFamilySplitDiagnostic) {
  return partition(
    id,
    diagnostic.survivingGroups.map((group) =>
      group.map(({ base, head }) => ({ base: coordinate(base), head: coordinate(head) })),
    ),
  );
}

function score(labels: Partition[], predictions: Partition[]) {
  const unmatched = [...labels];
  let truePositives = 0;
  for (const prediction of predictions) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(label, prediction));
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: predictions.length - truePositives,
    misses: unmatched.length,
    precision: predictions.length ? truePositives / predictions.length : null,
    recall: labels.length ? truePositives / labels.length : null,
  };
}

function reversed(snapshot: CloneFamilySnapshot): CloneFamilySnapshot {
  return {
    ...snapshot,
    pairs: snapshot.pairs
      .toReversed()
      .map(({ first, second }) => ({ first: second, second: first })),
  };
}

describe('clone family fragmentation corpus v1', () => {
  it('matches each labeled split once and keeps connected or shrinking families clean', () => {
    expect(corpus.version).toBe(1);
    const labels: Partition[] = [];
    const predictions: Partition[] = [];
    const clean: string[] = [];
    const splits: string[] = [];

    for (const { id, base, head, correspondences, expected } of corpus.cases) {
      const { baseMembers, survivingGroups } = expected;
      expect([...coordinates(base)].sort(), id).toEqual(baseMembers.toSorted());
      const headBlocks = coordinates(head);
      const moves = new Map(
        correspondences?.map(({ base, head }) => [coordinate(base), coordinate(head)]),
      );
      const survivors = baseMembers
        .map((base) => ({ base, head: moves.get(base) ?? base }))
        .filter(({ head }) => headBlocks.has(head));
      expect(survivingGroups.flat(), id).toHaveLength(survivors.length);
      expect(survivingGroups.flat(), id).toEqual(expect.arrayContaining(survivors));

      const result = detectCloneFamilySplits(base, head, correspondences);
      expect(detectCloneFamilySplits(reversed(base), reversed(head), correspondences), id).toEqual(
        result,
      );

      const actual = result.diagnostics.map((diagnostic) => diagnosticPartition(id, diagnostic));
      predictions.push(...actual);
      if (survivingGroups.length < 2) {
        clean.push(id);
        expect(actual, id).toEqual([]);
        continue;
      }

      splits.push(id);
      const label = partition(id, survivingGroups);
      labels.push(label);
      expect(actual, id).toEqual([label]);
      expect(result.diagnostics[0], id).toMatchObject({
        code: 'clone-family-split',
        baseMemberCount: baseMembers.length,
        survivingMemberCount: survivors.length,
        deletedMemberCount: baseMembers.length - survivors.length,
      });
    }

    expect(splits.sort()).toEqual(['deleted-bridge', 'moved-block', 'observed-singleton']);
    expect(clean.sort()).toEqual(['new-block-route', 'one-survivor', 'removed-member']);
    const metrics = score(labels, predictions);
    console.info('Clone family splits', {
      ...metrics,
      predictions: predictions.length,
      labels: labels.length,
    });
    expect(metrics).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('scores a swapped partition as a miss even with the same members and group sizes', () => {
    const item = corpus.cases.find(({ id }) => id === 'deleted-bridge')!;
    const { id, base, head, expected } = item;
    const swapped = structuredClone(expected.survivingGroups);
    expect(swapped.map((group) => group.length)).toEqual([2, 2]);
    const left = swapped[0]!;
    const right = swapped[1]!;
    [left[1], right[1]] = [right[1]!, left[1]!];
    const actual = detectCloneFamilySplits(base, head).diagnostics.map((d) =>
      diagnosticPartition(id, d),
    );
    expect(score([partition(id, swapped)], actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('rejects untrusted origins and incomplete inventories outside the score', () => {
    const item = corpus.cases.find(({ id }) => id === 'deleted-bridge')!;
    expect(
      corpus.rejections.map(({ origin, inventoryComplete }) => [origin, inventoryComplete]),
    ).toEqual([
      ['caller_claimed', true],
      ['model_inferred', true],
      ['executed', false],
    ]);
    for (const { side, origin, inventoryComplete, reason } of corpus.rejections) {
      const input = { base: item.base, head: item.head };
      input[side] = {
        ...input[side],
        origin,
        files: { ...input[side].files, complete: inventoryComplete },
      };
      expect(() => detectCloneFamilySplits(input.base, input.head)).toThrow(
        new NormalizationError(reason),
      );
    }
  });
});
