import { describe, expect, it } from 'vitest';
import { RESTIC_FILTER_GROUP_ALIGNMENT_VERSION } from '../src/restic-filter-group-alignment.js';
import {
  RESTIC_POLICY_HOST_REACH_VERSION,
  reviewResticPolicyHostReach,
  type ResticBackupJob,
  type ResticHostReachPolicy,
  type ResticPolicyHostReachInput,
} from '../src/restic-policy-host-reach.js';

const jobSource = { file: 'backup/jobs.yaml', line: 10 };
const policySource = { file: 'backup/policy.yaml', line: 4 };

const job = (jobId: string, overrides: Partial<ResticBackupJob> = {}): ResticBackupJob => ({
  repository: 'repo-a',
  jobId,
  recordedHost: 'host-a',
  sourceSelectable: true,
  path: '/srv/data',
  tags: ['daily', 'db'],
  source: jobSource,
  ...overrides,
});

const policy = (
  policyId: string,
  overrides: Partial<ResticHostReachPolicy> = {},
): ResticHostReachPolicy => ({
  repository: 'repo-a',
  policyId,
  revision: 'rev-1',
  groupId: 'group-a',
  retentionCount: 2,
  filters: {
    host: { values: ['host-a'], semantics: 'any-exact' },
    path: { values: ['/srv/data'], semantics: 'any-exact' },
  },
  source: policySource,
  ...overrides,
});

const run = (input: ResticPolicyHostReachInput) => reviewResticPolicyHostReach(input);

