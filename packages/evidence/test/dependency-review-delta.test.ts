import { describe, expect, it } from 'vitest';
import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
  type DependencyReviewInput,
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
  source: 'dependency-review',
  ...overrides,
});
const input = (
  changes: readonly DependencyReviewChange[],
  complete = true,
): DependencyReviewInput => ({ binding, complete, changes });

describe('dependency review delta normalizer', () => {
  it('retains package identity, manifests, both sides of upgrades and source attribution', () => {
    const result = normalizeDependencyReviewDelta(
      binding,
      input([
        change({ action: 'removed', version: '1.0.0' }),
        change({ action: 'added', version: '2.0.0' }),
        change({ manifest: 'apps/web/package-lock.json' }),
      ]),
    );
    expect(result.complete).toBe(true);
    expect(result.changes).toHaveLength(3);
    expect(result.changes).toContainEqual({
      packageName: 'left-pad',
      ecosystem: 'npm',
      manifest: 'packages/app/package-lock.json',
      action: 'removed',
      version: '1.0.0',
      source: 'dependency-review',
    });
    expect(result.changes.map((item) => item.manifest)).toContain('apps/web/package-lock.json');
  });

  it('retains scoped npm package names', () => {
    const result = normalizeDependencyReviewDelta(
      binding,
      input([change({ packageName: '@types/node' })]),
    );
    expect(result.changes).toContainEqual(expect.objectContaining({ packageName: '@types/node' }));
  });

  it('distinguishes incomplete evidence from a complete empty change set', () => {
    expect(normalizeDependencyReviewDelta(binding, input([], true))).toMatchObject({
      complete: true,
      changes: [],
    });
    expect(normalizeDependencyReviewDelta(binding, input([], false))).toMatchObject({
      complete: false,
      changes: [],
    });
  });

  it('is deterministic for exact replays and reordered records', () => {
    const entries = [change(), change({ packageName: 'kleur' })];
    expect(normalizeDependencyReviewDelta(binding, input(entries))).toEqual(
      normalizeDependencyReviewDelta(binding, input([...entries].reverse())),
    );
    expect(
      normalizeDependencyReviewDelta(binding, input([change(), change()])).changes,
    ).toHaveLength(1);
  });

  it('rejects stale or mixed repository and revision bindings', () => {
    const stale = { ...binding, headSha: 'c'.repeat(40) };
    expect(() => normalizeDependencyReviewDelta(binding, { ...input([]), binding: stale })).toThrow(
      'invalid dependency review input',
    );
    expect(() =>
      normalizeDependencyReviewDelta(binding, input([change({ baseSha: 'c'.repeat(40) })])),
    ).toThrow('invalid dependency review input');
    expect(() =>
      normalizeDependencyReviewDelta(binding, input([change({ repository: 'other/service' })])),
    ).toThrow('invalid dependency review input');
  });

  it('rejects conflicting duplicate identities and unsafe or oversized records', () => {
    expect(() =>
      normalizeDependencyReviewDelta(binding, input([change(), change({ version: '3.0.0' })])),
    ).toThrow('invalid dependency review input');
    for (const candidate of [
      change({ manifest: '../package-lock.json' }),
      change({ manifest: '/package-lock.json' }),
      change({ packageName: 'bad name' }),
      change({ source: 'x'.repeat(513) }),
    ]) {
      expect(() => normalizeDependencyReviewDelta(binding, input([candidate]))).toThrow(
        'invalid dependency review input',
      );
    }
    expect(() =>
      normalizeDependencyReviewDelta(binding, input(Array(10_001).fill(change()))),
    ).toThrow('invalid dependency review input');
  });
});
