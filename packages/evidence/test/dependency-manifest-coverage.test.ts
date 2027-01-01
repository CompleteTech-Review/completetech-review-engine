import { describe, expect, it } from 'vitest';
import {
  projectDependencyManifestCoverage,
  type DependencyManifestObservation,
  type DependencyManifestInventoryEntry,
} from '../src/dependency-manifest-coverage.js';
import type {
  DependencyReviewBinding,
  DependencyReviewChange,
} from '../src/dependency-review-delta.js';

const binding: DependencyReviewBinding = {
  repository: 'acme/mono',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
};
const inventory: DependencyManifestInventoryEntry[] = [
  { manifest: 'apps/one/package-lock.json', ecosystem: 'npm' },
  { manifest: 'apps/two/package-lock.json', ecosystem: 'npm' },
  { manifest: 'services/rust/Cargo.lock', ecosystem: 'cargo' },
];
const observation = (
  manifest: string,
  complete = true,
  scope: DependencyReviewBinding = binding,
): DependencyManifestObservation => ({ ...scope, manifest, complete });
const change = (
  manifest: string,
  overrides: Partial<DependencyReviewChange> = {},
): DependencyReviewChange => ({
  ...binding,
  manifest,
  packageName: 'same-name',
  ecosystem: 'npm',
  action: 'added',
  version: '2.0.0',
  source: 'dependency-review',
  ...overrides,
});

describe('dependency manifest coverage projection', () => {
  it('distinguishes complete empty reports from absent and partial observations', () => {
    const allComplete = projectDependencyManifestCoverage(binding, {
      binding,
      complete: true,
      changes: [],
      inventory,
      observations: inventory.map((entry) => observation(entry.manifest)),
    });
    expect(allComplete.complete).toBe(true);
    expect(allComplete.counts).toEqual([]);
    expect(allComplete.manifests.every((entry) => entry.changeCount === 0)).toBe(true);

    const result = projectDependencyManifestCoverage(binding, {
      binding,
      complete: true,
      changes: [],
      inventory,
      observations: [
        observation(inventory[0]!.manifest),
        observation(inventory[1]!.manifest, false),
      ],
    });
    expect(result.manifests).toEqual([
      { ...inventory[0], coverage: 'complete', changeCount: 0 },
      { ...inventory[1], coverage: 'partial', changeCount: 0 },
      { ...inventory[2], coverage: 'missing', changeCount: 0 },
    ]);
    expect(result.complete).toBe(false);
    expect(result.counts).toEqual([]);
  });

  it('keeps identical package names separate by manifest and counts normalized actions', () => {
    const changes = [
      change(inventory[0]!.manifest),
      change(inventory[0]!.manifest),
      change(inventory[0]!.manifest, { action: 'removed', version: '1.0.0' }),
      change(inventory[1]!.manifest),
      change(inventory[2]!.manifest, { ecosystem: 'cargo' }),
    ];
    const args = {
      binding,
      complete: true,
      changes,
      inventory,
      observations: inventory.map((entry) => observation(entry.manifest)),
    } as const;
    const result = projectDependencyManifestCoverage(binding, args);
    expect(result.complete).toBe(true);
    expect(result.counts).toEqual([
      { ecosystem: 'cargo', action: 'added', count: 1 },
      { ecosystem: 'npm', action: 'added', count: 2 },
      { ecosystem: 'npm', action: 'removed', count: 1 },
    ]);
    expect(result.manifests.map((entry) => entry.changeCount)).toEqual([2, 1, 1]);
  });

  it('supports an independently inventoried removed manifest and deterministic input order', () => {
    const removed = { manifest: 'legacy/package-lock.json', ecosystem: 'npm' };
    const args = {
      binding,
      complete: true,
      changes: [change(removed.manifest, { action: 'removed' })],
      inventory: [removed],
      observations: [observation(removed.manifest)],
    };
    const reordered = {
      ...args,
      inventory: [...args.inventory].reverse(),
      observations: [...args.observations].reverse(),
    };
    expect(projectDependencyManifestCoverage(binding, args)).toEqual(
      projectDependencyManifestCoverage(binding, reordered),
    );
  });

  it('rejects conflicting scopes, duplicate inventory paths, unobserved changes, and stale observations', () => {
    expect(() =>
      projectDependencyManifestCoverage(binding, {
        binding: { ...binding, headSha: 'c'.repeat(40) },
        complete: true,
        changes: [],
        inventory,
        observations: [],
      }),
    ).toThrow('invalid dependency manifest coverage input');
    expect(() =>
      projectDependencyManifestCoverage(binding, {
        binding,
        complete: true,
        changes: [],
        inventory: [inventory[0]!, inventory[0]!],
        observations: [],
      }),
    ).toThrow('invalid dependency manifest coverage input');
    expect(() =>
      projectDependencyManifestCoverage(binding, {
        binding,
        complete: true,
        changes: [change(inventory[0]!.manifest)],
        inventory,
        observations: [observation(inventory[1]!.manifest)],
      }),
    ).toThrow('invalid dependency manifest coverage input');
    expect(() =>
      projectDependencyManifestCoverage(binding, {
        binding,
        complete: true,
        changes: [],
        inventory,
        observations: [
          observation(inventory[0]!.manifest, true, { ...binding, baseSha: 'c'.repeat(40) }),
        ],
      }),
    ).toThrow('invalid dependency manifest coverage input');
  });
});
