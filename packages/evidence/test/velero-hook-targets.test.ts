import { describe, expect, it } from 'vitest';
import {
  VELERO_HOOK_TARGETS_VERSION,
  reviewVeleroHookTargets,
  type VeleroHookDeclaration,
  type VeleroHookTargetsInput,
  type VeleroHookWorkloadTarget,
  type VeleroSnapshotWorkload,
} from '../src/velero-hook-targets.js';

const target = (overrides: Partial<VeleroHookWorkloadTarget> = {}): VeleroHookWorkloadTarget => ({
  namespace: 'payments',
  kind: 'StatefulSet',
  name: 'ledger',
  podTemplateId: 'tmpl-v1',
  ...overrides,
});

const workload = (overrides: Partial<VeleroSnapshotWorkload> = {}): VeleroSnapshotWorkload => ({
  ...target(),
  containersComplete: true,
  containers: ['db', 'metrics'],
  ...overrides,
});

const hook = (
  overrides: Partial<VeleroHookDeclaration> & Record<string, unknown> = {},
): VeleroHookDeclaration => ({
  schedule: { namespace: 'velero', name: 'nightly' },
  hookName: 'freeze-db',
  source: { file: 'k8s/velero/nightly.yaml', line: 42 },
  selection: { status: 'resolved', targets: [target()] },
  containerTarget: { mode: 'explicit', container: 'db' },
  ...overrides,
});

const input = (overrides: Partial<VeleroHookTargetsInput> = {}): VeleroHookTargetsInput => ({
  snapshot: {
    revision: 'rev-1',
    complete: true,
    workloads: [workload()],
  },
  hooks: [hook()],
  ...overrides,
});

