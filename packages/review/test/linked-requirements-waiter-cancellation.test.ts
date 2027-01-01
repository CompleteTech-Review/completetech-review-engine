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

interface Barrier {
  readonly promise: Promise<void>;
  release(): void;
}

function createBarrier(): Barrier {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

function raceWithAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function parseContextBody(artifact: SharedPrContextArtifact) {
  return JSON.parse(artifact.encodedContext.slice('ctr-shared-pr-context-v1\n'.length)) as {
    formatVersion: number;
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
        items?: Array<{ id: string; text: string }>;
      };
      symbols: { status: string };
      evidence: { status: string };
    };
  };
}

interface SerializingRepoHarness {
  readonly repository: SharedPrContextArtifactRepository;
  getCommitCount(): number;
  getAttemptCount(): number;
  getWaiterCount(): number;
  hasArtifact(tenantId: string, runId: string): boolean;
  onWaiterQueued(callback: () => void): void;
}

/**
 * In-memory fake implementing the SharedPrContextArtifactRepository contract:
 * - Serializes getOrCreate calls per (tenantId, runId) key.
 * - Lets queued waiters abort independently without cancelling or delaying the active creator.
 * - Commits at most one immutable frozen artifact per key.
 * - Leaves the key absent when the active creator rejects or is aborted before commit.
 */
function createSerializingRepository(): SerializingRepoHarness {
  const stored = new Map<string, SharedPrContextArtifact>();
  const chains = new Map<string, Promise<void>>();
  const activeCreators = new Set<string>();
  let commits = 0;
  let attempts = 0;
  let waiters = 0;
  const waiterCallbacks: Array<() => void> = [];

  const repository: SharedPrContextArtifactRepository = {
    async getOrCreate(key, create, signal) {
      signal?.throwIfAborted();
      attempts += 1;
      const mapKey = `${key.tenantId}:${key.runId}`;
      const previous = chains.get(mapKey);

      if (activeCreators.has(mapKey) && previous) {
        waiters += 1;
        for (const callback of waiterCallbacks.splice(0)) callback();
        await raceWithAbort(previous, signal);
        signal?.throwIfAborted();
      }

      const existingAfterWait = stored.get(mapKey);
      if (existingAfterWait) {
        signal?.throwIfAborted();
        return existingAfterWait;
      }

      let releaseSlot!: () => void;
      const slot = new Promise<void>((resolve) => {
        releaseSlot = resolve;
      });
      chains.set(mapKey, slot);
      activeCreators.add(mapKey);

      try {
        signal?.throwIfAborted();
        const existing = stored.get(mapKey);
        if (existing) {
          signal?.throwIfAborted();
          return existing;
        }
        const created = await create();
        signal?.throwIfAborted();
        const frozen = Object.freeze({ ...created });
        stored.set(mapKey, frozen);
        commits += 1;
        return frozen;
      } finally {
        activeCreators.delete(mapKey);
        if (chains.get(mapKey) === slot) {
          chains.delete(mapKey);
        }
        releaseSlot();
      }
    },
  };

  return {
    repository,
    getCommitCount: () => commits,
    getAttemptCount: () => attempts,
    getWaiterCount: () => waiters,
    hasArtifact: (tenantId, runId) => stored.has(`${tenantId}:${runId}`),
    onWaiterQueued: (callback) => {
      waiterCallbacks.push(callback);
    },
  };
}

