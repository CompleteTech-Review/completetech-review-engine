import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRestoreResourceFilters,
  type VeleroRestoreDefinition,
} from '../src/velero-restore-resource-filters.js';

const restore = (overrides: Partial<VeleroRestoreDefinition> = {}): VeleroRestoreDefinition => ({
  clusterId: 'cluster-a',
  revision: 'rev-1',
  namespace: 'velero',
  name: 'restore-a',
  backupId: 'backup-a',
  includedResources: ['*'],
  excludedResources: [],
  ...overrides,
});
const resources = [
  { group: 'apps', resource: 'deployments' },
  { group: 'core', resource: 'pods' },
  { group: 'example.io', resource: 'widgets' },
];
const run = (
  previousRestore: VeleroRestoreDefinition = restore(),
  currentRestore: VeleroRestoreDefinition = restore({ name: 'restore-b' }),
  backupResources = resources,
) =>
  reviewVeleroRestoreResourceFilters({
    backupId: 'backup-a',
    backupResources,
    previousRestore,
    currentRestore,
  });

describe('reviewVeleroRestoreResourceFilters', () => {
  it('detects newly excluded kinds after wildcard inclusion and reports both coordinates', () => {
    const report = run(
      restore(),
      restore({
        name: 'restore-b',
        includedResources: ['core/pods'],
        excludedResources: ['apps/deployments'],
      }),
    );
    expect(report.newlyExcluded).toEqual([
      {
        group: 'apps',
        resource: 'deployments',
        previousRestore: {
          clusterId: 'cluster-a',
          revision: 'rev-1',
          namespace: 'velero',
          name: 'restore-a',
        },
        currentRestore: {
          clusterId: 'cluster-a',
          revision: 'rev-1',
          namespace: 'velero',
          name: 'restore-b',
        },
        evidenceLevel: 'model_inferred',
      },
      {
        group: 'example.io',
        resource: 'widgets',
        previousRestore: {
          clusterId: 'cluster-a',
          revision: 'rev-1',
          namespace: 'velero',
          name: 'restore-a',
        },
        currentRestore: {
          clusterId: 'cluster-a',
          revision: 'rev-1',
          namespace: 'velero',
          name: 'restore-b',
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('detects kinds dropped by a newly restricted allowlist', () => {
    const report = run(restore(), restore({ includedResources: ['core/pods'] }));
    expect(report.newlyExcluded.map(({ group, resource }) => `${group}/${resource}`)).toEqual([
      'apps/deployments',
      'example.io/widgets',
    ]);
  });

  it('compares fully qualified identities when short resource names overlap groups', () => {
    const inventory = [
      { group: 'apps', resource: 'events' },
      { group: 'core', resource: 'events' },
    ];
    const report = run(
      restore({ includedResources: ['apps/events'] }),
      restore({ includedResources: [], excludedResources: ['apps/events'] }),
      inventory,
    );
    expect(report.newlyExcluded.map(({ group, resource }) => `${group}/${resource}`)).toEqual([
      'apps/events',
    ]);
  });

  it('does not report a filter change that affects no backed up kind', () => {
    const report = run(
      restore({ includedResources: ['apps/deployments'] }),
      restore({
        includedResources: ['apps/deployments'],
        excludedResources: ['example.io/missing'],
      }),
      [{ group: 'core', resource: 'pods' }],
    );
    expect(report.newlyExcluded).toEqual([]);
    expect(report.inconclusive).toEqual([]);
  });

  it('marks aliases and overlapping filters inconclusive', () => {
    const alias = run(restore(), restore({ includedResources: ['pods'] }));
    expect(alias.newlyExcluded).toEqual([]);
    expect(alias.inconclusive.map(({ group, resource }) => `${group}/${resource}`)).toEqual([
      'apps/deployments',
      'core/pods',
      'example.io/widgets',
    ]);
    const conflict = run(
      restore(),
      restore({ includedResources: ['apps/deployments'], excludedResources: ['apps/deployments'] }),
    );
    expect(conflict.inconclusive).toContainEqual({
      group: 'apps',
      resource: 'deployments',
      reason: 'conflicting-filters',
      evidenceLevel: 'model_inferred',
    });
  });

  it('requires both restore definitions to bind to the supplied backup', () => {
    expect(() => run(restore(), restore({ backupId: 'different-backup' }))).toThrow(
      'invalid normalized input',
    );
  });

  it('rejects malformed, duplicate, sparse, and oversized inventory data', () => {
    expect(() =>
      reviewVeleroRestoreResourceFilters({
        backupId: 'backup-a',
        backupResources: [{ group: '', resource: 'pods' }],
        previousRestore: restore(),
        currentRestore: restore(),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(restore(), restore({ includedResources: new Array(1) as unknown as string[] })),
    ).toThrow('invalid normalized input');
    expect(() =>
      run(restore(), restore(), [
        { group: 'apps', resource: 'deployments' },
        { group: 'apps', resource: 'deployments' },
      ]),
    ).toThrow('invalid normalized input');
    const sparse = new Array(1);
    expect(() => run(restore(), restore(), sparse)).toThrow('invalid normalized input');
    expect(() =>
      run(
        restore(),
        restore(),
        Array.from({ length: 1001 }, (_, i) => ({ group: 'g', resource: `r${i}` })),
      ),
    ).toThrow('invalid normalized input');
  });

  it('sorts output deterministically and does not mutate reordered input', () => {
    const first = run(
      restore({ includedResources: ['apps/deployments', 'core/pods'] }),
      restore({ includedResources: ['core/pods'] }),
    );
    const second = run(
      restore({ includedResources: ['core/pods', 'apps/deployments'] }),
      restore({ includedResources: ['core/pods'] }),
      [...resources].reverse(),
    );
    expect(first).toEqual(second);
    expect(first.newlyExcluded.map(({ group, resource }) => `${group}/${resource}`)).toEqual([
      'apps/deployments',
    ]);
  });
});
