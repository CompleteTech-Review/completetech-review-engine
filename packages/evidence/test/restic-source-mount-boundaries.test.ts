import { describe, expect, it } from 'vitest';
import {
  reviewResticSourceMountBoundaries,
  type ResticMountJob,
} from '../src/restic-source-mount-boundaries.js';

const job = (hostId: string, roots: ResticMountJob['roots'], line = 12): ResticMountJob => ({
  repositoryId: 'repo-main',
  hostId,
  jobId: 'nightly',
  configFile: 'restic.yaml',
  configLine: line,
  oneFileSystem: true,
  roots,
});
const req = (
  hostId: string,
  path: string,
  filesystemId: string | null = 'fs-a',
  requirementId = 'req-data',
) => ({ requirementId, repositoryId: 'repo-main', hostId, jobId: 'nightly', path, filesystemId });
const inv = (...jobs: ResticMountJob[]) => ({ inventoryComplete: true, jobs });

describe('reviewResticSourceMountBoundaries', () => {
  it('detects an unchanged path moved to another filesystem', () => {
    const report = reviewResticSourceMountBoundaries({
      requirements: [req('host-a', '/srv/data/db')],
      base: inv(job('host-a', [{ path: '/srv/data', filesystemId: 'fs-a' }])),
      head: inv(job('host-a', [{ path: '/srv/data', filesystemId: 'fs-b' }], 27)),
    });
    expect(report.findings).toMatchObject([
      {
        status: 'newly-excluded',
        reason: 'filesystem-boundary',
        path: '/srv/data/db',
        configFile: 'restic.yaml',
        configLine: 27,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps coverage when a nested mount is independently included as a second root', () => {
    const report = reviewResticSourceMountBoundaries({
      requirements: [req('host-a', '/srv/data/db')],
      base: inv(
        job('host-a', [
          { path: '/srv', filesystemId: 'fs-root' },
          { path: '/srv/data/db', filesystemId: 'fs-a' },
        ]),
      ),
      head: inv(
        job('host-a', [
          { path: '/srv', filesystemId: 'fs-root' },
          { path: '/srv/data', filesystemId: 'fs-new' },
          { path: '/srv/data/db', filesystemId: 'fs-a' },
        ]),
      ),
    });
    expect(report.findings).toEqual([]);
  });

  it('reports an excluded source when the nearest nested root changes filesystem', () => {
    const report = reviewResticSourceMountBoundaries({
      requirements: [req('host-a', '/srv/data/db')],
      base: inv(job('host-a', [{ path: '/srv', filesystemId: 'fs-a' }])),
      head: inv(
        job('host-a', [
          { path: '/srv', filesystemId: 'fs-a' },
          { path: '/srv/data', filesystemId: 'fs-b' },
        ]),
      ),
    });
    expect(report.findings).toMatchObject([
      {
        status: 'newly-excluded',
        reason: 'filesystem-boundary',
        path: '/srv/data/db',
        configFile: 'restic.yaml',
        configLine: 12,
      },
    ]);
  });

  it('does not treat a masked ancestor as base coverage', () => {
    const report = reviewResticSourceMountBoundaries({
      requirements: [req('host-a', '/srv/data/db')],
      base: inv(
        job('host-a', [
          { path: '/srv', filesystemId: 'fs-a' },
          { path: '/srv/data', filesystemId: 'fs-b' },
        ]),
      ),
      head: inv(
        job('host-a', [
          { path: '/srv', filesystemId: 'fs-c' },
          { path: '/srv/data', filesystemId: 'fs-b' },
        ]),
      ),
    });
    expect(report.findings).toEqual([]);
  });

  it('uses matching base ancestors when a nested root is not one-file-system restricted', () => {
    const report = reviewResticSourceMountBoundaries({
      requirements: [req('host-a', '/srv/data/db')],
      base: inv({
        ...job('host-a', [
          { path: '/srv', filesystemId: 'fs-a' },
          { path: '/srv/data', filesystemId: 'fs-b' },
        ]),
        oneFileSystem: false,
      }),
      head: inv(
        job('host-a', [
          { path: '/srv', filesystemId: 'fs-a' },
          { path: '/srv/data', filesystemId: 'fs-b' },
        ]),
      ),
    });
    expect(report.findings).toMatchObject([
      { status: 'newly-excluded', reason: 'filesystem-boundary', path: '/srv/data/db' },
    ]);
  });

  it('treats a containing base root as coverage across filesystems when one-file-system is disabled', () => {
    const report = reviewResticSourceMountBoundaries({
      requirements: [req('host-a', '/srv/data/db', 'fs-data')],
      base: inv({
        ...job('host-a', [{ path: '/srv', filesystemId: 'fs-root' }]),
        oneFileSystem: false,
      }),
      head: inv(job('host-a', [{ path: '/srv', filesystemId: 'fs-root' }])),
    });
    expect(report.findings).toMatchObject([
      { status: 'newly-excluded', reason: 'filesystem-boundary', path: '/srv/data/db' },
    ]);
  });

  it('uses path segment boundaries for sibling paths', () => {
    const report = reviewResticSourceMountBoundaries({
      requirements: [req('host-a', '/srv/database')],
      base: inv(job('host-a', [{ path: '/srv/data', filesystemId: 'fs-a' }])),
      head: inv(job('host-a', [{ path: '/srv/data', filesystemId: 'fs-b' }])),
    });
    expect(report.findings).toEqual([]);
  });

  it('reports incomplete filesystem identities as unknown', () => {
    const report = reviewResticSourceMountBoundaries({
      requirements: [req('host-a', '/srv/data/db')],
      base: inv(job('host-a', [{ path: '/srv/data', filesystemId: 'fs-a' }])),
      head: inv(job('host-a', [{ path: '/srv/data', filesystemId: null }])),
    });
    expect(report.findings).toMatchObject([
      { status: 'unknown', reason: 'incomplete-mount-information' },
    ]);
  });

  it('reports an unresolved requirement identity as unknown when a base root contains it', () => {
    const report = reviewResticSourceMountBoundaries({
      requirements: [req('host-a', '/srv/data/db', null)],
      base: inv(job('host-a', [{ path: '/srv/data', filesystemId: 'fs-a' }])),
      head: inv(job('host-a', [{ path: '/srv/data', filesystemId: 'fs-b' }], 27)),
    });
    expect(report.findings).toMatchObject([
      { status: 'unknown', reason: 'incomplete-mount-information', path: '/srv/data/db' },
    ]);
  });

  it('reports a containing base root with an unresolved identity as unknown', () => {
    const report = reviewResticSourceMountBoundaries({
      requirements: [req('host-a', '/srv/data/db')],
      base: inv(job('host-a', [{ path: '/srv/data', filesystemId: null }])),
      head: inv(job('host-a', [{ path: '/srv/data', filesystemId: 'fs-b' }], 27)),
    });
    expect(report.findings).toMatchObject([
      { status: 'unknown', reason: 'incomplete-mount-information', path: '/srv/data/db' },
    ]);
  });

  it('isolates repositories, hosts, and jobs when paths are identical', () => {
    const report = reviewResticSourceMountBoundaries({
      requirements: [req('host-a', '/srv/data'), req('host-b', '/srv/data', 'fs-b')],
      base: inv(
        job('host-a', [{ path: '/srv/data', filesystemId: 'fs-a' }]),
        job('host-b', [{ path: '/srv/data', filesystemId: 'fs-b' }]),
      ),
      head: inv(
        job('host-a', [{ path: '/srv/data', filesystemId: 'fs-c' }]),
        job('host-b', [{ path: '/srv/data', filesystemId: 'fs-b' }]),
      ),
    });
    expect(report.findings.map((f) => f.hostId)).toEqual(['host-a']);
  });

  it('rejects duplicate requirements and malformed normalized paths without echoing values', () => {
    const requirement = req('host-a', '/srv/data');
    expect(() =>
      reviewResticSourceMountBoundaries({
        requirements: [requirement, requirement],
        base: inv(),
        head: inv(),
      }),
    ).toThrow(/^invalid normalized input$/);
    expect(() =>
      reviewResticSourceMountBoundaries({
        requirements: [req('host-a', '/srv/data-old/../data')],
        base: inv(),
        head: inv(),
      }),
    ).toThrow(/^invalid normalized input$/);
  });

  it('reports equal unresolved requirement and base identities as unknown', () => {
    const report = reviewResticSourceMountBoundaries({
      requirements: [req('host-a', '/srv/data/db', null)],
      base: inv(job('host-a', [{ path: '/srv/data', filesystemId: null }])),
      head: inv(job('host-a', [{ path: '/srv/data', filesystemId: 'fs-b' }])),
    });
    expect(report.findings).toMatchObject([
      { status: 'unknown', reason: 'incomplete-mount-information', path: '/srv/data/db' },
    ]);
  });
});
