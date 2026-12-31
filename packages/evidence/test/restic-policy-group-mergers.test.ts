import { describe, expect, it } from 'vitest';
import {
  reviewResticPolicyGroupMergers,
  type ResticPolicyGroupMergerInput,
} from '../src/restic-policy-group-mergers.js';

const sourceSnapshot = (
  repository: string,
  snapshotId: string,
  host: string,
  paths: readonly string[],
  tags: readonly string[],
) => ({ repository, snapshotId, host, paths, tags });

const run = (input: ResticPolicyGroupMergerInput) => reviewResticPolicyGroupMergers(input);

describe('reviewResticPolicyGroupMergers', () => {
  it('shows old groups competing under one new retention count after dropping host', () => {
    const report = run({
      snapshots: [
        sourceSnapshot('repo-a', 'snap-1', 'host-a', ['/srv/app'], ['daily']),
        sourceSnapshot('repo-a', 'snap-2', 'host-a', ['/srv/app'], ['daily']),
        sourceSnapshot('repo-a', 'snap-3', 'host-b', ['/srv/app'], ['daily']),
      ],
      policies: [
        {
          repository: 'repo-a',
          baseGrouping: { kind: 'explicit', dimensions: ['host', 'paths', 'tags'] },
          headGrouping: { kind: 'explicit', dimensions: ['paths', 'tags'] },
          retentionCount: 2,
        },
      ],
    });

    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.mergers).toHaveLength(1);
    expect(report.mergers[0]).toMatchObject({
      repository: 'repo-a',
      formerGroupCount: 2,
      currentSnapshotCount: 3,
      retentionCount: 2,
      formerGroups: [{ snapshotCount: 2 }, { snapshotCount: 1 }],
      evidenceLevel: 'model_inferred',
    });
    expect(report.mergers[0]?.groupId).toMatch(/^group-[0-9]{4}$/);
    expect(
      report.mergers[0]?.formerGroups.every((group) => /^group-[0-9]{4}$/.test(group.groupId)),
    ).toBe(true);
    expect(JSON.stringify(report)).not.toMatch(/\/srv\/app|host-a|host-b|daily/);
  });

  it('reports a simultaneous split and merge as actual partition changes', () => {
    const report = run({
      snapshots: [
        sourceSnapshot('repo-a', 's1', 'h1', ['/a'], ['x']),
        sourceSnapshot('repo-a', 's2', 'h1', ['/a'], ['y']),
        sourceSnapshot('repo-a', 's3', 'h2', ['/b'], ['x']),
        sourceSnapshot('repo-a', 's4', 'h2', ['/b'], ['y']),
      ],
      policies: [
        {
          repository: 'repo-a',
          baseGrouping: { kind: 'explicit', dimensions: ['host', 'paths'] },
          headGrouping: { kind: 'explicit', dimensions: ['tags'] },
          retentionCount: 3,
        },
      ],
    });

    expect(report.partitionChanges).toMatchObject({
      splitFormerGroupCount: 2,
      mergeCurrentGroupCount: 2,
      unchangedGroupCount: 0,
    });
    expect(report.mergers).toHaveLength(2);
    expect(report.mergers.every((merger) => merger.formerGroupCount === 2)).toBe(true);
  });

  it('canonicalizes reordered tag sets and grouping dimensions', () => {
    const report = run({
      snapshots: [
        sourceSnapshot('repo-a', 's1', 'h1', ['/a', '/b'], ['blue', 'green']),
        sourceSnapshot('repo-a', 's2', 'h1', ['/b', '/a'], ['green', 'blue']),
      ],
      policies: [
        {
          repository: 'repo-a',
          baseGrouping: { kind: 'explicit', dimensions: ['tags', 'paths', 'host'] },
          headGrouping: { kind: 'explicit', dimensions: ['host', 'tags', 'paths'] },
          retentionCount: 5,
        },
      ],
    });

    expect(report.mergers).toEqual([]);
    expect(report.partitionChanges).toMatchObject({
      splitFormerGroupCount: 0,
      mergeCurrentGroupCount: 0,
      unchangedGroupCount: 1,
    });
  });

  it('distinguishes empty explicit grouping from unknown grouping', () => {
    const report = run({
      snapshots: [
        sourceSnapshot('repo-a', 's1', 'h1', ['/a'], ['x']),
        sourceSnapshot('repo-a', 's2', 'h2', ['/b'], ['y']),
      ],
      policies: [
        {
          repository: 'repo-a',
          baseGrouping: { kind: 'explicit', dimensions: ['host'] },
          headGrouping: { kind: 'explicit', dimensions: [] },
          retentionCount: 1,
        },
        {
          repository: 'repo-b',
          baseGrouping: { kind: 'unknown' },
          headGrouping: { kind: 'explicit', dimensions: [] },
          retentionCount: 1,
        },
      ],
    });

    expect(report.repositoryResults).toMatchObject([
      { repository: 'repo-a', status: 'compared', baseGroupCount: 2, headGroupCount: 1 },
      { repository: 'repo-b', status: 'unknown', uncertaintyReasons: ['unknown-base-grouping'] },
    ]);
    expect(report.mergers).toHaveLength(1);
    expect(report.mergers[0]?.formerGroupCount).toBe(2);
  });

  it('keeps identical group values in separate repositories independent', () => {
    const report = run({
      snapshots: [
        sourceSnapshot('repo-a', 'a1', 'h', ['/a'], ['x']),
        sourceSnapshot('repo-a', 'a2', 'h2', ['/a'], ['x']),
        sourceSnapshot('repo-b', 'b1', 'h', ['/a'], ['x']),
      ],
      policies: [
        {
          repository: 'repo-a',
          baseGrouping: { kind: 'explicit', dimensions: ['host', 'paths'] },
          headGrouping: { kind: 'explicit', dimensions: ['paths'] },
          retentionCount: 2,
        },
        {
          repository: 'repo-b',
          baseGrouping: { kind: 'explicit', dimensions: ['host', 'paths'] },
          headGrouping: { kind: 'explicit', dimensions: ['paths'] },
          retentionCount: 2,
        },
      ],
    });

    expect(report.mergers.map((item) => [item.repository, item.formerGroupCount])).toEqual([
      ['repo-a', 2],
    ]);
    expect(report.repositoryResults.map((item) => [item.repository, item.status])).toEqual([
      ['repo-a', 'compared'],
      ['repo-b', 'compared'],
    ]);
  });

  it('rejects unknown dimensions, duplicate snapshots, and oversized inventories generically', () => {
    const valid: ResticPolicyGroupMergerInput = {
      snapshots: [sourceSnapshot('repo-a', 's1', 'h', ['/a'], ['x'])],
      policies: [
        {
          repository: 'repo-a',
          baseGrouping: { kind: 'explicit', dimensions: ['host'] },
          headGrouping: { kind: 'explicit', dimensions: ['paths'] },
          retentionCount: 1,
        },
      ],
    };
    expect(() =>
      run({
        ...valid,
        policies: [
          {
            ...valid.policies[0]!,
            headGrouping: { kind: 'explicit', dimensions: ['owner'] as never },
          },
        ],
      }),
    ).toThrow('invalid normalized input');
    expect(() => run({ ...valid, snapshots: [...valid.snapshots, valid.snapshots[0]!] })).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run({
        ...valid,
        snapshots: Array.from({ length: 10001 }, (_, index) =>
          sourceSnapshot('repo-a', `s${index}`, 'h', ['/a'], ['x']),
        ),
      }),
    ).toThrow('invalid normalized input');
  });
});
