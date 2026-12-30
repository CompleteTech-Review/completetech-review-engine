import { describe, expect, it } from 'vitest';
import {
  reviewVeleroResourceCoverage,
  type VeleroBackupObservation,
  type VeleroResourceKind,
} from '../src/velero-resource-coverage.js';
const kind = (group: string, resource: string): VeleroResourceKind => ({ group, resource });
const required = (
  group: string,
  resource: string,
  namespace = 'prod',
  name = 'app',
): VeleroResourceKind & { namespace: string; name: string } => ({
  ...kind(group, resource),
  namespace,
  name,
});
const backup = (
  backupId: string,
  state: VeleroBackupObservation['state'],
  mode: 'all' | 'listed',
  includedResources: readonly VeleroResourceKind[] = [],
  excludedResources: readonly VeleroResourceKind[] = [],
  unresolvedSelectors = false,
  scope: 'selected-namespaces' | 'uncertain' = 'selected-namespaces',
): VeleroBackupObservation => ({
  backupId,
  state,
  selection: { mode, includedResources, excludedResources, unresolvedSelectors, scope },
});
const run = (
  requiredResources: ReturnType<typeof required>[],
  backups: VeleroBackupObservation[],
  inventoryComplete = true,
) => reviewVeleroResourceCoverage({ requiredResources, backups, inventoryComplete });

describe('reviewVeleroResourceCoverage', () => {
  it('reports a newly excluded resource and keeps the exclusion visible', () => {
    const report = run(
      [required('apps', 'deployments')],
      [backup('nightly', 'enabled', 'all', [], [kind('apps', 'deployments')])],
    );
    expect(report.resources[0]).toMatchObject({
      status: 'excluded',
      excludedBackups: [{ backupId: 'nightly' }],
      coveringBackups: [],
    });
  });
  it('combines complementary enabled backup coverage', () => {
    const report = run(
      [required('apps', 'deployments'), required('', 'secrets')],
      [
        backup('app', 'enabled', 'listed', [kind('apps', 'deployments')]),
        backup('secret', 'enabled', 'listed', [kind('', 'secrets')]),
      ],
    );
    expect(report.resources.map((r) => r.status)).toEqual(['covered', 'covered']);
  });
  it('distinguishes identical resource names in different API groups', () => {
    const report = run(
      [required('apps', 'widgets'), required('example.io', 'widgets')],
      [backup('one-group', 'enabled', 'listed', [kind('apps', 'widgets')])],
    );
    expect(report.resources.find((r) => r.group === 'apps')?.status).toBe('covered');
    expect(report.resources.find((r) => r.group === 'example.io')?.status).toBe('absent');
  });
  it('does not count disabled backups as coverage', () => {
    expect(
      run([required('apps', 'deployments')], [backup('off', 'disabled', 'all')]).resources[0],
    ).toMatchObject({ status: 'disabled-only', disabledBackups: [{ backupId: 'off' }] });
  });
  it('keeps ambiguous identities unknown and does not choose a winner', () => {
    const report = run(
      [required('apps', 'deployments')],
      [
        backup('same', 'enabled', 'all'),
        backup('same', 'enabled', 'listed', [kind('apps', 'deployments')]),
      ],
    );
    expect(report.resources[0]).toMatchObject({
      status: 'unknown',
      conflictingBackups: [{ backupId: 'same' }],
      uncertaintyReasons: ['conflicting-backup-identity'],
    });
  });
  it('marks partial inventories, unresolved selectors, and uncertain scope unknown', () => {
    const report = run(
      [required('apps', 'deployments'), required('', 'secrets'), required('batch', 'jobs')],
      [
        backup('partial', 'enabled', 'all', [], [], true),
        backup('scope', 'enabled', 'all', [], [], false, 'uncertain'),
      ],
      false,
    );
    expect(report.resources.every((r) => r.status === 'unknown')).toBe(true);
    expect(report.resources[0]?.uncertaintyReasons).toContain('unresolved-selector');
    expect(report.resources[0]?.uncertaintyReasons).toContain('incomplete-inventory');
    expect(report.resources[2]?.uncertaintyReasons).toContain('uncertain-scope');
  });
  it('does not treat an exclusion as conclusive when namespace scope is uncertain', () => {
    const report = run(
      [required('apps', 'deployments')],
      [
        backup(
          'uncertain-exclusion',
          'enabled',
          'all',
          [],
          [kind('apps', 'deployments')],
          false,
          'uncertain',
        ),
      ],
    );
    expect(report.resources[0]).toMatchObject({
      status: 'unknown',
      excludedBackups: [],
      uncertaintyReasons: ['uncertain-scope'],
    });
  });

  it('allows an independent definite backup to cover despite other uncertain observations', () => {
    const report = run(
      [required('apps', 'deployments')],
      [backup('uncertain', 'enabled', 'all', [], [], true), backup('good', 'enabled', 'all')],
    );
    expect(report.resources[0]).toMatchObject({
      status: 'covered',
      coveringBackups: [{ backupId: 'good' }],
      unknownBackups: [{ backupId: 'uncertain' }],
      uncertaintyReasons: [],
    });
  });
  it('rejects malformed identities without echoing input', () => {
    expect(() =>
      run([required('apps', 'deployments')], [backup('bad/id', 'enabled', 'all')]),
    ).toThrow(/^invalid normalized input$/);
  });
});
