import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { consumeSharedPrContext } from '../src/shared-pr-context-consumer.js';
import type { TrustedSharedContextRequirementsLoader } from '../src/shared-pr-context-consumer.js';
import type {
  SharedPrContextArtifact,
  SharedPrContextArtifactRepository,
  SharedPrContextRunBinding,
} from '../src/shared-pr-context-artifact.js';

const DOMAIN = 'ctr-shared-pr-context-v1\n';

const tenantId = '00000000-0000-0000-0000-000000000001';
const repositoryId = '00000000-0000-0000-0000-000000000004';
const installationId = '00000000-0000-0000-0000-000000000005';
const pullNumber = 42;
const headSha = 'a'.repeat(40);
const budgetBytes = 4_194_304;

const runA = {
  runId: '00000000-0000-0000-0000-000000000101',
  snapshotId: '00000000-0000-0000-0000-000000000201',
  sourceId: 'fixture-requirements-run-alpha-v1',
  items: [
    { id: 'ALPHA-2', text: 'Alpha requirement: preserve run-alpha provenance.' },
    { id: 'ALPHA-1', text: 'Alpha requirement: keep alpha digest isolated.' },
  ],
};

const runB = {
  runId: '00000000-0000-0000-0000-000000000102',
  snapshotId: '00000000-0000-0000-0000-000000000202',
  sourceId: 'fixture-requirements-run-beta-v1',
  items: [
    { id: 'BETA-2', text: 'Beta requirement: preserve run-beta provenance.' },
    { id: 'BETA-1', text: 'Beta requirement: keep beta digest isolated.' },
  ],
};

const sourceDigestOf = (items: ReadonlyArray<{ id: string; text: string }>) =>
  createHash('sha256').update(JSON.stringify(items)).digest('hex');

const sortedItems = (items: ReadonlyArray<{ id: string; text: string }>) =>
  [...items].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
  readonly reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeRunContext(run: typeof runA) {
  const binding: SharedPrContextRunBinding = {
    tenantId,
    runId: run.runId,
    snapshotId: run.snapshotId,
    repositoryId,
    pullNumber,
    headSha,
    app: 'review',
    installationId,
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
    pullNumber,
    headSha,
    baseSha: headSha,
    mergeBaseSha: headSha,
    files: [],
    diff: '',
  });
  // Admitted capture deliberately carries a narrower binding than the run.
  const {
    githubInstallationId: _i,
    githubRepositoryId: _r,
    owner: _o,
    repo: _p,
    ...captureBinding
  } = binding;
  const capture = {
    ...captureBinding,
    document,
    contentHash: createHash('sha256').update(document).digest('hex'),
  };
  const request = { tenantId, runId: run.runId, expectedHeadSha: headSha, budgetBytes };
  return { binding, capture, request };
}

function makeCompleteRequirements(run: typeof runA, overrides: Record<string, unknown> = {}) {
  return {
    formatVersion: 1 as const,
    status: 'complete' as const,
    tenantId,
    runId: run.runId,
    snapshotId: run.snapshotId,
    headSha,
    sourceId: run.sourceId,
    sourceDigest: sourceDigestOf(run.items),
    items: run.items,
    ...overrides,
  };
}

function makeReader(run: typeof runA) {
  const ctx = makeRunContext(run);
  return {
    ctx,
    reader: {
      read: vi.fn(async () => ({ binding: ctx.binding, capture: ctx.capture })),
    },
  };
}

function createFixtureStore() {
  const committed = new Map<string, SharedPrContextArtifact>();
  const inFlight = new Map<string, Promise<SharedPrContextArtifact>>();
  const createCallsByKey = new Map<string, number>();
  const activeByKey = new Map<string, number>();
  const commitOrder: string[] = [];
  let maxConcurrentPerKey = 0;

  const keyOf = (key: { tenantId: string; runId: string }) => `${key.tenantId}:${key.runId}`;

  const repository: SharedPrContextArtifactRepository = {
    async getOrCreate(key, create, signal) {
      signal?.throwIfAborted();
      const id = keyOf(key);
      const existing = committed.get(id);
      if (existing) return existing;

      let pending = inFlight.get(id);
      if (!pending) {
        createCallsByKey.set(id, (createCallsByKey.get(id) ?? 0) + 1);
        const active = (activeByKey.get(id) ?? 0) + 1;
        activeByKey.set(id, active);
        maxConcurrentPerKey = Math.max(maxConcurrentPerKey, active);

        pending = (async () => {
          try {
            const artifact = await create();
            const frozen = Object.freeze({ ...artifact });
            if (!committed.has(id)) {
              committed.set(id, frozen);
              commitOrder.push(key.runId);
            }
            return committed.get(id)!;
          } finally {
            activeByKey.set(id, (activeByKey.get(id) ?? 1) - 1);
            inFlight.delete(id);
          }
        })();
        inFlight.set(id, pending);
      }

      return pending;
    },
  };

  return {
    repository,
    commitOrder,
    get maxConcurrentPerKey() {
      return maxConcurrentPerKey;
    },
    committedCount: () => committed.size,
    inFlightCount: () => inFlight.size,
    createCallsFor: (runId: string) => createCallsByKey.get(`${tenantId}:${runId}`) ?? 0,
    getCommitted: (runId: string) => committed.get(`${tenantId}:${runId}`),
  };
}

