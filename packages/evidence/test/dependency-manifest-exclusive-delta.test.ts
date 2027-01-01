import { describe, expect, it } from 'vitest';
import { buildDependencyManifestExclusiveDelta } from '../src/dependency-manifest-exclusive-delta.js';
import type { DependencyManifestFanoutGroup } from '../src/dependency-manifest-fanout.js';
import {
  normalizeDependencyReviewDelta,
  type DependencyReviewChange,
  type DependencyReviewInput,
} from '../src/dependency-review-delta.js';

const binding = { repository: 'acme/service', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) };
const left = 'web/package.json';
const right = 'api/package.json';
const third = 'worker/package.json';

const added = {
  ecosystem: 'npm',
  packageName: '@acme/widget',
  version: '2.0.0',
  source: 'dependency-review',
  action: 'added',
} as const;
const removed = { ...added, version: '1.0.0', action: 'removed' } as const;

const change = (
  manifest: string,
  fields: Partial<DependencyReviewChange> = {},
): DependencyReviewChange => ({ ...binding, manifest, ...added, ...fields });

const input = (
  changes: readonly DependencyReviewChange[],
  complete = true,
): DependencyReviewInput => ({ binding, complete, changes });

const compare = (review: DependencyReviewInput, a = left, b = right) =>
  buildDependencyManifestExclusiveDelta(binding, review, a, b);

const tupleKey = (entry: {
  ecosystem: string;
  packageName: string;
  version: string;
  action: 'added' | 'removed';
  source: string;
}) =>
  JSON.stringify([entry.ecosystem, entry.packageName, entry.version, entry.action, entry.source]);

const inventoryFor = (review: DependencyReviewInput, manifest: string): string[] =>
  normalizeDependencyReviewDelta(binding, review)
    .changes.filter((entry) => entry.manifest === manifest)
    .map(tupleKey)
    .sort();

const reconstruct = (
  exclusive: readonly DependencyManifestFanoutGroup[],
  shared: readonly DependencyManifestFanoutGroup[],
): string[] => [...exclusive, ...shared].map(tupleKey).sort();

