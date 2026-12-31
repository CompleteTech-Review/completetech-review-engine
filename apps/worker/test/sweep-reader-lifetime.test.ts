import { describe, expect, it, vi } from 'vitest';
import {
  createOpenPrSweep,
  type InstallationPage,
  type OpenHeadPage,
  type OpenPrSweepPorts,
  type RepositoryPage,
  type SweepHead,
  type SweepInstallation,
} from '../src/open-pr-sweep.js';

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const installationA: SweepInstallation = { tenantId: 'tenant-a', installationId: 'inst-a' };
const installationB: SweepInstallation = { tenantId: 'tenant-b', installationId: 'inst-b' };
const headA: SweepHead = { repositoryId: 'repo-a', pullNumber: 1, headSha: 'a'.repeat(40) };
const headB: SweepHead = { repositoryId: 'repo-b', pullNumber: 2, headSha: 'b'.repeat(40) };

describe('open PR sweep reader lifetime', () => {
  it('keeps the original paged readers, enqueue callback, and receivers when ports are replaced mid-run', async () => {
    const firstInstallPage = deferred<InstallationPage>();
    const firstRepoPage = deferred<RepositoryPage>();
    const receivers: { method: string; receiver: unknown }[] = [];

    const originalInstallationPage = vi.fn(async function (
      this: unknown,
      after: string | null,
    ): Promise<InstallationPage> {
      receivers.push({ method: 'installationPage', receiver: this });
      if (after === null) return firstInstallPage.promise;
      return { installations: [installationB], next: null };
    });
    const originalRepositoryPage = vi.fn(async function (
      this: unknown,
      installation: SweepInstallation,
      _after: string | null,
    ): Promise<RepositoryPage> {
      receivers.push({ method: 'repositoryPage', receiver: this });
      if (installation.installationId === 'inst-a') return firstRepoPage.promise;
      return {
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-b' }],
        next: null,
      };
    });
    const originalOpenHeadPage = vi.fn(async function (
      this: unknown,
      _installation: SweepInstallation,
      repositoryId: string,
      _after: string | null,
    ): Promise<OpenHeadPage> {
      receivers.push({ method: 'openHeadPage', receiver: this });
      const head = repositoryId === 'repo-a' ? headA : headB;
      return {
        repositoryId,
        heads: [{ pullNumber: head.pullNumber, headSha: head.headSha }],
        next: null,
      };
    });
    const originalEnqueue = vi.fn(async function (
      this: unknown,
      _installation: SweepInstallation,
      _head: SweepHead,
    ) {
      receivers.push({ method: 'enqueue', receiver: this });
      return 'admitted' as const;
    });

    const replacementInstallationPage = vi.fn(async function (
      this: unknown,
      _after: string | null,
    ): Promise<InstallationPage> {
      return { installations: [installationA], next: null };
    });
    const replacementRepositoryPage = vi.fn(async function (
      this: unknown,
      installation: SweepInstallation,
      _after: string | null,
    ): Promise<RepositoryPage> {
      return {
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      };
    });
    const replacementOpenHeadPage = vi.fn(async function (
      this: unknown,
      _installation: SweepInstallation,
      repositoryId: string,
      _after: string | null,
    ): Promise<OpenHeadPage> {
      return {
        repositoryId,
        heads: [{ pullNumber: headA.pullNumber, headSha: headA.headSha }],
        next: null,
      };
    });
    const replacementEnqueue = vi.fn(async function (
      this: unknown,
      _installation: SweepInstallation,
      _head: SweepHead,
    ) {
      return 'reused' as const;
    });
    const legacyInstallations = vi.fn(async function* () {
      yield installationA;
    });
    const legacyOpenHeads = vi.fn(async function* () {
      yield headA;
    });

    const ports: OpenPrSweepPorts = {
      installationPage: originalInstallationPage,
      repositoryPage: originalRepositoryPage,
      openHeadPage: originalOpenHeadPage,
      enqueue: originalEnqueue,
    };

    const sweep = createOpenPrSweep(ports);
    const runPromise = sweep.run();
    await vi.waitFor(() => expect(originalInstallationPage).toHaveBeenCalledOnce());

    // Replace all paged readers and enqueue, and add legacy iterators while the installation page is pending.
    ports.installationPage = replacementInstallationPage;
    ports.repositoryPage = replacementRepositoryPage;
    ports.openHeadPage = replacementOpenHeadPage;
    ports.installations = legacyInstallations;
    ports.openHeads = legacyOpenHeads;
    ports.enqueue = replacementEnqueue;

    firstInstallPage.resolve({ installations: [installationA], next: 'page-2' });
    await vi.waitFor(() => expect(originalRepositoryPage).toHaveBeenCalledOnce());

    // Also delete the methods while the repository page is pending.
    delete ports.installationPage;
    delete ports.repositoryPage;
    delete ports.openHeadPage;
    delete ports.installations;
    delete ports.openHeads;

    firstRepoPage.resolve({
      installationId: installationA.installationId,
      repositories: [{ repositoryId: 'repo-a' }],
      next: null,
    });

    expect(await runPromise).toEqual({ admitted: 2, reused: 0, failed: 0 });
    expect(originalInstallationPage).toHaveBeenCalledTimes(2);
    expect(originalRepositoryPage).toHaveBeenCalledTimes(2);
    expect(originalOpenHeadPage).toHaveBeenCalledTimes(2);
    expect(originalEnqueue).toHaveBeenCalledTimes(2);
    expect(originalEnqueue).toHaveBeenNthCalledWith(1, installationA, headA);
    expect(originalEnqueue).toHaveBeenNthCalledWith(2, installationB, headB);
    expect(replacementInstallationPage).not.toHaveBeenCalled();
    expect(replacementRepositoryPage).not.toHaveBeenCalled();
    expect(replacementOpenHeadPage).not.toHaveBeenCalled();
    expect(replacementEnqueue).not.toHaveBeenCalled();
    expect(legacyInstallations).not.toHaveBeenCalled();
    expect(legacyOpenHeads).not.toHaveBeenCalled();
    expect(receivers.every((entry) => entry.receiver === ports)).toBe(true);

    // A subsequent run picks up the replacement ports and reuses the already-admitted head.
    const nextReceivers: unknown[] = [];
    ports.installationPage = vi.fn(async function (this: unknown) {
      nextReceivers.push(this);
      return { installations: [installationA], next: null };
    });
    ports.repositoryPage = vi.fn(async function (this: unknown, installation: SweepInstallation) {
      nextReceivers.push(this);
      return {
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      };
    });
    ports.openHeadPage = vi.fn(async function (
      this: unknown,
      _installation: SweepInstallation,
      repositoryId: string,
    ) {
      nextReceivers.push(this);
      return {
        repositoryId,
        heads: [{ pullNumber: headA.pullNumber, headSha: headA.headSha }],
        next: null,
      };
    });
    ports.enqueue = vi.fn(async function (
      this: unknown,
      _installation: SweepInstallation,
      _head: SweepHead,
    ) {
      nextReceivers.push(this);
      return 'reused' as const;
    });

    expect(await sweep.run()).toEqual({ admitted: 0, reused: 1, failed: 0 });
    expect(ports.enqueue).toHaveBeenCalledWith(installationA, headA);
    expect(nextReceivers).toEqual([ports, ports, ports, ports]);
    expect(originalEnqueue).toHaveBeenCalledTimes(2);
  });

  it('keeps the original legacy iterators, enqueue callback, and receivers when replaced mid-run', async () => {
    const resumeInstallations = deferred<void>();
    const admitted = new Set<string>();
    const receivers: { method: string; receiver: unknown }[] = [];

    const originalInstallations = vi.fn(async function* (this: unknown) {
      receivers.push({ method: 'installations', receiver: this });
      yield installationA;
      await resumeInstallations.promise;
      yield installationB;
    });
    const originalOpenHeads = vi.fn(async function* (
      this: unknown,
      installation: SweepInstallation,
    ) {
      receivers.push({ method: 'openHeads', receiver: this });
      yield installation.installationId === 'inst-a' ? headA : headB;
    });
    const originalEnqueue = vi.fn(async function (
      this: unknown,
      installation: SweepInstallation,
      head: SweepHead,
    ) {
      receivers.push({ method: 'enqueue', receiver: this });
      const key = `${installation.installationId}:${head.repositoryId}:${head.pullNumber}:${head.headSha}`;
      if (admitted.has(key)) return 'reused' as const;
      admitted.add(key);
      return 'admitted' as const;
    });

    const pagedInstallationPage = vi.fn(async () => ({
      installations: [installationA],
      next: null,
    }));
    const pagedRepositoryPage = vi.fn(async (installation: SweepInstallation) => ({
      installationId: installation.installationId,
      repositories: [{ repositoryId: 'repo-a' }],
      next: null,
    }));
    const pagedOpenHeadPage = vi.fn(
      async (_installation: SweepInstallation, repositoryId: string) => ({
        repositoryId,
        heads: [{ pullNumber: headA.pullNumber, headSha: headA.headSha }],
        next: null,
      }),
    );
    const replacementEnqueue = vi.fn(async function (
      this: unknown,
      installation: SweepInstallation,
      head: SweepHead,
    ) {
      const key = `${installation.installationId}:${head.repositoryId}:${head.pullNumber}:${head.headSha}`;
      return admitted.has(key) ? ('reused' as const) : ('admitted' as const);
    });

    const ports: OpenPrSweepPorts = {
      installations: originalInstallations,
      openHeads: originalOpenHeads,
      enqueue: originalEnqueue,
    };

    const sweep = createOpenPrSweep(ports);
    const runPromise = sweep.run();
    await vi.waitFor(() => expect(originalEnqueue).toHaveBeenCalledOnce());

    // Mutate ports to paged readers and replace enqueue mid-run.
    delete ports.installations;
    delete ports.openHeads;
    ports.installationPage = pagedInstallationPage;
    ports.repositoryPage = pagedRepositoryPage;
    ports.openHeadPage = pagedOpenHeadPage;
    ports.enqueue = replacementEnqueue;

    resumeInstallations.resolve();

    expect(await runPromise).toEqual({ admitted: 2, reused: 0, failed: 0 });
    expect(originalInstallations).toHaveBeenCalledOnce();
    expect(originalOpenHeads).toHaveBeenCalledTimes(2);
    expect(originalEnqueue).toHaveBeenCalledTimes(2);
    expect(originalEnqueue).toHaveBeenNthCalledWith(1, installationA, headA);
    expect(originalEnqueue).toHaveBeenNthCalledWith(2, installationB, headB);
    expect(pagedInstallationPage).not.toHaveBeenCalled();
    expect(pagedRepositoryPage).not.toHaveBeenCalled();
    expect(pagedOpenHeadPage).not.toHaveBeenCalled();
    expect(replacementEnqueue).not.toHaveBeenCalled();
    expect(receivers.every((entry) => entry.receiver === ports)).toBe(true);

    // Subsequent run uses the replacement paged readers and reuses the admitted head.
    expect(await sweep.run()).toEqual({ admitted: 0, reused: 1, failed: 0 });
    expect(pagedInstallationPage).toHaveBeenCalledOnce();
    expect(pagedRepositoryPage).toHaveBeenCalledOnce();
    expect(pagedOpenHeadPage).toHaveBeenCalledOnce();
    expect(replacementEnqueue).toHaveBeenCalledWith(installationA, headA);
  });

  it('reads each selected callback property once per run', async () => {
    const counts = {
      installationPage: 0,
      repositoryPage: 0,
      openHeadPage: 0,
      installations: 0,
      openHeads: 0,
      enqueue: 0,
    };
    const installationPage = vi.fn(async () => ({
      installations: [installationA],
      next: null,
    }));
    const repositoryPage = vi.fn(async (installation: SweepInstallation) => ({
      installationId: installation.installationId,
      repositories: [{ repositoryId: 'repo-a' }],
      next: null,
    }));
    const openHeadPage = vi.fn(async (_installation: SweepInstallation, repositoryId: string) => ({
      repositoryId,
      heads: [{ pullNumber: headA.pullNumber, headSha: headA.headSha }],
      next: null,
    }));
    const enqueue = vi.fn(async () => 'admitted' as const);

    const legacyInstallations = vi.fn(async function* () {
      yield installationA;
    });
    const legacyOpenHeads = vi.fn(async function* () {
      yield headA;
    });
    const ports: OpenPrSweepPorts = {
      get installationPage() {
        counts.installationPage++;
        return installationPage;
      },
      get repositoryPage() {
        counts.repositoryPage++;
        return repositoryPage;
      },
      get openHeadPage() {
        counts.openHeadPage++;
        return openHeadPage;
      },
      get installations() {
        counts.installations++;
        return legacyInstallations;
      },
      get openHeads() {
        counts.openHeads++;
        return legacyOpenHeads;
      },
      get enqueue() {
        counts.enqueue++;
        return enqueue;
      },
    };

    expect(await createOpenPrSweep(ports).run()).toEqual({ admitted: 1, reused: 0, failed: 0 });
    expect(counts).toEqual({
      installationPage: 1,
      repositoryPage: 1,
      openHeadPage: 1,
      installations: 0,
      openHeads: 0,
      enqueue: 1,
    });
  });

  it('retains overlap protection, partial config failure, page budgets, and row recovery', async () => {
    const partialPorts: OpenPrSweepPorts = {
      installationPage: vi.fn(async () => ({ installations: [installationA], next: null })),
      enqueue: vi.fn(async () => 'admitted' as const),
    };
    expect(await createOpenPrSweep(partialPorts).run()).toEqual({
      admitted: 0,
      reused: 0,
      failed: 1,
    });
    expect(partialPorts.enqueue).not.toHaveBeenCalled();

    const budgetedPorts: OpenPrSweepPorts = {
      maxPagesPerListing: 1,
      installationPage: vi.fn(async () => ({
        installations: [
          {
            get tenantId(): string {
              throw new Error('corrupt row');
            },
            installationId: 'bad',
          },
          installationA,
        ],
        next: 'more-pages',
      })),
      repositoryPage: vi.fn(async (installation: SweepInstallation) => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      })),
      openHeadPage: vi.fn(async (_installation: SweepInstallation, repositoryId: string) => ({
        repositoryId,
        heads: [{ pullNumber: headA.pullNumber, headSha: headA.headSha }],
        next: null,
      })),
      enqueue: vi.fn(async () => 'admitted' as const),
    };
    const budgetedSweep = createOpenPrSweep(budgetedPorts);
    expect(await budgetedSweep.run()).toEqual({ admitted: 1, reused: 0, failed: 2 });

    const wait = deferred<void>();
    budgetedPorts.enqueue = vi.fn(async () => {
      await wait.promise;
      return 'admitted' as const;
    });
    const inFlight = budgetedSweep.run();
    await vi.waitFor(() => expect(budgetedPorts.enqueue).toHaveBeenCalledOnce());
    await expect(budgetedSweep.run()).rejects.toThrow('already running');
    wait.resolve();
    expect(await inFlight).toEqual({ admitted: 1, reused: 0, failed: 2 });
  });
});
