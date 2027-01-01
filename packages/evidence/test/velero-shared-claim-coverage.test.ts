import { describe, expect, it } from 'vitest';
import {
  reviewVeleroSharedClaimCoverage,
  type VeleroClaimMount,
  type VeleroSharedClaimInventory,
  type VeleroScheduleVolumeObservation,
} from '../src/velero-shared-claim-coverage.js';

const pod = (name: string) => ({ namespace: 'prod', kind: 'Pod', name });
const mount = (name: string, volumeName = 'data', claim = 'shared'): VeleroClaimMount => ({
  workload: pod(name),
  volumeName,
  claim: { namespace: 'prod', name: claim },
  aliases: [volumeName],
  claimName: claim,
});
const sched = (
  name: string,
  workloads: ReturnType<typeof pod>[],
  included: { workload: ReturnType<typeof pod>; volumeName: string; claimName?: string }[],
  state: 'enabled' | 'disabled' | 'unknown' = 'enabled',
): VeleroScheduleVolumeObservation => ({
  namespace: 'velero',
  name,
  state,
  selection: { kind: 'explicit', workloads },
  volumeData: { kind: 'explicit', included, excluded: [] },
  source: { file: 'backup.yaml', line: 1 },
});
const inv = (
  mounts: VeleroClaimMount[],
  schedules: VeleroScheduleVolumeObservation[] = [],
): VeleroSharedClaimInventory => ({
  inventoryComplete: true,
  mounts,
  schedules,
  alternateMechanisms: [],
});
const run = (before: VeleroSharedClaimInventory, now: VeleroSharedClaimInventory) =>
  reviewVeleroSharedClaimCoverage({ baseline: before, current: now });

describe('reviewVeleroSharedClaimCoverage', () => {
  it('keeps shared-claim coverage when one pod loses selection and reports the remaining workload and schedule', () => {
    const a = mount('api');
    const b = mount('worker');
    const before = inv([a, b], [sched('daily', [a.workload, b.workload], [a, b])]);
    const now = inv([a, b], [sched('daily', [a.workload], [a])]);
    expect(run(before, now).changes[0]).toMatchObject({
      outcome: 'coverage-reduced',
      current: {
        status: 'partially-covered',
        coveringWorkloads: [a.workload],
        coveringSchedules: [{ id: 'velero/daily' }],
      },
      missingWorkloadSchedules: [b.workload],
    });
  });

  it('recognizes caller-confirmed renamed volume aliases across revisions', () => {
    const beforeMount = mount('api', 'old-data');
    const afterMount = { ...mount('api', 'new-data'), aliases: ['new-data', 'old-data'] };
    const before = inv([beforeMount], [sched('daily', [beforeMount.workload], [beforeMount])]);
    const after = inv(
      [afterMount],
      [sched('daily', [afterMount.workload], [{ ...afterMount, volumeName: 'old-data' }])],
    );
    expect(run(before, after).changes[0]?.outcome).toBe('coverage-preserved');
  });

  it('requires explicit aliases and does not infer a renamed alias', () => {
    const m = mount('api', 'new-data');
    const result = run(
      inv([mount('api', 'old-data')]),
      inv([m], [sched('daily', [m.workload], [{ ...m, volumeName: 'old-data' }])]),
    );
    expect(result.changes[0]).toMatchObject({
      outcome: 'coverage-preserved',
      current: { status: 'uncovered' },
    });
  });

  it('preserves exclusions and disabled schedule outcomes through existing selection rules', () => {
    const m = mount('api');
    const excluded = {
      ...sched('daily', [m.workload], []),
      volumeData: { kind: 'explicit' as const, included: [], excluded: [m] },
    };
    expect(
      run(inv([m], [sched('daily', [m.workload], [m])]), inv([m], [excluded])).changes[0]?.current
        .status,
    ).toBe('uncovered');
    expect(
      run(
        inv([m], [sched('daily', [m.workload], [m])]),
        inv([m], [sched('daily', [m.workload], [m], 'disabled')]),
      ).changes[0]?.current.status,
    ).toBe('uncovered');
  });

  it('reports total coverage loss only when the last covering workload disappears', () => {
    const a = mount('api');
    const b = mount('worker');
    const before = inv([a, b], [sched('daily', [a.workload, b.workload], [a, b])]);
    const after = inv([a, b]);
    expect(run(before, after).changes[0]).toMatchObject({
      outcome: 'coverage-lost',
      current: { status: 'uncovered', coveringWorkloads: [], coveringSchedules: [] },
      missingWorkloadSchedules: [a.workload, b.workload],
    });
  });

  it('keeps equal claim names in separate namespaces distinct', () => {
    const a = mount('api');
    const other: VeleroClaimMount = {
      ...mount('stage-api'),
      claim: { namespace: 'stage', name: 'shared' },
    };
    const baseline = inv([a, other], [sched('daily', [a.workload], [a])]);
    expect(run(baseline, baseline).changes).toHaveLength(2);
    expect(run(baseline, baseline).changes.map(({ claim }) => claim.namespace)).toEqual([
      'prod',
      'stage',
    ]);
  });

  it('rejects unknown claim identities and duplicate aliases instead of equating them', () => {
    const m = mount('api');
    expect(() => run(inv([m]), inv([{ ...m, claim: { namespace: '', name: 'shared' } }]))).toThrow(
      'invalid normalized input',
    );
    expect(() => run(inv([m]), inv([{ ...m, aliases: ['data', 'data'] }]))).toThrow(
      'invalid normalized input',
    );
  });

  it('keeps a schedule reference with a conflicting claim name unknown', () => {
    const m = mount('api');
    const wrongClaim = { ...m, claimName: 'some-other-claim' };
    const result = run(inv([m]), inv([m], [sched('daily', [m.workload], [wrongClaim])]));
    expect(result.changes[0]?.current.workloads[0]).toMatchObject({ status: 'unknown' });
  });
});