function makeFailingLoader(): TrustedSharedContextRequirementsLoader {
  return {
    load: vi.fn(async () => {
      throw new Error('requirements loader must not be called on replay');
    }),
  };
}

function parseEncodedPayload(artifact: SharedPrContextArtifact) {
  expect(artifact.encodedContext.startsWith(DOMAIN)).toBe(true);
  expect(artifact.byteLength).toBe(Buffer.byteLength(artifact.encodedContext, 'utf8'));
  expect(artifact.contextHash).toBe(
    createHash('sha256').update(artifact.encodedContext, 'utf8').digest('hex'),
  );
  return JSON.parse(artifact.encodedContext.slice(DOMAIN.length)) as {
    formatVersion: number;
    binding: SharedPrContextRunBinding;
    captureContentHash: string;
    auxiliary: {
      symbols: { status: string };
      requirements: Record<string, unknown>;
      evidence: { status: string };
    };
  };
}

function expectCompleteRunArtifact(
  artifact: SharedPrContextArtifact,
  run: typeof runA,
  sibling: typeof runA,
  expectedCaptureHash: string,
) {
  const payload = parseEncodedPayload(artifact);
  expect(payload.formatVersion).toBe(1);
  expect(payload.binding.tenantId).toBe(tenantId);
  expect(payload.binding.runId).toBe(run.runId);
  expect(payload.binding.snapshotId).toBe(run.snapshotId);
  expect(payload.binding.repositoryId).toBe(repositoryId);
  expect(payload.binding.pullNumber).toBe(pullNumber);
  expect(payload.binding.headSha).toBe(headSha);
  expect(payload.captureContentHash).toBe(expectedCaptureHash);

  expect(payload.auxiliary.symbols.status).toBe('partial');
  expect(payload.auxiliary.evidence.status).toBe('unknown');
  expect(payload.auxiliary.requirements).toEqual({
    formatVersion: 1,
    status: 'complete',
    tenantId,
    runId: run.runId,
    snapshotId: run.snapshotId,
    headSha,
    sourceId: run.sourceId,
    sourceDigest: sourceDigestOf(run.items),
    items: sortedItems(run.items),
  });
  expect(artifact.encodedContext).not.toContain(sibling.sourceId);
  expect(artifact.encodedContext).not.toContain(sibling.items[0]!.text);
  expect(artifact.encodedContext).not.toContain(sibling.items[1]!.text);
}

