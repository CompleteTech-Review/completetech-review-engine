import { describe, expect, it, vi } from 'vitest';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import {
  createOpenPrSweep,
  type OpenPrSweepPorts,
  type SweepHead,
  type SweepInstallation,
} from '../src/open-pr-sweep.js';

const sha = (char: string) => char.repeat(40);

const instA: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
const instB: SweepInstallation = { tenantId: 'tenant-b', installationId: 'inst-b' };

describe('open PR sweep page budget', () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid page budget %s',
    (invalidBudget) => {
      const ports: OpenPrSweepPorts = {
        installationPage: async () => ({ installations: [], next: null }),
        repositoryPage: async (installation) => ({
          installationId: installation.installationId,
          repositories: [],
          next: null,
        }),
        openHeadPage: async (_installation, repositoryId) => ({
          repositoryId,
          heads: [],
          next: null,
        }),
        enqueue: vi.fn(async () => 'admitted' as const),
        maxPagesPerListing: invalidBudget,
      };
      expect(() => createOpenPrSweep(ports)).toThrow('Invalid page budget');
    },
  );

  it('rejects non-number page budgets', () => {
    const ports: OpenPrSweepPorts = {
      installationPage: async () => ({ installations: [], next: null }),
      repositoryPage: async (installation) => ({
        installationId: installation.installationId,
        repositories: [],
        next: null,
      }),
      openHeadPage: async (_installation, repositoryId) => ({
        repositoryId,
        heads: [],
        next: null,
      }),
      enqueue: vi.fn(async () => 'admitted' as const),
      maxPagesPerListing: '2' as unknown as number,
    };
    expect(() => createOpenPrSweep(ports)).toThrow('Invalid page budget');
  });

  it('captures the validated page budget at construction time', async () => {
    const installationPage = vi.fn(async (after: string | null) => {
      if (after === null) return { installations: [], next: 'cursor-1' };
      return { installations: [], next: 'cursor-2' };
    });
    const ports: OpenPrSweepPorts = {
      installationPage,
      repositoryPage: async (installation) => ({
        installationId: installation.installationId,
        repositories: [],
        next: null,
      }),
      openHeadPage: async (_installation, repositoryId) => ({
        repositoryId,
        heads: [],
        next: null,
      }),
      enqueue: vi.fn(async () => 'admitted' as const),
      maxPagesPerListing: 1,
    };

    const sweep = createOpenPrSweep(ports);
    ports.maxPagesPerListing = 100;

    expect(await sweep.run()).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(installationPage).toHaveBeenCalledTimes(1);
  });

  it('retains unlimited paging when no budget is supplied', async () => {
    const installationPage = vi.fn(async (after: string | null) => {
      const index = after === null ? 0 : Number(after);
      return {
        installations: index === 3 ? [instA] : [],
        next: index < 3 ? String(index + 1) : null,
      };
    });
    const enqueue = vi.fn(async () => 'admitted' as const);
    const sweep = createOpenPrSweep({
      installationPage,
      repositoryPage: async (installation) => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      }),
      openHeadPage: async (_installation, repositoryId) => ({
        repositoryId,
        heads: [{ pullNumber: 1, headSha: sha('a') }],
        next: null,
      }),
      enqueue,
    });

    expect(await sweep.run()).toEqual({ admitted: 1, reused: 0, failed: 0 });
    expect(installationPage).toHaveBeenCalledTimes(4);
    expect(enqueue).toHaveBeenCalledOnce();
  });

  it('leaves legacy iterators unrestricted when a budget is supplied', async () => {
    const enqueue = vi.fn(async () => 'admitted' as const);
    const sweep = createOpenPrSweep({
      maxPagesPerListing: 1,
      async *installations() {
        yield instA;
        yield instB;
      },
      async *openHeads() {
        yield { repositoryId: 'repo-1', pullNumber: 1, headSha: sha('a') };
        yield { repositoryId: 'repo-2', pullNumber: 2, headSha: sha('b') };
      },
      enqueue,
    });

    expect(await sweep.run()).toEqual({ admitted: 4, reused: 0, failed: 0 });
    expect(enqueue).toHaveBeenCalledTimes(4);
  });

  it('succeeds when the final page lands exactly at the budget limit', async () => {
    const installationPage = vi.fn(async (after: string | null) => {
      if (after === null) return { installations: [instA], next: 'i-2' };
      return { installations: [instB], next: null };
    });
    const repositoryPage = vi.fn(async (installation: SweepInstallation, after: string | null) => {
      if (after === null) {
        return {
          installationId: installation.installationId,
          repositories: [{ repositoryId: `${installation.installationId}-r1` }],
          next: 'r-2',
        };
      }
      return {
        installationId: installation.installationId,
        repositories: [{ repositoryId: `${installation.installationId}-r2` }],
        next: null,
      };
    });
    const openHeadPage = vi.fn(
      async (_installation: SweepInstallation, repositoryId: string, after: string | null) => {
        if (after === null) {
          return {
            repositoryId,
            heads: [{ pullNumber: 1, headSha: sha('a') }],
            next: 'h-2',
          };
        }
        return {
          repositoryId,
          heads: [{ pullNumber: 2, headSha: sha('b') }],
          next: null,
        };
      },
    );
    const enqueue = vi.fn(async () => 'admitted' as const);

    const sweep = createOpenPrSweep({
      maxPagesPerListing: 2,
      installationPage,
      repositoryPage,
      openHeadPage,
      enqueue,
    });

    expect(await sweep.run()).toEqual({ admitted: 8, reused: 0, failed: 0 });
    expect(installationPage).toHaveBeenCalledTimes(2);
    expect(repositoryPage).toHaveBeenCalledTimes(4);
    expect(openHeadPage).toHaveBeenCalledTimes(8);
  });

  it('exhausts the installation listing without an extra read and preserves admitted work', async () => {
    const installationPage = vi.fn(async (after: string | null) => {
      if (after === null) return { installations: [instA], next: 'i-2' };
      if (after === 'i-2') return { installations: [instB], next: 'i-3' };
      throw new Error('should not issue extra installation read');
    });
    const enqueue = vi.fn(async () => 'admitted' as const);

    const sweep = createOpenPrSweep({
      maxPagesPerListing: 2,
      installationPage,
      repositoryPage: async (installation) => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: `${installation.installationId}-repo` }],
        next: null,
      }),
      openHeadPage: async (_installation, repositoryId) => ({
        repositoryId,
        heads: [{ pullNumber: 1, headSha: sha('a') }],
        next: null,
      }),
      enqueue,
    });

    expect(await sweep.run()).toEqual({ admitted: 2, reused: 0, failed: 1 });
    expect(installationPage).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it('exhausts one repository listing without an extra read, resets for the next installation, and preserves work', async () => {
    const repositoryPage = vi.fn(async (installation: SweepInstallation, after: string | null) => {
      if (installation.installationId === 'inst-a') {
        if (after === null) {
          return {
            installationId: 'inst-a',
            repositories: [{ repositoryId: 'inst-a-r1' }],
            next: 'r-2',
          };
        }
        if (after === 'r-2') {
          return {
            installationId: 'inst-a',
            repositories: [{ repositoryId: 'inst-a-r2' }],
            next: 'r-3',
          };
        }
        throw new Error('should not issue extra repository read');
      }
      if (after === null) {
        return {
          installationId: 'inst-b',
          repositories: [{ repositoryId: 'inst-b-r1' }],
          next: 'b-2',
        };
      }
      return {
        installationId: 'inst-b',
        repositories: [{ repositoryId: 'inst-b-r2' }],
        next: null,
      };
    });
    const enqueue = vi.fn(async () => 'admitted' as const);

    const sweep = createOpenPrSweep({
      maxPagesPerListing: 2,
      installationPage: async () => ({ installations: [instA, instB], next: null }),
      repositoryPage,
      openHeadPage: async (_installation, repositoryId) => ({
        repositoryId,
        heads: [{ pullNumber: 1, headSha: sha('a') }],
        next: null,
      }),
      enqueue,
    });

    expect(await sweep.run()).toEqual({ admitted: 4, reused: 0, failed: 1 });
    expect(repositoryPage).toHaveBeenCalledTimes(4);
    expect(enqueue).toHaveBeenCalledTimes(4);
  });

  it('exhausts one head listing without an extra read, resets for the next repository, and preserves work', async () => {
    const openHeadPage = vi.fn(
      async (_installation: SweepInstallation, repositoryId: string, after: string | null) => {
        if (repositoryId === 'repo-a') {
          if (after === null) {
            return {
              repositoryId,
              heads: [{ pullNumber: 1, headSha: sha('a') }],
              next: 'h-2',
            };
          }
          if (after === 'h-2') {
            return {
              repositoryId,
              heads: [{ pullNumber: 2, headSha: sha('b') }],
              next: 'h-3',
            };
          }
          throw new Error('should not issue extra head read');
        }
        if (after === null) {
          return {
            repositoryId,
            heads: [{ pullNumber: 3, headSha: sha('c') }],
            next: 'h2-2',
          };
        }
        return {
          repositoryId,
          heads: [{ pullNumber: 4, headSha: sha('d') }],
          next: null,
        };
      },
    );
    const enqueue = vi.fn(async (_i: SweepInstallation, _h: SweepHead) => 'admitted' as const);

    const sweep = createOpenPrSweep({
      maxPagesPerListing: 2,
      installationPage: async () => ({ installations: [instA], next: null }),
      repositoryPage: async (installation) => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-a' }, { repositoryId: 'repo-b' }],
        next: null,
      }),
      openHeadPage,
      enqueue,
    });

    expect(await sweep.run()).toEqual({ admitted: 4, reused: 0, failed: 1 });
    expect(openHeadPage).toHaveBeenCalledTimes(4);
    expect(enqueue).toHaveBeenCalledTimes(4);
  });

  it('counts empty pages toward the budget at every paged level', async () => {
    const emptyInstallations = vi.fn(async (after: string | null) => ({
      installations: [],
      next: after === null ? 'i-1' : `i-${Number(after.slice(2)) + 1}`,
    }));
    const enqueue = vi.fn(async () => 'admitted' as const);
    expect(
      await createOpenPrSweep({
        maxPagesPerListing: 2,
        installationPage: emptyInstallations,
        repositoryPage: async (installation) => ({
          installationId: installation.installationId,
          repositories: [],
          next: null,
        }),
        openHeadPage: async (_installation, repositoryId) => ({
          repositoryId,
          heads: [],
          next: null,
        }),
        enqueue,
      }).run(),
    ).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(emptyInstallations).toHaveBeenCalledTimes(2);

    const emptyRepos = vi.fn(async (installation: SweepInstallation, after: string | null) => ({
      installationId: installation.installationId,
      repositories: [],
      next: after === null ? 'r-1' : `r-${Number(after.slice(2)) + 1}`,
    }));
    expect(
      await createOpenPrSweep({
        maxPagesPerListing: 2,
        installationPage: async () => ({ installations: [instA], next: null }),
        repositoryPage: emptyRepos,
        openHeadPage: async (_installation, repositoryId) => ({
          repositoryId,
          heads: [],
          next: null,
        }),
        enqueue,
      }).run(),
    ).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(emptyRepos).toHaveBeenCalledTimes(2);

    const emptyHeads = vi.fn(
      async (_installation: SweepInstallation, repositoryId: string, after: string | null) => ({
        repositoryId,
        heads: [],
        next: after === null ? 'h-1' : `h-${Number(after.slice(2)) + 1}`,
      }),
    );
    expect(
      await createOpenPrSweep({
        maxPagesPerListing: 2,
        installationPage: async () => ({ installations: [instA], next: null }),
        repositoryPage: async (installation) => ({
          installationId: installation.installationId,
          repositories: [{ repositoryId: 'repo-a' }],
          next: null,
        }),
        openHeadPage: emptyHeads,
        enqueue,
      }).run(),
    ).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(emptyHeads).toHaveBeenCalledTimes(2);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('recovers on a subsequent scheduled sweep and interrupts consecutive missed-work alerts', async () => {
    vi.useFakeTimers();
    try {
      let sweepNumber = 0;
      const summaries: RecoverySweepSummary[] = [];
      const alert = vi.fn();
      const report = createSweepReporter(
        {
          recordRecoverySweep(summary) {
            summaries.push(summary);
          },
        },
        alert,
      );
      const onReportError = vi.fn();

      const stop = createOpenPrSweep({
        maxPagesPerListing: 2,
        installationPage: async () => {
          sweepNumber++;
          return { installations: [instA], next: null };
        },
        repositoryPage: async (installation) => ({
          installationId: installation.installationId,
          repositories: [{ repositoryId: 'repo-a' }],
          next: null,
        }),
        openHeadPage: async (_installation, repositoryId, after) => {
          // Sweep 1: complete positive (1 admitted)
          // Sweep 2: page budget exhausted on page 2 (incomplete, 2 admitted)
          // Sweep 3: complete positive (1 admitted) -> streak restarted, no alert yet
          // Sweep 4: complete positive (1 admitted) -> second consecutive complete positive, alert fires
          if (sweepNumber === 2) {
            if (after === null) {
              return {
                repositoryId,
                heads: [{ pullNumber: 1, headSha: sha('a') }],
                next: 'h-2',
              };
            }
            return {
              repositoryId,
              heads: [{ pullNumber: 2, headSha: sha('b') }],
              next: 'h-3',
            };
          }
          return {
            repositoryId,
            heads: [{ pullNumber: 1, headSha: sha('a') }],
            next: null,
          };
        },
        enqueue: async () => 'admitted' as const,
      }).schedule(100, report, onReportError);

      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(100);
      stop();

      expect(summaries).toEqual([
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
        { evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true },
      ]);
      expect(alert).toHaveBeenCalledOnce();
      expect(alert).toHaveBeenCalledWith({ missedPullRequests: 1 });
      expect(onReportError).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
