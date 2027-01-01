import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  consumeSharedPrContext,
  type TrustedSharedContextRequirementsLoader,
} from '../src/shared-pr-context-consumer.js';
import type {
  SharedPrContextArtifact,
  SharedPrContextArtifactRepository,
  SharedPrContextRunBinding,
} from '../src/shared-pr-context-artifact.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const RUN_WITHOUT_LOADER = '00000000-0000-4000-8000-000000000010';
const RUN_WITH_LOADER = '00000000-0000-4000-8000-000000000020';
const REPOSITORY_ID = '00000000-0000-4000-8000-000000000002';
const INSTALLATION_ID = '00000000-0000-4000-8000-000000000003';
const HEAD_SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const BUDGET_BYTES = 4_194_304;
const DOMAIN = 'ctr-shared-pr-context-v1\n';

const REQUIREMENT_ITEMS = [
  { id: 'REQ-101', text: 'Preserve the first committed requirements section on replay.' },
  { id: 'REQ-102', text: 'Recheck admitted-capture authority on every replay.' },
] as const;

const REQUIREMENT_SOURCE_ID = 'fixture-linked-requirements-v1';
const REQUIREMENT_SOURCE_DIGEST = createHash('sha256')
  .update(JSON.stringify(REQUIREMENT_ITEMS), 'utf8')
  .digest('hex');

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function makeRun(runId: string, snapshotId: string, pullNumber: number) {
  const binding: SharedPrContextRunBinding = {
    tenantId: TENANT_ID,
    runId,
    snapshotId,
    repositoryId: REPOSITORY_ID,
    pullNumber,
    headSha: HEAD_SHA,
    app: 'review',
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
    baseSha: BASE_SHA,
    mergeBaseSha: BASE_SHA,
    files: [],
    diff: '',
  });
  const capture = {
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
    contentHash: sha256(document),
  };
  const request = {
    tenantId: binding.tenantId,
    runId: binding.runId,
    expectedHeadSha: binding.headSha,
    budgetBytes: BUDGET_BYTES,
  };
  return { binding, capture, request };
}

function makeCompleteLoader(
  sourceId = REQUIREMENT_SOURCE_ID,
  items: ReadonlyArray<{ id: string; text: string }> = REQUIREMENT_ITEMS,
) {
  const sourceDigest = sha256(JSON.stringify(items));
  const load = vi.fn<TrustedSharedContextRequirementsLoader['load']>(async (sectionBinding) => ({
    formatVersion: 1,
    status: 'complete',
    tenantId: sectionBinding.tenantId,
    runId: sectionBinding.runId,
    snapshotId: sectionBinding.snapshotId,
    headSha: sectionBinding.headSha,
    sourceId,
    sourceDigest,
    items: items.map((item) => ({ ...item })),
  }));
  return { loader: { load } satisfies TrustedSharedContextRequirementsLoader, load, sourceDigest };
}

function createSharedRepository() {
  const entries = new Map<string, Promise<SharedPrContextArtifact>>();
  let createCalls = 0;
  const repository: SharedPrContextArtifactRepository = {
    async getOrCreate({ tenantId, runId }, create) {
      const key = JSON.stringify([tenantId, runId]);
      const existing = entries.get(key);
      if (existing) return existing;

      createCalls += 1;
      const pending = Promise.resolve().then(create);
      entries.set(key, pending);
      try {
        return await pending;
      } catch (error) {
        entries.delete(key);
        throw error;
      }
    },
  };
  const getOrCreate = vi.spyOn(repository, 'getOrCreate');
  return {
    repository,
    getOrCreate,
    get createCalls() {
      return createCalls;
    },
    size() {
      return entries.size;
    },
  };
}

