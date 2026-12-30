import { describe, expect, it } from 'vitest';
import { assembleTestpilotHeadEvidence } from '../src/testpilot-head-evidence.js';

const head = 'a'.repeat(40);
const binding = { installationId: 1, repositoryId: 2, repository: 'org/repo', head };
const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 2 }] }];
const run = {
  id: 3,
  appId: 4,
  name: 'ci',
  headSha: head,
  status: 'completed' as const,
  conclusion: 'failure',
};
const inventory = { installationId: 1, repositoryId: 2, headSha: head, runs: [run] };
const coverage = { binding, reports: [] };

async function assemble(runs: readonly unknown[], base = inventory) {
  return assembleTestpilotHeadEvidence(binding, changes, {
    checks: async () => ({ ...base, runs }) as typeof inventory,
    coverage: async () => coverage,
  });
}

describe('TestPilot check inventory integrity', () => {
  it.each([
    ['identical duplicate IDs', [run, { ...run }]],
    ['conflicting duplicate IDs', [run, { ...run, name: 'other' }]],
    ['incomplete rows', [undefined]],
    ['sparse rows', new Array(1)],
    ['inconsistent completion status', [{ ...run, status: 'pending' }]],
  ])('marks %s unavailable while retaining coverage', async (_name, runs) => {
    const result = await assemble(runs);
    expect(result.checks).toEqual({ status: 'unavailable', reason: 'invalid_data' });
    expect(result.coverage.status).toBe('available');
  });

  it('rejects inventories larger than the head-check client limit', async () => {
    const runs = Array.from({ length: 1001 }, (_, index) => ({ ...run, id: index + 1 }));
    const result = await assemble(runs);
    expect(result.checks).toEqual({ status: 'unavailable', reason: 'invalid_data' });
    expect(result.coverage.status).toBe('available');
  });

  it('keeps a valid empty inventory available', async () => {
    const result = await assemble([]);
    expect(result.checks).toEqual({ status: 'available', runs: [] });
  });

  it('accepts names up to 255 Unicode code points', async () => {
    const result = await assemble([{ ...run, name: '😀'.repeat(200) }]);
    expect(result.checks.status).toBe('available');
  });

  it.each([
    ['name', { ...run, name: 'ci\0test' }],
    ['conclusion', { ...run, conclusion: 'fail\0ure' }],
  ])('rejects NUL in the check %s', async (_field, invalidRun) => {
    const result = await assemble([invalidRun]);
    expect(result.checks).toEqual({ status: 'unavailable', reason: 'invalid_data' });
  });

  it('retains pending and failed runs without treating check success as line coverage', async () => {
    const result = await assemble([
      { ...run, status: 'pending', conclusion: null },
      { ...run, id: 5, status: 'completed', conclusion: 'failure' },
      { ...run, id: 6, status: 'completed', conclusion: 'success' },
    ]);
    expect(result.checks.status).toBe('available');
    expect(result.coverage.status).toBe('available');
    if (result.coverage.status !== 'available') throw Error('coverage unavailable');
    expect(result.coverage.summary).toEqual({ changedLines: 2, coveredLines: 0 });
    expect(result.coverage.files[0]?.ranges).toEqual([
      { start: 1, end: 2, kind: 'unknown', testIds: [] },
    ]);
  });

  it('preserves binding mismatch for a different repository or head', async () => {
    const repository = await assemble([], { ...inventory, repositoryId: 9 });
    const otherHead = await assemble([{ ...run, headSha: 'b'.repeat(40) }]);
    expect(repository.checks).toEqual({ status: 'unavailable', reason: 'binding_mismatch' });
    expect(otherHead.checks).toEqual({ status: 'unavailable', reason: 'binding_mismatch' });
  });
});
