import { describe, expect, it, vi } from 'vitest';
import { assembleTestpilotHeadEvidence } from '../src/testpilot-head-evidence.js';

const head = 'a'.repeat(40);
const binding = { installationId: 1, repositoryId: 2, repository: 'org/repo', head };
const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 5 }] }];
const inventory = {
  installationId: 1,
  repositoryId: 2,
  headSha: head,
  runs: [
    {
      id: 3,
      appId: 4,
      name: 'ci',
      headSha: head,
      status: 'completed' as const,
      conclusion: 'failure',
    },
  ],
};
const report = (testId: string, lines: string) => ({
  binding: { repository: binding.repository, head },
  testId,
  attribution: 'per-test' as const,
  format: 'lcov' as const,
  provenance: { toolName: 'coverage', toolVersion: '1', tier: 1 as const },
  bytes: Buffer.from(`SF:a.ts\n${lines}\nend_of_record\n`),
});
const coverage = {
  binding,
  reports: [report('a', 'DA:1,1\nDA:2,1\nDA:3,0'), report('b', 'DA:2,1\nDA:3,1')],
};
const sources = () => ({
  checks: vi.fn(async () => inventory),
  coverage: vi.fn(async () => coverage),
});

describe('head evidence', () => {
  it('keeps check conclusions separate from overlapping attribution and unknown ranges', async () => {
    const result = await assembleTestpilotHeadEvidence(binding, changes, sources());
    expect(result.checks).toEqual({ status: 'available', runs: inventory.runs });
    expect(result.coverage.status).toBe('available');
    if (result.coverage.status !== 'available') throw Error('coverage missing');
    expect(result.coverage.files[0]?.ranges).toEqual([
      { start: 1, end: 1, kind: 'covered', testIds: ['a'] },
      { start: 2, end: 2, kind: 'covered', testIds: ['a', 'b'] },
      { start: 3, end: 3, kind: 'covered', testIds: ['b'] },
      { start: 4, end: 5, kind: 'not_instrumented', testIds: [] },
    ]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });
  it('preserves failed checks when coverage is unavailable', async () => {
    const result = await assembleTestpilotHeadEvidence(binding, changes, {
      ...sources(),
      coverage: async () => {
        throw Error('offline');
      },
    });
    expect(result.checks).toEqual({ status: 'available', runs: inventory.runs });
    expect(result.coverage).toEqual({ status: 'unavailable', reason: 'source_unavailable' });
  });
  it('does not infer reproduction from a successful check or empty coverage', async () => {
    const result = await assembleTestpilotHeadEvidence(binding, changes, {
      checks: async () => ({
        ...inventory,
        runs: [{ ...inventory.runs[0]!, conclusion: 'success' }],
      }),
      coverage: async () => ({ binding, reports: [] }),
    });
    expect(result.evidenceLevel).toBe('model_inferred');
    if (result.coverage.status !== 'available') throw Error('coverage missing');
    expect(result.coverage.files[0]?.ranges).toEqual([
      { start: 1, end: 5, kind: 'unknown', testIds: [] },
    ]);
  });
  it('rejects mismatched check and coverage bindings independently', async () => {
    const bad = 'b'.repeat(40);
    const first = await assembleTestpilotHeadEvidence(binding, changes, {
      ...sources(),
      checks: async () => ({ ...inventory, headSha: bad }),
    });
    expect(first.checks).toEqual({ status: 'unavailable', reason: 'binding_mismatch' });
    expect(first.coverage.status).toBe('available');
    const second = await assembleTestpilotHeadEvidence(binding, changes, {
      ...sources(),
      coverage: async () => ({ ...coverage, binding: { ...binding, repositoryId: 9 } }),
    });
    expect(second.coverage).toEqual({ status: 'unavailable', reason: 'binding_mismatch' });
    expect(second.checks.status).toBe('available');
    const third = await assembleTestpilotHeadEvidence(binding, changes, {
      ...sources(),
      checks: async () => ({ ...inventory, runs: [{ ...inventory.runs[0]!, headSha: bad }] }),
    });
    expect(third.checks).toEqual({ status: 'unavailable', reason: 'binding_mismatch' });
  });
  it('checks one coverage binding instead of combining getter results', async () => {
    let reads = 0;
    const result = await assembleTestpilotHeadEvidence(binding, changes, {
      ...sources(),
      coverage: async () => ({
        get binding() {
          reads++;
          return reads === 1 ? { ...binding, repositoryId: 9 } : { ...binding, installationId: 8 };
        },
        reports: coverage.reports,
      }),
    });
    expect(result.coverage).toEqual({ status: 'unavailable', reason: 'binding_mismatch' });
    expect(result.checks).toEqual({ status: 'available', runs: inventory.runs });
    expect(reads).toBe(1);
  });
  it('rejects a stale first report binding and reads the reports only once', async () => {
    let bindingReads = 0;
    let reportsReads = 0;
    const changing = {
      ...report('a', 'DA:1,1'),
      get binding() {
        return ++bindingReads === 1
          ? { repository: binding.repository, head: 'b'.repeat(40) }
          : { repository: binding.repository, head };
      },
    };
    const result = await assembleTestpilotHeadEvidence(binding, changes, {
      ...sources(),
      coverage: async () => ({
        binding,
        get reports() {
          reportsReads++;
          return [changing];
        },
      }),
    });
    expect(result.coverage).toEqual({ status: 'unavailable', reason: 'binding_mismatch' });
    expect(result.checks).toEqual({ status: 'available', runs: inventory.runs });
    expect(bindingReads).toBe(1);
    expect(reportsReads).toBe(1);
  });
  it('rejects invalid admission before calling either source', async () => {
    const input = sources();
    await expect(
      assembleTestpilotHeadEvidence({ ...binding, head: 'bad' }, changes, input),
    ).rejects.toThrow();
    expect(input.checks).not.toHaveBeenCalled();
    expect(input.coverage).not.toHaveBeenCalled();
  });
  it('retains coverage when checks fail and marks missing files unknown', async () => {
    const result = await assembleTestpilotHeadEvidence(
      binding,
      [{ path: 'other.ts', lines: [{ start: 1, end: 2 }] }],
      {
        ...sources(),
        checks: async () => {
          throw Error('offline');
        },
      },
    );
    expect(result.checks).toEqual({ status: 'unavailable', reason: 'source_unavailable' });
    if (result.coverage.status !== 'available') throw Error('coverage missing');
    expect(result.coverage.files[0]?.ranges).toEqual([
      { start: 1, end: 2, kind: 'unknown', testIds: [] },
    ]);
  });
  it('keeps zero hits unknown and rejects mismatched report heads', async () => {
    const only = report('a', 'DA:1,0');
    const result = await assembleTestpilotHeadEvidence(binding, changes, {
      ...sources(),
      coverage: async () => ({ binding, reports: [only] }),
    });
    if (result.coverage.status !== 'available') throw Error('coverage missing');
    expect(result.coverage.files[0]?.ranges).toEqual([
      { start: 1, end: 1, kind: 'unknown', testIds: [] },
      { start: 2, end: 5, kind: 'not_instrumented', testIds: [] },
    ]);
    const stale = { ...only, binding: { ...only.binding, head: 'b'.repeat(40) } };
    const rejected = await assembleTestpilotHeadEvidence(binding, changes, {
      ...sources(),
      coverage: async () => ({ binding, reports: [stale] }),
    });
    expect(rejected.coverage).toEqual({ status: 'unavailable', reason: 'binding_mismatch' });
    expect(rejected.checks.status).toBe('available');
  });
  it('preserves checks when coverage cannot be normalized', async () => {
    const result = await assembleTestpilotHeadEvidence(binding, changes, {
      ...sources(),
      coverage: async () => ({ binding, reports: [report('a', 'not lcov')] }),
    });
    expect(result.coverage).toEqual({ status: 'unavailable', reason: 'invalid_data' });
    expect(result.checks.status).toBe('available');
  });
});
