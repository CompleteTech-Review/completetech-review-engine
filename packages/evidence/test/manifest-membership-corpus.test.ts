import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildDependencyManifestFanout } from '../src/dependency-manifest-fanout.js';
import { normalizeDependencyReviewDelta } from '../src/dependency-review-delta.js';
import type {
  DependencyReviewBinding,
  DependencyReviewChange,
  DependencyReviewInput,
} from '../src/dependency-review-delta.js';

type Membership = {
  ecosystem: string;
  packageName: string;
  version: string;
  action: 'added' | 'removed';
  source: string;
  path: string;
};
type CorpusCase = {
  id: string;
  binding: DependencyReviewBinding;
  complete: boolean;
  changes: Omit<DependencyReviewChange, keyof DependencyReviewBinding>[];
  expected: Membership[];
};
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/manifest-membership-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const expectedIds = [
  'shared-addition-and-simultaneous-removal',
  'clean-similarly-named-package-change',
];
const key = (item: Membership) =>
  JSON.stringify([
    item.source,
    item.ecosystem,
    item.packageName,
    item.version,
    item.action,
    item.path,
  ]);

function score(expected: readonly Membership[], actual: readonly Membership[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => key(label) === key(item));
    if (index < 0) continue;
    truePositives += 1;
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

function replay(item: CorpusCase, changes = item.changes) {
  const input: DependencyReviewInput = {
    binding: item.binding,
    complete: item.complete,
    changes: changes.map((change) => ({ ...item.binding, ...change })),
  };
  const normalized = normalizeDependencyReviewDelta(item.binding, input);
  const result = buildDependencyManifestFanout(item.binding, input);
  const memberships = result.groups.flatMap((group) =>
    group.manifests.map((path) => ({
      source: group.source,
      ecosystem: group.ecosystem,
      packageName: group.packageName,
      version: group.version,
      action: group.action,
      path,
    })),
  );
  return { normalized, result, memberships };
}

describe('dependency manifest membership corpus v1', () => {
  it('replays labeled memberships and scores them one to one', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
      incompleteInventory: Omit<DependencyReviewInput, 'changes'> & {
        changes: Omit<DependencyReviewChange, keyof DependencyReviewBinding>[];
      };
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const expectedAll: Membership[] = [];
    const actualAll: Membership[] = [];
    for (const item of corpus.cases) {
      const replayed = replay(item);
      expect(replayed.normalized.binding).toEqual(item.binding);
      expect(replayed.result.status, item.id).toBe('complete');
      expect(score(item.expected, replayed.memberships), item.id).toEqual({
        truePositives: item.expected.length,
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
      const reversed = replay(item, [...item.changes].reverse());
      expect(reversed.memberships, `${item.id}: reversed input`).toEqual(replayed.memberships);
      expectedAll.push(...item.expected);
      actualAll.push(...replayed.memberships);
    }

    expect(score(expectedAll, actualAll)).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const shared = corpus.cases[0]!;
    const observed = replay(shared).memberships;
    const omittedWorkspace = shared.expected.filter(
      (item) => item.path !== 'packages/web/package-lock.json',
    );
    expect(score(omittedWorkspace, observed)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
    const spurious = { ...observed[0]!, path: 'packages/worker/package-lock.json' };
    expect(score(shared.expected, [...observed, spurious])).toEqual({
      truePositives: 3,
      extras: 1,
      misses: 0,
      precision: 3 / 4,
      recall: 1,
    });
    expect(
      score(
        shared.expected,
        observed.filter((item) => item.path !== 'packages/web/package-lock.json'),
      ),
    ).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });
  });

  it('reports incomplete inventory separately from membership scoring', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      incompleteInventory: {
        binding: DependencyReviewBinding;
        complete: boolean;
        changes: Omit<DependencyReviewChange, keyof DependencyReviewBinding>[];
      };
    };
    const item = corpus.incompleteInventory;
    const input: DependencyReviewInput = {
      binding: item.binding,
      complete: item.complete,
      changes: item.changes.map((change) => ({ ...item.binding, ...change })),
    };
    expect(buildDependencyManifestFanout(item.binding, input)).toMatchObject({
      completeness: 'incomplete',
      status: 'inconclusive',
      groups: [
        {
          packageName: '@fictional/codec',
          manifests: ['packages/api/package-lock.json'],
        },
      ],
    });
  });
});
