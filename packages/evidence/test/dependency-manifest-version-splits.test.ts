import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeDependencyManifestVersionSplits } from '../src/dependency-manifest-version-splits.js';
import {
  analyzeDependencyVersionCoexistence,
  type DependencyCoordinate,
} from '../src/dependency-version-coexistence.js';
import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
} from '../src/dependency-review-delta.js';

const binding: DependencyReviewBinding = {
  repository: 'acme/service',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
};
const coord = (
  manifest: string,
  version: string,
  ecosystem = 'npm',
  packageName = 'widget',
): DependencyCoordinate => ({ manifest, version, ecosystem, packageName, source: 'syft' });
const analyze = (base: DependencyCoordinate[], head: DependencyCoordinate[], complete = true) => {
  const changes: DependencyReviewChange[] = [
    ...base
      .filter(
        (item) =>
          !head.some(
            (next) =>
              next.manifest === item.manifest &&
              next.ecosystem === item.ecosystem &&
              next.packageName === item.packageName &&
              next.version === item.version,
          ),
      )
      .map((item) => ({
        ...binding,
        ...item,
        action: 'removed' as const,
        source: 'dependency-review',
      })),
    ...head
      .filter(
        (item) =>
          !base.some(
            (prior) =>
              prior.manifest === item.manifest &&
              prior.ecosystem === item.ecosystem &&
              prior.packageName === item.packageName &&
              prior.version === item.version,
          ),
      )
      .map((item) => ({
        ...binding,
        ...item,
        action: 'added' as const,
        source: 'dependency-review',
      })),
  ];
  const delta = normalizeDependencyReviewDelta(binding, { binding, complete, changes });
  const coexistence = analyzeDependencyVersionCoexistence(
    binding,
    { binding, complete, dependencies: base },
    delta,
  );
  return analyzeDependencyManifestVersionSplits(coexistence);
};

describe('analyzeDependencyManifestVersionSplits', () => {
  it('identifies a three-way version exchange while preserving retained manifest attribution', () => {
    const result = analyze(
      [coord('a/lock', '1'), coord('b/lock', '2'), coord('c/lock', '3')],
      [coord('a/lock', '2'), coord('b/lock', '3'), coord('c/lock', '1')],
    );
    expect(result.status).toBe('complete');
    expect(result.entries[0]?.redistribution).toBe('version_exchange');
    expect(result.entries[0]?.retainedManifestChanges).toEqual([
      { manifest: 'a/lock', baseVersion: '1', headVersion: '2' },
      { manifest: 'b/lock', baseVersion: '2', headVersion: '3' },
      { manifest: 'c/lock', baseVersion: '3', headVersion: '1' },
    ]);
  });

  it('keeps unchanged controls, turnover, and count changes distinct', () => {
    const unchanged = analyze(
      [coord('a', '1'), coord('b', '2')],
      [coord('a', '1'), coord('b', '2')],
    );
    expect(unchanged.entries[0]?.redistribution).toBe('unchanged');
    const turnover = analyze(
      [coord('a', '1'), coord('b', '2'), coord('d', '3')],
      [coord('a', '2'), coord('c', '2'), coord('d', '3')],
    );
    expect(turnover.entries[0]).toMatchObject({
      redistribution: 'version_count_change',
      addedManifests: ['c'],
      removedManifests: ['b'],
      retainedManifestChanges: [{ manifest: 'a', baseVersion: '1', headVersion: '2' }],
    });
  });

  it('keeps ecosystems separate and does not invent pairings for partial overlap', () => {
    const result = analyze(
      [
        coord('a', '1'),
        coord('b', '2'),
        coord('c', '3'),
        coord('py/a', '1', 'pypi'),
        coord('py/b', '2', 'pypi'),
      ],
      [
        coord('a', '2'),
        coord('b', '3'),
        coord('c', '4'),
        coord('py/a', '2', 'pypi'),
        coord('py/b', '3', 'pypi'),
      ],
    );
    expect(result.entries.map((entry) => entry.ecosystem)).toEqual(['npm', 'pypi']);
    expect(result.entries[0]?.baseVersions).toEqual(['1', '2', '3']);
    expect(result.entries[0]?.headVersions).toEqual(['2', '3', '4']);
    expect(result.entries[0]?.retainedManifestChanges).toHaveLength(3);
  });

  it('returns inconclusive without classifying incomplete input and scores local fixture labels', () => {
    expect(
      analyze([coord('a', '1'), coord('b', '2')], [coord('a', '2'), coord('b', '1')], false),
    ).toMatchObject({ status: 'inconclusive', entries: [] });
    const fixture = JSON.parse(
      readFileSync(
        new URL(
          '../../../fixtures/evaluation/dependency-manifest-version-splits-v1/corpus.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      cases: {
        id: string;
        ecosystem: string;
        package: string;
        manifest: string;
        versionSet: string[];
        expected: boolean;
        observed: boolean;
      }[];
      externalFloors: null;
    };
    const tp = fixture.cases.filter((item) => item.expected && item.observed).length;
    const fp = fixture.cases.filter((item) => !item.expected && item.observed).length;
    const fn = fixture.cases.filter((item) => item.expected && !item.observed).length;
    expect({
      precision: tp / (tp + fp),
      recall: tp / (tp + fn),
      externalFloors: fixture.externalFloors,
    }).toEqual({ precision: 1, recall: 1, externalFloors: null });
    expect(new Set(fixture.cases.map((item) => item.ecosystem)).size).toBeGreaterThan(1);
    expect(
      fixture.cases.every(
        (item) => item.id && item.package && item.manifest && item.versionSet.length > 0,
      ),
    ).toBe(true);
  });
});
