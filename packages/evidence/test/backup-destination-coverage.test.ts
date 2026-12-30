import { describe, expect, it } from 'vitest';
import {
  BACKUP_DESTINATION_COVERAGE_VERSION,
  reviewBackupDestinationCoverage,
  type BackupDestinationCoverageInput,
  type ResticDestinationJobObservation,
} from '../src/backup-destination-coverage.js';

const job = (
  repositoryId: string | undefined,
  jobId: string,
  status: ResticDestinationJobObservation['status'],
  includes: readonly string[],
  excludes: ResticDestinationJobObservation['excludes'] = [],
): ResticDestinationJobObservation => ({
  ...(repositoryId === undefined ? {} : { repositoryId }),
  hostId: 'db-1',
  jobId,
  status,
  includes,
  excludes,
});

const input = (
  overrides: Partial<BackupDestinationCoverageInput> = {},
): BackupDestinationCoverageInput => ({
  inventoryComplete: true,
  requiredSources: [{ hostId: 'db-1', path: '/var/lib/postgres' }],
  requiredRepositoryIds: ['repo-a', 'repo-b'],
  jobs: [],
  ...overrides,
});

describe('reviewBackupDestinationCoverage', () => {
  it('finds coverage somewhere and identifies a specifically required destination that excludes it', () => {
    const report = reviewBackupDestinationCoverage(
      input({
        jobs: [
          job('repo-a', 'nightly-a', 'enabled', ['/var/lib']),
          job(
            'repo-b',
            'nightly-b',
            'enabled',
            ['/var/lib'],
            [{ kind: 'literal', path: '/var/lib/postgres' }],
          ),
        ],
      }),
    );
    expect(report.checkerVersion).toBe(BACKUP_DESTINATION_COVERAGE_VERSION);
    expect(report.sources[0]).toMatchObject({
      status: 'covered',
      coveredSomewhere: true,
      missingRequiredRepositories: ['repo-b'],
      destinations: [
        { repositoryId: 'repo-a', status: 'covered' },
        { repositoryId: 'repo-b', status: 'excluded' },
      ],
    });
  });

  it('treats multiple schedules targeting one repository as one destination', () => {
    const report = reviewBackupDestinationCoverage(
      input({
        requiredRepositoryIds: ['repo-a'],
        jobs: [
          job('repo-a', 'nightly', 'enabled', ['/var/lib']),
          job('repo-a', 'hourly', 'enabled', ['/var/lib']),
        ],
      }),
    );
    expect(report.sources[0]?.destinations).toHaveLength(1);
    expect(report.sources[0]?.missingRequiredRepositories).toEqual([]);
  });

  it('preserves disabled, unknown, and absent destination states', () => {
    const report = reviewBackupDestinationCoverage(
      input({
        jobs: [
          job('repo-a', 'off', 'disabled', ['/var/lib']),
          job('repo-b', 'maybe', 'unknown', ['/var/lib']),
        ],
      }),
    );
    expect(report.sources[0]).toMatchObject({ status: 'unknown', coveredSomewhere: false });
    expect(report.sources[0]?.destinations.map((entry) => entry.status)).toEqual([
      'disabled-only',
      'unknown',
    ]);
  });

  it('marks missing destination metadata and incomplete inventory as uncertainty', () => {
    const report = reviewBackupDestinationCoverage(
      input({
        inventoryComplete: false,
        jobs: [job(undefined, 'unattributed', 'enabled', ['/var/lib'])],
      }),
    );
    expect(report.jobsMissingRepositoryId).toBe(1);
    expect(report.sources[0]).toMatchObject({
      status: 'unknown',
      coveredSomewhere: false,
      missingRequiredRepositories: ['repo-a', 'repo-b'],
      missingRepositoryMetadataMayAffectCoverage: true,
      destinations: [{ status: 'unknown' }, { status: 'unknown' }],
    });
  });

  it('bounds destination comparisons and rejects invalid identity values without echoing them', () => {
    expect(() =>
      reviewBackupDestinationCoverage(
        input({
          requiredSources: Array.from({ length: 101 }, (_, i) => ({
            hostId: 'db-1',
            path: `/data/${i}`,
          })),
          requiredRepositoryIds: Array.from({ length: 100 }, (_, i) => `repo-${i}`),
        }),
      ),
    ).toThrow(/^invalid normalized input$/);
    const secret = 'https://user:password@example.invalid/repo';
    expect(() =>
      reviewBackupDestinationCoverage(input({ requiredRepositoryIds: [secret] })),
    ).toThrow(/^invalid normalized input$/);
  });

  it('validates unattributed jobs and bounds their path references too', () => {
    expect(() =>
      reviewBackupDestinationCoverage(
        input({ jobs: [job(undefined, 'bad', 'enabled', ['/var/lib/*.db'])] }),
      ),
    ).toThrow(/^invalid normalized input$/);
    expect(() =>
      reviewBackupDestinationCoverage(
        input({
          requiredRepositoryIds: ['repo-a'],
          jobs: Array.from({ length: 11 }, (_, i) =>
            job(undefined, `job-${i}`, 'enabled', Array(1000).fill(`/data/${i}`)),
          ),
        }),
      ),
    ).toThrow(/^invalid normalized input$/);
  });

  it('does not retain job fields beyond normalized evidence or mutate input', () => {
    const supplied = input({
      jobs: [
        {
          ...job('repo-a', 'daily', 'enabled', ['/var/lib']),
          token: 'never-retain-this',
        } as ResticDestinationJobObservation,
      ],
    });
    const before = structuredClone(supplied);
    const report = reviewBackupDestinationCoverage(supplied);
    expect(JSON.stringify(report)).not.toContain('never-retain-this');
    expect(supplied).toEqual(before);
  });
});
