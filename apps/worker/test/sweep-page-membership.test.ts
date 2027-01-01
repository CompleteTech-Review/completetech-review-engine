import { describe, expect, it, vi } from 'vitest';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import {
  createOpenPrSweep,
  type OpenHeadPage,
  type RepositoryPage,
  type SweepHead,
  type SweepInstallation,
} from '../src/open-pr-sweep.js';

const sha = (char: string) => char.repeat(40);

function shrinkOnRead<T extends object, K extends keyof T>(
  array: T[],
  row: T,
  field: K,
  targetLength: number,
): T {
  const value = row[field];
  let fired = false;
  return Object.defineProperty({ ...row }, field, {
    enumerable: true,
    get() {
      if (!fired) {
        fired = true;
        array.length = targetLength;
      }
      return value;
    },
  });
}

function extendOnRead<T extends object, K extends keyof T>(
  array: T[],
  row: T,
  field: K,
  extra: T,
): T {
  const value = row[field];
  let fired = false;
  return Object.defineProperty({ ...row }, field, {
    enumerable: true,
    get() {
      if (!fired) {
        fired = true;
        array.push(extra);
      }
      return value;
    },
  });
}

describe('open PR sweep paged row membership', () => {
  it('accounts for missing installation positions when a row accessor shrinks the page and continues to the next page', async () => {
    const instA: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const instB: SweepInstallation = { tenantId: 'tenant-b', installationId: 'inst-b' };
    const instC: SweepInstallation = { tenantId: 'tenant-c', installationId: 'inst-c' };
    const page1: SweepInstallation[] = [];
    page1.push(shrinkOnRead(page1, instA, 'tenantId', 1), instB);

    const installationPage = vi.fn(async (after: string | null) => {
      if (after === null) return { installations: page1, next: 'inst-page-2' };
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
      async (_i: SweepInstallation, repositoryId: string): Promise<OpenHeadPage> => ({
        repositoryId,
        heads: [{ pullNumber: 1, headSha: sha('a') }],
        next: null,
      }),
    );
    const enqueue = vi.fn(async () => 'admitted' as const);

    const result = await createOpenPrSweep({
      installationPage,
      repositoryPage,
      openHeadPage,
      enqueue,
    }).run();

    expect(result).toEqual({ admitted: 2, reused: 0, failed: 1 });
    expect(page1).toHaveLength(1);
    expect(installationPage).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls).toEqual([
      [instA, { repositoryId: 'inst-a-repo', pullNumber: 1, headSha: sha('a') }],
      [instC, { repositoryId: 'inst-c-repo', pullNumber: 1, headSha: sha('a') }],
    ]);
  });

  it('ignores appended installation positions when a row accessor extends the page', async () => {
    const instA: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const instB: SweepInstallation = { tenantId: 'tenant-b', installationId: 'inst-b' };
    const instExtra: SweepInstallation = { tenantId: 'tenant-x', installationId: 'inst-extra' };
    const instC: SweepInstallation = { tenantId: 'tenant-c', installationId: 'inst-c' };
    const page1: SweepInstallation[] = [];
    page1.push(extendOnRead(page1, instA, 'tenantId', instExtra), instB);

    const installationPage = vi.fn(async (after: string | null) => {
      if (after === null) return { installations: page1, next: 'inst-page-2' };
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
      async (_i: SweepInstallation, repositoryId: string): Promise<OpenHeadPage> => ({
        repositoryId,
        heads: [{ pullNumber: 1, headSha: sha('b') }],
        next: null,
      }),
    );
    const enqueue = vi.fn(async (_i: SweepInstallation, _h: SweepHead) => 'admitted' as const);

    const result = await createOpenPrSweep({
      installationPage,
      repositoryPage,
      openHeadPage,
      enqueue,
    }).run();

    expect(result).toEqual({ admitted: 3, reused: 0, failed: 0 });
    expect(page1).toHaveLength(3);
    expect(enqueue.mock.calls.map(([i]) => i.installationId)).toEqual([
      'inst-a',
      'inst-b',
      'inst-c',
    ]);
  });

  it('accounts for missing repository positions when a row accessor shrinks the page and continues to the next page', async () => {
    const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const page1: { repositoryId: string }[] = [];
    page1.push(shrinkOnRead(page1, { repositoryId: 'repo-1' }, 'repositoryId', 1), {
      repositoryId: 'repo-2',
    });

    const repositoryPage = vi.fn(async (_i: SweepInstallation, after: string | null) => {
      if (after === null) {
        return { installationId: installation.installationId, repositories: page1, next: 'r-2' };
      }
      expect(after).toBe('r-2');
      return {
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-3' }],
        next: null,
      };
    });
    const enqueue = vi.fn(async (_i: SweepInstallation, _h: SweepHead) => 'admitted' as const);

    const result = await createOpenPrSweep({
      installationPage: async () => ({ installations: [installation], next: null }),
      repositoryPage,
      openHeadPage: async (_i, repositoryId) => ({
        repositoryId,
        heads: [{ pullNumber: 5, headSha: sha('c') }],
        next: null,
      }),
      enqueue,
    }).run();

    expect(result).toEqual({ admitted: 2, reused: 0, failed: 1 });
    expect(page1).toHaveLength(1);
    expect(repositoryPage).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls.map(([, h]) => h.repositoryId)).toEqual(['repo-1', 'repo-3']);
  });

  it('ignores appended repository positions when a row accessor extends the page', async () => {
    const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const page1: { repositoryId: string }[] = [];
    page1.push(
      extendOnRead(page1, { repositoryId: 'repo-1' }, 'repositoryId', {
        repositoryId: 'repo-extra',
      }),
      { repositoryId: 'repo-2' },
    );

    const enqueue = vi.fn(async (_i: SweepInstallation, _h: SweepHead) => 'admitted' as const);

    const result = await createOpenPrSweep({
      installationPage: async () => ({ installations: [installation], next: null }),
      repositoryPage: async (_i, after) => ({
        installationId: installation.installationId,
        repositories: after === null ? page1 : [{ repositoryId: 'repo-3' }],
        next: after === null ? 'r-2' : null,
      }),
      openHeadPage: async (_i, repositoryId) => ({
        repositoryId,
        heads: [{ pullNumber: 5, headSha: sha('d') }],
        next: null,
      }),
      enqueue,
    }).run();

    expect(result).toEqual({ admitted: 3, reused: 0, failed: 0 });
    expect(page1).toHaveLength(3);
    expect(enqueue.mock.calls.map(([, h]) => h.repositoryId)).toEqual([
      'repo-1',
      'repo-2',
      'repo-3',
    ]);
  });

  it('accounts for missing head positions when a row accessor shrinks the page and continues to the next page', async () => {
    const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const page1: Omit<SweepHead, 'repositoryId'>[] = [];
    page1.push(shrinkOnRead(page1, { pullNumber: 1, headSha: sha('1') }, 'headSha', 1), {
      pullNumber: 2,
      headSha: sha('2'),
    });

    const openHeadPage = vi.fn(
      async (_i: SweepInstallation, repositoryId: string, after: string | null) => {
        if (after === null) {
          return { repositoryId, heads: page1, next: 'h-2' };
        }
        expect(after).toBe('h-2');
        return { repositoryId, heads: [{ pullNumber: 3, headSha: sha('3') }], next: null };
      },
    );
    const enqueue = vi.fn(async (_i: SweepInstallation, _h: SweepHead) => 'admitted' as const);

    const result = await createOpenPrSweep({
      installationPage: async () => ({ installations: [installation], next: null }),
      repositoryPage: async () => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      }),
      openHeadPage,
      enqueue,
    }).run();

    expect(result).toEqual({ admitted: 2, reused: 0, failed: 1 });
    expect(page1).toHaveLength(1);
    expect(openHeadPage).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls.map(([, h]) => h)).toEqual([
      { repositoryId: 'repo-a', pullNumber: 1, headSha: sha('1') },
      { repositoryId: 'repo-a', pullNumber: 3, headSha: sha('3') },
    ]);
  });

  it('ignores appended head positions when a row accessor extends the page', async () => {
    const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const page1: Omit<SweepHead, 'repositoryId'>[] = [];
    page1.push(
      extendOnRead(page1, { pullNumber: 1, headSha: sha('1') }, 'headSha', {
        pullNumber: 99,
        headSha: sha('9'),
      }),
      { pullNumber: 2, headSha: sha('2') },
    );

    const enqueue = vi.fn(async (_i: SweepInstallation, _h: SweepHead) => 'admitted' as const);

    const result = await createOpenPrSweep({
      installationPage: async () => ({ installations: [installation], next: null }),
      repositoryPage: async () => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      }),
      openHeadPage: async (_i, repositoryId, after) => ({
        repositoryId,
        heads: after === null ? page1 : [{ pullNumber: 3, headSha: sha('3') }],
        next: after === null ? 'h-2' : null,
      }),
      enqueue,
    }).run();

    expect(result).toEqual({ admitted: 3, reused: 0, failed: 0 });
    expect(page1).toHaveLength(3);
    expect(enqueue.mock.calls.map(([, h]) => h.pullNumber)).toEqual([1, 2, 3]);
  });

  it('counts sparse holes and unreadable index positions as failed rows while keeping valid siblings', async () => {
    const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const heads: Omit<SweepHead, 'repositoryId'>[] = [
      { pullNumber: 10, headSha: sha('a') },
      { pullNumber: 11, headSha: sha('b') },
      { pullNumber: 12, headSha: sha('c') },
      { pullNumber: 13, headSha: sha('d') },
    ];
    delete heads[1];
    Object.defineProperty(heads, 2, {
      enumerable: true,
      get() {
        throw new Error('unreadable slot');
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
      openHeadPage: async () => ({ repositoryId: 'repo-a', heads, next: null }),
      enqueue,
    }).run();

    expect(result).toEqual({ admitted: 2, reused: 0, failed: 2 });
    expect(enqueue.mock.calls.map(([, h]) => h.pullNumber)).toEqual([10, 13]);
  });

  it('preserves page budgets, scope checks, and legacy iterator behavior', async () => {
    const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const shrunkHeads: Omit<SweepHead, 'repositoryId'>[] = [];
    shrunkHeads.push(
      shrinkOnRead(shrunkHeads, { pullNumber: 1, headSha: sha('1') }, 'headSha', 1),
      {
        pullNumber: 2,
        headSha: sha('2'),
      },
    );
    const openHeadPage = vi.fn(async () => ({
      repositoryId: 'repo-a',
      heads: shrunkHeads,
      next: 'more-pages',
    }));
    const enqueue = vi.fn(async () => 'admitted' as const);

    // 1 missing row + 1 page budget exceeded
    expect(
      await createOpenPrSweep({
        maxPagesPerListing: 1,
        installationPage: async () => ({ installations: [installation], next: null }),
        repositoryPage: async () => ({
          installationId: installation.installationId,
          repositories: [{ repositoryId: 'repo-a' }],
          next: null,
        }),
        openHeadPage,
        enqueue,
      }).run(),
    ).toEqual({ admitted: 1, reused: 0, failed: 2 });
    expect(openHeadPage).toHaveBeenCalledOnce();

    // Scope mismatch rejects before any row is yielded
    const scopeEnqueue = vi.fn(async () => 'admitted' as const);
    expect(
      await createOpenPrSweep({
        installationPage: async () => ({ installations: [installation], next: null }),
        repositoryPage: async () => ({
          installationId: installation.installationId,
          repositories: [{ repositoryId: 'repo-a' }],
          next: null,
        }),
        openHeadPage: async () => ({
          repositoryId: 'wrong-repo',
          heads: [{ pullNumber: 1, headSha: sha('1') }],
          next: null,
        }),
        enqueue: scopeEnqueue,
      }).run(),
    ).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(scopeEnqueue).not.toHaveBeenCalled();

    // Legacy iterator mode remains intact
    const legacyEnqueue = vi.fn(async () => 'admitted' as const);
    expect(
      await createOpenPrSweep({
        async *installations() {
          yield installation;
        },
        async *openHeads() {
          yield { repositoryId: 'repo-legacy', pullNumber: 7, headSha: sha('7') };
        },
        enqueue: legacyEnqueue,
      }).run(),
    ).toEqual({ admitted: 1, reused: 0, failed: 0 });
    expect(legacyEnqueue).toHaveBeenCalledWith(installation, {
      repositoryId: 'repo-legacy',
      pullNumber: 7,
      headSha: sha('7'),
    });
  });

  it('breaks the consecutive missed-work streak on a shortened page and reuses previously admitted heads on a later clean sweep', async () => {
    vi.useFakeTimers();
    try {
      const installation: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
      const head1: Omit<SweepHead, 'repositoryId'> = { pullNumber: 1, headSha: sha('1') };
      const head2: Omit<SweepHead, 'repositoryId'> = { pullNumber: 2, headSha: sha('2') };
      const head3: Omit<SweepHead, 'repositoryId'> = { pullNumber: 3, headSha: sha('3') };
      const admittedKeys = new Set<string>();
      const samples: number[] = [];
      const measurements = {
        recordRecoverySweep(summary: RecoverySweepSummary) {
          if (summary.evidence === 'complete') samples.push(summary.missedPullRequests!);
        },
      };
      const alert = vi.fn(async (_event: { readonly missedPullRequests: number }) => undefined);
      const report = createSweepReporter(measurements, alert);
      const fallback = vi.fn();

      let tick = 0;
      const sweep = createOpenPrSweep({
        installationPage: async () => ({ installations: [installation], next: null }),
        repositoryPage: async () => ({
          installationId: installation.installationId,
          repositories: [{ repositoryId: 'repo-a' }],
          next: null,
        }),
        openHeadPage: async (_i, repositoryId, after) => {
          if (tick === 1) {
            return { repositoryId, heads: [head1], next: null };
          }
          if (tick === 2) {
            if (after === null) {
              const page1: Omit<SweepHead, 'repositoryId'>[] = [];
              page1.push(shrinkOnRead(page1, head1, 'headSha', 1), head2);
              return { repositoryId, heads: page1, next: 'page-2' };
            }
            return { repositoryId, heads: [head3], next: null };
          }
          if (tick === 3) {
            return { repositoryId, heads: [head1, head2, head3], next: null };
          }
          return { repositoryId, heads: [head1, head2, head3], next: null };
        },
        async enqueue(inst, head) {
          const key = `${inst.tenantId}:${inst.installationId}:${head.repositoryId}:${head.pullNumber}:${head.headSha}`;
          if (admittedKeys.has(key)) return 'reused';
          admittedKeys.add(key);
          return 'admitted';
        },
      });

      const stop = sweep.schedule(100, report, fallback);

      // Tick 1: clean sweep admits head1 -> complete sample 1, no alert yet.
      tick = 1;
      await vi.advanceTimersByTimeAsync(100);
      expect(samples).toEqual([1]);
      expect(alert).not.toHaveBeenCalled();

      // Tick 2: head1 reused, index 1 dropped by shrink, head3 admitted on page 2.
      // Incomplete sweep (failed: 1) must not record a sample and breaks the streak.
      tick = 2;
      await vi.advanceTimersByTimeAsync(100);
      expect(samples).toEqual([1]);
      expect(alert).not.toHaveBeenCalled();

      // Tick 3: clean sweep reuses head1 and head3, admits head2 -> complete sample 1, still no alert.
      tick = 3;
      await vi.advanceTimersByTimeAsync(100);
      expect(samples).toEqual([1, 1]);
      expect(alert).not.toHaveBeenCalled();

      // Tick 4: clean sweep reuses all three previously admitted heads -> complete sample 0.
      tick = 4;
      await vi.advanceTimersByTimeAsync(100);
      expect(samples).toEqual([1, 1, 0]);
      expect(alert).not.toHaveBeenCalled();
      expect(fallback).not.toHaveBeenCalled();

      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
