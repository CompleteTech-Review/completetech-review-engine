import { describe, expect, it } from 'vitest';
import {
  reviewResticSourceRegressions,
  type ResticSourceRegressionInput,
} from '../src/restic-source-regressions.js';

const source = (hostId: string, path: string) => ({ hostId, path });
const literal = (path: string) => ({ kind: 'literal' as const, path });
const unresolved = { kind: 'unresolved' as const };
const job = (
  hostId: string,
  jobId: string,
  status: 'enabled' | 'disabled' | 'unknown',
  includes: readonly string[],
  excludes: readonly ({ kind: 'literal'; path: string } | { kind: 'unresolved' })[] = [],
) => ({ hostId, jobId, status, includes, excludes });

describe('reviewResticSourceRegressions', () => {
  it('distinguishes exclusion, disabled-only, absent and uncertain regressions while retaining job references', () => {
    const input: ResticSourceRegressionInput = {
      requiredSources: [
        source('host-a', '/srv/excluded'),
        source('host-a', '/srv/disabled'),
        source('host-a', '/srv/absent'),
        source('host-a', '/srv/uncertain'),
      ],
      base: {
        inventoryComplete: true,
        jobs: [job('host-a', 'base', 'enabled', ['/srv'])],
      },
      head: {
        inventoryComplete: true,
        jobs: [
          job('host-a', 'exclude-new', 'enabled', ['/srv/excluded'], [literal('/srv/excluded')]),
          job('host-a', 'off', 'disabled', ['/srv/disabled']),
          job('host-a', 'unresolved', 'enabled', ['/srv/uncertain'], [unresolved]),
        ],
      },
    };

    const report = reviewResticSourceRegressions(input);
    expect(report.regressions.map(({ path, kind }) => [path, kind])).toEqual([
      ['/srv/absent', 'absent'],
      ['/srv/disabled', 'disabled-only'],
      ['/srv/excluded', 'newly-excluded'],
      ['/srv/uncertain', 'uncertain'],
    ]);
    expect(report.regressions.find((entry) => entry.path === '/srv/excluded')).toMatchObject({
      baseCoveringJobs: [{ id: 'host-a/base' }],
      headExcludedJobs: [{ id: 'host-a/exclude-new' }],
      uncertaintyReasons: [],
    });
    expect(report.regressions.find((entry) => entry.path === '/srv/disabled')).toMatchObject({
      headDisabledJobs: [{ id: 'host-a/off' }],
    });
    expect(report.regressions.find((entry) => entry.path === '/srv/uncertain')).toMatchObject({
      headUnknownJobs: [{ id: 'host-a/unresolved' }],
      uncertaintyReasons: ['unresolved-exclusion-pattern'],
    });
  });

  it('keeps host scopes separate and does not report a regression when another enabled job covers the path', () => {
    const report = reviewResticSourceRegressions({
      requiredSources: [source('host-a', '/srv/data'), source('host-b', '/srv/data')],
      base: {
        inventoryComplete: true,
        jobs: [
          job('host-a', 'same', 'enabled', ['/srv/data']),
          job('host-b', 'same', 'enabled', ['/srv/data']),
        ],
      },
      head: {
        inventoryComplete: true,
        jobs: [
          job('host-a', 'same', 'enabled', ['/srv/data'], [literal('/srv/data')]),
          job('host-a', 'alternate', 'enabled', ['/srv/data']),
          job('host-b', 'same', 'enabled', ['/srv/data']),
        ],
      },
    });

    expect(report.regressions).toEqual([]);
  });

  it('does not convert uncertainty from an incomplete head inventory into absence', () => {
    const report = reviewResticSourceRegressions({
      requiredSources: [source('host-a', '/srv/data')],
      base: { inventoryComplete: true, jobs: [job('host-a', 'base', 'enabled', ['/srv/data'])] },
      head: { inventoryComplete: false, jobs: [] },
    });

    expect(report.regressions).toMatchObject([
      { kind: 'uncertain', headStatus: 'unknown', uncertaintyReasons: ['incomplete-inventory'] },
    ]);
  });

  it('is deterministic and does not mutate input', () => {
    const input: ResticSourceRegressionInput = {
      requiredSources: [source('z-host', '/b'), source('a-host', '/a')],
      base: {
        inventoryComplete: true,
        jobs: [job('z-host', 'base', 'enabled', ['/b']), job('a-host', 'base', 'enabled', ['/a'])],
      },
      head: { inventoryComplete: true, jobs: [] },
    };
    const snapshot = structuredClone(input);
    expect(reviewResticSourceRegressions(input)).toEqual(reviewResticSourceRegressions(input));
    expect(input).toEqual(snapshot);
  });
});
