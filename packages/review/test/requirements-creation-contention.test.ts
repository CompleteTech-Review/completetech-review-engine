import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  consumeSharedPrContext,
  type TrustedSharedContextReader,
  type TrustedSharedContextRequirementsLoader,
} from '../src/shared-pr-context-consumer.js';
import type {
  SharedPrContextArtifact,
  SharedPrContextArtifactRepository,
} from '../src/shared-pr-context-artifact.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const RUN_ID = '00000000-0000-4000-8000-000000000002';
const SNAPSHOT_ID = '00000000-0000-4000-8000-000000000003';
const REPOSITORY_ID = '00000000-0000-4000-8000-000000000004';
const INSTALLATION_ID = '00000000-0000-4000-8000-000000000005';
const HEAD_SHA = 'a'.repeat(40);
const DOMAIN_PREFIX = 'ctr-shared-pr-context-v1\n';

const binding = {
  tenantId: TENANT_ID,
  runId: RUN_ID,
  snapshotId: SNAPSHOT_ID,
  repositoryId: REPOSITORY_ID,
  pullNumber: 42,
  headSha: HEAD_SHA,
  app: 'review' as const,
  installationId: INSTALLATION_ID,
  githubAppId: 1,
  githubInstallationId: 2,
  githubRepositoryId: 3,
  owner: 'fixture-owner',
  repo: 'fixture-repo',
};

const document = JSON.stringify({
  schemaVersion: 1,
  app: binding.app,
  installationId: binding.githubInstallationId,
  repositoryId: binding.githubRepositoryId,
  owner: binding.owner,
  repo: binding.repo,
  pullNumber: binding.pullNumber,
  headSha: binding.headSha,
  baseSha: 'b'.repeat(40),
  mergeBaseSha: 'c'.repeat(40),
  files: [],
  diff: '',
});

const admittedCapture = {
  tenantId: binding.tenantId,
  runId: binding.runId,
  snapshotId: binding.snapshotId,
  repositoryId: binding.repositoryId,
  pullNumber: binding.pullNumber,
  headSha: binding.headSha,
  app: binding.app,
  installationId: binding.installationId,
  githubAppId: binding.githubAppId,
  document,
  contentHash: createHash('sha256').update(document, 'utf8').digest('hex'),
};

const request = {
  tenantId: TENANT_ID,
  runId: RUN_ID,
  expectedHeadSha: HEAD_SHA,
  budgetBytes: 4_194_304,
};

const sectionBinding = {
  formatVersion: 1 as const,
  tenantId: binding.tenantId,
  runId: binding.runId,
  snapshotId: binding.snapshotId,
  headSha: binding.headSha,
};

type RequirementItem = { id: string; text: string };

const sourceA = {
  sourceId: 'fixture-requirements-source-a-v1',
  items: [
    { id: 'REQ-A-2', text: 'Second requirement from source A.' },
    { id: 'REQ-A-1', text: 'First requirement from source A.' },
  ] satisfies RequirementItem[],
};

const sourceB = {
  sourceId: 'fixture-requirements-source-b-v1',
  items: [
    { id: 'REQ-B-2', text: 'Second requirement from source B.' },
    { id: 'REQ-B-1', text: 'First requirement from source B.' },
  ] satisfies RequirementItem[],
};

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeCompleteSection(sourceId: string, items: readonly RequirementItem[]) {
  return {
    ...sectionBinding,
    status: 'complete' as const,
    sourceId,
    sourceDigest: sha256(JSON.stringify(items)),
    items: items.map((item) => ({ ...item })),
  };
}

function makeReader(): TrustedSharedContextReader & {
  read: ReturnType<typeof vi.fn<TrustedSharedContextReader['read']>>;
} {
  return {
    read: vi.fn<TrustedSharedContextReader['read']>(async (_request, signal) => {
      signal?.throwIfAborted();
      return { binding, capture: { ...admittedCapture } };
    }),
  };
}

function makeLoader(
  source: { sourceId: string; items: readonly RequirementItem[] },
  run?: (signal?: AbortSignal) => Promise<unknown>,
): TrustedSharedContextRequirementsLoader & {
  load: ReturnType<typeof vi.fn<TrustedSharedContextRequirementsLoader['load']>>;
} {
  return {
    load: vi.fn<TrustedSharedContextRequirementsLoader['load']>(async (receivedBinding, signal) => {
      expect(Object.isFrozen(receivedBinding)).toBe(true);
      expect(receivedBinding).toEqual({
        tenantId: binding.tenantId,
        runId: binding.runId,
        snapshotId: binding.snapshotId,
        headSha: binding.headSha,
      });
      if (run) return run(signal);
      return makeCompleteSection(source.sourceId, source.items);
    }),
  };
}

