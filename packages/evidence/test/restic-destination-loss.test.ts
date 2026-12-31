import { describe, expect, it } from 'vitest';
import {
  reviewResticDestinationLoss,
  type ResticDestinationLossInput,
} from '../src/restic-destination-loss.js';

const job = (
  hostId: string,
  jobId: string,
  repositoryId: string | undefined,
  options: { status?: 'enabled' | 'disabled' | 'unknown'; includes?: string[]; excludes?: [] } = {},
) => ({
  hostId,
  jobId,
  ...(repositoryId === undefined ? {} : { repositoryId }),
  status: options.status ?? 'enabled',
  includes: options.includes ?? ['/srv/app'],
  excludes: options.excludes ?? [],
});

const run = (
  baseJobs: ResticDestinationLossInput['base']['jobs'],
  headJobs: ResticDestinationLossInput['head']['jobs'],
  complete = true,
) =>
  reviewResticDestinationLoss({
    requiredSources: [{ hostId: 'host-a', path: '/srv/app' }],
    requiredRepositoryIds: ['repo-a', 'repo-b'],
    base: { inventoryComplete: true, jobs: baseJobs },
    head: { inventoryComplete: complete, jobs: headJobs },
  });

describe('reviewResticDestinationLoss', () => {
  it('reports a destination lost through an exclusion while another destination still covers the source', () => {
    const report = run(
      [job('host-a', 'daily', 'repo-a'), job('host-a', 'mirror', 'repo-b')],
      [
        { ...job('host-a', 'daily', 'repo-a'), excludes: [{ kind: 'literal', path: '/srv/app' }] },
        job('host-a', 'mirror', 'repo-b'),
      ],
    );
    expect(report.losses).toHaveLength(1);
    expect(report.losses[0]).toMatchObject({
      hostId: 'host-a',
      path: '/srv/app',
      repositoryId: 'repo-a',
      baseStatus: 'covered',
      headStatus: 'excluded',
      coveredSomewhereAtHead: true,
      headExcludedJobs: [{ hostId: 'host-a', jobId: 'daily', id: 'host-a/daily' }],
      evidenceLevel: 'model_inferred',
    });
  });

  it('treats equivalent replacement jobs as continued destination coverage', () => {
    const report = run([job('host-a', 'old', 'repo-a')], [job('host-a', 'replacement', 'repo-a')]);
    expect(report.losses).toEqual([]);
  });

  it('keeps identical paths on different hosts independent', () => {
    const report = reviewResticDestinationLoss({
      requiredSources: [
        { hostId: 'host-a', path: '/srv/app' },
        { hostId: 'host-b', path: '/srv/app' },
      ],
      requiredRepositoryIds: ['repo-a'],
      base: {
        inventoryComplete: true,
        jobs: [job('host-a', 'a', 'repo-a'), job('host-b', 'b', 'repo-a')],
      },
      head: { inventoryComplete: true, jobs: [job('host-b', 'b', 'repo-a')] },
    });
    expect(report.losses.map(({ hostId, headStatus }) => [hostId, headStatus])).toEqual([
      ['host-a', 'absent'],
    ]);
  });

  it('treats a job moved between repositories as destination loss', () => {
    const report = run([job('host-a', 'daily', 'repo-a')], [job('host-a', 'daily', 'repo-b')]);
    expect(
      report.losses.map(({ repositoryId, headStatus, coveredSomewhereAtHead }) => [
        repositoryId,
        headStatus,
        coveredSomewhereAtHead,
      ]),
    ).toEqual([['repo-a', 'absent', true]]);
  });

  it('preserves active, excluded, disabled, and unknown observations and avoids removal claims for incomplete inventories', () => {
    const complete = run(
      [job('host-a', 'active', 'repo-a'), job('host-a', 'other', 'repo-b')],
      [
        job('host-a', 'disabled', 'repo-a', { status: 'disabled' }),
        job('host-a', 'unknown', 'repo-b', { status: 'unknown' }),
      ],
    );
    expect(complete.losses).toMatchObject([
      {
        repositoryId: 'repo-a',
        headStatus: 'disabled-only',
        headDisabledJobs: [{ jobId: 'disabled' }],
      },
      { repositoryId: 'repo-b', headStatus: 'unknown', headUnknownJobs: [{ jobId: 'unknown' }] },
    ]);

    const incomplete = run([job('host-a', 'active', 'repo-a')], [], false);
    expect(incomplete.losses).toMatchObject([
      {
        repositoryId: 'repo-a',
        headStatus: 'unknown',
        uncertaintyReasons: ['incomplete-inventory'],
      },
    ]);
  });

  it('retains unresolved destination identity as uncertainty and never credits it to a required repository', () => {
    const report = run(
      [job('host-a', 'daily', 'repo-a')],
      [job('host-a', 'unattributed', undefined)],
    );
    expect(report.losses).toMatchObject([
      {
        repositoryId: 'repo-a',
        kind: 'uncertain',
        headStatus: 'absent',
        missingRepositoryMetadataMayAffectCoverage: true,
      },
    ]);
    expect(report.losses[0]?.headCoveringJobs).toEqual([]);
  });

  it('keeps unresolved destination identity uncertain when another destination covers the source', () => {
    const report = run(
      [job('host-a', 'daily', 'repo-a'), job('host-a', 'mirror', 'repo-b')],
      [job('host-a', 'daily', undefined), job('host-a', 'mirror', 'repo-b')],
    );
    expect(report.losses).toMatchObject([
      {
        repositoryId: 'repo-a',
        kind: 'uncertain',
        headStatus: 'absent',
        coveredSomewhereAtHead: true,
        missingRepositoryMetadataMayAffectCoverage: true,
      },
    ]);
  });
});
