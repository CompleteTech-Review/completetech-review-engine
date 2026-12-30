import { describe, expect, it, vi } from 'vitest';
import {
  createOpenPrSweep,
  type OpenPrSweepPorts,
  type SweepHead,
  type SweepInstallation,
} from '../src/open-pr-sweep.js';

const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };

describe('open PR sweep reader consistency', () => {
  it.each([
    ['installationPage'],
    ['repositoryPage'],
    ['openHeadPage'],
    ['installationPage', 'repositoryPage'],
    ['installationPage', 'openHeadPage'],
    ['repositoryPage', 'openHeadPage'],
  ])('rejects partial paged inventory (%s) without mixing readers', async (...present) => {
    const installationPage = vi.fn(async () => ({ installations: [installation], next: null }));
    const repositoryPage = vi.fn(async () => ({
      installationId: installation.installationId,
      repositories: [{ repositoryId: 'repo-a' }],
      next: null,
    }));
    const openHeadPage = vi.fn(async () => ({ repositoryId: 'repo-a', heads: [], next: null }));
    const legacyInstallations = vi.fn(async function* () {
      yield installation;
    });
    const legacyOpenHeads = vi.fn(async function* () {
      yield { repositoryId: 'legacy-repo', pullNumber: 1, headSha: 'a'.repeat(40) };
    });
    const enqueue = vi.fn(async () => 'admitted' as const);
    const readers = { installationPage, repositoryPage, openHeadPage };
    const ports = {
      ...Object.fromEntries(Object.entries(readers).filter(([name]) => present.includes(name))),
      installations: legacyInstallations,
      openHeads: legacyOpenHeads,
      enqueue,
    } as unknown as OpenPrSweepPorts;

    expect(await createOpenPrSweep(ports).run()).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(installationPage).not.toHaveBeenCalled();
    expect(repositoryPage).not.toHaveBeenCalled();
    expect(openHeadPage).not.toHaveBeenCalled();
    expect(legacyInstallations).not.toHaveBeenCalled();
    expect(legacyOpenHeads).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('keeps complete paged readers together across repositories and recovers on a later run', async () => {
    const repositories = ['repo-a', 'repo-b'];
    let fail = true;
    const installationPage = vi.fn(async () => ({ installations: [installation], next: null }));
    const repositoryPage = vi.fn(async () => ({
      installationId: installation.installationId,
      repositories: repositories.map((repositoryId) => ({ repositoryId })),
      next: null,
    }));
    const openHeadPage = vi.fn(
      async (_i: SweepInstallation, repositoryId: string, after: string | null) => {
        if (repositoryId === 'repo-a' && after === null)
          return { repositoryId, heads: [], next: 'empty-page-followup' };
        if (repositoryId === 'repo-a' && after === 'empty-page-followup' && fail)
          throw new Error('temporary page failure');
        const pullNumber = repositoryId === 'repo-a' ? 11 : 22;
        return {
          repositoryId,
          heads: [{ pullNumber, headSha: (repositoryId === 'repo-a' ? 'a' : 'b').repeat(40) }],
          next: null,
        };
      },
    );
    const legacyInstallations = vi.fn(async function* () {
      yield installation;
    });
    const legacyOpenHeads = vi.fn(async function* () {
      yield { repositoryId: 'legacy-repo', pullNumber: 99, headSha: 'c'.repeat(40) };
    });
    const enqueued: SweepHead[] = [];
    const enqueue = vi.fn(async (_i: SweepInstallation, head: SweepHead) => {
      enqueued.push(head);
      return 'admitted' as const;
    });
    const sweep = createOpenPrSweep({
      installationPage,
      repositoryPage,
      openHeadPage,
      installations: legacyInstallations,
      openHeads: legacyOpenHeads,
      enqueue,
    });

    expect(await sweep.run()).toEqual({ admitted: 1, reused: 0, failed: 1 });
    expect(enqueued).toEqual([{ repositoryId: 'repo-b', pullNumber: 22, headSha: 'b'.repeat(40) }]);
    expect(legacyInstallations).not.toHaveBeenCalled();
    expect(legacyOpenHeads).not.toHaveBeenCalled();

    fail = false;
    expect(await sweep.run()).toEqual({ admitted: 2, reused: 0, failed: 0 });
    expect(enqueued.slice(1)).toEqual([
      { repositoryId: 'repo-a', pullNumber: 11, headSha: 'a'.repeat(40) },
      { repositoryId: 'repo-b', pullNumber: 22, headSha: 'b'.repeat(40) },
    ]);
    expect(openHeadPage.mock.calls.some(([, repositoryId]) => repositoryId === '')).toBe(false);
  });
});