describe('reviewResticPolicyHostReach', () => {
  it('reports lost-host-coverage when a changed host override escapes an explicit host filter', () => {
    const report = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db')],
        policies: [policy('keep-daily')],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { recordedHost: 'host-b' })],
        policies: [policy('keep-daily', { revision: 'rev-2' })],
      },
    });

    expect(report.checkerVersion).toBe(RESTIC_POLICY_HOST_REACH_VERSION);
    expect(report.alignmentCheckerVersion).toBe(RESTIC_FILTER_GROUP_ALIGNMENT_VERSION);
    expect(report.agentId).toBe('recovery-guard');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.assessments).toEqual([
      {
        repository: 'repo-a',
        jobId: 'job-db',
        path: '/srv/data',
        baseRecordedHost: 'host-a',
        headRecordedHost: 'host-b',
        hostChanged: true,
        baseStatus: 'covered',
        headStatus: 'host-excluded',
        baseCoveringPolicies: [
          { repository: 'repo-a', policyId: 'keep-daily', revision: 'rev-1', groupId: 'group-a' },
        ],
        headCoveringPolicies: [],
        headHostExcludingPolicies: [
          { repository: 'repo-a', policyId: 'keep-daily', revision: 'rev-2', groupId: 'group-a' },
        ],
        headUnresolvedPolicies: [],
        uncertaintyReasons: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      kind: 'lost-host-coverage',
      repository: 'repo-a',
      jobId: 'job-db',
      hostChanged: true,
      evidenceLevel: 'model_inferred',
    });
    expect(report.limitations.join(' ')).toMatch(/do not predict snapshot deletion/i);
  });

  it('keeps coverage on a host rename with a matching policy update', () => {
    const report = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { recordedHost: 'host-old' })],
        policies: [
          policy('keep-daily', {
            filters: { host: { values: ['host-old'], semantics: 'any-exact' } },
          }),
        ],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { recordedHost: 'host-new' })],
        policies: [
          policy('keep-daily', {
            revision: 'rev-2',
            filters: { host: { values: ['host-new'], semantics: 'any-exact' } },
          }),
        ],
      },
    });

    expect(report.assessments[0]).toMatchObject({
      hostChanged: true,
      baseStatus: 'covered',
      headStatus: 'covered',
      headHostExcludingPolicies: [],
    });
    expect(report.findings).toEqual([]);
  });

  it('isolates identical paths from two hosts using stable caller-supplied job IDs', () => {
    const report = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [
          job('job-alpha', { recordedHost: 'host-a', path: '/srv/data' }),
          job('job-beta', { recordedHost: 'host-b', path: '/srv/data' }),
        ],
        policies: [
          policy('keep-both', {
            filters: {
              host: { values: ['host-a', 'host-b'], semantics: 'any-exact' },
              path: { values: ['/srv/data'], semantics: 'any-exact' },
            },
          }),
        ],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [
          job('job-alpha', { recordedHost: 'host-a', path: '/srv/data' }),
          job('job-beta', { recordedHost: 'host-b', path: '/srv/data' }),
        ],
        policies: [
          policy('keep-both', {
            revision: 'rev-2',
            filters: {
              host: { values: ['host-a'], semantics: 'any-exact' },
              path: { values: ['/srv/data'], semantics: 'any-exact' },
            },
          }),
        ],
      },
    });

    expect(report.assessments.map((item) => [item.jobId, item.headStatus])).toEqual([
      ['job-alpha', 'covered'],
      ['job-beta', 'host-excluded'],
    ]);
    expect(report.findings.map((item) => item.jobId)).toEqual(['job-beta']);
  });

  it('reconciles coverage across multiple alternative matching policies', () => {
    const coveredByAlt = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db')],
        policies: [policy('keep-primary')],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { recordedHost: 'host-b' })],
        policies: [
          policy('keep-primary', { revision: 'rev-2' }),
          policy('keep-secondary', {
            filters: { host: { values: ['host-b'], semantics: 'any-exact' } },
          }),
        ],
      },
    });

    expect(coveredByAlt.assessments[0]).toMatchObject({
      headStatus: 'covered',
      headCoveringPolicies: [
        { repository: 'repo-a', policyId: 'keep-secondary', revision: 'rev-1', groupId: 'group-a' },
      ],
      headHostExcludingPolicies: [
        { repository: 'repo-a', policyId: 'keep-primary', revision: 'rev-2', groupId: 'group-a' },
      ],
    });
    expect(coveredByAlt.findings).toEqual([]);
  });

  it('keeps disjoint repositories isolated', () => {
    const report = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { repository: 'repo-a' })],
        policies: [policy('keep-a', { repository: 'repo-a' })],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { repository: 'repo-a' })],
        policies: [policy('keep-b', { repository: 'repo-b' })],
      },
    });

    expect(report.assessments[0]).toMatchObject({
      repository: 'repo-a',
      baseStatus: 'covered',
      headStatus: 'no-matching-policy',
      headHostExcludingPolicies: [],
    });
    expect(report.findings).toEqual([]);
  });

  it('treats policies without a host filter as unrestricted on host', () => {
    const report = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { recordedHost: 'host-a' })],
        policies: [
          policy('keep-all-hosts', {
            filters: { path: { values: ['/srv/data'], semantics: 'any-exact' } },
          }),
        ],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { recordedHost: 'host-renamed' })],
        policies: [
          policy('keep-all-hosts', {
            revision: 'rev-2',
            filters: { path: { values: ['/srv/data'], semantics: 'any-exact' } },
          }),
        ],
      },
    });

    expect(report.assessments[0]).toMatchObject({
      hostChanged: true,
      baseStatus: 'covered',
      headStatus: 'covered',
    });
    expect(report.findings).toEqual([]);

    const emptyFilter = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { recordedHost: 'host-a' })],
        policies: [policy('keep-everything', { filters: {} })],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { recordedHost: 'host-z' })],
        policies: [policy('keep-everything', { revision: 'rev-2', filters: {} })],
      },
    });
    expect(emptyFilter.assessments[0]?.headStatus).toBe('covered');
    expect(emptyFilter.findings).toEqual([]);
  });

  it('differentiates explicit host exclusion from unknown host, incomplete policy inventory, and unresolved filters', () => {
    const unknownHost = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db')],
        policies: [policy('keep-daily')],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { recordedHost: null })],
        policies: [policy('keep-daily', { revision: 'rev-2' })],
      },
    });
    expect(unknownHost.assessments[0]).toMatchObject({
      headStatus: 'unknown-host',
      uncertaintyReasons: ['unknown-host-metadata'],
    });
    expect(unknownHost.findings[0]?.kind).toBe('unknown-host-metadata');

    const incompleteInventory = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db')],
        policies: [policy('keep-daily')],
      },
      head: {
        policyInventoryComplete: false,
        backupJobs: [job('job-db', { recordedHost: 'host-b' })],
        policies: [policy('keep-daily', { revision: 'rev-2' })],
      },
    });
    expect(incompleteInventory.assessments[0]).toMatchObject({
      headStatus: 'incomplete-policy-inventory',
      uncertaintyReasons: ['incomplete-policy-inventory'],
    });
    expect(incompleteInventory.findings[0]?.kind).toBe('incomplete-policy-inventory');

    const unresolvedFilter = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db')],
        policies: [policy('keep-daily')],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { recordedHost: 'host-b' })],
        policies: [
          policy('keep-daily', { revision: 'rev-2' }),
          policy('keep-unknown', {
            filters: { tags: { values: ['daily'], semantics: 'unknown' } },
          }),
        ],
      },
    });
    expect(unresolvedFilter.assessments[0]).toMatchObject({
      headStatus: 'unresolved-filter',
      uncertaintyReasons: ['unresolved-filter'],
    });
    expect(unresolvedFilter.findings[0]?.kind).toBe('unresolved-filter');
  });

  it('does not flag non-host exclusions or unselectable sources as lost-host-coverage', () => {
    const nonHost = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db')],
        policies: [policy('keep-daily')],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { path: '/srv/other' })],
        policies: [policy('keep-daily', { revision: 'rev-2' })],
      },
    });
    expect(nonHost.assessments[0]?.headStatus).toBe('non-host-excluded');
    expect(nonHost.findings).toEqual([]);

    const notSelectable = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db')],
        policies: [policy('keep-daily')],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [job('job-db', { recordedHost: 'host-b', sourceSelectable: false })],
        policies: [policy('keep-daily', { revision: 'rev-2' })],
      },
    });
    expect(notSelectable.assessments[0]?.headStatus).toBe('source-not-selectable');
    expect(notSelectable.findings).toEqual([]);
  });

  it('produces deterministic output regardless of input ordering', () => {
    const first = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [
          job('job-b', { recordedHost: 'host-b', tags: ['z', 'a'] }),
          job('job-a', { recordedHost: 'host-a', tags: ['b', 'a'] }),
        ],
        policies: [
          policy('p-2', { filters: { host: { values: ['host-b'], semantics: 'any-exact' } } }),
          policy('p-1', { filters: { host: { values: ['host-a'], semantics: 'any-exact' } } }),
        ],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [
          job('job-b', { recordedHost: 'host-c', tags: ['a', 'z'] }),
          job('job-a', { recordedHost: 'host-a', tags: ['a', 'b'] }),
        ],
        policies: [
          policy('p-1', { filters: { host: { values: ['host-a'], semantics: 'any-exact' } } }),
          policy('p-2', { filters: { host: { values: ['host-b'], semantics: 'any-exact' } } }),
        ],
      },
    });
    const second = run({
      base: {
        policyInventoryComplete: true,
        backupJobs: [
          job('job-a', { recordedHost: 'host-a', tags: ['a', 'b'] }),
          job('job-b', { recordedHost: 'host-b', tags: ['a', 'z'] }),
        ],
        policies: [
          policy('p-1', { filters: { host: { values: ['host-a'], semantics: 'any-exact' } } }),
          policy('p-2', { filters: { host: { values: ['host-b'], semantics: 'any-exact' } } }),
        ],
      },
      head: {
        policyInventoryComplete: true,
        backupJobs: [
          job('job-a', { recordedHost: 'host-a', tags: ['b', 'a'] }),
          job('job-b', { recordedHost: 'host-c', tags: ['z', 'a'] }),
        ],
        policies: [
          policy('p-2', { filters: { host: { values: ['host-b'], semantics: 'any-exact' } } }),
          policy('p-1', { filters: { host: { values: ['host-a'], semantics: 'any-exact' } } }),
        ],
      },
    });

    expect(first).toEqual(second);
  });

  it('rejects duplicate job IDs, duplicate policies, and malformed input generically', () => {
    expect(() =>
      run({
        base: {
          policyInventoryComplete: true,
          backupJobs: [job('dup'), job('dup')],
          policies: [],
        },
        head: { policyInventoryComplete: true, backupJobs: [], policies: [] },
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        base: {
          policyInventoryComplete: true,
          backupJobs: [],
          policies: [policy('dup'), policy('dup')],
        },
        head: { policyInventoryComplete: true, backupJobs: [], policies: [] },
      }),
    ).toThrow(/^invalid normalized input$/);
  });
});
