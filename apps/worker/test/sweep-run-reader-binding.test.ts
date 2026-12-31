import { describe, expect, it, vi } from 'vitest';
import {
  createOpenPrSweep,
  type OpenPrSweepPorts,
  type SweepHead,
  type SweepInstallation,
  type SweepResult,
} from '../src/open-pr-sweep.js';

const sha = (char: string) => char.repeat(40);
const instA: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
const instB: SweepInstallation = { tenantId: 'tenant-b', installationId: 'inst-b' };

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('open PR sweep run reader binding', () => {
  it('keeps the selected paged readers, receiver, and enqueue when ports are mutated mid-run', async () => {
    const paused = deferred();
    const entered = deferred();
    const receivers: { method: string; same: boolean }[] = [];
    const seenHeads: Array<{
      installationId: string;
      repositoryId: string;
      pullNumber: number;
      headSha: string;
    }> = [];
    const replacementCalls: string[] = [];

    const ports: OpenPrSweepPorts & { tag: string } = {
      tag: 'original',
      async installationPage(after) {
        receivers.push({ method: 'installationPage', same: this === ports });
        if (after === null) return { installations: [instA], next: 'inst-page-2' };
        expect(after).toBe('inst-page-2');
        return { installations: [instB], next: null };
      },
      async repositoryPage(installation, after) {
        receivers.push({ method: 'repositoryPage', same: this === ports });
        expect(after).toBeNull();
        if (installation.installationId === 'inst-a') {
          return {
            installationId: installation.installationId,
            repositories: [{ repositoryId: 'repo-a1' }, { repositoryId: 'repo-a2' }],
            next: null,
          };
        }
        return {
          installationId: installation.installationId,
          repositories: [{ repositoryId: 'repo-b1' }],
          next: null,
        };
      },
      async openHeadPage(installation, repositoryId, after) {
        receivers.push({ method: 'openHeadPage', same: this === ports });
        if (repositoryId === 'repo-a1' && after === null) {
          entered.resolve();
          await paused.promise;
          return {
            repositoryId,
            heads: [{ pullNumber: 1, headSha: sha('a') }],
            next: 'repo-a1-page-2',
          };
        }
        if (repositoryId === 'repo-a1' && after === 'repo-a1-page-2') {
          return {
            repositoryId,
            heads: [{ pullNumber: 2, headSha: sha('b') }],
            next: null,
          };
        }
        if (repositoryId === 'repo-a2') {
          return {
            repositoryId,
            heads: [{ pullNumber: 3, headSha: sha('c') }],
            next: null,
          };
        }
        expect(installation.installationId).toBe('inst-b');
        return {
          repositoryId,
          heads: [{ pullNumber: 4, headSha: sha('d') }],
          next: null,
        };
      },
      async enqueue(installation, head) {
        receivers.push({ method: 'enqueue', same: this === ports });
        seenHeads.push({
          installationId: installation.installationId,
          repositoryId: head.repositoryId,
          pullNumber: head.pullNumber,
          headSha: head.headSha,
        });
        return 'admitted';
      },
    };

    const sweep = createOpenPrSweep(ports);
    const active = sweep.run();
    await entered.promise;

    // Mutate the original ports object mid-sweep: swap to legacy readers, drop paged readers, replace enqueue.
    delete ports.installationPage;
    delete ports.repositoryPage;
    delete ports.openHeadPage;
    ports.installations = async function* () {
      replacementCalls.push('legacy.installations');
      yield instA;
    };
    ports.openHeads = async function* () {
      replacementCalls.push('legacy.openHeads');
      yield { repositoryId: 'wrong-repo', pullNumber: 99, headSha: sha('f') };
    };
    ports.enqueue = async () => {
      replacementCalls.push('replacement.enqueue');
      return 'reused';
    };

    paused.resolve();
    expect(await active).toEqual({ admitted: 4, reused: 0, failed: 0 });
    expect(replacementCalls).toEqual([]);
    expect(seenHeads).toEqual([
      { installationId: 'inst-a', repositoryId: 'repo-a1', pullNumber: 1, headSha: sha('a') },
      { installationId: 'inst-a', repositoryId: 'repo-a1', pullNumber: 2, headSha: sha('b') },
      { installationId: 'inst-a', repositoryId: 'repo-a2', pullNumber: 3, headSha: sha('c') },
      { installationId: 'inst-b', repositoryId: 'repo-b1', pullNumber: 4, headSha: sha('d') },
    ]);
    expect(receivers.length).toBeGreaterThan(0);
    expect(receivers.every((entry) => entry.same)).toBe(true);

    // A fresh run observes the replacement family and enqueue callback.
    expect(await sweep.run()).toEqual({ admitted: 0, reused: 1, failed: 0 });
    expect(replacementCalls).toEqual([
      'legacy.installations',
      'legacy.openHeads',
      'replacement.enqueue',
    ]);
  });

  it('keeps legacy iterators, receiver, and enqueue when replaced with paged readers mid-run', async () => {
    const entered = deferred();
    const paused = deferred();
    const receivers: { method: string; same: boolean }[] = [];
    const seenHeads: Array<{ installationId: string; head: SweepHead }> = [];
    const replacementCalls: string[] = [];

    const ports: OpenPrSweepPorts = {
      async *installations() {
        receivers.push({ method: 'installations', same: this === ports });
        yield instA;
        yield instB;
      },
      async *openHeads(installation) {
        receivers.push({ method: 'openHeads', same: this === ports });
        if (installation.installationId === 'inst-a') {
          entered.resolve();
          await paused.promise;
          yield { repositoryId: 'legacy-a', pullNumber: 1, headSha: sha('1') };
          return;
        }
        yield { repositoryId: 'legacy-b', pullNumber: 2, headSha: sha('2') };
      },
      async enqueue(installation, head) {
        receivers.push({ method: 'enqueue', same: this === ports });
        seenHeads.push({ installationId: installation.installationId, head });
        return 'admitted';
      },
    };

    const sweep = createOpenPrSweep(ports);
    const active = sweep.run();
    await entered.promise;

    // Replace with a complete paged family and delete legacy iterators and enqueue mid-run.
    delete ports.installations;
    delete ports.openHeads;
    ports.installationPage = async function () {
      replacementCalls.push('paged.installationPage');
      expect(this).toBe(ports);
      return { installations: [instA], next: null };
    };
    ports.repositoryPage = async function () {
      replacementCalls.push('paged.repositoryPage');
      expect(this).toBe(ports);
      return {
        installationId: instA.installationId,
        repositories: [{ repositoryId: 'paged-repo' }],
        next: null,
      };
    };
    ports.openHeadPage = async function (_i, repositoryId) {
      replacementCalls.push('paged.openHeadPage');
      expect(this).toBe(ports);
      return {
        repositoryId,
        heads: [{ pullNumber: 10, headSha: sha('e') }],
        next: null,
      };
    };
    ports.enqueue = async function () {
      replacementCalls.push('replacement.enqueue');
      expect(this).toBe(ports);
      return 'reused';
    };

    paused.resolve();
    expect(await active).toEqual({ admitted: 2, reused: 0, failed: 0 });
    expect(replacementCalls).toEqual([]);
    expect(seenHeads).toEqual([
      {
        installationId: 'inst-a',
        head: { repositoryId: 'legacy-a', pullNumber: 1, headSha: sha('1') },
      },
      {
        installationId: 'inst-b',
        head: { repositoryId: 'legacy-b', pullNumber: 2, headSha: sha('2') },
      },
    ]);
    expect(receivers.every((entry) => entry.same)).toBe(true);

    // Next run uses the newly installed paged family and enqueue callback.
    expect(await sweep.run()).toEqual({ admitted: 0, reused: 1, failed: 0 });
    expect(replacementCalls).toEqual([
      'paged.installationPage',
      'paged.repositoryPage',
      'paged.openHeadPage',
      'replacement.enqueue',
    ]);
  });

  it('reads each selected port property once per run', async () => {
    let installationPageGets = 0;
    let repositoryPageGets = 0;
    let openHeadPageGets = 0;
    let legacyInstallationsGets = 0;
    let legacyOpenHeadsGets = 0;
    let enqueueGets = 0;

    const installationPage = vi.fn(async () => ({ installations: [instA], next: null }));
    const repositoryPage = vi.fn(async () => ({
      installationId: instA.installationId,
      repositories: [{ repositoryId: 'repo-a' }, { repositoryId: 'repo-b' }],
      next: null,
    }));
    const openHeadPage = vi.fn(async (_i: SweepInstallation, repositoryId: string) => ({
      repositoryId,
      heads: [{ pullNumber: 1, headSha: sha('a') }],
      next: null,
    }));
    const enqueue = vi.fn(async () => 'admitted' as const);

    const ports: OpenPrSweepPorts = {
      get installationPage() {
        installationPageGets++;
        return installationPage;
      },
      get repositoryPage() {
        repositoryPageGets++;
        return repositoryPage;
      },
      get openHeadPage() {
        openHeadPageGets++;
        return openHeadPage;
      },
      get installations(): NonNullable<OpenPrSweepPorts['installations']> {
        legacyInstallationsGets++;
        throw new Error('legacy reader should not be accessed when paged is complete');
      },
      get openHeads(): NonNullable<OpenPrSweepPorts['openHeads']> {
        legacyOpenHeadsGets++;
        throw new Error('legacy reader should not be accessed when paged is complete');
      },
      get enqueue() {
        enqueueGets++;
        return enqueue;
      },
    };

    const sweep = createOpenPrSweep(ports);
    expect(await sweep.run()).toEqual({ admitted: 2, reused: 0, failed: 0 });
    expect(installationPageGets).toBe(1);
    expect(repositoryPageGets).toBe(1);
    expect(openHeadPageGets).toBe(1);
    expect(enqueueGets).toBe(1);
    expect(legacyInstallationsGets).toBe(0);
    expect(legacyOpenHeadsGets).toBe(0);
  });

  it.each([
    ['installationPage'],
    ['repositoryPage'],
    ['openHeadPage'],
    ['installations'],
    ['openHeads'],
    ['enqueue'],
  ])('records a failed sweep without enumeration when reading %s throws', async (failingKey) => {
    const enqueue = vi.fn(async () => 'admitted' as const);
    const installationPage = vi.fn(async () => ({ installations: [instA], next: null }));
    const repositoryPage = vi.fn(async () => ({
      installationId: instA.installationId,
      repositories: [{ repositoryId: 'repo-a' }],
      next: null,
    }));
    const openHeadPage = vi.fn(async () => ({
      repositoryId: 'repo-a',
      heads: [{ pullNumber: 1, headSha: sha('a') }],
      next: null,
    }));
    const legacyInstallations = vi.fn(async function* () {
      yield instA;
    });
    const legacyOpenHeads = vi.fn(async function* () {
      yield { repositoryId: 'repo-a', pullNumber: 1, headSha: sha('a') };
    });

    const isLegacy = failingKey === 'installations' || failingKey === 'openHeads';
    const ports = {} as OpenPrSweepPorts;
    if (!isLegacy) {
      Object.defineProperty(ports, 'installationPage', {
        configurable: true,
        enumerable: true,
        get() {
          if (failingKey === 'installationPage') throw new Error('reader getter failed');
          return installationPage;
        },
      });
      Object.defineProperty(ports, 'repositoryPage', {
        configurable: true,
        enumerable: true,
        get() {
          if (failingKey === 'repositoryPage') throw new Error('reader getter failed');
          return repositoryPage;
        },
      });
      Object.defineProperty(ports, 'openHeadPage', {
        configurable: true,
        enumerable: true,
        get() {
          if (failingKey === 'openHeadPage') throw new Error('reader getter failed');
          return openHeadPage;
        },
      });
    } else {
      Object.defineProperty(ports, 'installations', {
        configurable: true,
        enumerable: true,
        get() {
          if (failingKey === 'installations') throw new Error('reader getter failed');
          return legacyInstallations;
        },
      });
      Object.defineProperty(ports, 'openHeads', {
        configurable: true,
        enumerable: true,
        get() {
          if (failingKey === 'openHeads') throw new Error('reader getter failed');
          return legacyOpenHeads;
        },
      });
    }
    Object.defineProperty(ports, 'enqueue', {
      configurable: true,
      enumerable: true,
      get() {
        if (failingKey === 'enqueue') throw new Error('enqueue getter failed');
        return enqueue;
      },
    });

    expect(await createOpenPrSweep(ports).run()).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(installationPage).not.toHaveBeenCalled();
    expect(repositoryPage).not.toHaveBeenCalled();
    expect(openHeadPage).not.toHaveBeenCalled();
    expect(legacyInstallations).not.toHaveBeenCalled();
    expect(legacyOpenHeads).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('rejects non-callable paged, legacy, and enqueue ports before enumeration', async () => {
    const pagedBad = {
      installationPage: vi.fn(async () => ({ installations: [instA], next: null })),
      repositoryPage: 'not-a-function',
      openHeadPage: vi.fn(async () => ({ repositoryId: 'repo-a', heads: [], next: null })),
      enqueue: vi.fn(async () => 'admitted' as const),
    } as unknown as OpenPrSweepPorts;
    expect(await createOpenPrSweep(pagedBad).run()).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(pagedBad.installationPage).not.toHaveBeenCalled();
    expect(pagedBad.enqueue).not.toHaveBeenCalled();

    const legacyMissingOpenHeads = {
      installations: vi.fn(async function* () {
        yield instA;
      }),
      enqueue: vi.fn(async () => 'admitted' as const),
    } as unknown as OpenPrSweepPorts;
    expect(await createOpenPrSweep(legacyMissingOpenHeads).run()).toEqual({
      admitted: 0,
      reused: 0,
      failed: 1,
    });
    expect(legacyMissingOpenHeads.installations).not.toHaveBeenCalled();
    expect(legacyMissingOpenHeads.enqueue).not.toHaveBeenCalled();

    const badEnqueue = {
      installations: vi.fn(async function* () {
        yield instA;
      }),
      openHeads: vi.fn(async function* () {
        yield { repositoryId: 'repo-a', pullNumber: 1, headSha: sha('a') };
      }),
      enqueue: null,
    } as unknown as OpenPrSweepPorts;
    expect(await createOpenPrSweep(badEnqueue).run()).toEqual({
      admitted: 0,
      reused: 0,
      failed: 1,
    });
    expect(badEnqueue.installations).not.toHaveBeenCalled();
    expect(badEnqueue.openHeads).not.toHaveBeenCalled();
  });

  it('retains page bounds and per-row error isolation when ports mutate mid-run', async () => {
    const entered = deferred();
    const paused = deferred();
    const enqueue = vi.fn(async () => 'admitted' as const);
    let headPageCalls = 0;

    const ports: OpenPrSweepPorts = {
      maxPagesPerListing: 1,
      async installationPage() {
        return { installations: [instA], next: null };
      },
      async repositoryPage(installation) {
        return {
          installationId: installation.installationId,
          repositories: [{ repositoryId: 'repo-a' }],
          next: null,
        };
      },
      async openHeadPage(_installation, repositoryId) {
        headPageCalls++;
        entered.resolve();
        await paused.promise;
        return {
          repositoryId,
          heads: [
            {
              pullNumber: 1,
              get headSha(): string {
                throw new Error('corrupt row');
              },
            },
            { pullNumber: 2, headSha: sha('b') },
          ],
          next: 'page-2-blocked-by-budget',
        };
      },
      enqueue,
    };

    const sweep = createOpenPrSweep(ports);
    const active = sweep.run();
    await entered.promise;

    ports.maxPagesPerListing = 10;
    delete ports.openHeadPage;
    Reflect.deleteProperty(ports, 'enqueue');

    paused.resolve();
    expect(await active).toEqual({ admitted: 1, reused: 0, failed: 2 });
    expect(headPageCalls).toBe(1);
    expect(enqueue).toHaveBeenCalledOnce();
    expect(enqueue).toHaveBeenCalledWith(instA, {
      repositoryId: 'repo-a',
      pullNumber: 2,
      headSha: sha('b'),
    });
  });

  it('recovers on the next scheduled tick after a reader access failure', async () => {
    vi.useFakeTimers();
    try {
      let broken = true;
      const installationPage = vi.fn(async () => ({ installations: [instA], next: null }));
      const repositoryPage = vi.fn(async () => ({
        installationId: instA.installationId,
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      }));
      const openHeadPage = vi.fn(async () => ({
        repositoryId: 'repo-a',
        heads: [{ pullNumber: 5, headSha: sha('5') }],
        next: null,
      }));
      const enqueue = vi.fn(async () => 'admitted' as const);

      const ports: OpenPrSweepPorts = {
        get installationPage() {
          if (broken) throw new Error('temporary reader outage');
          return installationPage;
        },
        repositoryPage,
        openHeadPage,
        enqueue,
      };

      const report = vi.fn<(result: SweepResult) => void>();
      const onReportError = vi.fn();
      const sweep = createOpenPrSweep(ports);
      const stop = sweep.schedule(100, report, onReportError);

      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenNthCalledWith(1, { admitted: 0, reused: 0, failed: 1 });
      expect(enqueue).not.toHaveBeenCalled();

      broken = false;
      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenNthCalledWith(2, { admitted: 1, reused: 0, failed: 0 });
      expect(enqueue).toHaveBeenCalledOnce();
      expect(onReportError).not.toHaveBeenCalled();
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
