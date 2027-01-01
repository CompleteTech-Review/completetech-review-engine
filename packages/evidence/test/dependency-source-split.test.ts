import { describe, expect, it } from 'vitest';
import {
  analyzeDependencySourceSplits,
  type DependencySourceReplacement,
  type DependencySourceSplit,
} from '../src/dependency-source-split.js';
import type {
  DependencyReviewBinding,
  DependencyReviewChange,
  DependencyReviewInput,
} from '../src/dependency-review-delta.js';

const binding: DependencyReviewBinding = {
  repository: 'acme/service',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
};

const change = (overrides: Partial<DependencyReviewChange> = {}): DependencyReviewChange => ({
  ...binding,
  packageName: 'left-pad',
  ecosystem: 'npm',
  manifest: 'packages/app/package-lock.json',
  action: 'added',
  version: '2.0.0',
  source: 'registry.npmjs.org',
  ...overrides,
});

const input = (
  changes: readonly DependencyReviewChange[],
  complete = true,
): DependencyReviewInput => ({ binding, complete, changes });

describe('dependency source split analysis', () => {
  it('finds newly added references from distinct sources across different manifests', () => {
    const result = analyzeDependencySourceSplits(
      binding,
      input([
        change({ manifest: 'apps/web/package-lock.json', source: 'registry.npmjs.org' }),
        change({ manifest: 'packages/api/package-lock.json', source: 'npm.pkg.github.com' }),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      binding,
      completeness: 'complete',
      status: 'complete',
      scope: 'change-set-only',
      splits: [
        {
          kind: 'addition-split',
          ecosystem: 'npm',
          packageName: 'left-pad',
          version: '2.0.0',
          added: [
            { source: 'npm.pkg.github.com', manifests: ['packages/api/package-lock.json'] },
            { source: 'registry.npmjs.org', manifests: ['apps/web/package-lock.json'] },
          ],
          removed: [],
          hasRemoval: false,
        },
      ] satisfies DependencySourceSplit[],
      replacements: [],
    });
  });

  it('handles scoped package names without losing scope or identity', () => {
    const result = analyzeDependencySourceSplits(
      binding,
      input([
        change({
          packageName: '@acme/widget',
          manifest: 'apps/web/pnpm-lock.yaml',
          source: 'registry.npmjs.org',
        }),
        change({
          packageName: '@acme/widget',
          manifest: 'packages/ui/pnpm-lock.yaml',
          source: 'mirror.example.com',
        }),
        change({
          packageName: '@other/widget',
          manifest: 'packages/other/pnpm-lock.yaml',
          source: 'third.example.com',
        }),
      ]),
    );

    expect(result.splits).toHaveLength(1);
    expect(result.splits[0]).toMatchObject({
      packageName: '@acme/widget',
      added: [
        { source: 'mirror.example.com', manifests: ['packages/ui/pnpm-lock.yaml'] },
        { source: 'registry.npmjs.org', manifests: ['apps/web/pnpm-lock.yaml'] },
      ],
    });
  });

  it('collapses identical additions and does not report a split', () => {
    const result = analyzeDependencySourceSplits(
      binding,
      input([
        change({ manifest: 'apps/web/package-lock.json', source: 'registry.npmjs.org' }),
        change({ manifest: 'apps/web/package-lock.json', source: 'registry.npmjs.org' }),
      ]),
    );

    expect(result.splits).toEqual([]);
    expect(result.replacements).toEqual([]);
  });

  it('produces identical deterministic output when input records are reversed', () => {
    const entries: DependencyReviewChange[] = [
      change({
        packageName: 'zeta',
        manifest: 'z/package-lock.json',
        source: 'source-b',
      }),
      change({
        packageName: 'zeta',
        manifest: 'a/package-lock.json',
        source: 'source-a',
      }),
      change({
        packageName: 'zeta',
        manifest: 'm/package-lock.json',
        source: 'source-a',
      }),
      change({
        packageName: 'alpha',
        manifest: 'packages/a/package-lock.json',
        source: 'old-source',
        action: 'removed',
      }),
      change({
        packageName: 'alpha',
        manifest: 'packages/b/package-lock.json',
        source: 'new-source',
        action: 'added',
      }),
    ];

    const forward = analyzeDependencySourceSplits(binding, input(entries));
    const reversed = analyzeDependencySourceSplits(binding, input([...entries].reverse()));

    expect(forward).toEqual(reversed);
    expect(forward.splits[0]?.added).toEqual([
      { source: 'source-a', manifests: ['a/package-lock.json', 'm/package-lock.json'] },
      { source: 'source-b', manifests: ['z/package-lock.json'] },
    ]);
  });

  it('does not report a split when the same source is added across different manifests', () => {
    const result = analyzeDependencySourceSplits(
      binding,
      input([
        change({ manifest: 'apps/web/package-lock.json', source: 'registry.npmjs.org' }),
        change({ manifest: 'packages/api/package-lock.json', source: 'registry.npmjs.org' }),
      ]),
    );

    expect(result.splits).toEqual([]);
    expect(result.replacements).toEqual([]);
  });

  it('separates different ecosystems and different exact versions', () => {
    const result = analyzeDependencySourceSplits(
      binding,
      input([
        change({ ecosystem: 'npm', version: '2.0.0', manifest: 'a/lock', source: 'src-a' }),
        change({ ecosystem: 'PyPI', version: '2.0.0', manifest: 'b/lock', source: 'src-b' }),
        change({ ecosystem: 'npm', version: '2.0.1', manifest: 'c/lock', source: 'src-c' }),
      ]),
    );

    expect(result.splits).toEqual([]);
    expect(result.replacements).toEqual([]);
  });

  it('distinguishes a source replacement involving a removal from an addition split', () => {
    const result = analyzeDependencySourceSplits(
      binding,
      input([
        change({
          manifest: 'apps/web/package-lock.json',
          action: 'removed',
          source: 'legacy.example.com',
        }),
        change({
          manifest: 'apps/web/package-lock.json',
          action: 'added',
          source: 'registry.npmjs.org',
        }),
      ]),
    );

    expect(result.splits).toEqual([]);
    expect(result.replacements).toEqual([
      {
        kind: 'source-replacement',
        ecosystem: 'npm',
        packageName: 'left-pad',
        version: '2.0.0',
        added: [{ source: 'registry.npmjs.org', manifests: ['apps/web/package-lock.json'] }],
        removed: [{ source: 'legacy.example.com', manifests: ['apps/web/package-lock.json'] }],
      },
    ] satisfies DependencySourceReplacement[]);
  });

  it('flags when a removal accompanies an addition split', () => {
    const result = analyzeDependencySourceSplits(
      binding,
      input([
        change({ manifest: 'apps/a/package-lock.json', action: 'added', source: 'src-a' }),
        change({ manifest: 'apps/b/package-lock.json', action: 'added', source: 'src-b' }),
        change({ manifest: 'apps/c/package-lock.json', action: 'removed', source: 'src-old' }),
      ]),
    );

    expect(result.replacements).toEqual([]);
    expect(result.splits).toEqual([
      {
        kind: 'addition-split',
        ecosystem: 'npm',
        packageName: 'left-pad',
        version: '2.0.0',
        added: [
          { source: 'src-a', manifests: ['apps/a/package-lock.json'] },
          { source: 'src-b', manifests: ['apps/b/package-lock.json'] },
        ],
        removed: [{ source: 'src-old', manifests: ['apps/c/package-lock.json'] }],
        hasRemoval: true,
      },
    ]);
  });

  it('does not report removal-only records as splits or replacements', () => {
    const result = analyzeDependencySourceSplits(
      binding,
      input([
        change({ manifest: 'apps/a/package-lock.json', action: 'removed', source: 'src-a' }),
        change({ manifest: 'apps/b/package-lock.json', action: 'removed', source: 'src-b' }),
      ]),
    );

    expect(result.splits).toEqual([]);
    expect(result.replacements).toEqual([]);
  });

  it('qualifies incomplete input as inconclusive while preserving observed findings', () => {
    const result = analyzeDependencySourceSplits(
      binding,
      input(
        [
          change({ manifest: 'apps/a/package-lock.json', source: 'src-a' }),
          change({ manifest: 'apps/b/package-lock.json', source: 'src-b' }),
        ],
        false,
      ),
    );

    expect(result.completeness).toBe('incomplete');
    expect(result.status).toBe('inconclusive');
    expect(result.scope).toBe('change-set-only');
    expect(result.splits).toHaveLength(1);
  });

  it('rejects mismatched repository and revision bindings', () => {
    expect(() =>
      analyzeDependencySourceSplits(binding, {
        ...input([change()]),
        binding: { ...binding, headSha: 'c'.repeat(40) },
      }),
    ).toThrow('invalid dependency review input');

    expect(() =>
      analyzeDependencySourceSplits(binding, input([change({ baseSha: 'c'.repeat(40) })])),
    ).toThrow('invalid dependency review input');

    expect(() =>
      analyzeDependencySourceSplits(binding, input([change({ repository: 'other/service' })])),
    ).toThrow('invalid dependency review input');
  });

  it('bounds output linearly by distinct sources instead of generating every pair', () => {
    const entries: DependencyReviewChange[] = [];
    for (let i = 0; i < 100; i += 1) {
      entries.push(
        change({
          manifest: `packages/pkg-${String(i).padStart(3, '0')}/package-lock.json`,
          source: `source-${String(i).padStart(3, '0')}.example.com`,
        }),
      );
    }

    const result = analyzeDependencySourceSplits(binding, input(entries));

    expect(result.splits).toHaveLength(1);
    expect(result.splits[0]?.added).toHaveLength(100);
  });
});
