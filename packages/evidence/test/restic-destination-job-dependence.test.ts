import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { reviewResticDestinationJobDependence } from '../src/restic-destination-job-dependence.js';

const job = (
  hostId: string,
  jobId: string,
  repositoryId: string | undefined,
  includes = ['/data/app'],
  status: 'enabled' | 'disabled' | 'unknown' = 'enabled',
  excludes: ({ kind: 'literal'; path: string } | { kind: 'unresolved' })[] = [],
) => ({
  hostId,
  jobId,
  ...(repositoryId === undefined ? {} : { repositoryId }),
  status,
  includes,
  excludes,
});
const review = (
  jobs: ReturnType<typeof job>[],
  inventoryComplete = true,
  requiredSources = [{ hostId: 'host-a', path: '/data/app' }],
  requiredRepositoryIds = ['repo-a'],
) =>
  reviewResticDestinationJobDependence({
    inventoryComplete,
    requiredSources,
    requiredRepositoryIds,
    jobs,
  });

describe('reviewResticDestinationJobDependence', () => {
  it('deduplicates repeated include paths and groups separate paths by host, job, and destination', () => {
    const report = review(
      [
        job('host-a', 'nightly', 'repo-a', ['/data', '/data']),
        job('host-a', 'nightly', 'repo-b', ['/data']),
        job('host-b', 'nightly', 'repo-a', ['/data']),
      ],
      true,
      [
        { hostId: 'host-a', path: '/data/app' },
        { hostId: 'host-a', path: '/data/logs' },
        { hostId: 'host-b', path: '/data/app' },
      ],
      ['repo-a', 'repo-b'],
    );
    expect(report.dependences).toHaveLength(5);
    expect(
      report.dependences.every((entry) => entry.classification === 'proven-unique-witness'),
    ).toBe(true);
    expect(
      report.dependences.map(({ hostId, path, repositoryId, jobId }) => [
        hostId,
        path,
        repositoryId,
        jobId,
      ]),
    ).toContainEqual(['host-b', '/data/app', 'repo-a', 'nightly']);
  });

  it('marks a sole confirmed job uncertain when another covering alternative is unresolved', () => {
    const report = review([
      job('host-a', 'confirmed', 'repo-a'),
      job('host-a', 'maybe-pattern', 'repo-a', ['/data'], 'enabled', [{ kind: 'unresolved' }]),
      job('host-a', 'maybe-status', 'repo-a', ['/data'], 'unknown'),
    ]);
    expect(report.dependences).toMatchObject([
      {
        jobId: 'confirmed',
        classification: 'single-confirmed-with-unresolved-alternatives',
        uncertaintyReasons: ['unknown-alternative-job', 'unresolved-alternative-pattern'],
      },
    ]);
  });

  it('does not call disabled or fully excluded alternatives unresolved', () => {
    const report = review([
      job('host-a', 'confirmed', 'repo-a'),
      job('host-a', 'off', 'repo-a', ['/data'], 'disabled'),
      job('host-a', 'excluded', 'repo-a', ['/data'], 'enabled', [
        { kind: 'literal', path: '/data/app' },
      ]),
    ]);
    expect(report.dependences[0]?.classification).toBe('proven-unique-witness');
  });

  it('omits dependence when independent confirmed jobs cover the same source and destination', () => {
    expect(
      review([job('host-a', 'first', 'repo-a'), job('host-a', 'second', 'repo-a')]).dependences,
    ).toEqual([]);
  });

  it('keeps incomplete inventory and missing destination metadata explicit', () => {
    expect(review([job('host-a', 'confirmed', 'repo-a')], false).dependences[0]).toMatchObject({
      classification: 'single-confirmed-with-unresolved-alternatives',
      uncertaintyReasons: ['incomplete-inventory'],
    });
    expect(
      review([
        job('host-a', 'confirmed', 'repo-a'),
        job('host-a', 'unknown-destination', undefined),
      ]).dependences[0],
    ).toMatchObject({
      classification: 'single-confirmed-with-unresolved-alternatives',
      uncertaintyReasons: ['missing-destination-metadata'],
    });
  });
});

describe('restic destination job dependence corpus v1', () => {
  it('scores host, source, job, and destination labels and reports uncertainty separately', () => {
    const path = fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/restic-destination-job-dependence-v1/corpus.json',
        import.meta.url,
      ),
    );
    const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
      version: number;
      cases: Array<{
        id: string;
        inventoryComplete: boolean;
        requiredSources: { hostId: string; path: string }[];
        requiredRepositoryIds: string[];
        jobs: ReturnType<typeof job>[];
        expected: Array<{
          hostId: string;
          path: string;
          jobId: string;
          repositoryId: string;
          classification: string;
          uncertaintyReasons: string[];
        }>;
      }>;
    };
    expect(corpus.version).toBe(1);
    const expected: string[] = [];
    const actual: string[] = [];
    let expectedUncertain = 0;
    let actualUncertain = 0;
    for (const item of corpus.cases) {
      const report = reviewResticDestinationJobDependence({
        inventoryComplete: item.inventoryComplete,
        requiredSources: item.requiredSources,
        requiredRepositoryIds: item.requiredRepositoryIds,
        jobs: item.jobs,
      });
      const labelKey = (entry: {
        hostId: string;
        path: string;
        jobId: string;
        repositoryId: string;
      }) => JSON.stringify([entry.hostId, entry.path, entry.jobId, entry.repositoryId]);
      expect(
        report.dependences.map((entry) => ({
          hostId: entry.hostId,
          path: entry.path,
          jobId: entry.jobId,
          repositoryId: entry.repositoryId,
          classification: entry.classification,
          uncertaintyReasons: entry.uncertaintyReasons,
        })),
        item.id,
      ).toEqual(item.expected);
      expected.push(...item.expected.map(labelKey));
      actual.push(...report.dependences.map(labelKey));
      expectedUncertain += item.expected.filter(
        (entry) => entry.uncertaintyReasons.length > 0,
      ).length;
      actualUncertain += report.dependences.filter(
        (entry) => entry.uncertaintyReasons.length > 0,
      ).length;
    }
    const tp = actual.filter((entry) => expected.includes(entry)).length;
    const fp = actual.length - tp;
    const misses = expected.length - tp;
    expect({ tp, fp, misses, precision: tp / (tp + fp), recall: tp / (tp + misses) }).toEqual({
      tp: 4,
      fp: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect({ expectedUncertain, actualUncertain }).toEqual({
      expectedUncertain: 1,
      actualUncertain: 1,
    });
  });
});
