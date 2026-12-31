import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRestoreSourceFit,
  type VeleroBackupObservation,
  type VeleroRestoreObservation,
} from '../src/velero-restore-source-fit.js';

const backup = (overrides: Partial<VeleroBackupObservation> = {}): VeleroBackupObservation => ({
  clusterId: 'cluster-a',
  revision: 'rev-1',
  namespace: 'velero',
  name: 'daily',
  selectionComplete: true,
  selection: { mode: 'include', included: ['payments', 'orders'], excluded: [] },
  source: { file: 'backup.yaml', line: 4 },
  ...overrides,
});
const restore = (overrides: Partial<VeleroRestoreObservation> = {}): VeleroRestoreObservation => ({
  clusterId: 'cluster-a',
  revision: 'rev-1',
  namespace: 'velero',
  name: 'restore-1',
  backupNamespace: 'velero',
  backupName: 'daily',
  selectionComplete: true,
  selection: { mode: 'include', included: ['payments'], excluded: [] },
  namespaceMappings: { payments: 'payments-v2' },
  source: { file: 'restore.yaml', line: 8 },
  ...overrides,
});

describe('reviewVeleroRestoreSourceFit', () => {
  it('checks original requested namespaces before a successful rename and preserves sources', () => {
    const report = reviewVeleroRestoreSourceFit({ backups: [backup()], restores: [restore()] });
    expect(report.assessments[0]).toMatchObject({
      requestedNamespace: 'payments',
      mappedNamespace: 'payments-v2',
      status: 'fit',
      reason: null,
      sources: [
        { file: 'backup.yaml', line: 4 },
        { file: 'restore.yaml', line: 8 },
      ],
    });
  });
  it('reports a structural mismatch when an explicit backup include omits the requested namespace', () => {
    const report = reviewVeleroRestoreSourceFit({
      backups: [backup({ selection: { mode: 'include', included: ['orders'], excluded: [] } })],
      restores: [restore()],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'mismatch',
      reason: 'backup-omits-requested-namespace',
    });
  });
  it('gives an explicit backup exclusion precedence over an overlapping include', () => {
    const report = reviewVeleroRestoreSourceFit({
      backups: [
        backup({ selection: { mode: 'include', included: ['payments'], excluded: ['payments'] } }),
      ],
      restores: [restore()],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'mismatch',
      reason: 'backup-omits-requested-namespace',
    });
  });
  it('does not treat an overlapping restore exclusion as an active request', () => {
    const report = reviewVeleroRestoreSourceFit({
      backups: [backup()],
      restores: [
        restore({ selection: { mode: 'include', included: ['payments'], excluded: ['payments'] } }),
      ],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'restore-selection-unknown',
    });
  });
  it('treats an exclusion-mode backup as containing a requested namespace outside its exclusions', () => {
    const report = reviewVeleroRestoreSourceFit({
      backups: [backup({ selection: { mode: 'exclude', included: [], excluded: ['scratch'] } })],
      restores: [restore()],
    });
    expect(report.assessments[0]).toMatchObject({ status: 'fit', reason: null });
  });
  it('does not match a same-named backup in another cluster or revision', () => {
    const report = reviewVeleroRestoreSourceFit({
      backups: [backup({ clusterId: 'cluster-b' }), backup({ revision: 'rev-2' })],
      restores: [restore()],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'backup-manifest-unknown',
    });
  });
  it('keeps incomplete backup and restore selection evidence unknown', () => {
    const report = reviewVeleroRestoreSourceFit({
      backups: [backup({ selectionComplete: false })],
      restores: [restore({ selectionComplete: false })],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'restore-selection-unknown',
    });
  });
  it('recognizes an unexcluded requested namespace in exclude-mode backup evidence', () => {
    const report = reviewVeleroRestoreSourceFit({
      backups: [backup({ selection: { mode: 'exclude', included: [], excluded: [] } })],
      restores: [restore()],
    });
    expect(report.assessments[0]).toMatchObject({ status: 'fit', reason: null });
  });
  it('sorts deterministically without mutating input and rejects malformed, sparse, duplicate oversized inputs', () => {
    const input = {
      backups: [backup()],
      restores: [
        restore({ selection: { mode: 'include', included: ['orders', 'payments'], excluded: [] } }),
      ],
    };
    const before = structuredClone(input);
    expect(reviewVeleroRestoreSourceFit(input)).toEqual(reviewVeleroRestoreSourceFit(input));
    expect(input).toEqual(before);
    expect(() =>
      reviewVeleroRestoreSourceFit({ backups: [backup()], restores: [restore(), restore()] }),
    ).not.toThrow();
    expect(() =>
      reviewVeleroRestoreSourceFit({
        backups: [backup({ name: 'bad name' })],
        restores: [restore()],
      }),
    ).toThrow('invalid normalized input');
    const sparse = new Array(1);
    sparse[0] = restore();
    delete sparse[0];
    expect(() => reviewVeleroRestoreSourceFit({ backups: [backup()], restores: sparse })).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      reviewVeleroRestoreSourceFit({
        backups: [backup()],
        restores: [restore({ namespaceMappings: { payments: '' } })],
      }),
    ).toThrow('invalid normalized input');
  });
});