const id = '00000000-0000-0000-0000-000000000001';
const headSha = 'a'.repeat(40);
const binding = {
  tenantId: id,
  runId: id,
  snapshotId: id,
  repositoryId: id,
  pullNumber: 1,
  headSha,
  app: 'review' as const,
  installationId: id,
  githubAppId: 1,
  githubInstallationId: 2,
  githubRepositoryId: 3,
  owner: 'owner',
  repo: 'repo',
};
const document = JSON.stringify({
  schemaVersion: 1,
  app: 'review',
  installationId: 2,
  repositoryId: 3,
  owner: 'owner',
  repo: 'repo',
  pullNumber: 1,
  headSha,
  baseSha: headSha,
  mergeBaseSha: headSha,
  files: [],
  diff: '',
});
const capture = {
  ...binding,
  document,
  contentHash: sha256Hex(document),
};
const {
  githubInstallationId: _i,
  githubRepositoryId: _r,
  owner: _o,
  repo: _p,
  ...admittedCapture
} = capture;

const request = { tenantId: id, runId: id, expectedHeadSha: headSha, budgetBytes: 4_194_304 };
const sectionBinding = {
  formatVersion: 1 as const,
  tenantId: binding.tenantId,
  runId: binding.runId,
  snapshotId: binding.snapshotId,
  headSha: binding.headSha,
};

function makeRequirementsSource(sourceId: string, items: Array<{ id: string; text: string }>) {
  const sourceDigest = sha256Hex(JSON.stringify(items));
  return {
    sourceId,
    sourceDigest,
    items,
    section: {
      ...sectionBinding,
      status: 'complete' as const,
      sourceId,
      sourceDigest,
      items,
    },
  };
}

function makeAuthorizedReader(): TrustedSharedContextReader & {
  read: ReturnType<typeof vi.fn<TrustedSharedContextReader['read']>>;
} {
  return {
    read: vi.fn<TrustedSharedContextReader['read']>(async () => ({
      binding,
      capture: admittedCapture,
    })),
  };
}

