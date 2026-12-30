import { describe, expect, it, vi } from 'vitest';
import {
  createOpenPrSweep,
  type OpenHeadPage,
  type RepositoryPage,
  type SweepHead,
  type SweepInstallation,
  type SweepResult,
} from '../src/open-pr-sweep.js';

const sha = (char: string) => char.repeat(40);

describe('open PR sweep paged row recovery', () => {
  it.each(['installation', 'repository', 'head'] as const)(
    'isolates bad %s rows before reporting page budget exhaustion',
    async (level) => {
      const installation = { tenantId: 'tenant-a', installationId: 'inst-a' };
      const bad = null as never;
      const installationPage = vi.fn(async () => ({
        installations: level === 'installation' ? [bad, installation] : [installation],
        next: level === 'installation' ? 'next' : null,
      }));
      const repositoryPage = vi.fn(async () => ({
        installationId: 'inst-a',
        repositories:
          level === 'repository' ? [bad, { repositoryId: 'repo-a' }] : [{ repositoryId: 'repo-a' }],
        next: level === 'repository' ? 'next' : null,
      }));
      const openHeadPage = vi.fn(async () => ({
        repositoryId: 'repo-a',
        heads:
          level === 'head'
            ? [bad, { pullNumber: 1, headSha: sha('a') }]
            : [{ pullNumber: 1, headSha: sha('a') }],
        next: level === 'head' ? 'next' : null,
      }));
      const enqueue = vi.fn(async () => 'admitted' as const);

      expect(
        await createOpenPrSweep({
          maxPagesPerListing: 1,
          installationPage,
          repositoryPage,
          openHeadPage,
          enqueue,
        }).run(),
      ).toEqual({ admitted: 1, reused: 0, failed: 2 });
      expect(installationPage).toHaveBeenCalledOnce();
      expect(repositoryPage).toHaveBeenCalledOnce();
      expect(openHeadPage).toHaveBeenCalledOnce();
      expect(enqueue).toHaveBeenCalledOnce();
    },
  );

  it('isolates a throwing middle installation row, continues with siblings and later pages, and owns inputs before mutation', async () => {
    const instA: { tenantId: string; installationId: string } = {
      tenantId: 'tenant-a',
      installationId: 'inst-a',
    };
    const instB: { tenantId: string; installationId: string } = {
      tenantId: 'tenant-b',
      installationId: 'inst-b',
    };
    const instC: { tenantId: string; installationId: string } = {
      tenantId: 'tenant-c',
      installationId: 'inst-c',
    };
    let instATenantReads = 0;
    const instAWithCounter = {
      get tenantId(): string {
        instATenantReads++;
        return instATenantReads === 1 ? instA.tenantId : 'tenant-swapped';
      },
      get installationId(): string {
        return instA.installationId;
      },
    };
    const badInstallation = {
      get tenantId(): string {
        throw new Error('corrupt installation tenantId');
      },
      installationId: 'inst-bad',
    };

    const installationPage = vi.fn(async (after: string | null) => {
      if (after === null) {
        return {
          installations: [instAWithCounter, badInstallation, instB],
          next: 'inst-page-2',
        };
      }
      expect(after).toBe('inst-page-2');
      return { installations: [instC], next: null };
    });
    const repositoryPage = vi.fn(
      async (installation: SweepInstallation): Promise<RepositoryPage> => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: `${installation.installationId}-repo` }],
        next: null,
      }),
    );
    const openHeadPage = vi.fn(
      async (_installation: SweepInstallation, repositoryId: string): Promise<OpenHeadPage> => ({
        repositoryId,
        heads: [{ pullNumber: 1, headSha: sha('a') }],
        next: null,
      }),
    );
    const enqueue = vi.fn(async (installation: SweepInstallation, _head: SweepHead) => {
      expect(Object.isFrozen(installation)).toBe(true);
      if (installation.installationId === 'inst-a') {
        instA.tenantId = 'mutated-a';
        instA.installationId = 'mutated-inst-a';
        instB.tenantId = 'mutated-b';
      } else if (installation.installationId === 'inst-c') {
        instC.installationId = 'mutated-inst-c';
      }
      return 'admitted' as const;
    });

    const result = await createOpenPrSweep({
      installationPage,
      repositoryPage,
      openHeadPage,
      enqueue,
    }).run();

    expect(result).toEqual({ admitted: 3, reused: 0, failed: 1 });
    expect(instATenantReads).toBe(1);
    expect(installationPage).toHaveBeenCalledTimes(2);
    expect(repositoryPage.mock.calls.map(([i]) => i)).toEqual([
      { tenantId: 'tenant-a', installationId: 'inst-a' },
      { tenantId: 'tenant-b', installationId: 'inst-b' },
      { tenantId: 'tenant-c', installationId: 'inst-c' },
    ]);
    expect(enqueue.mock.calls.map(([i]) => i)).toEqual([
      { tenantId: 'tenant-a', installationId: 'inst-a' },
      { tenantId: 'tenant-b', installationId: 'inst-b' },
      { tenantId: 'tenant-c', installationId: 'inst-c' },
    ]);
  });

  it('isolates a throwing middle repository row, continues with siblings and later pages, and owns inputs before mutation', async () => {
    const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const repo1 = { repositoryId: 'repo-1' };
    const repo2 = { repositoryId: 'repo-2' };
    const repo3 = { repositoryId: 'repo-3' };
    const badRepo = {
      get repositoryId(): string {
        throw new Error('corrupt repositoryId');
      },
    };

    const installationPage = vi.fn(async () => ({
      installations: [installation],
      next: null,
    }));
    const repositoryPage = vi.fn(async (_i: SweepInstallation, after: string | null) => {
      if (after === null) {
        return {
          installationId: installation.installationId,
          repositories: [repo1, badRepo, repo2],
          next: 'repo-page-2',
        };
      }
      expect(after).toBe('repo-page-2');
      return {
        installationId: installation.installationId,
        repositories: [repo3],
        next: null,
      };
    });
    const openHeadPage = vi.fn(
      async (_i: SweepInstallation, repositoryId: string): Promise<OpenHeadPage> => ({
        repositoryId,
        heads: [{ pullNumber: 7, headSha: sha('b') }],
        next: null,
      }),
    );
    const enqueue = vi.fn(async (_i: SweepInstallation, head: SweepHead) => {
      if (head.repositoryId === 'repo-1') {
        repo1.repositoryId = 'mutated-repo-1';
        repo2.repositoryId = 'mutated-repo-2';
      } else if (head.repositoryId === 'repo-3') {
        repo3.repositoryId = 'mutated-repo-3';
      }
      return 'admitted' as const;
    });

    const result = await createOpenPrSweep({
      installationPage,
      repositoryPage,
      openHeadPage,
      enqueue,
    }).run();

    expect(result).toEqual({ admitted: 3, reused: 0, failed: 1 });
    expect(repositoryPage).toHaveBeenCalledTimes(2);
    expect(openHeadPage.mock.calls.map(([, repositoryId]) => repositoryId)).toEqual([
      'repo-1',
      'repo-2',
      'repo-3',
    ]);
    expect(enqueue.mock.calls.map(([, head]) => head.repositoryId)).toEqual([
      'repo-1',
      'repo-2',
      'repo-3',
    ]);
  });

  it('isolates a throwing middle open-head row, continues with siblings and later pages, and owns inputs before mutation', async () => {
    const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const head1 = { pullNumber: 1, headSha: sha('1') };
    const head3 = { pullNumber: 3, headSha: sha('3') };
    const head4 = { pullNumber: 4, headSha: sha('4') };
    let head1ShaReads = 0;
    const head1WithCounter = {
      get pullNumber(): number {
        return head1.pullNumber;
      },
      get headSha(): string {
        head1ShaReads++;
        return head1ShaReads === 1 ? head1.headSha : sha('f');
      },
    };
    const badHead = {
      pullNumber: 2,
      get headSha(): string {
        throw new Error('corrupt headSha');
      },
    };

    const installationPage = vi.fn(async () => ({
      installations: [installation],
      next: null,
    }));
    const repositoryPage = vi.fn(async () => ({
      installationId: installation.installationId,
      repositories: [{ repositoryId: 'repo-a' }],
      next: null,
    }));
    const openHeadPage = vi.fn(
      async (_i: SweepInstallation, repositoryId: string, after: string | null) => {
        if (after === null) {
          return {
            repositoryId,
            heads: [head1WithCounter, badHead, head3],
            next: 'head-page-2',
          };
        }
        expect(after).toBe('head-page-2');
        return { repositoryId, heads: [head4], next: null };
      },
    );
    const enqueue = vi.fn(async (_i: SweepInstallation, head: SweepHead) => {
      expect(Object.isFrozen(head)).toBe(true);
      if (head.pullNumber === 1) {
        head1.pullNumber = 999;
        head1.headSha = sha('e');
        head3.headSha = sha('e');
      } else if (head.pullNumber === 4) {
        head4.headSha = sha('e');
      }
      return 'admitted' as const;
    });

    const result = await createOpenPrSweep({
      installationPage,
      repositoryPage,
      openHeadPage,
      enqueue,
    }).run();

    expect(result).toEqual({ admitted: 3, reused: 0, failed: 1 });
    expect(head1ShaReads).toBe(1);
    expect(openHeadPage).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls.map(([, head]) => head)).toEqual([
      { repositoryId: 'repo-a', pullNumber: 1, headSha: sha('1') },
      { repositoryId: 'repo-a', pullNumber: 3, headSha: sha('3') },
      { repositoryId: 'repo-a', pullNumber: 4, headSha: sha('4') },
    ]);
  });

  it('isolates null rows and throwing index getters without discarding healthy siblings', async () => {
    const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const heads = [
      { pullNumber: 10, headSha: sha('a') },
      null,
      { pullNumber: 12, headSha: sha('c') },
    ];
    Object.defineProperty(heads, 1, {
      enumerable: true,
      get() {
        throw new Error('throwing index access');
      },
    });
    const enqueue = vi.fn(async (_i: SweepInstallation, _h: SweepHead) => 'admitted' as const);

    const result = await createOpenPrSweep({
      installationPage: async () => ({ installations: [installation], next: null }),
      repositoryPage: async () => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      }),
      openHeadPage: async () => ({
        repositoryId: 'repo-a',
        heads: heads as unknown as OpenHeadPage['heads'],
        next: null,
      }),
      enqueue,
    }).run();

    expect(result).toEqual({ admitted: 2, reused: 0, failed: 1 });
    expect(enqueue.mock.calls.map(([, h]) => h.pullNumber)).toEqual([10, 12]);
  });

  it('preserves rejection of inconsistent page scopes', async () => {
    const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const enqueue = vi.fn(async () => 'admitted' as const);

    const badRepoScope = await createOpenPrSweep({
      installationPage: async () => ({ installations: [installation], next: null }),
      repositoryPage: async () => ({
        installationId: 'other-installation',
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      }),
      openHeadPage: async () => ({
        repositoryId: 'repo-a',
        heads: [{ pullNumber: 1, headSha: sha('a') }],
        next: null,
      }),
      enqueue,
    }).run();
    expect(badRepoScope).toEqual({ admitted: 0, reused: 0, failed: 1 });

    const badHeadScope = await createOpenPrSweep({
      installationPage: async () => ({ installations: [installation], next: null }),
      repositoryPage: async () => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      }),
      openHeadPage: async () => ({
        repositoryId: 'other-repo',
        heads: [{ pullNumber: 1, headSha: sha('a') }],
        next: null,
      }),
      enqueue,
    }).run();
    expect(badHeadScope).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('preserves rejection of invalid page containers at all three levels', async () => {
    const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const enqueue = vi.fn(async () => 'admitted' as const);

    const badInstallPage = await createOpenPrSweep({
      installationPage: async () => ({
        installations: null as unknown as readonly SweepInstallation[],
        next: null,
      }),
      repositoryPage: async () => ({
        installationId: installation.installationId,
        repositories: [],
        next: null,
      }),
      openHeadPage: async () => ({ repositoryId: 'repo-a', heads: [], next: null }),
      enqueue,
    }).run();
    expect(badInstallPage).toEqual({ admitted: 0, reused: 0, failed: 1 });

    const badRepoPage = await createOpenPrSweep({
      installationPage: async () => ({ installations: [installation], next: null }),
      repositoryPage: async () => ({
        installationId: installation.installationId,
        repositories: {} as unknown as RepositoryPage['repositories'],
        next: null,
      }),
      openHeadPage: async () => ({ repositoryId: 'repo-a', heads: [], next: null }),
      enqueue,
    }).run();
    expect(badRepoPage).toEqual({ admitted: 0, reused: 0, failed: 1 });

    const badHeadPage = await createOpenPrSweep({
      installationPage: async () => ({ installations: [installation], next: null }),
      repositoryPage: async () => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      }),
      openHeadPage: async () => ({
        repositoryId: 'repo-a',
        heads: undefined as unknown as OpenHeadPage['heads'],
        next: null,
      }),
      enqueue,
    }).run();
    expect(badHeadPage).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('preserves rejection of repeated cursors at all three levels', async () => {
    const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const enqueue = vi.fn(async () => 'admitted' as const);

    const repeatedInstall = vi.fn(async () => ({
      installations: [installation],
      next: 'same-install-cursor',
    }));
    expect(
      await createOpenPrSweep({
        installationPage: repeatedInstall,
        repositoryPage: async () => ({
          installationId: installation.installationId,
          repositories: [],
          next: null,
        }),
        openHeadPage: async () => ({ repositoryId: 'repo-a', heads: [], next: null }),
        enqueue,
      }).run(),
    ).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(repeatedInstall).toHaveBeenCalledTimes(2);

    const repeatedRepo = vi.fn(async () => ({
      installationId: installation.installationId,
      repositories: [{ repositoryId: 'repo-a' }],
      next: 'same-repo-cursor',
    }));
    expect(
      await createOpenPrSweep({
        installationPage: async () => ({ installations: [installation], next: null }),
        repositoryPage: repeatedRepo,
        openHeadPage: async () => ({ repositoryId: 'repo-a', heads: [], next: null }),
        enqueue,
      }).run(),
    ).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(repeatedRepo).toHaveBeenCalledTimes(2);

    const repeatedHead = vi.fn(async () => ({
      repositoryId: 'repo-a',
      heads: [{ pullNumber: 1, headSha: sha('a') }],
      next: 'same-head-cursor',
    }));
    expect(
      await createOpenPrSweep({
        installationPage: async () => ({ installations: [installation], next: null }),
        repositoryPage: async () => ({
          installationId: installation.installationId,
          repositories: [{ repositoryId: 'repo-a' }],
          next: null,
        }),
        openHeadPage: repeatedHead,
        enqueue,
      }).run(),
    ).toEqual({ admitted: 1, reused: 0, failed: 1 });
    expect(repeatedHead).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('reports scheduled counts with isolated row failures and recovers on the next tick', async () => {
    vi.useFakeTimers();
    try {
      const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
      let failMiddleRow = true;
      const report = vi.fn<(result: SweepResult) => void>();
      const onReportError = vi.fn();
      const enqueue = vi.fn(async () => 'admitted' as const);

      const sweep = createOpenPrSweep({
        installationPage: async () => ({ installations: [installation], next: null }),
        repositoryPage: async () => ({
          installationId: installation.installationId,
          repositories: [{ repositoryId: 'repo-a' }],
          next: null,
        }),
        openHeadPage: async (_i, repositoryId, after) => {
          if (after === null) {
            return {
              repositoryId,
              heads: [
                { pullNumber: 1, headSha: sha('1') },
                failMiddleRow
                  ? {
                      pullNumber: 2,
                      get headSha(): string {
                        throw new Error('transient corrupt row');
                      },
                    }
                  : { pullNumber: 2, headSha: sha('2') },
              ],
              next: 'page-2',
            };
          }
          return {
            repositoryId,
            heads: [{ pullNumber: 3, headSha: sha('3') }],
            next: null,
          };
        },
        enqueue,
      });

      const stop = sweep.schedule(100, report, onReportError);

      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenNthCalledWith(1, { admitted: 2, reused: 0, failed: 1 });
      expect(onReportError).not.toHaveBeenCalled();

      failMiddleRow = false;
      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenCalledTimes(2);
      expect(report).toHaveBeenNthCalledWith(2, { admitted: 3, reused: 0, failed: 0 });
      expect(onReportError).not.toHaveBeenCalled();

      stop();
      await vi.advanceTimersByTimeAsync(200);
      expect(report).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
