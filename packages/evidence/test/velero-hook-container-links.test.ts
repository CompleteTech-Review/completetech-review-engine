import { describe, expect, it } from 'vitest';
import {
  reviewVeleroHookContainerLinks,
  type VeleroHookObservation,
  type VeleroHookWorkloadInventory,
  type VeleroHookWorkloadIdentity,
} from '../src/velero-hook-container-links.js';

const workload = (
  namespace = 'prod',
  kind = 'Deployment',
  name = 'api',
): VeleroHookWorkloadIdentity => ({ namespace, kind, name });
const loc = (line: number) => ({ file: 'deploy/backup.yaml', line });
const hook = (patch: Partial<VeleroHookObservation> = {}): VeleroHookObservation => ({
  namespace: 'velero',
  name: 'daily',
  phase: 'pre',
  target: { kind: 'named', container: 'app' },
  selection: { kind: 'explicit', workloads: [workload()] },
  source: loc(3),
  ...patch,
});
const wi = (
  containers: VeleroHookWorkloadInventory['containers'] = {
    kind: 'explicit',
    names: ['app', 'sidecar'],
  },
  id = workload(),
): VeleroHookWorkloadInventory => ({ workload: id, containers });
const compare = (
  beforeHooks: readonly VeleroHookObservation[] = [hook()],
  afterHooks: readonly VeleroHookObservation[] = [hook({ source: loc(8) })],
  beforeWorkloads: readonly VeleroHookWorkloadInventory[] = [wi()],
  afterWorkloads: readonly VeleroHookWorkloadInventory[] = [wi()],
  afterInventoryComplete = true,
) =>
  reviewVeleroHookContainerLinks({
    before: { inventoryComplete: true, hooks: beforeHooks, workloads: beforeWorkloads },
    after: {
      inventoryComplete: afterInventoryComplete,
      hooks: afterHooks,
      workloads: afterWorkloads,
    },
  });

describe('reviewVeleroHookContainerLinks', () => {
  it('finds a retained named target that disappeared from a still selected workload', () => {
    const report = compare(undefined, undefined, undefined, [
      wi({ kind: 'explicit', names: ['sidecar'] }),
    ]);
    expect(report.assessments).toMatchObject([
      {
        status: 'missing',
        phase: 'pre',
        workload: workload(),
        targetContainer: 'app',
        hookSource: loc(8),
      },
    ]);
    expect(report.evidenceLevel).toBe('model_inferred');
  });

  it('keeps same workload names in separate namespaces distinct', () => {
    const other = workload('stage');
    const report = compare(
      [hook({ selection: { kind: 'explicit', workloads: [other] } })],
      [hook({ selection: { kind: 'explicit', workloads: [other] }, source: loc(9) })],
      [wi({ kind: 'explicit', names: ['app'] }, other)],
      [wi({ kind: 'explicit', names: [] }, other)],
    );
    expect(report.assessments[0]).toMatchObject({ status: 'missing', workload: other });
  });

  it('distinguishes omitted defaults from explicitly named targets', () => {
    const report = compare(
      [hook({ target: { kind: 'omitted' } })],
      [hook({ target: { kind: 'omitted' } })],
    );
    expect(report.assessments[0]).toMatchObject({
      status: 'default-omitted',
      workload: workload(),
    });
    expect(report.assessments[0]).not.toHaveProperty('targetContainer');
  });

  it('does not report a coordinated hook target rename as a disappeared retained target', () => {
    const report = compare(
      [hook()],
      [hook({ target: { kind: 'named', container: 'worker' }, source: loc(8) })],
      [wi()],
      [wi({ kind: 'explicit', names: ['worker', 'sidecar'] })],
    );
    expect(report.assessments).toEqual([]);
  });

  it('separates unknown hook selection and unknown container inventories from missing names', () => {
    const unknownSelection = compare(
      [hook({ selection: { kind: 'unknown' } })],
      [hook({ selection: { kind: 'unknown' } })],
    );
    expect(unknownSelection.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'unknown-selection',
    });
    const unknownContainers = compare(undefined, undefined, undefined, [wi({ kind: 'unknown' })]);
    expect(unknownContainers.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'unknown-container-inventory',
    });
    const incomplete = compare(
      undefined,
      undefined,
      undefined,
      [wi({ kind: 'explicit', names: [] })],
      false,
    );
    expect(incomplete.assessments[0]).toMatchObject({
      status: 'unknown',
      reason: 'incomplete-inventory',
    });
  });

  it('reports removed workloads separately', () => {
    const report = compare(undefined, undefined, undefined, []);
    expect(report.assessments[0]).toMatchObject({ status: 'workload-removed' });
  });

  it('rejects duplicate hook and workload identities', () => {
    expect(() => compare([hook(), hook({ source: loc(4) })])).toThrow('invalid normalized input');
    expect(() => compare(undefined, undefined, [wi(), wi()])).toThrow('invalid normalized input');
  });

  it('keeps configuration locations and excludes command text', () => {
    const report = compare(
      undefined,
      [hook({ source: loc(11), command: ['secret-command'] } as Partial<VeleroHookObservation>)],
      undefined,
      [wi({ kind: 'explicit', names: ['sidecar'] })],
    );
    expect(report.assessments[0]).toMatchObject({ hookSource: loc(11) });
    expect(JSON.stringify(report)).not.toContain('secret-command');
  });
});
