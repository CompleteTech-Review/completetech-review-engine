import { describe, expect, it } from 'vitest';
import {
  BACKUP_EXCLUSION_COVERAGE_VERSION,
  reviewBackupExclusionCoverage,
  type BackupExclusionCoverageInput,
  type RequiredSourcePath,
  type ResticExclusionEntry,
  type ResticJobObservation,
  type ResticJobStatus,
} from '../src/backup-exclusion-coverage.js';

const source = (hostId: string, path: string): RequiredSourcePath => ({ hostId, path });

const literal = (path: string): ResticExclusionEntry => ({ kind: 'literal', path });
const unresolved = (): ResticExclusionEntry => ({ kind: 'unresolved' });

const job = (
  hostId: string,
  jobId: string,
  status: ResticJobStatus,
  includes: readonly string[],
  excludes: readonly ResticExclusionEntry[] = [],
): ResticJobObservation => ({ hostId, jobId, status, includes, excludes });

const run = (input: BackupExclusionCoverageInput) => reviewBackupExclusionCoverage(input);

describe('reviewBackupExclusionCoverage', () => {
  it('classifies covered, excluded, disabled-only, and absent sources when inventory is complete', () => {
    const report = run({
      inventoryComplete: true,
      requiredSources: [
        source('web-1', '/srv/app'),
        source('web-1', '/srv/cache'),
        source('web-1', '/srv/legacy'),
        source('web-1', '/srv/audit'),
      ],
      jobs: [
        job('web-1', 'nightly', 'enabled', ['/srv/app', '/srv/cache'], [literal('/srv/cache')]),
        job('web-1', 'legacy-job', 'disabled', ['/srv/legacy']),
      ],
    });

    expect(report.checkerVersion).toBe(BACKUP_EXCLUSION_COVERAGE_VERSION);
    expect(report.agentId).toBe('recovery-guard');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.inventoryComplete).toBe(true);
    expect(report.conflicts).toEqual([]);
    expect(report.limitations.join(' ')).toMatch(/no files were read/i);
    expect(report.limitations.join(' ')).toMatch(/no backups were executed/i);
    expect(report.limitations.join(' ')).toMatch(/recoverability/i);

    const byPath = new Map(report.sources.map((entry) => [entry.path, entry]));
    expect(byPath.get('/srv/app')).toMatchObject({
      status: 'covered',
      coveringJobs: [{ hostId: 'web-1', jobId: 'nightly', id: 'web-1/nightly' }],
      excludedJobs: [],
      disabledJobs: [],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
    expect(byPath.get('/srv/cache')).toMatchObject({
      status: 'excluded',
      coveringJobs: [],
      excludedJobs: [{ hostId: 'web-1', jobId: 'nightly', id: 'web-1/nightly' }],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
    expect(byPath.get('/srv/legacy')).toMatchObject({
      status: 'disabled-only',
      coveringJobs: [],
      disabledJobs: [{ hostId: 'web-1', jobId: 'legacy-job', id: 'web-1/legacy-job' }],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
    expect(byPath.get('/srv/audit')).toMatchObject({
      status: 'absent',
      coveringJobs: [],
      excludedJobs: [],
      disabledJobs: [],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
  });

  it('uses path segment boundaries so neighboring prefixes do not match includes or excludes', () => {
    const report = run({
      inventoryComplete: true,
      requiredSources: [source('host-1', '/srv/app'), source('host-1', '/srv/app-data')],
      jobs: [
        job('host-1', 'app-only', 'enabled', ['/srv/app'], [literal('/srv/app-tmp')]),
        job('host-1', 'prefix-trap', 'enabled', ['/srv/app-data'], [literal('/srv/app')]),
      ],
    });

    const byPath = new Map(report.sources.map((entry) => [entry.path, entry]));
    expect(byPath.get('/srv/app')).toMatchObject({
      status: 'covered',
      coveringJobs: [{ id: 'host-1/app-only' }],
      excludedJobs: [],
    });
    expect(byPath.get('/srv/app-data')).toMatchObject({
      status: 'covered',
      coveringJobs: [{ id: 'host-1/prefix-trap' }],
      excludedJobs: [],
    });
  });

  it('detects when a literal exclusion removes a required subtree inside an included parent', () => {
    const report = run({
      inventoryComplete: true,
      requiredSources: [
        source('db-1', '/var/lib/postgres'),
        source('db-1', '/var/lib/postgres/wal'),
      ],
      jobs: [job('db-1', 'base', 'enabled', ['/var/lib'], [literal('/var/lib/postgres/wal')])],
    });

    const byPath = new Map(report.sources.map((entry) => [entry.path, entry]));
    expect(byPath.get('/var/lib/postgres')).toMatchObject({
      status: 'excluded',
      coveringJobs: [],
      excludedJobs: [{ id: 'db-1/base' }],
      uncertaintyReasons: [],
    });
    expect(byPath.get('/var/lib/postgres/wal')).toMatchObject({
      status: 'excluded',
      coveringJobs: [],
      excludedJobs: [{ id: 'db-1/base' }],
      uncertaintyReasons: [],
    });
  });

  it('handles overlapping jobs so an exclusion in one job does not hide coverage by an alternate job', () => {
    const report = run({
      inventoryComplete: true,
      requiredSources: [source('host-1', '/srv/data'), source('host-1', '/srv/data/wal')],
      jobs: [
        job('host-1', 'general', 'enabled', ['/srv'], [literal('/srv/data/wal')]),
        job('host-1', 'wal-dedicated', 'enabled', ['/srv/data/wal']),
      ],
    });

    const byPath = new Map(report.sources.map((entry) => [entry.path, entry]));
    expect(byPath.get('/srv/data')).toMatchObject({
      status: 'excluded',
      coveringJobs: [],
      excludedJobs: [{ id: 'host-1/general' }],
    });
    expect(byPath.get('/srv/data/wal')).toMatchObject({
      status: 'covered',
      coveringJobs: [{ id: 'host-1/wal-dedicated' }],
      excludedJobs: [{ id: 'host-1/general' }],
      uncertaintyReasons: [],
    });
  });

  it('isolates jobs strictly by caller-supplied host identity', () => {
    const report = run({
      inventoryComplete: true,
      requiredSources: [source('host-a', '/srv/data'), source('host-b', '/srv/data')],
      jobs: [
        job('host-a', 'backup', 'enabled', ['/srv/data']),
        job('host-b', 'backup', 'disabled', ['/srv/data']),
      ],
    });

    expect(report.conflicts).toEqual([]);
    const byHost = new Map(report.sources.map((entry) => [entry.hostId, entry]));
    expect(byHost.get('host-a')).toMatchObject({
      status: 'covered',
      coveringJobs: [{ hostId: 'host-a', jobId: 'backup', id: 'host-a/backup' }],
    });
    expect(byHost.get('host-b')).toMatchObject({
      status: 'disabled-only',
      coveringJobs: [],
      disabledJobs: [{ hostId: 'host-b', jobId: 'backup', id: 'host-b/backup' }],
    });
  });

  it('reports unresolved exclusion patterns as uncertainty unless an alternate job covers the source', () => {
    const report = run({
      inventoryComplete: true,
      requiredSources: [source('host-1', '/srv/uncertain'), source('host-1', '/srv/safe')],
      jobs: [
        job('host-1', 'with-glob', 'enabled', ['/srv/uncertain', '/srv/safe'], [unresolved()]),
        job('host-1', 'clean', 'enabled', ['/srv/safe']),
      ],
    });

    const byPath = new Map(report.sources.map((entry) => [entry.path, entry]));
    expect(byPath.get('/srv/uncertain')).toMatchObject({
      status: 'unknown',
      coveringJobs: [],
      unknownJobs: [{ id: 'host-1/with-glob' }],
      uncertaintyReasons: ['unresolved-exclusion-pattern'],
    });
    expect(byPath.get('/srv/safe')).toMatchObject({
      status: 'covered',
      coveringJobs: [{ id: 'host-1/clean' }],
      unknownJobs: [{ id: 'host-1/with-glob' }],
      uncertaintyReasons: [],
    });
  });

  it('reports unknown job status and incomplete inventory as uncertainty where they affect a decision', () => {
    const report = run({
      inventoryComplete: false,
      requiredSources: [
        source('host-1', '/srv/covered'),
        source('host-1', '/srv/unknown-status'),
        source('host-1', '/srv/missing'),
      ],
      jobs: [
        job('host-1', 'ok', 'enabled', ['/srv/covered']),
        job('host-1', 'maybe', 'unknown', ['/srv/unknown-status']),
        job('host-1', 'off', 'disabled', ['/srv/missing']),
      ],
    });

    const byPath = new Map(report.sources.map((entry) => [entry.path, entry]));
    expect(byPath.get('/srv/covered')).toMatchObject({
      status: 'covered',
      uncertaintyReasons: [],
    });
    expect(byPath.get('/srv/unknown-status')).toMatchObject({
      status: 'unknown',
      unknownJobs: [{ id: 'host-1/maybe' }],
      uncertaintyReasons: ['incomplete-inventory', 'unknown-job-status'],
    });
    expect(byPath.get('/srv/missing')).toMatchObject({
      status: 'unknown',
      disabledJobs: [{ id: 'host-1/off' }],
      uncertaintyReasons: ['incomplete-inventory'],
    });
  });

  it('does not treat unresolved exclusions on a disabled job as uncertainty', () => {
    const report = run({
      inventoryComplete: true,
      requiredSources: [source('host-1', '/srv/app')],
      jobs: [job('host-1', 'old', 'disabled', ['/srv/app'], [unresolved()])],
    });

    expect(report.sources[0]).toMatchObject({
      status: 'disabled-only',
      disabledJobs: [{ id: 'host-1/old' }],
      unknownJobs: [],
      uncertaintyReasons: [],
    });
  });

  it('reports conflicting duplicate job identities without picking a winner', () => {
    const report = run({
      inventoryComplete: true,
      requiredSources: [source('host-1', '/srv/app'), source('host-1', '/srv/other')],
      jobs: [
        job('host-1', 'daily', 'enabled', ['/srv/app']),
        job('host-1', 'daily', 'disabled', ['/srv/app'], [literal('/srv/app/tmp')]),
      ],
    });

    expect(report.conflicts).toEqual([
      {
        id: 'host-1/daily',
        hostId: 'host-1',
        jobId: 'daily',
        reasons: ['excludes-mismatch', 'status-mismatch'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    const byPath = new Map(report.sources.map((entry) => [entry.path, entry]));
    expect(byPath.get('/srv/app')).toMatchObject({
      status: 'unknown',
      coveringJobs: [],
      conflictingJobs: [{ id: 'host-1/daily' }],
      uncertaintyReasons: ['conflicting-job-identity'],
    });
    expect(byPath.get('/srv/other')).toMatchObject({
      status: 'absent',
      conflictingJobs: [],
      uncertaintyReasons: [],
    });
  });

  it('rejects malformed, unnormalized, duplicate, oversized, or secret-bearing inputs without echoing values', () => {
    const secret = 'RESTIC_PASSWORD=supersecretvalue';
    expect(() =>
      run({
        inventoryComplete: true,
        requiredSources: [source(secret, '/srv/app')],
        jobs: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        inventoryComplete: true,
        requiredSources: [source('host-1', '/srv/app/*.log')],
        jobs: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        inventoryComplete: true,
        requiredSources: [source('host-1', '/srv/app/')],
        jobs: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        inventoryComplete: true,
        requiredSources: [source('host-1', '/srv/../etc')],
        jobs: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        inventoryComplete: true,
        requiredSources: [source('host-1', '/srv/app'), source('host-1', '/srv/app')],
        jobs: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        inventoryComplete: true,
        requiredSources: Array.from({ length: 1001 }, (_, i) => source('host-1', `/srv/p-${i}`)),
        jobs: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    const extra = {
      inventoryComplete: true,
      requiredSources: [{ hostId: 'host-1', path: '/srv/app', note: secret }],
      jobs: [{ ...job('host-1', 'daily', 'enabled', ['/srv/app']), password: secret }],
    } as unknown as BackupExclusionCoverageInput;
    expect(JSON.stringify(run(extra))).not.toContain(secret);
  });

  it('is deterministic and does not mutate input', () => {
    const input: BackupExclusionCoverageInput = {
      inventoryComplete: true,
      requiredSources: [source('z-host', '/b'), source('a-host', '/a')],
      jobs: [job('z-host', 'j2', 'enabled', ['/b']), job('a-host', 'j1', 'enabled', ['/a'])],
    };
    const snapshot = structuredClone(input);
    const first = run(input);
    const second = run(input);

    expect(first).toEqual(second);
    expect(input).toEqual(snapshot);
    expect(first.sources.map((s) => `${s.hostId}:${s.path}`)).toEqual(['a-host:/a', 'z-host:/b']);
  });
});
