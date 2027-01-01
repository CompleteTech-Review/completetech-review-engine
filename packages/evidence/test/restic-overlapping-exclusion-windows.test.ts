import { describe, expect, it } from 'vitest';
import {
  RESTIC_OVERLAPPING_EXCLUSION_WINDOWS_VERSION,
  reviewResticOverlappingExclusionWindows,
  type HalfOpenInterval,
  type ResticOverlappingExclusionWindowsInput,
} from '../src/restic-overlapping-exclusion-windows.js';

const job = (
  hostId: string,
  jobId: string,
  repositoryId: string | undefined,
  options: {
    status?: 'enabled' | 'disabled' | 'unknown';
    includes?: string[];
    excludes?: ({ kind: 'literal'; path: string } | { kind: 'unresolved' })[];
  } = {},
) => ({
  hostId,
  jobId,
  ...(repositoryId === undefined ? {} : { repositoryId }),
  status: options.status ?? 'enabled',
  includes: options.includes ?? ['/srv/app'],
  excludes: options.excludes ?? [],
});

const win = (
  hostId: string,
  jobId: string,
  repositoryId: string | undefined,
  maintenanceWindows: HalfOpenInterval[],
  windowInventoryComplete = true,
) => ({
  hostId,
  jobId,
  ...(repositoryId === undefined ? {} : { repositoryId }),
  windowInventoryComplete,
  maintenanceWindows,
});

const baseInput = (
  overrides: Partial<ResticOverlappingExclusionWindowsInput> = {},
): ResticOverlappingExclusionWindowsInput => ({
  planningInterval: { startMs: 0, endMs: 100 },
  inventoryComplete: true,
  windowInventoryComplete: true,
  requiredSources: [{ hostId: 'host-a', path: '/srv/app' }],
  requiredRepositoryIds: ['repo-a'],
  jobs: [],
  jobWindows: [],
  ...overrides,
});