describe('reviewVeleroHookTargets', () => {
  it('matches explicit container targets across multiple containers in a pod template', () => {
    const report = reviewVeleroHookTargets(
      input({
        snapshot: {
          revision: 'rev-1',
          complete: true,
          workloads: [workload({ containers: ['db', 'wal-shipper', 'metrics'] })],
        },
        hooks: [
          hook({ hookName: 'freeze-db', containerTarget: { mode: 'explicit', container: 'db' } }),
          hook({
            hookName: 'flush-wal',
            source: { file: 'k8s/velero/nightly.yaml', line: 58 },
            containerTarget: { mode: 'explicit', container: 'wal-shipper' },
          }),
        ],
      }),
    );

    expect(report.checkerVersion).toBe(VELERO_HOOK_TARGETS_VERSION);
    expect(report.agentId).toBe('recovery-guard');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.assessments).toEqual([
      {
        schedule: { namespace: 'velero', name: 'nightly' },
        hookName: 'flush-wal',
        source: { file: 'k8s/velero/nightly.yaml', line: 58 },
        target: target(),
        container: 'wal-shipper',
        status: 'matched',
        evidenceLevel: 'model_inferred',
      },
      {
        schedule: { namespace: 'velero', name: 'nightly' },
        hookName: 'freeze-db',
        source: { file: 'k8s/velero/nightly.yaml', line: 42 },
        target: target(),
        container: 'db',
        status: 'matched',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps identical workload and container names isolated across namespaces', () => {
    const report = reviewVeleroHookTargets(
      input({
        snapshot: {
          revision: 'rev-1',
          complete: true,
          workloads: [
            workload({ namespace: 'billing', name: 'app', containers: ['worker'] }),
            workload({ namespace: 'search', name: 'app', containers: ['indexer'] }),
          ],
        },
        hooks: [
          hook({
            selection: {
              status: 'resolved',
              targets: [
                target({ namespace: 'billing', name: 'app' }),
                target({ namespace: 'search', name: 'app' }),
              ],
            },
            containerTarget: { mode: 'explicit', container: 'worker' },
          }),
        ],
      }),
    );

    expect(report.assessments.map((a) => [a.target?.namespace, a.status, a.reason])).toEqual([
      ['billing', 'matched', undefined],
      ['search', 'missing-container', 'container-not-in-complete-inventory'],
    ]);
  });

  it('reports container renames as missing-container only when inventory and container list are complete', () => {
    const completeReport = reviewVeleroHookTargets(
      input({
        snapshot: {
          revision: 'rev-1',
          complete: true,
          workloads: [workload({ containers: ['postgres', 'metrics'] })],
        },
        hooks: [hook({ containerTarget: { mode: 'explicit', container: 'db' } })],
      }),
    );
    expect(completeReport.assessments[0]).toMatchObject({
      status: 'missing-container',
      reason: 'container-not-in-complete-inventory',
      container: 'db',
    });

    const partialSnapshotReport = reviewVeleroHookTargets(
      input({
        snapshot: {
          revision: 'rev-1',
          complete: false,
          workloads: [workload({ containers: ['postgres', 'metrics'], containersComplete: true })],
        },
        hooks: [hook({ containerTarget: { mode: 'explicit', container: 'db' } })],
      }),
    );
    expect(partialSnapshotReport.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'incomplete-inventory',
    });

    const partialWorkloadReport = reviewVeleroHookTargets(
      input({
        snapshot: {
          revision: 'rev-1',
          complete: true,
          workloads: [workload({ containers: ['postgres'], containersComplete: false })],
        },
        hooks: [hook({ containerTarget: { mode: 'explicit', container: 'db' } })],
      }),
    );
    expect(partialWorkloadReport.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'partial-workload-data',
    });
  });

  it('still matches an explicitly observed container when workload data is partial', () => {
    const report = reviewVeleroHookTargets(
      input({
        snapshot: {
          revision: 'rev-1',
          complete: false,
          workloads: [workload({ containers: ['db'], containersComplete: false })],
        },
        hooks: [hook({ containerTarget: { mode: 'explicit', container: 'db' } })],
      }),
    );
    expect(report.assessments[0]).toMatchObject({
      status: 'matched',
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports empty resolved selections separately from missing containers', () => {
    const report = reviewVeleroHookTargets(
      input({
        hooks: [hook({ selection: { status: 'resolved', targets: [] } })],
      }),
    );
    expect(report.assessments).toEqual([
      {
        schedule: { namespace: 'velero', name: 'nightly' },
        hookName: 'freeze-db',
        source: { file: 'k8s/velero/nightly.yaml', line: 42 },
        container: 'db',
        status: 'no-targets',
        reason: 'empty-selection',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('separates ambiguous selection, unresolved selection, and unresolved default containers', () => {
    const report = reviewVeleroHookTargets(
      input({
        hooks: [
          hook({ hookName: 'ambiguous-hook', selection: { status: 'ambiguous' } }),
          hook({ hookName: 'unresolved-hook', selection: { status: 'unresolved' } }),
          hook({ hookName: 'default-container-hook', containerTarget: { mode: 'default' } }),
          hook({ hookName: 'ambiguous-container-hook', containerTarget: { mode: 'ambiguous' } }),
        ],
      }),
    );

    expect(report.assessments.map((a) => [a.hookName, a.status, a.reason])).toEqual([
      ['ambiguous-container-hook', 'ambiguous', 'ambiguous-container'],
      ['ambiguous-hook', 'ambiguous', 'ambiguous-selection'],
      ['default-container-hook', 'unresolved', 'unresolved-default-container'],
      ['unresolved-hook', 'unresolved', 'unresolved-selection'],
    ]);
  });

  it('flags duplicated workload identities as ambiguous without choosing a winner', () => {
    const report = reviewVeleroHookTargets(
      input({
        snapshot: {
          revision: 'rev-1',
          complete: true,
          workloads: [
            workload({ containers: ['db'] }),
            workload({ containers: ['other-container'] }),
          ],
        },
        hooks: [hook()],
      }),
    );
    expect(report.assessments[0]).toMatchObject({
      status: 'ambiguous',
      reason: 'duplicate-workload-identity',
      target: target(),
    });
  });

  it('discards command arguments and environment data while keeping schedule and source refs', () => {
    const secret = 'SUPER_SECRET_TOKEN_VALUE';
    const report = reviewVeleroHookTargets(
      input({
        hooks: [
          hook({
            command: ['/bin/sh', '-c', `pg_dump --password=${secret}`],
            args: [`--token=${secret}`],
            env: [{ name: 'DB_PASSWORD', value: secret }],
            envFrom: [{ secretRef: { name: `secret-${secret}` } }],
          }),
        ],
      }),
    );

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('pg_dump');
    expect(serialized).not.toContain('DB_PASSWORD');
    expect(report.assessments[0]).toMatchObject({
      schedule: { namespace: 'velero', name: 'nightly' },
      source: { file: 'k8s/velero/nightly.yaml', line: 42 },
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports missing workloads only when the snapshot is complete', () => {
    const complete = reviewVeleroHookTargets(
      input({ snapshot: { revision: 'rev-1', complete: true, workloads: [] } }),
    );
    expect(complete.assessments[0]).toMatchObject({
      status: 'missing-workload',
      reason: 'workload-not-in-complete-inventory',
    });

    const incomplete = reviewVeleroHookTargets(
      input({ snapshot: { revision: 'rev-1', complete: false, workloads: [] } }),
    );
    expect(incomplete.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'incomplete-inventory',
    });
  });

  it('rejects unbounded hook-target expansion and malformed inputs', () => {
    const manyTargets = Array.from({ length: 100 }, (_, i) =>
      target({ name: `svc-${i}`, podTemplateId: `tmpl-${i}` }),
    );
    const manyHooks = Array.from({ length: 51 }, (_, i) =>
      hook({
        hookName: `hook-${i}`,
        selection: { status: 'resolved', targets: manyTargets },
      }),
    );

    expect(() => reviewVeleroHookTargets(input({ hooks: manyHooks }))).toThrow(
      'invalid normalized input',
    );

    const sparse: VeleroHookDeclaration[] = [];
    sparse[1] = hook();
    expect(() => reviewVeleroHookTargets(input({ hooks: sparse }))).toThrow(
      'invalid normalized input',
    );
  });

  it('is deterministic and does not mutate inputs', () => {
    const data = input({
      snapshot: {
        revision: 'rev-1',
        complete: true,
        workloads: [workload({ name: 'zeta' }), workload({ name: 'alpha' })],
      },
      hooks: [
        hook({
          selection: {
            status: 'resolved',
            targets: [target({ name: 'zeta' }), target({ name: 'alpha' })],
          },
        }),
      ],
    });
    const before = structuredClone(data);
    expect(reviewVeleroHookTargets(data)).toEqual(reviewVeleroHookTargets(data));
    expect(data).toEqual(before);
  });
});
