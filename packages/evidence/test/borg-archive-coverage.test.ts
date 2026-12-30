import { describe, expect, it } from 'vitest';
import { reviewBorgArchiveCoverage } from '../src/borg-archive-coverage.js';

const required = (repository: string, minimumRetainedCount = 2) => ({
  repository,
  series: 'daily',
  archiveSelector: 'daily-*',
  interval: 'day' as const,
  minimumRetainedCount,
});

const job = (
  repository: string,
  retainedCount: number,
  line: number,
  archiveSelector = 'daily-*',
  selectorKind: 'exact' | 'pattern' | 'unknown' = 'exact',
) => ({
  repository,
  series: 'daily',
  archiveSelector,
  selectorKind,
  interval: 'day' as const,
  retainedCount,
  source: { file: 'borgmatic.yaml', line },
});

describe('reviewBorgArchiveCoverage', () => {
  it('binds same named series to their exact repositories and selector', () => {
    const report = reviewBorgArchiveCoverage({
      inventoryComplete: true,
      requiredSeries: [required('repo-a'), required('repo-b')],
      jobs: [job('repo-a', 2, 4), job('repo-b', 1, 8)],
    });
    expect(report.assessments.map(({ repository, status }) => [repository, status])).toEqual([
      ['repo-a', 'covered'],
      ['repo-b', 'insufficient'],
    ]);
  });

  it('accepts equality at the minimum and retains source attribution', () => {
    const report = reviewBorgArchiveCoverage({
      inventoryComplete: true,
      requiredSeries: [required('repo-a', 3)],
      jobs: [job('repo-a', 3, 12)],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'covered',
      declaredRetainedCount: 3,
      minimumRetainedCount: 3,
      sources: [{ file: 'borgmatic.yaml', line: 12 }],
      evidenceLevel: 'model_inferred',
    });
  });

  it('keeps unsupported selectors, missing scope and incomplete inventory uncertain', () => {
    const report = reviewBorgArchiveCoverage({
      inventoryComplete: false,
      requiredSeries: [required('repo-a'), required('repo-b'), required('repo-c')],
      jobs: [job('repo-a', 4, 2, 'daily-*', 'pattern'), job('repo-b', 4, 3, 'other-*')],
    });
    expect(report.assessments).toHaveLength(4);
    expect(report.assessments.every((entry) => entry.status === 'unknown')).toBe(true);
    expect(report.assessments[0]?.uncertaintyReasons).toContain('unsupported-selector');
    expect(report.assessments[1]?.uncertaintyReasons).toContain('missing-matching-job');
    expect(
      report.assessments.every((entry) =>
        entry.uncertaintyReasons.includes('incomplete-inventory'),
      ),
    ).toBe(true);
  });

  it('preserves conflicting observations and repeated records with their source locations', () => {
    const report = reviewBorgArchiveCoverage({
      inventoryComplete: true,
      requiredSeries: [required('repo-a')],
      jobs: [job('repo-a', 2, 5), job('repo-a', 3, 6), job('repo-a', 2, 5)],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['conflicting-job-observations'],
      sources: [
        { file: 'borgmatic.yaml', line: 5 },
        { file: 'borgmatic.yaml', line: 5 },
        { file: 'borgmatic.yaml', line: 6 },
      ],
    });
  });

  it('reports absent coverage only for complete inventory', () => {
    const complete = reviewBorgArchiveCoverage({
      inventoryComplete: true,
      requiredSeries: [required('repo-a')],
      jobs: [],
    });
    const incomplete = reviewBorgArchiveCoverage({
      inventoryComplete: false,
      requiredSeries: [required('repo-a')],
      jobs: [],
    });
    expect(complete.assessments[0]?.status).toBe('absent');
    expect(incomplete.assessments[0]?.status).toBe('unknown');
  });
});