describe('reviewResticOverlappingExclusionWindows', () => {
  it('reports continuous coverage for staggered maintenance windows with touching endpoints', () => {
    const report = reviewResticOverlappingExclusionWindows(
      baseInput({
        jobs: [job('host-a', 'job-a', 'repo-a'), job('host-a', 'job-b', 'repo-a')],
        jobWindows: [
          win('host-a', 'job-a', 'repo-a', [{ startMs: 0, endMs: 50 }]),
          win('host-a', 'job-b', 'repo-a', [{ startMs: 50, endMs: 100 }]),
        ],
      }),
    );

    expect(report.checkerVersion).toBe(RESTIC_OVERLAPPING_EXCLUSION_WINDOWS_VERSION);
    expect(report.evidenceLevel).toBe('model_inferred');
    const dest = report.sources[0]!.destinations[0]!;
    expect(dest).toMatchObject({
      repositoryId: 'repo-a',
      status: 'covered-throughout',
      destinationCoverageStatus: 'covered',
      absenceClaimWithheld: false,
      uncoveredIntervals: [],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports coincident outages and preserves contributing job identities', () => {
    const report = reviewResticOverlappingExclusionWindows(
      baseInput({
        jobs: [job('host-a', 'job-b', 'repo-a'), job('host-a', 'job-a', 'repo-a')],
        jobWindows: [
          win('host-a', 'job-a', 'repo-a', [{ startMs: 20, endMs: 60 }]),
          win('host-a', 'job-b', 'repo-a', [{ startMs: 40, endMs: 80 }]),
        ],
      }),
    );

    const dest = report.sources[0]!.destinations[0]!;
    expect(dest.status).toBe('overlapping-outage');
    expect(dest.absenceClaimWithheld).toBe(false);
    expect(dest.uncoveredIntervals).toEqual([
      {
        startMs: 40,
        endMs: 60,
        disabledJobs: [
          { hostId: 'host-a', jobId: 'job-a', id: 'host-a/job-a' },
          { hostId: 'host-a', jobId: 'job-b', id: 'host-a/job-b' },
        ],
      },
    ]);
  });

  it('merges touching windows for the same job into one maximal uncovered interval', () => {
    const report = reviewResticOverlappingExclusionWindows(
      baseInput({
        jobs: [job('host-a', 'job-a', 'repo-a'), job('host-a', 'job-b', 'repo-a')],
        jobWindows: [
          win('host-a', 'job-a', 'repo-a', [
            { startMs: 10, endMs: 40 },
            { startMs: 40, endMs: 70 },
          ]),
          win('host-a', 'job-b', 'repo-a', [{ startMs: 20, endMs: 60 }]),
        ],
      }),
    );

    expect(report.sources[0]!.destinations[0]!.uncoveredIntervals).toEqual([
      {
        startMs: 20,
        endMs: 60,
        disabledJobs: [
          { hostId: 'host-a', jobId: 'job-a', id: 'host-a/job-a' },
          { hostId: 'host-a', jobId: 'job-b', id: 'host-a/job-b' },
        ],
      },
    ]);
  });

  it('handles nested windows across jobs and within a single job without double counting', () => {
    const report = reviewResticOverlappingExclusionWindows(
      baseInput({
        jobs: [job('host-a', 'job-a', 'repo-a'), job('host-a', 'job-b', 'repo-a')],
        jobWindows: [
          win('host-a', 'job-a', 'repo-a', [
            { startMs: 10, endMs: 90 },
            { startMs: 25, endMs: 35 },
          ]),
          win('host-a', 'job-b', 'repo-a', [{ startMs: 30, endMs: 50 }]),
        ],
      }),
    );

    const dest = report.sources[0]!.destinations[0]!;
    expect(dest.status).toBe('overlapping-outage');
    expect(dest.uncoveredIntervals).toEqual([
      {
        startMs: 30,
        endMs: 50,
        disabledJobs: [
          { hostId: 'host-a', jobId: 'job-a', id: 'host-a/job-a' },
          { hostId: 'host-a', jobId: 'job-b', id: 'host-a/job-b' },
        ],
      },
    ]);
  });

  it('ignores a spare job excluded from the required source', () => {
    const report = reviewResticOverlappingExclusionWindows(
      baseInput({
        jobs: [
          job('host-a', 'primary', 'repo-a'),
          job('host-a', 'spare-excluded', 'repo-a', {
            excludes: [{ kind: 'literal', path: '/srv/app' }],
          }),
        ],
        jobWindows: [
          win('host-a', 'primary', 'repo-a', [{ startMs: 25, endMs: 45 }]),
          win('host-a', 'spare-excluded', 'repo-a', []),
        ],
      }),
    );

    const dest = report.sources[0]!.destinations[0]!;
    expect(dest.status).toBe('overlapping-outage');
    expect(dest.excludedJobs).toEqual([
      { hostId: 'host-a', jobId: 'spare-excluded', id: 'host-a/spare-excluded' },
    ]);
    expect(dest.uncoveredIntervals).toEqual([
      {
        startMs: 25,
        endMs: 45,
        disabledJobs: [{ hostId: 'host-a', jobId: 'primary', id: 'host-a/primary' }],
      },
    ]);
  });

  it('keeps identical paths on different hosts and repositories independent', () => {
    const report = reviewResticOverlappingExclusionWindows(
      baseInput({
        requiredSources: [
          { hostId: 'host-a', path: '/srv/app' },
          { hostId: 'host-b', path: '/srv/app' },
        ],
        requiredRepositoryIds: ['repo-a', 'repo-b'],
        jobs: [job('host-a', 'job-a', 'repo-a'), job('host-b', 'job-b', 'repo-b')],
        jobWindows: [
          win('host-a', 'job-a', 'repo-a', [{ startMs: 10, endMs: 30 }]),
          win('host-b', 'job-b', 'repo-b', []),
        ],
      }),
    );

    const hostARepoA = report.sources[0]!.destinations[0]!;
    const hostARepoB = report.sources[0]!.destinations[1]!;
    const hostBRepoA = report.sources[1]!.destinations[0]!;
    const hostBRepoB = report.sources[1]!.destinations[1]!;

    expect(hostARepoA.status).toBe('overlapping-outage');
    expect(hostARepoA.uncoveredIntervals).toEqual([
      {
        startMs: 10,
        endMs: 30,
        disabledJobs: [{ hostId: 'host-a', jobId: 'job-a', id: 'host-a/job-a' }],
      },
    ]);
    expect(hostARepoB.status).toBe('no-eligible-jobs');
    expect(hostBRepoA.status).toBe('no-eligible-jobs');
    expect(hostBRepoB.status).toBe('covered-throughout');
  });

  it('clips windows to the bounded planning interval and ignores windows outside it', () => {
    const report = reviewResticOverlappingExclusionWindows(
      baseInput({
        planningInterval: { startMs: 20, endMs: 80 },
        jobs: [job('host-a', 'job-a', 'repo-a')],
        jobWindows: [
          win('host-a', 'job-a', 'repo-a', [
            { startMs: 0, endMs: 15 },
            { startMs: 10, endMs: 30 },
            { startMs: 70, endMs: 100 },
            { startMs: 85, endMs: 120 },
          ]),
        ],
      }),
    );

    expect(report.sources[0]!.destinations[0]!.uncoveredIntervals).toEqual([
      {
        startMs: 20,
        endMs: 30,
        disabledJobs: [{ hostId: 'host-a', jobId: 'job-a', id: 'host-a/job-a' }],
      },
      {
        startMs: 70,
        endMs: 80,
        disabledJobs: [{ hostId: 'host-a', jobId: 'job-a', id: 'host-a/job-a' }],
      },
    ]);
  });

  it('withholds absence claims when job coverage inventory is incomplete', () => {
    const report = reviewResticOverlappingExclusionWindows(
      baseInput({
        inventoryComplete: false,
        jobs: [job('host-a', 'job-a', 'repo-a')],
        jobWindows: [win('host-a', 'job-a', 'repo-a', [])],
      }),
    );

    const dest = report.sources[0]!.destinations[0]!;
    expect(dest.status).toBe('unknown');
    expect(dest.absenceClaimWithheld).toBe(true);
    expect(dest.uncertaintyReasons).toContain('incomplete-inventory');
  });

  it('withholds absence claims when window inventory is incomplete or missing for a covering job', () => {
    const globalIncomplete = reviewResticOverlappingExclusionWindows(
      baseInput({
        windowInventoryComplete: false,
        jobs: [job('host-a', 'job-a', 'repo-a')],
        jobWindows: [win('host-a', 'job-a', 'repo-a', [])],
      }),
    );
    expect(globalIncomplete.sources[0]!.destinations[0]).toMatchObject({
      status: 'unknown',
      absenceClaimWithheld: true,
      uncertaintyReasons: ['incomplete-window-inventory'],
    });

    const missingEntry = reviewResticOverlappingExclusionWindows(
      baseInput({
        jobs: [job('host-a', 'job-a', 'repo-a')],
        jobWindows: [],
      }),
    );
    expect(missingEntry.sources[0]!.destinations[0]).toMatchObject({
      status: 'unknown',
      absenceClaimWithheld: true,
      jobsMissingWindows: [{ hostId: 'host-a', jobId: 'job-a', id: 'host-a/job-a' }],
      uncertaintyReasons: ['incomplete-window-inventory'],
    });

    const jobIncomplete = reviewResticOverlappingExclusionWindows(
      baseInput({
        jobs: [job('host-a', 'job-a', 'repo-a')],
        jobWindows: [win('host-a', 'job-a', 'repo-a', [], false)],
      }),
    );
    expect(jobIncomplete.sources[0]!.destinations[0]).toMatchObject({
      status: 'unknown',
      absenceClaimWithheld: true,
      jobsMissingWindows: [{ hostId: 'host-a', jobId: 'job-a', id: 'host-a/job-a' }],
      uncertaintyReasons: ['incomplete-window-inventory'],
    });
  });

  it('withholds absence claims when another job has unknown status or missing repository identity', () => {
    const withUnknownJob = reviewResticOverlappingExclusionWindows(
      baseInput({
        jobs: [
          job('host-a', 'job-a', 'repo-a'),
          job('host-a', 'job-unknown', 'repo-a', { status: 'unknown' }),
        ],
        jobWindows: [win('host-a', 'job-a', 'repo-a', [])],
      }),
    );
    expect(withUnknownJob.sources[0]!.destinations[0]).toMatchObject({
      status: 'unknown',
      absenceClaimWithheld: true,
      uncertaintyReasons: ['uncertain-job-coverage'],
    });

    const withUnattributedJob = reviewResticOverlappingExclusionWindows(
      baseInput({
        jobs: [job('host-a', 'job-a', 'repo-a'), job('host-a', 'job-unattributed', undefined)],
        jobWindows: [win('host-a', 'job-a', 'repo-a', [])],
      }),
    );
    expect(withUnattributedJob.jobsMissingRepositoryId).toBe(1);
    expect(withUnattributedJob.sources[0]!.destinations[0]).toMatchObject({
      status: 'unknown',
      absenceClaimWithheld: true,
      uncertaintyReasons: ['missing-repository-metadata'],
    });
  });

  it('rejects malformed intervals, duplicate job window entries, and limit violations', () => {
    expect(() =>
      reviewResticOverlappingExclusionWindows(
        baseInput({ planningInterval: { startMs: 50, endMs: 50 } }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      reviewResticOverlappingExclusionWindows(
        baseInput({ planningInterval: { startMs: -1, endMs: 50 } }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      reviewResticOverlappingExclusionWindows(
        baseInput({
          jobWindows: [win('host-a', 'job-a', 'repo-a', [{ startMs: 40, endMs: 20 }])],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      reviewResticOverlappingExclusionWindows(
        baseInput({
          jobWindows: [win('host-a', 'job-a', 'repo-a', []), win('host-a', 'job-a', 'repo-a', [])],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      reviewResticOverlappingExclusionWindows(
        baseInput({
          jobWindows: [
            win(
              'host-a',
              'job-a',
              'repo-a',
              Array.from({ length: 1001 }, (_, i) => ({ startMs: i * 2, endMs: i * 2 + 1 })),
            ),
          ],
        }),
      ),
    ).toThrow('invalid normalized input');
  });

  it('reports model_inferred limitations without claiming missed backups or RPO breaches', () => {
    const report = reviewResticOverlappingExclusionWindows(baseInput());
    expect(report.agentId).toBe('recovery-guard');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.limitations.some((line) => line.includes('model_inferred'))).toBe(true);
    expect(report.limitations.some((line) => line.includes('No cron strings'))).toBe(true);
  });
});