describe('linked-requirements waiter and creator cancellation', () => {
  it('aborts only the waiter while the creator is held in the loader and replays byte-identically', async () => {
    const repo = createSerializingRepository();
    const creatorSource = makeRequirementsSource('pinned-creator-source-v1', [
      { id: 'REQ-2', text: 'Creator second requirement.' },
      { id: 'REQ-1', text: 'Creator first requirement.' },
    ]);
    const waiterSource = makeRequirementsSource('pinned-waiter-source-v1', [
      { id: 'REQ-9', text: 'Waiter requirement must never commit.' },
    ]);

    const creatorInLoader = createBarrier();
    const releaseCreator = createBarrier();
    const waiterQueued = createBarrier();
    repo.onWaiterQueued(() => waiterQueued.release());

    const creatorReader = makeAuthorizedReader();
    const waiterReader = makeAuthorizedReader();
    const replayReader = makeAuthorizedReader();

    const creatorController = new AbortController();
    const waiterController = new AbortController();
    const waiterAbortReason = new Error('waiter cancelled independently');

    const creatorLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn<TrustedSharedContextRequirementsLoader['load']>(
        async (receivedBinding, signal) => {
          expect(Object.isFrozen(receivedBinding)).toBe(true);
          expect(receivedBinding).toEqual({
            tenantId: binding.tenantId,
            runId: binding.runId,
            snapshotId: binding.snapshotId,
            headSha: binding.headSha,
          });
          expect(signal).toBe(creatorController.signal);
          creatorInLoader.release();
          await releaseCreator.promise;
          return creatorSource.section;
        },
      ),
    };

    const waiterLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn<TrustedSharedContextRequirementsLoader['load']>(async () => waiterSource.section),
    };

    const creatorPromise = consumeSharedPrContext(
      creatorReader,
      repo.repository,
      request,
      creatorController.signal,
      creatorLoader,
    );
    await creatorInLoader.promise;

    let waiterResult: SharedPrContextArtifact | undefined;
    let waiterError: unknown;
    const waiterPromise = consumeSharedPrContext(
      waiterReader,
      repo.repository,
      request,
      waiterController.signal,
      waiterLoader,
    ).then(
      (artifact) => {
        waiterResult = artifact;
      },
      (error: unknown) => {
        waiterError = error;
      },
    );

    await waiterQueued.promise;
    expect(repo.getWaiterCount()).toBe(1);
    expect(repo.getCommitCount()).toBe(0);
    expect(creatorLoader.load).toHaveBeenCalledTimes(1);
    expect(waiterLoader.load).toHaveBeenCalledTimes(0);

    // Abort only the waiter and confirm it settles before the creator is released.
    waiterController.abort(waiterAbortReason);
    await waiterPromise;
    expect(waiterResult).toBeUndefined();
    expect(waiterError).toBe(waiterAbortReason);
    expect(creatorController.signal.aborted).toBe(false);
    expect(repo.getCommitCount()).toBe(0);

    releaseCreator.release();
    const committed = await creatorPromise;

    expect(repo.getCommitCount()).toBe(1);
    expect(repo.hasArtifact(binding.tenantId, binding.runId)).toBe(true);
    expect(creatorLoader.load).toHaveBeenCalledTimes(1);
    expect(waiterLoader.load).toHaveBeenCalledTimes(0);
    expect(committed.byteLength).toBe(Buffer.byteLength(committed.encodedContext, 'utf8'));
    expect(committed.contextHash).toBe(sha256Hex(committed.encodedContext));

    const body = parseContextBody(committed);
    expect(body.formatVersion).toBe(1);
    expect(body.captureContentHash).toBe(admittedCapture.contentHash);
    expect(body.auxiliary.requirements).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId: creatorSource.sourceId,
      sourceDigest: creatorSource.sourceDigest,
      items: [
        { id: 'REQ-1', text: 'Creator first requirement.' },
        { id: 'REQ-2', text: 'Creator second requirement.' },
      ],
    });
    expect(body.auxiliary.symbols.status).toBe('partial');
    expect(body.auxiliary.evidence.status).toBe('unknown');

    // Revoked authorization blocks replay without calling any loader or modifying the commit.
    const denied = new Error('capture access revoked');
    replayReader.read.mockRejectedValueOnce(denied);
    await expect(
      consumeSharedPrContext(replayReader, repo.repository, request, undefined, waiterLoader),
    ).rejects.toBe(denied);
    expect(repo.getCommitCount()).toBe(1);
    expect(creatorLoader.load).toHaveBeenCalledTimes(1);
    expect(waiterLoader.load).toHaveBeenCalledTimes(0);

    // Fresh authorization returns byte-identical content without reloading.
    const replayed = await consumeSharedPrContext(
      replayReader,
      repo.repository,
      request,
      undefined,
      waiterLoader,
    );
    expect(replayed).toEqual(committed);
    expect(replayed.encodedContext).toBe(committed.encodedContext);
    expect(replayed.byteLength).toBe(committed.byteLength);
    expect(replayed.contextHash).toBe(committed.contextHash);
    expect(replayReader.read).toHaveBeenCalledTimes(2);
    expect(creatorLoader.load).toHaveBeenCalledTimes(1);
    expect(waiterLoader.load).toHaveBeenCalledTimes(0);
    expect(repo.getCommitCount()).toBe(1);
  });

  it('leaves no artifact when the creator aborts after loader resolution and lets the queued live caller build from its own source', async () => {
    const repo = createSerializingRepository();
    const creatorSource = makeRequirementsSource('pinned-cancelled-creator-v1', [
      { id: 'REQ-C1', text: 'Cancelled creator requirement must not persist.' },
    ]);
    const waiterSource = makeRequirementsSource('pinned-live-waiter-v1', [
      { id: 'REQ-W2', text: 'Live waiter second requirement.' },
      { id: 'REQ-W1', text: 'Live waiter first requirement.' },
    ]);

    const creatorInLoader = createBarrier();
    const releaseCreator = createBarrier();
    const waiterQueued = createBarrier();
    repo.onWaiterQueued(() => waiterQueued.release());

    const creatorReader = makeAuthorizedReader();
    const waiterReader = makeAuthorizedReader();
    const replayReader = makeAuthorizedReader();

    const creatorController = new AbortController();
    const waiterController = new AbortController();
    const creatorAbortReason = new Error('creator cancelled while waiter queued');

    const creatorLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn<TrustedSharedContextRequirementsLoader['load']>(async (_binding, signal) => {
        expect(signal).toBe(creatorController.signal);
        creatorInLoader.release();
        await releaseCreator.promise;
        // Return valid data even after abort to verify the consumer still refuses to commit.
        return creatorSource.section;
      }),
    };

    const waiterLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn<TrustedSharedContextRequirementsLoader['load']>(
        async (receivedBinding, signal) => {
          expect(Object.isFrozen(receivedBinding)).toBe(true);
          expect(receivedBinding).toEqual({
            tenantId: binding.tenantId,
            runId: binding.runId,
            snapshotId: binding.snapshotId,
            headSha: binding.headSha,
          });
          expect(signal).toBe(waiterController.signal);
          return waiterSource.section;
        },
      ),
    };

    const creatorPromise = consumeSharedPrContext(
      creatorReader,
      repo.repository,
      request,
      creatorController.signal,
      creatorLoader,
    );
    await creatorInLoader.promise;

    const waiterPromise = consumeSharedPrContext(
      waiterReader,
      repo.repository,
      request,
      waiterController.signal,
      waiterLoader,
    );
    await waiterQueued.promise;
    expect(repo.getWaiterCount()).toBe(1);
    expect(repo.getCommitCount()).toBe(0);
    expect(creatorLoader.load).toHaveBeenCalledTimes(1);
    expect(waiterLoader.load).toHaveBeenCalledTimes(0);

    // Abort only the creator and release its loader; the live waiter must not be aborted.
    creatorController.abort(creatorAbortReason);
    releaseCreator.release();

    await expect(creatorPromise).rejects.toBe(creatorAbortReason);
    const waiterArtifact = await waiterPromise;

    expect(waiterController.signal.aborted).toBe(false);
    expect(repo.getCommitCount()).toBe(1);
    expect(repo.hasArtifact(binding.tenantId, binding.runId)).toBe(true);
    expect(creatorLoader.load).toHaveBeenCalledTimes(1);
    expect(waiterLoader.load).toHaveBeenCalledTimes(1);
    expect(waiterArtifact.byteLength).toBe(
      Buffer.byteLength(waiterArtifact.encodedContext, 'utf8'),
    );
    expect(waiterArtifact.contextHash).toBe(sha256Hex(waiterArtifact.encodedContext));

    const body = parseContextBody(waiterArtifact);
    expect(body.formatVersion).toBe(1);
    expect(body.captureContentHash).toBe(admittedCapture.contentHash);
    expect(body.auxiliary.requirements).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId: waiterSource.sourceId,
      sourceDigest: waiterSource.sourceDigest,
      items: [
        { id: 'REQ-W1', text: 'Live waiter first requirement.' },
        { id: 'REQ-W2', text: 'Live waiter second requirement.' },
      ],
    });
    expect(body.auxiliary.requirements.sourceId).not.toBe(creatorSource.sourceId);

    // Fresh authorization returns the waiter's committed artifact byte-identically.
    const replayed = await consumeSharedPrContext(
      replayReader,
      repo.repository,
      request,
      undefined,
      creatorLoader,
    );
    expect(replayed).toEqual(waiterArtifact);
    expect(replayed.encodedContext).toBe(waiterArtifact.encodedContext);
    expect(replayed.byteLength).toBe(waiterArtifact.byteLength);
    expect(replayed.contextHash).toBe(waiterArtifact.contextHash);
    expect(replayReader.read).toHaveBeenCalledTimes(1);
    expect(creatorLoader.load).toHaveBeenCalledTimes(1);
    expect(waiterLoader.load).toHaveBeenCalledTimes(1);
    expect(repo.getCommitCount()).toBe(1);
  });

  it('leaves no artifact when the creator loader aborts promptly and lets the queued live caller commit', async () => {
    const repo = createSerializingRepository();
    const waiterSource = makeRequirementsSource('pinned-recovery-waiter-v1', [
      { id: 'REQ-R1', text: 'Recovery requirement from live caller.' },
    ]);

    const creatorInLoader = createBarrier();
    const waiterQueued = createBarrier();
    repo.onWaiterQueued(() => waiterQueued.release());

    const creatorController = new AbortController();
    const creatorAbortReason = new Error('creator loader aborted');

    const creatorLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn<TrustedSharedContextRequirementsLoader['load']>(async (_binding, signal) => {
        creatorInLoader.release();
        return waitForAbort(signal!);
      }),
    };
    const waiterLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn<TrustedSharedContextRequirementsLoader['load']>(async () => waiterSource.section),
    };

    const creatorPromise = consumeSharedPrContext(
      makeAuthorizedReader(),
      repo.repository,
      request,
      creatorController.signal,
      creatorLoader,
    );
    await creatorInLoader.promise;

    const waiterPromise = consumeSharedPrContext(
      makeAuthorizedReader(),
      repo.repository,
      request,
      undefined,
      waiterLoader,
    );
    await waiterQueued.promise;

    creatorController.abort(creatorAbortReason);

    await expect(creatorPromise).rejects.toBe(creatorAbortReason);
    const artifact = await waiterPromise;

    expect(repo.getCommitCount()).toBe(1);
    expect(creatorLoader.load).toHaveBeenCalledTimes(1);
    expect(waiterLoader.load).toHaveBeenCalledTimes(1);
    expect(artifact.byteLength).toBe(Buffer.byteLength(artifact.encodedContext, 'utf8'));
    expect(artifact.contextHash).toBe(sha256Hex(artifact.encodedContext));
    expect(parseContextBody(artifact).auxiliary.requirements).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId: waiterSource.sourceId,
      sourceDigest: waiterSource.sourceDigest,
      items: waiterSource.items,
    });
  });

  it('does not queue, invoke the loader, or disturb the active creator when a second caller is unauthorized', async () => {
    const repo = createSerializingRepository();
    const creatorSource = makeRequirementsSource('pinned-authorized-creator-v1', [
      { id: 'REQ-A1', text: 'Authorized creator requirement.' },
    ]);

    const creatorInLoader = createBarrier();
    const releaseCreator = createBarrier();
    const denied = new Error('second caller unauthorized');

    const creatorLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn<TrustedSharedContextRequirementsLoader['load']>(async () => {
        creatorInLoader.release();
        await releaseCreator.promise;
        return creatorSource.section;
      }),
    };
    const unauthorizedLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn<TrustedSharedContextRequirementsLoader['load']>(),
    };
    const unauthorizedReader = makeAuthorizedReader();
    unauthorizedReader.read.mockRejectedValueOnce(denied);

    const creatorPromise = consumeSharedPrContext(
      makeAuthorizedReader(),
      repo.repository,
      request,
      undefined,
      creatorLoader,
    );
    await creatorInLoader.promise;

    await expect(
      consumeSharedPrContext(
        unauthorizedReader,
        repo.repository,
        request,
        undefined,
        unauthorizedLoader,
      ),
    ).rejects.toBe(denied);
    expect(repo.getWaiterCount()).toBe(0);
    expect(repo.getAttemptCount()).toBe(1);
    expect(unauthorizedLoader.load).not.toHaveBeenCalled();

    releaseCreator.release();
    const committed = await creatorPromise;
    expect(repo.getCommitCount()).toBe(1);
    expect(creatorLoader.load).toHaveBeenCalledTimes(1);
    expect(parseContextBody(committed).auxiliary.requirements.sourceId).toBe(
      creatorSource.sourceId,
    );
  });
});