describe('dependency manifest exclusive delta', () => {
  const widgetV3 = { ...added, version: '3.0.0' };
  const gamma = { ...removed, packageName: 'gamma', version: '0.9.0' };
  const alpha = { ...added, packageName: 'alpha' };
  const beta = { ...removed, packageName: 'beta' };
  const pyPkg = {
    ecosystem: 'pypi',
    packageName: 'requests',
    version: '2.32.0',
    source: 'syft',
    action: 'added',
  } as const;

  const changes: readonly DependencyReviewChange[] = [
    // Shared across left and right (with opposite actions on @acme/widget).
    change(left, removed),
    change(right, removed),
    change(left, added),
    change(right, added),
    // Different versions on opposite sides of the same package and action.
    change(left, { ...added, packageName: 'lodash', version: '4.17.21' }),
    change(right, { ...added, packageName: 'lodash', version: '4.17.20' }),
    // Same package with opposite actions exclusive to each side.
    change(left, { ...removed, packageName: 'lodash', version: '4.17.19' }),
    change(right, { ...removed, packageName: 'lodash', version: '4.17.18' }),
    // Additional exclusive entries and a different ecosystem/source.
    change(left, alpha),
    change(right, beta),
    change(left, pyPkg),
    // Third manifest sharing a subset of left, right, shared, and its own version/entries.
    change(third, removed),
    change(third, alpha),
    change(third, beta),
    change(third, widgetV3),
    change(third, gamma),
    // Duplicate entries to verify replay/idempotence.
    change(left, added),
    change(right, beta),
  ];

  it('reconstructs both complete change inventories exactly from exclusive sets and shared intersection', () => {
    const review = input(changes, true);
    const result = compare(review);

    expect(result.binding).toEqual(binding);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('complete');
    expect(result.completeness).toBe('complete');
    expect(result.absenceProven).toBe(true);

    if (result.status !== 'complete') {
      throw new Error('expected complete result');
    }

    expect(result.left.manifest).toBe(left);
    expect(result.right.manifest).toBe(right);
    expect(result.left.exclusive).toEqual(result.left.observedOnly);
    expect(result.right.exclusive).toEqual(result.right.observedOnly);

    const leftExpected = inventoryFor(review, left);
    const rightExpected = inventoryFor(review, right);

    expect(reconstruct(result.left.exclusive, result.shared)).toEqual(leftExpected);
    expect(reconstruct(result.right.exclusive, result.shared)).toEqual(rightExpected);
    expect(result.left.observedCount).toBe(leftExpected.length);
    expect(result.right.observedCount).toBe(rightExpected.length);

    // Ensure no overlap between exclusive sets and shared set.
    const sharedKeys = new Set(result.shared.map(tupleKey));
    const leftKeys = new Set(result.left.exclusive.map(tupleKey));
    const rightKeys = new Set(result.right.exclusive.map(tupleKey));
    for (const key of leftKeys) {
      expect(sharedKeys.has(key)).toBe(false);
      expect(rightKeys.has(key)).toBe(false);
    }
    for (const key of rightKeys) {
      expect(sharedKeys.has(key)).toBe(false);
    }

    // Third manifest entries never leak into left/right attribution.
    for (const group of result.shared) {
      expect(group.manifests).toEqual([right, left]);
    }
    for (const group of result.left.exclusive) {
      expect(group.manifests).toEqual([left]);
    }
    for (const group of result.right.exclusive) {
      expect(group.manifests).toEqual([right]);
    }

    // Output is deeply frozen.
    for (const value of [
      result,
      result.binding,
      result.shared,
      result.shared[0],
      result.shared[0]?.manifests,
      result.left,
      result.left.observedOnly,
      result.left.exclusive,
      result.left.exclusive[0],
      result.left.exclusive[0]?.manifests,
      result.right,
      result.right.observedOnly,
      result.right.exclusive,
    ]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
  });

  it('separates observed differences from conclusions about absence when pages are incomplete', () => {
    const result = compare(input(changes, false));

    expect(result.status).toBe('inconclusive');
    expect(result.completeness).toBe('incomplete');
    expect(result.absenceProven).toBe(false);
    expect(result.left.exclusive).toBeNull();
    expect(result.right.exclusive).toBeNull();

    // Observed one-sided differences are still listed separately without claiming absence.
    expect(result.left.observedOnly.length).toBeGreaterThan(0);
    expect(result.right.observedOnly.length).toBeGreaterThan(0);
    expect(result.left.observedCount).toBe(result.shared.length + result.left.observedOnly.length);
    expect(result.right.observedCount).toBe(
      result.shared.length + result.right.observedOnly.length,
    );
    expect(
      result.left.observedOnly.every((g) => g.manifests.length === 1 && g.manifests[0] === left),
    ).toBe(true);
    expect(
      result.right.observedOnly.every((g) => g.manifests.length === 1 && g.manifests[0] === right),
    ).toBe(true);
    // Does not claim absence even for an empty incomplete review.
    const empty = compare(input([], false));
    expect(empty.status).toBe('inconclusive');
    expect(empty.absenceProven).toBe(false);
    expect(empty.left.exclusive).toBeNull();
    expect(empty.right.exclusive).toBeNull();
    expect(empty.left.observedOnly).toEqual([]);
    expect(empty.right.observedOnly).toEqual([]);
  });

  it.each([true, false])(
    'is stable under page reordering and symmetric when swapping sides (complete=%s)',
    (complete) => {
      const review = input(changes, complete);
      const baseline = compare(review);

      const reversed = compare(input([...changes].reverse(), complete));
      const rotated = compare(
        input([...changes.slice(5), ...changes.slice(0, 5), ...changes], complete),
      );
      expect(reversed).toEqual(baseline);
      expect(rotated).toEqual(baseline);

      const swapped = compare(review, right, left);
      expect(swapped).toEqual({
        ...baseline,
        left: baseline.right,
        right: baseline.left,
      });
    },
  );

  it.each([
    { ecosystem: 'Npm' },
    { packageName: '@other/widget' },
    { version: '2.0' },
    { source: 'lockfile' },
    { action: 'removed' },
  ] as const)('treats any tuple field difference as exclusive (%o)', (difference) => {
    const result = compare(input([change(left), change(right, difference)], true));
    expect(result.status).toBe('complete');
    expect(result.shared).toEqual([]);
    expect(result.left.observedOnly).toEqual([{ ...added, manifests: [left] }]);
    expect(result.right.observedOnly).toEqual([{ ...added, ...difference, manifests: [right] }]);
  });

  it.each([
    { baseSha: 'c'.repeat(40) },
    { headSha: 'd'.repeat(40) },
    { repository: 'other/service' },
  ])('rejects binding mismatches on envelope or any record (%o)', (foreign) => {
    expect(() => compare({ ...input([]), binding: { ...binding, ...foreign } })).toThrow(
      'invalid dependency review input',
    );
    expect(() =>
      compare(input([change(left), change(right), change(third, foreign)], false)),
    ).toThrow('invalid dependency review input');
  });

  it('rejects invalid manifest selectors and identical sides', () => {
    expect(() => compare(input([]), left, left)).toThrow('invalid manifest pair');
    expect(() => compare(input([]), '../escape', right)).toThrow('invalid manifest pair');
    expect(() => compare(input([]), left, '')).toThrow('invalid manifest pair');
  });

  it('only echoes trusted binding fields without extra properties', () => {
    const trusted = { ...binding, extra: 'ignored' };
    const result = buildDependencyManifestExclusiveDelta(trusted, input([]), left, right);
    expect(result.binding).toEqual(binding);
    expect(Object.keys(result.binding).sort()).toEqual(['baseSha', 'headSha', 'repository']);
  });
});