type Waiter = {
  create: () => Promise<SharedPrContextArtifact>;
  signal: AbortSignal | undefined;
  resolve: (value: SharedPrContextArtifact) => void;
  reject: (reason?: unknown) => void;
  cleanup: () => void;
};

type KeyState = {
  committed?: SharedPrContextArtifact;
  creating: boolean;
  waiters: Waiter[];
};

function createSerializedRepository(options?: { loseFirstCommitAck?: Error }) {
  const keys = new Map<string, KeyState>();
  const waiterAdded = new Map<string, ReturnType<typeof deferred<void>>>();
  let activeCreators = 0;
  let maxConcurrentCreators = 0;
  let lostAckError = options?.loseFirstCommitAck;

  const keyString = (key: Readonly<{ tenantId: string; runId: string }>) =>
    JSON.stringify([key.tenantId, key.runId]);

  const getState = (id: string): KeyState => {
    let state = keys.get(id);
    if (!state) {
      state = { creating: false, waiters: [] };
      keys.set(id, state);
    }
    return state;
  };

  const notifyWaiterAdded = (id: string) => {
    waiterAdded.get(id)?.resolve();
  };

  const waitForWaiter = async (key: Readonly<{ tenantId: string; runId: string }>) => {
    const id = keyString(key);
    const state = keys.get(id);
    if (state && state.waiters.length > 0) return;
    let pending = waiterAdded.get(id);
    if (!pending) {
      pending = deferred<void>();
      waiterAdded.set(id, pending);
    }
    await pending.promise;
  };

  const promoteNextWaiter = (id: string, state: KeyState) => {
    while (state.waiters.length > 0) {
      const next = state.waiters.shift()!;
      next.cleanup();
      if (next.signal?.aborted) {
        next.reject(next.signal.reason);
        continue;
      }
      void runCreator(id, state, next.create, next.signal, next.resolve, next.reject, true);
      return;
    }
  };

  const runCreator = async (
    id: string,
    state: KeyState,
    create: () => Promise<SharedPrContextArtifact>,
    _signal: AbortSignal | undefined,
    resolve: (value: SharedPrContextArtifact) => void,
    reject: (reason?: unknown) => void,
    isWaiter: boolean,
  ) => {
    state.creating = true;
    activeCreators += 1;
    maxConcurrentCreators = Math.max(maxConcurrentCreators, activeCreators);
    try {
      const artifact = await create();
      const committed = Object.freeze({ ...artifact });
      state.committed = committed;
      const pendingWaiters = state.waiters.splice(0, state.waiters.length);
      for (const waiter of pendingWaiters) {
        waiter.cleanup();
        if (waiter.signal?.aborted) {
          waiter.reject(waiter.signal.reason);
        } else {
          waiter.resolve(committed);
        }
      }
      if (!isWaiter && lostAckError) {
        const error = lostAckError;
        lostAckError = undefined;
        reject(error);
      } else {
        resolve(committed);
      }
    } catch (error) {
      activeCreators -= 1;
      state.creating = false;
      reject(error);
      if (!state.committed) {
        promoteNextWaiter(id, state);
      }
      return;
    }
    activeCreators -= 1;
    state.creating = false;
  };

  const repository: SharedPrContextArtifactRepository = {
    async getOrCreate(key, create, signal) {
      signal?.throwIfAborted();
      const id = keyString(key);
      const state = getState(id);
      if (state.committed) {
        return { ...state.committed };
      }

      if (!state.creating) {
        return await new Promise<SharedPrContextArtifact>((resolve, reject) => {
          void runCreator(id, state, create, signal, resolve, reject, false);
        });
      }

      return await new Promise<SharedPrContextArtifact>((resolve, reject) => {
        const onAbort = () => {
          const index = state.waiters.indexOf(waiter);
          if (index >= 0) state.waiters.splice(index, 1);
          waiter.cleanup();
          reject(signal?.reason);
        };
        const waiter: Waiter = {
          create,
          signal,
          resolve,
          reject,
          cleanup: () => {
            signal?.removeEventListener('abort', onAbort);
          },
        };
        state.waiters.push(waiter);
        signal?.addEventListener('abort', onAbort, { once: true });
        notifyWaiterAdded(id);
      });
    },
  };

  return {
    repository,
    waitForWaiter,
    hasCommitted: (key: Readonly<{ tenantId: string; runId: string }>) =>
      keys.get(keyString(key))?.committed !== undefined,
    waiterCount: (key: Readonly<{ tenantId: string; runId: string }>) =>
      keys.get(keyString(key))?.waiters.length ?? 0,
    getMaxConcurrentCreators: () => maxConcurrentCreators,
  };
}

