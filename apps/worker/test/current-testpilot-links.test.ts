import { describe, expect, it, vi } from 'vitest';
import type { TestCoverageReport } from '@ctr/evidence';
import { assembleCurrentTestpilotLinks } from '../src/current-testpilot-links.js';
import type { TestpilotCheckLinks } from '../src/testpilot-check-attribution.js';
import type { TestpilotPullRequestBinding } from '../src/testpilot-current-head.js';

const head = 'a'.repeat(40);
const binding: TestpilotPullRequestBinding = {
  installationId: 1,
  repositoryId: 2,
  repository: 'org/repo',
  pullRequestNumber: 3,
  head,
};
const changed = [{ path: 'src/a.ts', lines: [{ start: 1, end: 2 }] }];
const report: TestCoverageReport = {
  binding: { repository: binding.repository, head },
  testId: 'suite:test',
  attribution: 'per-test',
  format: 'lcov',
  provenance: { toolName: 'coverage', toolVersion: '1', tier: 1 },
  bytes: new TextEncoder().encode('SF:src/a.ts\nDA:1,1\nend_of_record'),
};
const sources = (inventoryAvailable = true) => ({
  checks: async () => {
    if (!inventoryAvailable) throw new Error('unavailable');
    return {
      installationId: 1,
      repositoryId: 2,
      headSha: head,
      runs: [
        {
          id: 10,
          appId: 7,
          name: 'test',
          headSha: head,
          status: 'completed' as const,
          conclusion: 'success',
        },
        {
          id: 11,
          appId: 8,
          name: 'test',
          headSha: head,
          status: 'completed' as const,
          conclusion: 'failure',
        },
      ],
    };
  },
  coverage: async () => ({ binding, reports: [report] }),
});
const links = (overrides: Partial<TestpilotCheckLinks> = {}): TestpilotCheckLinks => ({
  binding,
  links: [{ testId: 'suite:test', checkRunId: 11, appId: 8 }],
  ...overrides,
});
const run = (reader = vi.fn(async () => binding), linkReader = vi.fn(async () => links())) =>
  assembleCurrentTestpilotLinks(binding, changed, sources(), reader, linkReader);

describe('assembleCurrentTestpilotLinks', () => {
  it('withholds a push during link reading and skips the reader after initially withheld evidence', async () => {
    let resolveLinks!: (value: TestpilotCheckLinks) => void;
    const pendingLinks = new Promise<TestpilotCheckLinks>((resolve) => (resolveLinks = resolve));
    const readCurrentHead = vi
      .fn()
      .mockResolvedValueOnce(binding)
      .mockResolvedValueOnce(binding)
      .mockResolvedValueOnce({ ...binding, head: 'b'.repeat(40) });
    const readLinks = vi.fn(() => pendingLinks);
    const pending = run(readCurrentHead, readLinks);
    await vi.waitFor(() => expect(readLinks).toHaveBeenCalledOnce());
    resolveLinks(links());
    await expect(pending).resolves.toMatchObject({ status: 'withheld', reason: 'head_moved' });

    const skippedReader = vi.fn();
    const skipped = run(
      vi.fn().mockResolvedValue({ ...binding, head: 'b'.repeat(40) }),
      skippedReader,
    );
    await expect(skipped).resolves.toMatchObject({ status: 'withheld' });
    expect(skippedReader).not.toHaveBeenCalled();
  });

  it('withholds a changed PR identity even when its SHA is identical', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(binding)
      .mockResolvedValueOnce(binding)
      .mockResolvedValueOnce({ ...binding, pullRequestNumber: 4 });
    await expect(run(read)).resolves.toMatchObject({
      status: 'withheld',
      reason: 'identity_mismatch',
    });
  });

  it('rejects stale links and joins same-name checks by run and app identity', async () => {
    const stale = await run(
      vi.fn(async () => binding),
      vi.fn(async () => links({ binding: { ...binding, head: 'b'.repeat(40) } })),
    );
    expect(stale).toMatchObject({
      checkAttribution: { status: 'unavailable', reason: 'binding_mismatch' },
    });
    const joined = await run();
    expect(joined).toMatchObject({
      checkAttribution: { status: 'available' },
      evidenceLevel: 'model_inferred',
    });
    if (joined.status !== 'current') throw new Error('expected current evidence');
    if (joined.coverage.status !== 'available') throw new Error('expected coverage');
    expect(joined.coverage.files[0]?.ranges[0]?.checks).toEqual([
      { testId: 'suite:test', checkRunId: 11, appId: 8, conclusion: 'failure' },
    ]);
  });

  it('keeps coverage when inventory or link reading is unavailable', async () => {
    const noInventory = await assembleCurrentTestpilotLinks(
      binding,
      changed,
      sources(false),
      vi.fn(async () => binding),
      vi.fn(async () => links()),
    );
    expect(noInventory).toMatchObject({
      checkAttribution: { status: 'unavailable', reason: 'check_inventory_unavailable' },
    });
    if (noInventory.status !== 'current') throw new Error('expected current evidence');
    expect(noInventory.coverage.status).toBe('available');

    const noLinks = await run(
      vi.fn(async () => binding),
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    expect(noLinks).toMatchObject({
      checkAttribution: { status: 'unavailable', reason: 'links_unavailable' },
    });
    if (noLinks.status !== 'current') throw new Error('expected current evidence');
    expect(noLinks.coverage.status).toBe('available');
    expect(noLinks.evidenceLevel).toBe('model_inferred');
  });
});
