import { describe, expect, it } from 'vitest';
import {
  BORG_PRUNE_PREFIX_OVERLAP_VERSION,
  reviewBorgPrunePrefixOverlap,
  type BorgPrunePrefixRevision,
} from '../src/borg-prune-prefix-overlap.js';

const revision = (overrides: Partial<BorgPrunePrefixRevision> = {}): BorgPrunePrefixRevision => ({
  inventoryComplete: true,
  archives: [],
  jobs: [],
  ...overrides,
});

const archive = (repositoryId: string, archiveName: string, ownerJobIds: string[]) => ({
  repositoryId,
  archiveName,
  ownerJobIds,
  ownershipKnown: true,
});

const job = (
  jobId: string,
  repositoryId: string,
  prefix: string,
  prefixKind: 'literal' | 'pattern' | 'unknown' = 'literal',
) => ({
  jobId,
  repositoryId,
  prefix,
  prefixKind,
});

const review = (base: BorgPrunePrefixRevision, head: BorgPrunePrefixRevision) =>
  reviewBorgPrunePrefixOverlap({ base, head });

describe('reviewBorgPrunePrefixOverlap', () => {
  it('reports only an actually newly selected archive owned by another job', () => {
    const report = review(
      revision({
        archives: [
          archive('repo-opaque', 'db-daily', ['job-db']),
          archive('repo-opaque', 'db-x', ['job-db']),
        ],
        jobs: [job('job-prune', 'repo-opaque', 'db-daily-')],
      }),
      revision({
        archives: [
          archive('repo-opaque', 'db-daily', ['job-db']),
          archive('repo-opaque', 'db-x', ['job-db']),
        ],
        jobs: [job('job-prune', 'repo-opaque', 'db')],
      }),
    );

    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.assessments).toEqual([
      expect.objectContaining({
        jobId: 'job-prune',
        repositoryId: 'repo-opaque',
        status: 'newly-includes-foreign-archives',
        newlyIncludedForeignArchiveCount: 2,
      }),
    ]);
  });

  it('does not mistake overlapping prefixes for a matching foreign archive', () => {
    const report = review(
      revision({
        archives: [archive('repo-a', 'daily-db', ['job-prune'])],
        jobs: [job('job-prune', 'repo-a', 'daily-')],
      }),
      revision({
        archives: [archive('repo-a', 'daily-db', ['job-prune'])],
        jobs: [job('job-prune', 'repo-a', 'daily-d')],
      }),
    );
    expect(report.assessments[0]?.status).toBe('unchanged');
    expect(report.assessments[0]?.newlyIncludedForeignArchiveCount).toBe(0);
  });

  it('isolates identical prefixes in separate repositories', () => {
    const report = review(
      revision({
        archives: [archive('repo-a', 'daily-1', ['owner'])],
        jobs: [job('pruner', 'repo-b', 'daily')],
      }),
      revision({
        archives: [archive('repo-a', 'daily-1', ['owner'])],
        jobs: [job('pruner', 'repo-b', 'daily-')],
      }),
    );
    expect(report.assessments[0]?.status).toBe('unchanged');
  });

  it('treats an archive shared with the pruning job as intentional ownership', () => {
    const report = review(
      revision({
        archives: [archive('repo-a', 'daily-1', ['pruner', 'owner'])],
        jobs: [job('pruner', 'repo-a', 'daily')],
      }),
      revision({
        archives: [archive('repo-a', 'daily-1', ['pruner', 'owner'])],
        jobs: [job('pruner', 'repo-a', 'daily-')],
      }),
    );
    expect(report.assessments[0]?.status).toBe('unchanged');
  });

  it('keeps unsupported patterns, unknown ownership, and incomplete inventories inconclusive', () => {
    const base = revision({
      archives: [archive('repo-a', 'daily-1', ['owner'])],
      jobs: [job('pruner', 'repo-a', 'daily')],
    });
    const unsupported = review(
      base,
      revision({
        archives: [archive('repo-a', 'daily-1', ['owner'])],
        jobs: [job('pruner', 'repo-a', 'daily*', 'pattern')],
      }),
    );
    expect(unsupported.assessments[0]?.status).toBe('inconclusive');
    expect(unsupported.assessments[0]?.uncertaintyReasons).toContain('unsupported-prefix-pattern');

    const unknown = review(
      base,
      revision({
        archives: [{ ...archive('repo-a', 'daily-1', []), ownershipKnown: false }],
        jobs: [job('pruner', 'repo-a', 'daily-')],
      }),
    );
    expect(unknown.assessments[0]?.status).toBe('inconclusive');
    expect(unknown.assessments[0]?.uncertaintyReasons).toContain('unknown-ownership');

    const incomplete = review(
      base,
      revision({
        inventoryComplete: false,
        archives: [archive('repo-a', 'daily-1', ['owner'])],
        jobs: [job('pruner', 'repo-a', 'daily-')],
      }),
    );
    expect(incomplete.assessments[0]?.status).toBe('inconclusive');
    expect(incomplete.assessments[0]?.uncertaintyReasons).toContain('incomplete-inventory');
  });

  it('reports stable prior overlap separately and bounds counts', () => {
    const report = review(
      revision({
        archives: [archive('repo-a', 'daily-1', ['owner'])],
        jobs: [job('pruner', 'repo-a', 'daily')],
      }),
      revision({
        archives: [archive('repo-a', 'daily-1', ['owner'])],
        jobs: [job('pruner', 'repo-a', 'daily')],
      }),
    );
    expect(report.checkerVersion).toBe(BORG_PRUNE_PREFIX_OVERLAP_VERSION);
    expect(report.assessments[0]).toMatchObject({
      status: 'stable-foreign-overlap',
      newlyIncludedForeignArchiveCount: 0,
      priorForeignArchiveCount: 1,
      evidenceLevel: 'model_inferred',
    });
    expect(JSON.stringify(report)).not.toContain('daily-1');
  });
});