function parseArtifactPayload(artifact: SharedPrContextArtifact) {
  expect(artifact.formatVersion).toBe(1);
  expect(artifact.encodedContext.startsWith(DOMAIN_PREFIX)).toBe(true);
  expect(artifact.byteLength).toBe(Buffer.byteLength(artifact.encodedContext, 'utf8'));
  expect(artifact.contextHash).toBe(sha256(artifact.encodedContext));
  return JSON.parse(artifact.encodedContext.slice(DOMAIN_PREFIX.length)) as {
    captureContentHash: string;
    auxiliary: {
      requirements: {
        formatVersion: number;
        status: string;
        tenantId: string;
        runId: string;
        snapshotId: string;
        headSha: string;
        sourceId?: string;
        sourceDigest?: string;
        items?: RequirementItem[];
      };
      symbols: { status: string };
      evidence: { status: string };
    };
  };
}

function sortedItems(items: readonly RequirementItem[]): RequirementItem[] {
  return [...items].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

describe('shared PR context requirements loader creation contention', () => {
  it('commits only the winning loader source under competing first reads while both callers check authority', async () => {
    const repo = createSerializedRepository();
    const readerA = makeReader();
    const readerB = makeReader();
    const loaderAEntered = deferred<void>();
    const releaseLoaderA = deferred<void>();

    const loaderA = makeLoader(sourceA, async () => {
      loaderAEntered.resolve();
      await releaseLoaderA.promise;
      return makeCompleteSection(sourceA.sourceId, sourceA.items);
    });
    const loaderB = makeLoader(sourceB);

    const callA = consumeSharedPrContext(readerA, repo.repository, request, undefined, loaderA);
    await loaderAEntered.promise;

    const callB = consumeSharedPrContext(readerB, repo.repository, request, undefined, loaderB);
    await repo.waitForWaiter({ tenantId: TENANT_ID, runId: RUN_ID });

    expect(readerA.read).toHaveBeenCalledTimes(1);
    expect(readerB.read).toHaveBeenCalledTimes(1);
    expect(loaderA.load).toHaveBeenCalledTimes(1);
    expect(loaderB.load).not.toHaveBeenCalled();

    releaseLoaderA.resolve();
    const [resultA, resultB] = await Promise.all([callA, callB]);

    expect(resultB).toEqual(resultA);
    expect(Object.isFrozen(resultA)).toBe(true);
    expect(Object.isFrozen(resultB)).toBe(true);
    expect(repo.getMaxConcurrentCreators()).toBe(1);
    expect(loaderA.load).toHaveBeenCalledTimes(1);
    expect(loaderB.load).not.toHaveBeenCalled();

    const body = parseArtifactPayload(resultA);
    expect(body.captureContentHash).toBe(admittedCapture.contentHash);
    expect(body.auxiliary.requirements).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId: sourceA.sourceId,
      sourceDigest: sha256(JSON.stringify(sourceA.items)),
      items: sortedItems(sourceA.items),
    });
    expect(resultA.encodedContext).not.toContain(sourceB.sourceId);
    expect(resultA.encodedContext).not.toContain('REQ-B-1');
    expect(resultA.encodedContext).not.toContain('REQ-B-2');

    // A later replay with caller B rechecks capture authority and returns A's committed bytes.
    const replayB = await consumeSharedPrContext(
      readerB,
      repo.repository,
      request,
      undefined,
      loaderB,
    );
    expect(replayB).toEqual(resultA);
    expect(readerB.read).toHaveBeenCalledTimes(2);
    expect(loaderA.load).toHaveBeenCalledTimes(1);
    expect(loaderB.load).not.toHaveBeenCalled();
  });

  it('replays committed bytes after a lost acknowledgement without invoking either loader', async () => {
    const lostAck = new Error('fixture acknowledgement lost after commit');
    const repo = createSerializedRepository({ loseFirstCommitAck: lostAck });
    const readerA = makeReader();
    const readerB = makeReader();
    const loaderA = makeLoader(sourceA);
    const loaderB = makeLoader(sourceB);

    await expect(
      consumeSharedPrContext(readerA, repo.repository, request, undefined, loaderA),
    ).rejects.toBe(lostAck);

    expect(repo.hasCommitted({ tenantId: TENANT_ID, runId: RUN_ID })).toBe(true);
    expect(loaderA.load).toHaveBeenCalledTimes(1);
    expect(loaderB.load).not.toHaveBeenCalled();

    const replayA = await consumeSharedPrContext(
      readerA,
      repo.repository,
      request,
      undefined,
      loaderA,
    );
    const replayB = await consumeSharedPrContext(
      readerB,
      repo.repository,
      request,
      undefined,
      loaderB,
    );

    expect(replayB).toEqual(replayA);
    expect(readerA.read).toHaveBeenCalledTimes(2);
    expect(readerB.read).toHaveBeenCalledTimes(1);
    expect(loaderA.load).toHaveBeenCalledTimes(1);
    expect(loaderB.load).not.toHaveBeenCalled();

    const body = parseArtifactPayload(replayA);
    expect(body.auxiliary.requirements.sourceId).toBe(sourceA.sourceId);
    expect(body.auxiliary.requirements.sourceDigest).toBe(sha256(JSON.stringify(sourceA.items)));
    expect(body.auxiliary.requirements.items).toEqual(sortedItems(sourceA.items));
    expect(replayA.encodedContext).not.toContain(sourceB.sourceId);
  });

  it('lets a waiting caller build a clean artifact after the initial load fails before commit', async () => {
    const repo = createSerializedRepository();
    const readerA = makeReader();
    const readerB = makeReader();
    const loaderAEntered = deferred<void>();
    const releaseLoaderA = deferred<void>();
    const loadFailure = new Error('initial requirements load failed before commit');
    const stagedPartialItems: RequirementItem[] = [];

    const loaderA = makeLoader(sourceA, async () => {
      stagedPartialItems.push({ id: 'REQ-A-PARTIAL', text: 'Uncommitted partial item.' });
      loaderAEntered.resolve();
      await releaseLoaderA.promise;
      throw loadFailure;
    });
    const loaderB = makeLoader(sourceB);

    const callA = consumeSharedPrContext(readerA, repo.repository, request, undefined, loaderA);
    await loaderAEntered.promise;

    const callB = consumeSharedPrContext(readerB, repo.repository, request, undefined, loaderB);
    await repo.waitForWaiter({ tenantId: TENANT_ID, runId: RUN_ID });

    expect(stagedPartialItems).toHaveLength(1);
    expect(repo.hasCommitted({ tenantId: TENANT_ID, runId: RUN_ID })).toBe(false);

    releaseLoaderA.resolve();
    await expect(callA).rejects.toBe(loadFailure);

    const resultB = await callB;
    expect(repo.getMaxConcurrentCreators()).toBe(1);
    expect(loaderA.load).toHaveBeenCalledTimes(1);
    expect(loaderB.load).toHaveBeenCalledTimes(1);
    expect(readerA.read).toHaveBeenCalledTimes(1);
    expect(readerB.read).toHaveBeenCalledTimes(1);

    const body = parseArtifactPayload(resultB);
    expect(body.auxiliary.requirements).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId: sourceB.sourceId,
      sourceDigest: sha256(JSON.stringify(sourceB.items)),
      items: sortedItems(sourceB.items),
    });
    expect(resultB.encodedContext).not.toContain('REQ-A-PARTIAL');
    expect(resultB.encodedContext).not.toContain(sourceA.sourceId);

    const replay = await consumeSharedPrContext(
      readerA,
      repo.repository,
      request,
      undefined,
      loaderA,
    );
    expect(replay).toEqual(resultB);
    expect(readerA.read).toHaveBeenCalledTimes(2);
    expect(loaderA.load).toHaveBeenCalledTimes(1);
    expect(loaderB.load).toHaveBeenCalledTimes(1);
  });

  it('keeps a malformed partial section from committing or leaking into the waiting caller', async () => {
    const repo = createSerializedRepository();
    const readerA = makeReader();
    const readerB = makeReader();
    const loaderAEntered = deferred<void>();
    const releaseLoaderA = deferred<void>();

    const loaderA = makeLoader(sourceA, async () => {
      loaderAEntered.resolve();
      await releaseLoaderA.promise;
      return {
        ...sectionBinding,
        status: 'partial',
        sourceId: sourceA.sourceId,
        sourceDigest: sha256(JSON.stringify(sourceA.items)),
        items: [{ id: 'REQ-A-PARTIAL', text: 'Partial section must be rejected.' }],
      };
    });
    const loaderB = makeLoader(sourceB);

    const callA = consumeSharedPrContext(readerA, repo.repository, request, undefined, loaderA);
    await loaderAEntered.promise;

    const callB = consumeSharedPrContext(readerB, repo.repository, request, undefined, loaderB);
    await repo.waitForWaiter({ tenantId: TENANT_ID, runId: RUN_ID });

    releaseLoaderA.resolve();
    await expect(callA).rejects.toThrow('requirements section rejected');

    const resultB = await callB;
    const body = parseArtifactPayload(resultB);
    expect(body.auxiliary.requirements).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId: sourceB.sourceId,
      sourceDigest: sha256(JSON.stringify(sourceB.items)),
      items: sortedItems(sourceB.items),
    });
    expect(resultB.encodedContext).not.toContain('REQ-A-PARTIAL');
    expect(resultB.encodedContext).not.toContain(sourceA.sourceId);
  });

  it('cancels a waiting caller independently without aborting the creator or poisoning committed bytes', async () => {
    const repo = createSerializedRepository();
    const readerA = makeReader();
    const readerB = makeReader();
    const readerC = makeReader();
    const controllerA = new AbortController();
    const controllerB = new AbortController();
    const loaderAEntered = deferred<void>();
    const releaseLoaderA = deferred<void>();
    const cancelReason = new Error('waiter B cancelled independently');

    const loaderA = makeLoader(sourceA, async (signal) => {
      expect(signal).toBe(controllerA.signal);
      loaderAEntered.resolve();
      await releaseLoaderA.promise;
      return makeCompleteSection(sourceA.sourceId, sourceA.items);
    });
    const loaderB = makeLoader(sourceB);
    const loaderC = makeLoader(sourceB);

    const callA = consumeSharedPrContext(
      readerA,
      repo.repository,
      request,
      controllerA.signal,
      loaderA,
    );
    await loaderAEntered.promise;

    const callB = consumeSharedPrContext(
      readerB,
      repo.repository,
      request,
      controllerB.signal,
      loaderB,
    );
    await repo.waitForWaiter({ tenantId: TENANT_ID, runId: RUN_ID });
    expect(repo.waiterCount({ tenantId: TENANT_ID, runId: RUN_ID })).toBe(1);

    controllerB.abort(cancelReason);
    await expect(callB).rejects.toBe(cancelReason);
    expect(repo.waiterCount({ tenantId: TENANT_ID, runId: RUN_ID })).toBe(0);
    expect(controllerA.signal.aborted).toBe(false);
    expect(loaderB.load).not.toHaveBeenCalled();

    releaseLoaderA.resolve();
    const resultA = await callA;
    const body = parseArtifactPayload(resultA);
    expect(body.auxiliary.requirements.sourceId).toBe(sourceA.sourceId);
    expect(body.auxiliary.requirements.items).toEqual(sortedItems(sourceA.items));

    // Committed bytes remain usable by a later authorized caller without reloading.
    const resultC = await consumeSharedPrContext(
      readerC,
      repo.repository,
      request,
      undefined,
      loaderC,
    );
    expect(resultC).toEqual(resultA);
    expect(readerC.read).toHaveBeenCalledTimes(1);
    expect(loaderA.load).toHaveBeenCalledTimes(1);
    expect(loaderB.load).not.toHaveBeenCalled();
    expect(loaderC.load).not.toHaveBeenCalled();
  });

  it('denies an unauthorized competing caller without invoking its loader or affecting the winner', async () => {
    const repo = createSerializedRepository();
    const readerA = makeReader();
    const denied = new Error('capture access denied');
    const readerB = makeReader();
    readerB.read.mockRejectedValueOnce(denied);
    const loaderAEntered = deferred<void>();
    const releaseLoaderA = deferred<void>();

    const loaderA = makeLoader(sourceA, async () => {
      loaderAEntered.resolve();
      await releaseLoaderA.promise;
      return makeCompleteSection(sourceA.sourceId, sourceA.items);
    });
    const loaderB = makeLoader(sourceB);

    const callA = consumeSharedPrContext(readerA, repo.repository, request, undefined, loaderA);
    await loaderAEntered.promise;

    await expect(
      consumeSharedPrContext(readerB, repo.repository, request, undefined, loaderB),
    ).rejects.toBe(denied);
    expect(loaderB.load).not.toHaveBeenCalled();
    expect(repo.waiterCount({ tenantId: TENANT_ID, runId: RUN_ID })).toBe(0);

    releaseLoaderA.resolve();
    const resultA = await callA;
    const body = parseArtifactPayload(resultA);
    expect(body.auxiliary.requirements.sourceId).toBe(sourceA.sourceId);
    expect(resultA.encodedContext).not.toContain(sourceB.sourceId);
  });
});