function parsePayload(artifact: SharedPrContextArtifact) {
  expect(artifact.encodedContext.startsWith(DOMAIN)).toBe(true);
  expect(artifact.byteLength).toBe(Buffer.byteLength(artifact.encodedContext, 'utf8'));
  expect(artifact.contextHash).toBe(sha256(artifact.encodedContext));
  return JSON.parse(artifact.encodedContext.slice(DOMAIN.length)) as {
    formatVersion: number;
    captureContentHash: string;
    binding: SharedPrContextRunBinding;
    auxiliary: {
      symbols: { status: string; items: unknown[] };
      requirements: {
        status: string;
        sourceId?: string;
        sourceDigest?: string;
        items?: Array<{ id: string; text: string }>;
      };
      evidence: { status: string };
    };
  };
}

describe('shared PR context loader configuration replay', () => {
  it('preserves first-creator requirements configuration across both directions on a shared repository', async () => {
    const shared = createSharedRepository();

    // Run A: created without a requirements loader, then reopened with a complete loader.
    const runA = makeRun(RUN_WITHOUT_LOADER, '00000000-0000-4000-8000-000000000011', 101);
    const readerA = {
      read: vi.fn(async () => ({ binding: runA.binding, capture: runA.capture })),
    };
    const loaderA = makeCompleteLoader();

    const firstA = await consumeSharedPrContext(readerA, shared.repository, runA.request);
    const payloadFirstA = parsePayload(firstA);
    expect(payloadFirstA.captureContentHash).toBe(runA.capture.contentHash);
    expect(payloadFirstA.auxiliary.symbols.status).toBe('partial');
    expect(payloadFirstA.auxiliary.evidence.status).toBe('unknown');
    expect(payloadFirstA.auxiliary.requirements.status).toBe('unknown');
    expect(payloadFirstA.auxiliary.requirements).not.toHaveProperty('sourceId');
    expect(payloadFirstA.auxiliary.requirements).not.toHaveProperty('sourceDigest');
    expect(payloadFirstA.auxiliary.requirements).not.toHaveProperty('items');
    expect(readerA.read).toHaveBeenCalledTimes(1);
    expect(loaderA.load).not.toHaveBeenCalled();
    expect(shared.createCalls).toBe(1);
    expect(shared.size()).toBe(1);

    // Reopen Run A with a loader that would supply complete linked requirements.
    const replayWithLoaderA = await consumeSharedPrContext(
      readerA,
      shared.repository,
      runA.request,
      undefined,
      loaderA.loader,
    );
    expect(replayWithLoaderA.encodedContext).toBe(firstA.encodedContext);
    expect(replayWithLoaderA.byteLength).toBe(firstA.byteLength);
    expect(replayWithLoaderA.contextHash).toBe(firstA.contextHash);
    expect(parsePayload(replayWithLoaderA).auxiliary.requirements.status).toBe('unknown');
    expect(readerA.read).toHaveBeenCalledTimes(2);
    expect(loaderA.load).not.toHaveBeenCalled();
    expect(shared.createCalls).toBe(1);

    // Denied replay for Run A cannot invoke the loader or overwrite the artifact.
    const deniedA = new Error('capture access revoked for run A');
    readerA.read.mockRejectedValueOnce(deniedA);
    await expect(
      consumeSharedPrContext(readerA, shared.repository, runA.request, undefined, loaderA.loader),
    ).rejects.toBe(deniedA);
    expect(readerA.read).toHaveBeenCalledTimes(3);
    expect(shared.getOrCreate).toHaveBeenCalledTimes(2);
    expect(loaderA.load).not.toHaveBeenCalled();

    // Restored access returns the exact original unknown artifact.
    const restoredA = await consumeSharedPrContext(
      readerA,
      shared.repository,
      runA.request,
      undefined,
      loaderA.loader,
    );
    expect(restoredA.encodedContext).toBe(firstA.encodedContext);
    expect(restoredA.byteLength).toBe(firstA.byteLength);
    expect(restoredA.contextHash).toBe(firstA.contextHash);
    expect(parsePayload(restoredA).auxiliary.requirements.status).toBe('unknown');
    expect(readerA.read).toHaveBeenCalledTimes(4);
    expect(shared.getOrCreate).toHaveBeenCalledTimes(3);
    expect(loaderA.load).not.toHaveBeenCalled();
    expect(shared.createCalls).toBe(1);

    // Run B: created with a complete requirements loader, then replayed without a loader.
    const runB = makeRun(RUN_WITH_LOADER, '00000000-0000-4000-8000-000000000021', 202);
    const readerB = {
      read: vi.fn(async () => ({ binding: runB.binding, capture: runB.capture })),
    };
    const loaderB = makeCompleteLoader();
    const alternateLoaderB = makeCompleteLoader('alternate-requirements-v1', [
      { id: 'REQ-999', text: 'Should never overwrite the committed requirements.' },
    ]);

    const firstB = await consumeSharedPrContext(
      readerB,
      shared.repository,
      runB.request,
      undefined,
      loaderB.loader,
    );
    const payloadFirstB = parsePayload(firstB);
    expect(payloadFirstB.captureContentHash).toBe(runB.capture.contentHash);
    expect(payloadFirstB.auxiliary.symbols.status).toBe('partial');
    expect(payloadFirstB.auxiliary.evidence.status).toBe('unknown');
    expect(payloadFirstB.auxiliary.requirements).toEqual({
      formatVersion: 1,
      status: 'complete',
      tenantId: runB.binding.tenantId,
      runId: runB.binding.runId,
      snapshotId: runB.binding.snapshotId,
      headSha: runB.binding.headSha,
      sourceId: REQUIREMENT_SOURCE_ID,
      sourceDigest: REQUIREMENT_SOURCE_DIGEST,
      items: REQUIREMENT_ITEMS,
    });
    expect(firstB.contextHash).not.toBe(firstA.contextHash);
    expect(readerB.read).toHaveBeenCalledTimes(1);
    expect(loaderB.load).toHaveBeenCalledTimes(1);
    expect(shared.createCalls).toBe(2);
    expect(shared.size()).toBe(2);

    // Replay Run B without a loader.
    const replayWithoutLoaderB = await consumeSharedPrContext(
      readerB,
      shared.repository,
      runB.request,
    );
    expect(replayWithoutLoaderB.encodedContext).toBe(firstB.encodedContext);
    expect(replayWithoutLoaderB.byteLength).toBe(firstB.byteLength);
    expect(replayWithoutLoaderB.contextHash).toBe(firstB.contextHash);
    expect(parsePayload(replayWithoutLoaderB).auxiliary.requirements).toEqual(
      payloadFirstB.auxiliary.requirements,
    );
    expect(readerB.read).toHaveBeenCalledTimes(2);
    expect(loaderB.load).toHaveBeenCalledTimes(1);
    expect(shared.createCalls).toBe(2);

    // Denied replay for Run B (with an alternate loader) cannot overwrite the artifact.
    const deniedB = new Error('capture access revoked for run B');
    readerB.read.mockRejectedValueOnce(deniedB);
    await expect(
      consumeSharedPrContext(
        readerB,
        shared.repository,
        runB.request,
        undefined,
        alternateLoaderB.loader,
      ),
    ).rejects.toBe(deniedB);
    expect(readerB.read).toHaveBeenCalledTimes(3);
    expect(shared.getOrCreate).toHaveBeenCalledTimes(5);
    expect(loaderB.load).toHaveBeenCalledTimes(1);
    expect(alternateLoaderB.load).not.toHaveBeenCalled();

    // Restored access without a loader still returns the committed populated artifact.
    const restoredB = await consumeSharedPrContext(readerB, shared.repository, runB.request);
    expect(restoredB.encodedContext).toBe(firstB.encodedContext);
    expect(restoredB.byteLength).toBe(firstB.byteLength);
    expect(restoredB.contextHash).toBe(firstB.contextHash);
    expect(parsePayload(restoredB).auxiliary.requirements).toEqual(
      payloadFirstB.auxiliary.requirements,
    );
    expect(readerB.read).toHaveBeenCalledTimes(4);
    expect(shared.getOrCreate).toHaveBeenCalledTimes(6);
    expect(loaderB.load).toHaveBeenCalledTimes(1);
    expect(alternateLoaderB.load).not.toHaveBeenCalled();
    expect(shared.createCalls).toBe(2);
  });
});
