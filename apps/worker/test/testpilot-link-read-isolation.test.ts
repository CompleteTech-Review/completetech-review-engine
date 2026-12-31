import { describe, expect, it, vi } from 'vitest';
import {
  assembleCurrentTestpilotLinks,
  type TestpilotCheckLinkReader,
} from '../src/current-testpilot-links.js';
import type {
  TestpilotCurrentHeadReader,
  TestpilotPullRequestBinding,
} from '../src/testpilot-current-head.js';
import type { TestpilotSources } from '../src/testpilot-head-evidence.js';

const original = {
  installationId: 1,
  repositoryId: 2,
  repository: 'org/repo',
  pullRequestNumber: 3,
  head: 'a'.repeat(40),
};
const moved = { ...original, head: 'b'.repeat(40) };
const changes = [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }];
const passing = { testId: 'suite:test', checkRunId: 10, appId: 7 };
const failing = { testId: 'suite:test', checkRunId: 11, appId: 8 };

function sources(binding: TestpilotPullRequestBinding): TestpilotSources {
  const { installationId, repositoryId, head: headSha } = binding;
  const run = { name: 'unit', headSha, status: 'completed' as const };
  return {
    checks: async () => ({
      installationId,
      repositoryId,
      headSha,
      runs: [
        { ...run, id: 10, appId: 7, conclusion: 'success' },
        { ...run, id: 11, appId: 8, conclusion: 'failure' },
      ],
    }),
    coverage: async () => ({
      binding,
      reports: [
        {
          binding,
          testId: 'suite:test',
          attribution: 'per-test',
          format: 'lcov',
          provenance: { toolName: 'coverage', toolVersion: '1', tier: 1 },
          bytes: Buffer.from('SF:src/a.ts\nDA:1,1\nend_of_record'),
        },
      ],
    }),
  };
}

function assemble(
  readLinks: TestpilotCheckLinkReader,
  finalRead: TestpilotCurrentHeadReader,
  binding = original,
) {
  const readHead = vi
    .fn(() => finalRead())
    .mockResolvedValueOnce(binding)
    .mockResolvedValueOnce(binding);
  return assembleCurrentTestpilotLinks(binding, changes, sources(binding), readHead, readLinks);
}

describe('TestPilot link read isolation', () => {
  it.each([
    ['identity_mismatch', { ...moved, pullRequestNumber: 4 }],
    ['head_moved', moved],
  ] as const)('compares against the original request on %s', async (reason, observed) => {
    const readLinks = vi.fn(async (request: TestpilotPullRequestBinding) => {
      Object.assign(request, observed);
      return { binding: original, links: [passing] };
    });
    const result = await assemble(readLinks, async () => observed);
    expect(readLinks).toHaveBeenCalledOnce();
    expect(result).toStrictEqual({
      status: 'withheld',
      binding: original,
      reason,
      evidenceLevel: 'model_inferred',
    });
  });

  it('reads the final head once and keeps the admitted binding private', async () => {
    const head = vi.fn().mockReturnValueOnce(original.head).mockReturnValue(moved.head);
    const result = await assemble(
      async (request) => {
        Object.assign(request, moved, { pullRequestNumber: 4 });
        return { binding: original, links: [passing] };
      },
      async () => ({
        ...original,
        get head(): string {
          return head();
        },
      }),
    );
    expect(head).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ status: 'current', binding: original });
  });

  it('isolates overlapping heads when the reader reuses its binding, array and rows', async () => {
    const row = { ...failing };
    const shared = { binding: { ...original }, links: [row] };
    const readLinks = vi.fn(async () => shared);
    let finish!: (value: TestpilotPullRequestBinding) => void;
    const pending = new Promise<TestpilotPullRequestBinding>((resolve) => (finish = resolve));
    const finalRead = vi.fn(() => pending);
    const first = assemble(readLinks, finalRead);
    await vi.waitFor(() => expect(finalRead).toHaveBeenCalledOnce());

    shared.binding.head = moved.head;
    Object.assign(row, passing);
    shared.links.splice(0, 1, { ...passing });
    const second = await assemble(readLinks, async () => moved, moved);
    finish(original);

    expect(readLinks.mock.calls).toEqual([[original], [moved]]);
    for (const [result, binding, check] of [
      [await first, original, { ...failing, conclusion: 'failure' }],
      [second, moved, { ...passing, conclusion: 'success' }],
    ] as const) {
      expect(result).toMatchObject({
        status: 'current',
        binding,
        evidenceLevel: 'model_inferred',
        checkAttribution: { status: 'available' },
        coverage: { files: [{ ranges: [{ testIds: ['suite:test'], checks: [check] }] }] },
      });
    }
  });

  it('does not admit stale links repaired during the final observation', async () => {
    const binding = { ...moved };
    const result = await assemble(
      async () => ({ binding, links: [passing] }),
      async () => {
        binding.head = original.head;
        return original;
      },
    );
    expect(result).toMatchObject({
      status: 'current',
      checkAttribution: { status: 'unavailable', reason: 'binding_mismatch' },
      coverage: { files: [{ ranges: [{ testIds: ['suite:test'], checks: [] }] }] },
    });
  });

  it.each([
    [
      'read',
      async () => {
        throw new Error('link reader detail');
      },
    ],
    [
      'snapshot',
      async () => ({
        binding: original,
        get links(): never {
          throw new Error('link reader detail');
        },
      }),
    ],
  ] as const)('keeps coverage and inventory when the link %s fails', async (_, readLinks) => {
    const finalRead = vi.fn(async () => original);
    const result = await assemble(readLinks, finalRead);
    expect(finalRead).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      status: 'current',
      binding: original,
      evidenceLevel: 'model_inferred',
      checks: { status: 'available', runs: [{ id: 10 }, { id: 11 }] },
      coverage: {
        status: 'available',
        summary: { changedLines: 1, coveredLines: 1 },
        files: [{ ranges: [{ kind: 'covered', testIds: ['suite:test'], checks: [] }] }],
      },
      checkAttribution: { status: 'unavailable', reason: 'links_unavailable' },
    });
    expect(JSON.stringify(result)).not.toContain('link reader detail');
  });

  it.each([
    [
      'head_check_unavailable',
      async () => {
        throw new Error('head reader detail');
      },
    ],
    ['invalid_observation', async () => ({ ...original, pullRequestNumber: 0 })],
    [
      'invalid_observation',
      async () => ({
        ...original,
        get head(): string {
          throw new Error('observation detail');
        },
      }),
    ],
  ] as const)('withholds all evidence on final %s', async (reason, finalRead) => {
    const readLinks = vi.fn(async () => ({ binding: original, links: [passing] }));
    const result = await assemble(readLinks, finalRead);
    expect(readLinks).toHaveBeenCalledOnce();
    expect(result).toStrictEqual({
      status: 'withheld',
      binding: original,
      reason,
      evidenceLevel: 'model_inferred',
    });
  });
});
