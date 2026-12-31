import { describe, expect, it } from 'vitest';
import {
  reviewResticConsistencyGroupCoverage,
  type ResticConsistencyGroupCoverageInput,
} from '../src/restic-consistency-group-coverage.js';

const group = (hostId: string, groupId: string, paths: readonly string[]) => ({
  hostId,
  groupId,
  paths,
});
const job = (
  repositoryId: string,
  hostId: string,
  jobId: string,
  includes: readonly string[],
  status: 'enabled' | 'disabled' | 'unknown' = 'enabled',
  excludes: readonly ({ kind: 'literal'; path: string } | { kind: 'unresolved' })[] = [],
) => ({ repositoryId, hostId, jobId, includes, status, excludes });
const input = (
  baseJobs: ResticConsistencyGroupCoverageInput['base']['jobs'],
  headJobs: ResticConsistencyGroupCoverageInput['head']['jobs'],
  overrides: Partial<ResticConsistencyGroupCoverageInput> = {},
): ResticConsistencyGroupCoverageInput => ({
  groups: [group('host-a', 'db', ['/srv/db', '/srv/db/wal'])],
  base: { inventoryComplete: true, jobs: baseJobs },
  head: { inventoryComplete: true, jobs: headJobs },
  ...overrides,
});

describe('reviewResticConsistencyGroupCoverage', () => {
  it('reports loss of shared enabled coverage while both paths remain individually covered', () => {
    const report = reviewResticConsistencyGroupCoverage(
      input(
        [job('repo-a', 'host-a', 'shared', ['/srv'])],
        [
          job('repo-a', 'host-a', 'left', ['/srv/db']),
          job('repo-a', 'host-a', 'right', ['/srv/wal']),
        ],
        { groups: [group('host-a', 'db', ['/srv/db', '/srv/wal'])] },
      ),
    );
    expect(report.findings[0]).toMatchObject({
      status: 'lost-common-coverage',
      destinations: [
        { baseCommonJobs: ['host-a/shared'], headCommonJobs: [], status: 'lost-common-coverage' },
      ],
    });
  });

  it('keeps identical job names on different hosts independent and handles nested paths', () => {
    const report = reviewResticConsistencyGroupCoverage(
      input(
        [job('repo-a', 'host-a', 'same', ['/srv']), job('repo-a', 'host-b', 'same', ['/srv'])],
        [job('repo-a', 'host-a', 'same', ['/srv']), job('repo-a', 'host-b', 'same', ['/srv/db'])],
        { groups: [group('host-a', 'nested', ['/srv/db', '/srv/db/wal'])] },
      ),
    );
    expect(report.comparisons[0]).toMatchObject({
      status: 'unchanged',
      destinations: [{ headCommonJobs: ['host-a/same'] }],
    });
  });

  it('handles overlapping groups independently and retains a redundant shared job', () => {
    const report = reviewResticConsistencyGroupCoverage(
      input(
        [job('repo-a', 'host-a', 'shared', ['/srv'])],
        [
          job('repo-a', 'host-a', 'shared', ['/srv']),
          job('repo-a', 'host-a', 'left', ['/srv/db']),
          job('repo-a', 'host-a', 'right', ['/srv/db/wal']),
        ],
        {
          groups: [
            group('host-a', 'parent', ['/srv/db', '/srv/db/wal']),
            group('host-a', 'overlap', ['/srv/db/wal', '/srv/db/archive']),
          ],
        },
      ),
    );
    expect(report.comparisons.map((entry) => entry.status)).toEqual(['unchanged', 'unchanged']);
    expect(report.comparisons[0]?.destinations[0]?.headCommonJobs).toEqual([
      'host-a/left',
      'host-a/shared',
    ]);
  });

  it('marks unresolved exclusions, disabled coverage and incomplete inventories as unknown', () => {
    const report = reviewResticConsistencyGroupCoverage(
      input(
        [job('repo-a', 'host-a', 'base', ['/srv'])],
        [
          job('repo-a', 'host-a', 'right', ['/srv/wal'], 'disabled'),
          job('repo-a', 'host-a', 'maybe', ['/srv/db'], 'enabled', [{ kind: 'unresolved' }]),
        ],
        { groups: [group('host-a', 'db', ['/srv/db', '/srv/wal'])] },
      ),
    );
    expect(report.comparisons[0]?.status).toBe('unknown');
    expect(report.comparisons[0]?.uncertaintyReasons).toContain('head-coverage-uncertain');
    expect(report.comparisons[0]?.uncertaintyReasons).toContain('head-disabled-jobs');
    expect(report.comparisons[0]?.uncertaintyReasons).toContain(
      'head-unresolved-exclusion-pattern',
    );
    const incomplete = reviewResticConsistencyGroupCoverage(
      input([job('repo-a', 'host-a', 'base', ['/srv'])], [], {
        head: { inventoryComplete: false, jobs: [] },
      }),
    );
    expect(incomplete.comparisons[0]?.uncertaintyReasons).toContain('incomplete-head-inventory');
    const incompleteButIndividuallyCovered = reviewResticConsistencyGroupCoverage(
      input(
        [job('repo-a', 'host-a', 'base', ['/srv'])],
        [
          job('repo-a', 'host-a', 'left', ['/srv/db']),
          job('repo-a', 'host-a', 'right', ['/srv/wal']),
        ],
        {
          groups: [group('host-a', 'db', ['/srv/db', '/srv/wal'])],
          head: {
            inventoryComplete: false,
            jobs: [
              job('repo-a', 'host-a', 'left', ['/srv/db']),
              job('repo-a', 'host-a', 'right', ['/srv/wal']),
            ],
          },
        },
      ),
    );
    expect(incompleteButIndividuallyCovered.comparisons[0]?.status).toBe('unknown');
  });

  it('does not call a move to separate destinations a shared job', () => {
    const report = reviewResticConsistencyGroupCoverage(
      input(
        [job('repo-a', 'host-a', 'shared', ['/srv'])],
        [
          job('repo-a', 'host-a', 'left', ['/srv/db']),
          job('repo-b', 'host-a', 'right', ['/srv/wal']),
        ],
        { groups: [group('host-a', 'db', ['/srv/db', '/srv/wal'])] },
      ),
    );
    expect(report.comparisons[0]?.status).toBe('lost-common-coverage');
  });

  it('rejects malformed groups and is deterministic without mutating inputs', () => {
    const value = input(
      [job('repo-a', 'host-a', 'same', ['/srv'])],
      [job('repo-a', 'host-a', 'same', ['/srv'])],
    );
    const snapshot = structuredClone(value);
    expect(reviewResticConsistencyGroupCoverage(value)).toEqual(
      reviewResticConsistencyGroupCoverage(value),
    );
    expect(value).toEqual(snapshot);
    expect(() =>
      reviewResticConsistencyGroupCoverage({
        ...value,
        groups: [group('host-a', 'bad', ['/srv'])],
      }),
    ).toThrow('invalid normalized input');
  });
});
