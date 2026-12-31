import { describe, expect, it } from 'vitest';
import { buildDependencyManifestIntersection } from '../src/dependency-manifest-intersection.js';
import type {
  DependencyReviewChange,
  DependencyReviewInput,
} from '../src/dependency-review-delta.js';

const binding = { repository: 'acme/service', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) };
const left = 'web/package.json';
const right = 'api/package.json';
const other = 'worker/package.json';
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
  buildDependencyManifestIntersection(binding, review, a, b);

describe('dependency manifest intersection', () => {
  const alpha = { ...added, packageName: 'alpha' };
  const beta = { ...removed, packageName: 'beta' };
  const changes = [
    change(right),
    change(left, removed),
    change(left, alpha),
    change(right, beta),
    change(other),
    change(left),
    change(right, removed),
    change(other, alpha),
    change(other, { packageName: 'elsewhere' }),
    change(left),
    change(right, beta),
  ];

  it('partitions exact scoped additions and removals with only the selected attribution', () => {
    const result = compare(input(changes));
    expect(result).toEqual({
      binding,
      evidenceLevel: 'static_tool',
      status: 'complete',
      completeness: 'complete',
      left: { manifest: left, observedCount: 3 },
      right: { manifest: right, observedCount: 3 },
      shared: [
        { ...removed, manifests: [right, left] },
        { ...added, manifests: [right, left] },
      ],
      leftOnly: [{ ...alpha, manifests: [left] }],
      rightOnly: [{ ...beta, manifests: [right] }],
    });
    for (const item of [
      result,
      result.binding,
      result.left,
      result.right,
      result.shared,
      result.shared[0],
      result.shared[0]?.manifests,
      result.leftOnly,
      result.rightOnly,
    ]) {
      expect(Object.isFrozen(item)).toBe(true);
    }
  });

  it.each([true, false])(
    'is stable under replay, permutation and swapping sides (complete=%s)',
    (complete) => {
      const review = input(changes, complete);
      const result = compare(review);
      expect(compare(input([...changes].reverse(), complete))).toEqual(result);
      expect(
        compare(input([...changes.slice(4), ...changes.slice(0, 4), ...changes], complete)),
      ).toEqual(result);
      expect(compare(review, right, left)).toEqual({
        ...result,
        left: result.right,
        right: result.left,
        leftOnly: result.rightOnly,
        rightOnly: result.leftOnly,
      });
    },
  );

  it.each([
    { ecosystem: 'Npm' },
    { packageName: '@other/widget' },
    { version: '2.0' },
    { source: 'lockfile' },
    { action: 'removed' },
  ] as const)('requires exact equality including %o', (difference) => {
    expect(compare(input([change(left), change(right, difference)]))).toMatchObject({
      shared: [],
      leftOnly: [{ ...added, manifests: [left] }],
      rightOnly: [{ ...added, ...difference, manifests: [right] }],
    });
  });

  it('retains partial observations without asserting exclusivity', () => {
    expect(compare(input(changes, false))).toMatchObject({
      status: 'inconclusive',
      completeness: 'incomplete',
      shared: [
        { ...removed, manifests: [right, left] },
        { ...added, manifests: [right, left] },
      ],
      leftOnly: null,
      rightOnly: null,
      unmatched: [
        { ...alpha, manifests: [left] },
        { ...beta, manifests: [right] },
      ],
    });
  });

  it.each([true, false])(
    'reports zero observations without inferring file state (complete=%s)',
    (complete) => {
      const result = compare(input([change(left), change(other)], complete));
      expect(result.left).toEqual({ manifest: left, observedCount: 1 });
      expect(result.right).toEqual({ manifest: right, observedCount: 0 });
      expect(result.shared).toEqual([]);
      expect(result.leftOnly).toEqual(complete ? [{ ...added, manifests: [left] }] : null);
      expect(result.rightOnly).toEqual(complete ? [] : null);
      expect(compare(input([], complete))).toMatchObject({
        status: complete ? 'complete' : 'inconclusive',
        left: { manifest: left, observedCount: 0 },
        right: { manifest: right, observedCount: 0 },
        shared: [],
        leftOnly: complete ? [] : null,
        rightOnly: complete ? [] : null,
      });
    },
  );

  it('requires two distinct safe paths even when no records were supplied', () => {
    for (const path of [
      null,
      undefined,
      42,
      [],
      '',
      ' x',
      'x ',
      '/x',
      'a\\b',
      'a//b',
      './x',
      'a/../b',
      'a/',
      'x'.repeat(1025),
    ]) {
      expect(() =>
        buildDependencyManifestIntersection(binding, input([]), path as string, right),
      ).toThrow('invalid manifest pair');
      expect(() =>
        buildDependencyManifestIntersection(binding, input([]), left, path as string),
      ).toThrow('invalid manifest pair');
    }
    expect(() => compare(input([]), left, left)).toThrow('invalid manifest pair');
  });

  it.each([
    { baseSha: 'c'.repeat(40) },
    { headSha: 'd'.repeat(40) },
    { repository: 'other/service' },
  ])('rejects mismatched envelope and record bindings even outside the pair (%o)', (foreign) => {
    expect(() => compare({ ...input([]), binding: { ...binding, ...foreign } })).toThrow(
      'invalid dependency review input',
    );
    expect(() =>
      compare(input([change(left), change(right), change(other, foreign)], false)),
    ).toThrow('invalid dependency review input');
  });

  it('only returns repository and revision fields from the trusted binding', () => {
    const trusted = { ...binding, metadata: { label: 'unrelated' } };
    expect(buildDependencyManifestIntersection(trusted, input([]), left, right).binding).toEqual(
      binding,
    );
  });

  it.each(['a'.repeat(39), 'a'.repeat(41), 'A'.repeat(40)])(
    'rejects malformed revisions even when the envelope agrees (%s)',
    (sha) => {
      for (const trusted of [
        { ...binding, baseSha: sha },
        { ...binding, headSha: sha },
      ]) {
        expect(() =>
          buildDependencyManifestIntersection(
            trusted,
            { ...input([]), binding: trusted },
            left,
            right,
          ),
        ).toThrow('invalid dependency review input');
      }
    },
  );

  it('rejects malformed and conflicting evidence before projection', () => {
    for (const invalid of [
      null,
      {},
      { ...input([]), complete: 1 },
      { ...input([]), changes: {} },
      input(new Array<DependencyReviewChange>(1)),
      { ...input([]), changes: [{ ...change(left), action: 'updated' }] },
      input([change('../bad')]),
      input([change(other, { packageName: 'bad name' })]),
      input([change(left), change(left, { version: '3' })]),
      input([change(other), change(other, { source: 'lockfile' })], false),
    ]) {
      expect(() => compare(invalid as DependencyReviewInput)).toThrow(
        'invalid dependency review input',
      );
    }
  });

  it('accepts exact field limits and rejects each excess', () => {
    const max = { ...binding, repository: 'a/' + 'r'.repeat(254) };
    const path = 'm'.repeat(1024);
    const fields = {
      ecosystem: 'e'.repeat(64),
      packageName: 'p'.repeat(512),
      version: 'v'.repeat(256),
      source: 's'.repeat(512),
    };
    const row = change(path, { ...max, ...fields });
    const review = { binding: max, complete: true, changes: [row] };
    expect(buildDependencyManifestIntersection(max, review, right, path).rightOnly).toEqual([
      { ...fields, action: 'added', manifests: [path] },
    ]);
    for (const [key, value] of Object.entries({ ...fields, manifest: path })) {
      expect(() =>
        buildDependencyManifestIntersection(
          max,
          { ...review, changes: [{ ...row, [key]: value + 'x' }] },
          left,
          right,
        ),
      ).toThrow('invalid dependency review input');
    }
    const oversized = { ...max, repository: max.repository + 'x' };
    expect(() =>
      buildDependencyManifestIntersection(
        oversized,
        { ...input([]), binding: oversized },
        left,
        right,
      ),
    ).toThrow('invalid dependency review input');
  });

  it('counts the entire input before deduplication or selection', () => {
    const records = Array<DependencyReviewChange>(9999).fill(change(other));
    expect(compare(input([...records, change(left)])).left.observedCount).toBe(1);
    expect(() => compare(input([...records, change(left), change(right)]))).toThrow(
      'invalid dependency review input',
    );
  });
});