describe('linked-requirements run isolation', () => {
  it('isolates interleaved first creations committed in reverse order and replays without reloading', async () => {
    const store = createFixtureStore();
    const alpha = makeReader(runA);
    const beta = makeReader(runB);

    const alphaEntered = deferred<void>();
    const betaEntered = deferred<void>();
    const releaseAlpha = deferred<void>();
    const releaseBeta = deferred<void>();

    const loaderA: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async (receivedBinding) => {
        expect(Object.isFrozen(receivedBinding)).toBe(true);
        expect(receivedBinding).toEqual({
          tenantId,
          runId: runA.runId,
          snapshotId: runA.snapshotId,
          headSha,
        });
        alphaEntered.resolve();
        await releaseAlpha.promise;
        return makeCompleteRequirements(runA);
      }),
    };

    const loaderB: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async (receivedBinding) => {
        expect(Object.isFrozen(receivedBinding)).toBe(true);
        expect(receivedBinding).toEqual({
          tenantId,
          runId: runB.runId,
          snapshotId: runB.snapshotId,
          headSha,
        });
        betaEntered.resolve();
        await releaseBeta.promise;
        return makeCompleteRequirements(runB);
      }),
    };

    const alphaPending = consumeSharedPrContext(
      alpha.reader,
      store.repository,
      alpha.ctx.request,
      undefined,
      loaderA,
    );
    await alphaEntered.promise;
    expect(loaderA.load).toHaveBeenCalledTimes(1);
    expect(loaderB.load).not.toHaveBeenCalled();
    expect(store.committedCount()).toBe(0);

    const betaPending = consumeSharedPrContext(
      beta.reader,
      store.repository,
      beta.ctx.request,
      undefined,
      loaderB,
    );
    await betaEntered.promise;
    expect(loaderA.load).toHaveBeenCalledTimes(1);
    expect(loaderB.load).toHaveBeenCalledTimes(1);
    expect(store.inFlightCount()).toBe(2);
    expect(store.committedCount()).toBe(0);
    expect(store.maxConcurrentPerKey).toBe(1);

    // Commit in reverse start order: beta commits first while alpha remains in flight.
    releaseBeta.resolve();
    const betaFirst = await betaPending;
    expect(store.commitOrder).toEqual([runB.runId]);
    expect(store.committedCount()).toBe(1);
    expect(store.inFlightCount()).toBe(1);

    releaseAlpha.resolve();
    const alphaFirst = await alphaPending;
    expect(store.commitOrder).toEqual([runB.runId, runA.runId]);
    expect(store.committedCount()).toBe(2);
    expect(store.inFlightCount()).toBe(0);

    expect(alphaFirst.contextHash).not.toBe(betaFirst.contextHash);
    expect(alphaFirst.encodedContext).not.toBe(betaFirst.encodedContext);

    expectCompleteRunArtifact(alphaFirst, runA, runB, alpha.ctx.capture.contentHash);
    expectCompleteRunArtifact(betaFirst, runB, runA, beta.ctx.capture.contentHash);

    // Replay both runs against a loader that would fail if invoked.
    const failingLoader = makeFailingLoader();
    const alphaReplay = await consumeSharedPrContext(
      alpha.reader,
      store.repository,
      alpha.ctx.request,
      undefined,
      failingLoader,
    );
    const betaReplay = await consumeSharedPrContext(
      beta.reader,
      store.repository,
      beta.ctx.request,
      undefined,
      failingLoader,
    );

    expect(alphaReplay).toEqual(alphaFirst);
    expect(betaReplay).toEqual(betaFirst);
    expect(failingLoader.load).not.toHaveBeenCalled();
    expect(alpha.reader.read).toHaveBeenCalledTimes(2);
    expect(beta.reader.read).toHaveBeenCalledTimes(2);
    expect(loaderA.load).toHaveBeenCalledTimes(1);
    expect(loaderB.load).toHaveBeenCalledTimes(1);
    expect(store.createCallsFor(runA.runId)).toBe(1);
    expect(store.createCallsFor(runB.runId)).toBe(1);
  });

  it('keeps the sibling artifact unchanged when one run is cancelled and later retried', async () => {
    const store = createFixtureStore();
    const alpha = makeReader(runA);
    const beta = makeReader(runB);
    const alphaController = new AbortController();

    const alphaEntered = deferred<void>();
    const betaEntered = deferred<void>();
    const releaseAlpha = deferred<void>();
    const releaseBeta = deferred<void>();

    const loaderA: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async (_binding, signal) => {
        expect(signal).toBe(alphaController.signal);
        alphaEntered.resolve();
        await releaseAlpha.promise;
        return makeCompleteRequirements(runA);
      }),
    };
    const loaderB: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => {
        betaEntered.resolve();
        await releaseBeta.promise;
        return makeCompleteRequirements(runB);
      }),
    };

    const alphaPending = consumeSharedPrContext(
      alpha.reader,
      store.repository,
      alpha.ctx.request,
      alphaController.signal,
      loaderA,
    );
    await alphaEntered.promise;

    const betaPending = consumeSharedPrContext(
      beta.reader,
      store.repository,
      beta.ctx.request,
      undefined,
      loaderB,
    );
    await betaEntered.promise;

    alphaController.abort(new Error('cancelled alpha requirements'));
    releaseAlpha.resolve();
    await expect(alphaPending).rejects.toThrow('cancelled alpha requirements');
    expect(store.getCommitted(runA.runId)).toBeUndefined();

    releaseBeta.resolve();
    const betaCommitted = await betaPending;
    const betaSnapshot = { ...betaCommitted };
    expectCompleteRunArtifact(betaCommitted, runB, runA, beta.ctx.capture.contentHash);

    // Retry the cancelled run and confirm beta remains byte-for-byte unchanged.
    const alphaRetryLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => makeCompleteRequirements(runA)),
    };
    const alphaCommitted = await consumeSharedPrContext(
      alpha.reader,
      store.repository,
      alpha.ctx.request,
      undefined,
      alphaRetryLoader,
    );
    expectCompleteRunArtifact(alphaCommitted, runA, runB, alpha.ctx.capture.contentHash);

    const failingLoader = makeFailingLoader();
    const betaReplay = await consumeSharedPrContext(
      beta.reader,
      store.repository,
      beta.ctx.request,
      undefined,
      failingLoader,
    );
    expect(betaReplay).toEqual(betaSnapshot);
    expect(failingLoader.load).not.toHaveBeenCalled();
    expect(alpha.reader.read).toHaveBeenCalledTimes(2);
    expect(beta.reader.read).toHaveBeenCalledTimes(2);
    expect(loaderA.load).toHaveBeenCalledTimes(1);
    expect(alphaRetryLoader.load).toHaveBeenCalledTimes(1);
    expect(loaderB.load).toHaveBeenCalledTimes(1);
    expect(store.createCallsFor(runA.runId)).toBe(2);
    expect(store.createCallsFor(runB.runId)).toBe(1);
  });

  it('keeps the sibling artifact unchanged when one run sees unavailable requirements and retries', async () => {
    const store = createFixtureStore();
    const alpha = makeReader(runA);
    const beta = makeReader(runB);
    const unavailable = new Error('alpha requirements source unavailable');

    const alphaEntered = deferred<void>();
    const betaEntered = deferred<void>();
    const releaseBeta = deferred<void>();

    const loaderA: TrustedSharedContextRequirementsLoader = {
      load: vi
        .fn<TrustedSharedContextRequirementsLoader['load']>()
        .mockImplementationOnce(async () => {
          alphaEntered.resolve();
          throw unavailable;
        })
        .mockResolvedValueOnce(makeCompleteRequirements(runA)),
    };
    const loaderB: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => {
        betaEntered.resolve();
        await releaseBeta.promise;
        return makeCompleteRequirements(runB);
      }),
    };

    const alphaPending = consumeSharedPrContext(
      alpha.reader,
      store.repository,
      alpha.ctx.request,
      undefined,
      loaderA,
    );
    await alphaEntered.promise;

    const betaPending = consumeSharedPrContext(
      beta.reader,
      store.repository,
      beta.ctx.request,
      undefined,
      loaderB,
    );
    await betaEntered.promise;

    await expect(alphaPending).rejects.toBe(unavailable);
    expect(store.getCommitted(runA.runId)).toBeUndefined();

    releaseBeta.resolve();
    const betaCommitted = await betaPending;
    const betaSnapshot = { ...betaCommitted };
    expectCompleteRunArtifact(betaCommitted, runB, runA, beta.ctx.capture.contentHash);

    const alphaRetried = await consumeSharedPrContext(
      alpha.reader,
      store.repository,
      alpha.ctx.request,
      undefined,
      loaderA,
    );
    expectCompleteRunArtifact(alphaRetried, runA, runB, alpha.ctx.capture.contentHash);

    const failingLoader = makeFailingLoader();
    const betaReplay = await consumeSharedPrContext(
      beta.reader,
      store.repository,
      beta.ctx.request,
      undefined,
      failingLoader,
    );
    expect(betaReplay).toEqual(betaSnapshot);
    expect(failingLoader.load).not.toHaveBeenCalled();
    expect(alpha.reader.read).toHaveBeenCalledTimes(2);
    expect(beta.reader.read).toHaveBeenCalledTimes(2);
    expect(loaderA.load).toHaveBeenCalledTimes(2);
    expect(loaderB.load).toHaveBeenCalledTimes(1);
    expect(store.createCallsFor(runA.runId)).toBe(2);
    expect(store.createCallsFor(runB.runId)).toBe(1);
  });

  it('rejects a requirements source returned with the sibling run binding without committing or affecting the sibling', async () => {
    const store = createFixtureStore();
    const alpha = makeReader(runA);
    const beta = makeReader(runB);

    const siblingBoundLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () =>
        makeCompleteRequirements(runA, {
          runId: runB.runId,
          snapshotId: runB.snapshotId,
          sourceId: runB.sourceId,
          sourceDigest: sourceDigestOf(runB.items),
          items: runB.items,
        }),
      ),
    };
    const betaLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => makeCompleteRequirements(runB)),
    };

    await expect(
      consumeSharedPrContext(
        alpha.reader,
        store.repository,
        alpha.ctx.request,
        undefined,
        siblingBoundLoader,
      ),
    ).rejects.toThrow('requirements binding rejected');
    expect(store.getCommitted(runA.runId)).toBeUndefined();

    // Also reject when only runId matches the sibling while snapshotId stays runA's.
    const siblingRunIdOnlyLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => makeCompleteRequirements(runA, { runId: runB.runId })),
    };
    await expect(
      consumeSharedPrContext(
        alpha.reader,
        store.repository,
        alpha.ctx.request,
        undefined,
        siblingRunIdOnlyLoader,
      ),
    ).rejects.toThrow('requirements binding rejected');
    expect(store.getCommitted(runA.runId)).toBeUndefined();

    const betaCommitted = await consumeSharedPrContext(
      beta.reader,
      store.repository,
      beta.ctx.request,
      undefined,
      betaLoader,
    );
    const betaSnapshot = { ...betaCommitted };
    expectCompleteRunArtifact(betaCommitted, runB, runA, beta.ctx.capture.contentHash);

    // Retry alpha with its own valid binding; beta stays untouched.
    const alphaValidLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => makeCompleteRequirements(runA)),
    };
    const alphaCommitted = await consumeSharedPrContext(
      alpha.reader,
      store.repository,
      alpha.ctx.request,
      undefined,
      alphaValidLoader,
    );
    expectCompleteRunArtifact(alphaCommitted, runA, runB, alpha.ctx.capture.contentHash);

    const failingLoader = makeFailingLoader();
    const betaReplay = await consumeSharedPrContext(
      beta.reader,
      store.repository,
      beta.ctx.request,
      undefined,
      failingLoader,
    );
    expect(betaReplay).toEqual(betaSnapshot);
    expect(failingLoader.load).not.toHaveBeenCalled();
    expect(siblingBoundLoader.load).toHaveBeenCalledTimes(1);
    expect(siblingRunIdOnlyLoader.load).toHaveBeenCalledTimes(1);
    expect(alphaValidLoader.load).toHaveBeenCalledTimes(1);
    expect(betaLoader.load).toHaveBeenCalledTimes(1);
    expect(store.createCallsFor(runA.runId)).toBe(3);
    expect(store.createCallsFor(runB.runId)).toBe(1);
  });

  it('preserves unknown default and per-run byte budget enforcement across sibling runs', async () => {
    const store = createFixtureStore();
    const alpha = makeReader(runA);
    const beta = makeReader(runB);

    const alphaLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => makeCompleteRequirements(runA)),
    };
    const alphaExact = await consumeSharedPrContext(
      alpha.reader,
      store.repository,
      alpha.ctx.request,
      undefined,
      alphaLoader,
    );
    expectCompleteRunArtifact(alphaExact, runA, runB, alpha.ctx.capture.contentHash);

    // Omitting the loader on the sibling run preserves unknown status without leaking alpha's items.
    const betaUnknown = await consumeSharedPrContext(
      beta.reader,
      store.repository,
      beta.ctx.request,
    );
    const betaPayload = parseEncodedPayload(betaUnknown);
    expect(betaPayload.auxiliary.requirements).toEqual({
      formatVersion: 1,
      status: 'unknown',
      tenantId,
      runId: runB.runId,
      snapshotId: runB.snapshotId,
      headSha,
    });
    expect(betaPayload.auxiliary.requirements).not.toHaveProperty('items');
    expect(betaPayload.auxiliary.requirements).not.toHaveProperty('sourceId');
    expect(betaPayload.auxiliary.requirements).not.toHaveProperty('sourceDigest');
    expect(betaUnknown.encodedContext).not.toContain(runA.sourceId);

    // Tightening the budget on an uncommitted run rejects without truncation or mutating committed runs.
    const freshStore = createFixtureStore();
    const betaLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => makeCompleteRequirements(runB)),
    };
    const alphaCommitted = await consumeSharedPrContext(
      alpha.reader,
      freshStore.repository,
      alpha.ctx.request,
      undefined,
      alphaLoader,
    );
    const betaMeasured = await consumeSharedPrContext(
      beta.reader,
      createFixtureStore().repository,
      beta.ctx.request,
      undefined,
      betaLoader,
    );

    await expect(
      consumeSharedPrContext(
        beta.reader,
        freshStore.repository,
        { ...beta.ctx.request, budgetBytes: betaMeasured.byteLength - 1 },
        undefined,
        betaLoader,
      ),
    ).rejects.toMatchObject({ reason: 'budget_exceeded' });
    expect(freshStore.getCommitted(runB.runId)).toBeUndefined();

    const failingLoader = makeFailingLoader();
    const alphaReplay = await consumeSharedPrContext(
      alpha.reader,
      freshStore.repository,
      alpha.ctx.request,
      undefined,
      failingLoader,
    );
    expect(alphaReplay).toEqual(alphaCommitted);
    expect(failingLoader.load).not.toHaveBeenCalled();
  });
});
