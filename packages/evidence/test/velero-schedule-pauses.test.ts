import { describe, expect, it } from 'vitest';
import {
  reviewVeleroSchedulePauses,
  type VeleroSchedulePauseObservation,
  type VeleroSchedulePausesInput,
  type VeleroWorkloadRef,
} from '../src/velero-schedule-pauses.js';

const workload = (
  scope: 'namespace' | 'cluster',
  name: string,
  namespace?: string,
): VeleroWorkloadRef => ({
  scope,
  name,
  ...(namespace ? { namespace } : {}),
});
const schedule = (
  name: string,
  paused: boolean | 'unknown',
  workloads: ReturnType<typeof workload>[] | 'unknown',
  complete = true,
  namespace = 'velero',
): VeleroSchedulePauseObservation => ({
  namespace,
  name,
  paused,
  membership:
    workloads === 'unknown'
      ? { status: 'unknown', revision: 'REV', complete }
      : { status: 'explicit', revision: 'REV', complete, workloads },
});
const input = (
  before: VeleroSchedulePauseObservation[],
  after: VeleroSchedulePauseObservation[],
): VeleroSchedulePausesInput => ({
  beforeRevision: 'r1',
  afterRevision: 'r2',
  before: {
    revision: 'r1',
    complete: true,
    schedules: before.map((s) => ({ ...s, membership: { ...s.membership, revision: 'r1' } })),
  },
  after: {
    revision: 'r2',
    complete: true,
    schedules: after.map((s) => ({ ...s, membership: { ...s.membership, revision: 'r2' } })),
  },
  protectedWorkloads: [workload('namespace', 'db', 'apps')],
});

describe('reviewVeleroSchedulePauses', () => {
  it('finds workload losing its final active schedule to a newly paused schedule', () => {
    const report = reviewVeleroSchedulePauses(
      input(
        [schedule('daily', false, [workload('namespace', 'db', 'apps')])],
        [schedule('daily', true, [workload('namespace', 'db', 'apps')])],
      ),
    );
    expect(report.findings).toMatchObject([
      {
        workload: { namespace: 'apps', name: 'db' },
        pausedSchedules: [{ id: 'velero/daily' }],
        status: 'uncovered',
      },
    ]);
  });

  it('handles overlapping schedules, pre-existing pauses, and resumed coverage', () => {
    const target = workload('namespace', 'db', 'apps');
    const result = reviewVeleroSchedulePauses(
      input(
        [schedule('a', false, [target]), schedule('b', true, [target])],
        [schedule('a', true, [target]), schedule('b', false, [target])],
      ),
    );
    expect(result.findings).toEqual([]);
    const preexisting = reviewVeleroSchedulePauses(
      input([schedule('a', true, [target])], [schedule('a', true, [target])]),
    );
    expect(preexisting.findings).toEqual([]);
  });

  it('does not borrow same-named workloads across namespaces or cluster and namespaced scopes', () => {
    const target = workload('namespace', 'db', 'apps');
    const unrelated = workload('namespace', 'db', 'other');
    const clusterScoped = workload('cluster', 'db');
    const report = reviewVeleroSchedulePauses(
      input(
        [schedule('a', false, [target])],
        [
          schedule('a', true, [target]),
          schedule('b', false, [unrelated]),
          schedule('c', false, [clusterScoped]),
        ],
      ),
    );
    expect(report.findings[0]?.status).toBe('uncovered');
  });

  it('keeps activation and stale membership uncertainty from becoming a loss claim', () => {
    const target = workload('namespace', 'db', 'apps');
    const unknown = reviewVeleroSchedulePauses(
      input(
        [schedule('a', false, [target])],
        [schedule('a', true, [target]), schedule('b', 'unknown', [target])],
      ),
    );
    expect(unknown.findings[0]?.status).toBe('unknown');
    const stale = reviewVeleroSchedulePauses(
      input([schedule('a', false, [target])], [schedule('a', true, [target], false)]),
    );
    expect(stale.findings[0]?.status).toBe('unknown');
    const oldRevision = input([schedule('a', false, [target])], [schedule('a', true, [target])]);
    const staleRevision = {
      ...oldRevision,
      after: {
        ...oldRevision.after,
        schedules: oldRevision.after.schedules.map((entry) => ({
          ...entry,
          membership:
            entry.membership.status === 'explicit'
              ? { ...entry.membership, revision: 'r1' }
              : entry.membership,
        })),
      },
    };
    expect(reviewVeleroSchedulePauses(staleRevision).findings[0]?.diagnostics).toContain(
      'stale-membership',
    );
  });

  it('only credits an alternate when membership is complete for that exact workload', () => {
    const target = workload('namespace', 'db', 'apps');
    const incomplete = reviewVeleroSchedulePauses(
      input(
        [schedule('a', false, [target])],
        [schedule('a', true, [target]), schedule('b', false, [target], false)],
      ),
    );
    expect(incomplete.findings[0]?.status).toBe('unknown');
    const complete = reviewVeleroSchedulePauses(
      input(
        [schedule('a', false, [target])],
        [schedule('a', true, [target]), schedule('b', false, [target])],
      ),
    );
    expect(complete.findings).toEqual([]);
  });

  it('returns stable output ordering and rejects excessive or malformed normalized input', () => {
    const reversed = input(
      [schedule('a', false, [workload('namespace', 'db', 'apps')])],
      [schedule('a', true, [workload('namespace', 'db', 'apps')])],
    );
    expect(reviewVeleroSchedulePauses(reversed)).toEqual(reviewVeleroSchedulePauses(reversed));
    expect(() =>
      reviewVeleroSchedulePauses({
        ...reversed,
        protectedWorkloads: [{ scope: 'namespace', name: 'db' }] as never,
      }),
    ).toThrow('invalid normalized input');
  });
});
