import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { consumeSharedPrContext } from '../src/shared-pr-context-consumer.js';
import type {
  SharedPrContextArtifact,
  SharedPrContextArtifactRepository,
} from '../src/shared-pr-context-artifact.js';
import type {
  TrustedSharedContextReader,
  TrustedSharedContextRequirementsLoader,
} from '../src/shared-pr-context-consumer.js';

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
  contentHash: createHash('sha256').update(document).digest('hex'),
};
const request = { tenantId: id, runId: id, expectedHeadSha: headSha, budgetBytes: 4194304 };
const sectionBinding = {
  formatVersion: 1,
  tenantId: id,
  runId: id,
  snapshotId: id,
  headSha,
};
const sourceDigest = createHash('sha256').update('synthetic requirements source').digest('hex');

function completeSection(text: string) {
  return {
    ...sectionBinding,
    status: 'complete',
    sourceId: 'fixture-linked-requirements-v1',
    sourceDigest,
    items: [{ id: 'CTR-REQ-009', text }],
  };
}

function admittedReader() {
  return {
    read: vi.fn(async () => ({ binding, capture })),
  } satisfies TrustedSharedContextReader;
}

function acknowledgingAfterCommitRepository() {
  let stored: SharedPrContextArtifact | undefined;
  let acknowledgements = 0;
  const repository: SharedPrContextArtifactRepository = {
    async getOrCreate(_key, create) {
      if (!stored) stored = await create();
      acknowledgements += 1;
      if (acknowledgements === 1) throw new Error('first artifact acknowledgement lost');
      return stored;
    },
  };
  return { repository, stored: () => stored };
}

function failBeforeStorageRepository() {
  let stored: SharedPrContextArtifact | undefined;
  let createCalls = 0;
  const repository: SharedPrContextArtifactRepository = {
    async getOrCreate(_key, create) {
      createCalls += 1;
      if (!stored) {
        const created = await create();
        if (createCalls === 1) throw new Error('repository failed before storage');
        stored = created;
      }
      return stored;
    },
  };
  return repository;
}

describe('linked requirements first-commit acknowledgement recovery', () => {
  it('reauthorizes retry and returns retained bytes without reloading changed requirements', async () => {
    const reader = admittedReader();
    const storage = acknowledgingAfterCommitRepository();
    const loader: TrustedSharedContextRequirementsLoader = {
      load: vi
        .fn<TrustedSharedContextRequirementsLoader['load']>()
        .mockResolvedValueOnce(completeSection('Initial linked requirement.'))
        .mockResolvedValueOnce(completeSection('Changed after the lost acknowledgement.')),
    };

    await expect(
      consumeSharedPrContext(reader, storage.repository, request, undefined, loader),
    ).rejects.toThrow('first artifact acknowledgement lost');
    const retained = storage.stored();
    const retried = await consumeSharedPrContext(
      reader,
      storage.repository,
      request,
      undefined,
      loader,
    );
    const payload = JSON.parse(retried.encodedContext.slice('ctr-shared-pr-context-v1\n'.length));

    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(retained).toBeDefined();
    expect(retried).toEqual(retained);
    expect(retried).toMatchObject({
      encodedContext: expect.any(String),
      contextHash: createHash('sha256').update(retried.encodedContext).digest('hex'),
      byteLength: Buffer.byteLength(retried.encodedContext),
    });
    expect(payload.captureContentHash).toBe(capture.contentHash);
    expect(payload.auxiliary.requirements).toEqual(completeSection('Initial linked requirement.'));
    expect(payload.auxiliary.requirements.sourceDigest).toBe(sourceDigest);
  });

  it('rechecks and denies revoked capture authority, then reuses retained bytes after restoration', async () => {
    const reader = admittedReader();
    const storage = acknowledgingAfterCommitRepository();
    const loader: TrustedSharedContextRequirementsLoader = {
      load: vi
        .fn<TrustedSharedContextRequirementsLoader['load']>()
        .mockResolvedValueOnce(completeSection('Initial linked requirement.'))
        .mockResolvedValue(completeSection('Changed loader response.')),
    };
    await expect(
      consumeSharedPrContext(reader, storage.repository, request, undefined, loader),
    ).rejects.toThrow('first artifact acknowledgement lost');

    const revoked = new Error('capture authorization revoked');
    reader.read.mockRejectedValueOnce(revoked);
    await expect(
      consumeSharedPrContext(reader, storage.repository, request, undefined, loader),
    ).rejects.toBe(revoked);
    expect(loader.load).toHaveBeenCalledTimes(1);

    const restored = await consumeSharedPrContext(
      reader,
      storage.repository,
      request,
      undefined,
      loader,
    );
    expect(restored).toEqual(storage.stored());
    const payload = JSON.parse(restored.encodedContext.slice('ctr-shared-pr-context-v1\n'.length));
    expect(reader.read).toHaveBeenCalledTimes(3);
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(payload.auxiliary.requirements).toEqual(completeSection('Initial linked requirement.'));
    expect(payload.auxiliary.requirements.sourceDigest).toBe(sourceDigest);
  });

  it('loads again when repository failure happened before artifact creation and storage', async () => {
    const reader = admittedReader();
    const repository = failBeforeStorageRepository();
    const loader: TrustedSharedContextRequirementsLoader = {
      load: vi
        .fn<TrustedSharedContextRequirementsLoader['load']>()
        .mockResolvedValueOnce(completeSection('First attempt requirements.'))
        .mockResolvedValueOnce(completeSection('Requirements loaded on retry.')),
    };

    await expect(
      consumeSharedPrContext(reader, repository, request, undefined, loader),
    ).rejects.toThrow('repository failed before storage');
    const retried = await consumeSharedPrContext(reader, repository, request, undefined, loader);
    const payload = JSON.parse(retried.encodedContext.slice('ctr-shared-pr-context-v1\n'.length));
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(loader.load).toHaveBeenCalledTimes(2);
    expect(payload.auxiliary.requirements).toEqual(
      completeSection('Requirements loaded on retry.'),
    );
    expect(payload.auxiliary.requirements.sourceDigest).toBe(sourceDigest);
  });
});
