import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  consumeSharedPrContext,
  type TrustedSharedContextRequirementsLoader,
} from '../src/shared-pr-context-consumer.js';
import type {
  SharedPrContextArtifact,
  SharedPrContextArtifactRepository,
} from '../src/shared-pr-context-artifact.js';

const DOMAIN = 'ctr-shared-pr-context-v1\n';
const id = '00000000-0000-0000-0000-000000000001';
const otherId = '00000000-0000-0000-0000-000000000002';
const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);
const secretRequirementText = 'Sensitive requirement text must never leak in errors.';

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
  contentHash: createHash('sha256').update(document).digest('hex'),
};

const {
  githubInstallationId: _i,
  githubRepositoryId: _r,
  owner: _o,
  repo: _p,
  ...admittedCapture
} = capture;

const sectionBinding = {
  formatVersion: 1 as const,
  tenantId: binding.tenantId,
  runId: binding.runId,
  snapshotId: binding.snapshotId,
  headSha: binding.headSha,
};

const request = { tenantId: id, runId: id, expectedHeadSha: headSha, budgetBytes: 4194304 };

const sourceId = 'fixture-linked-requirements-v1';
const baseItems = [
  { id: 'REQ-1', text: secretRequirementText },
  { id: 'REQ-2', text: 'Second requirement text.' },
];
const sourceDigest = createHash('sha256').update(JSON.stringify(baseItems)).digest('hex');

function validCompleteRequirements(overrides: Record<string, unknown> = {}) {
  return {
    ...sectionBinding,
    status: 'complete',
    sourceId,
    sourceDigest,
    items: baseItems,
    ...overrides,
  };
}

function encodeArtifact(requirements: unknown): SharedPrContextArtifact {
  const payload = {
    formatVersion: 1,
    binding,
    captureContentHash: admittedCapture.contentHash,
    diff: '',
    headFiles: [],
    auxiliary: {
      symbols: {
        ...sectionBinding,
        status: 'partial',
        sourceId: 'typescript-top-level-head-files-v1',
        sourceDigest: admittedCapture.contentHash,
        items: [],
      },
      requirements,
      evidence: { ...sectionBinding, status: 'unknown' },
    },
  };
  const encodedContext = DOMAIN + JSON.stringify(payload);
  return Object.freeze({
    formatVersion: 1 as const,
    encodedContext,
    contextHash: createHash('sha256').update(encodedContext, 'utf8').digest('hex'),
    byteLength: Buffer.byteLength(encodedContext, 'utf8'),
  });
}

function storedRepository(initial: SharedPrContextArtifact) {
  let stored = initial;
  const writes = vi.fn();
  const repo: SharedPrContextArtifactRepository = {
    getOrCreate: vi.fn(async (_key, _create) => stored),
  };
  return {
    repo,
    writes,
    getStored: () => stored,
    setStored: (next: SharedPrContextArtifact) => {
      writes(next);
      stored = next;
    },
  };
}

describe('requirements section validation on artifact readback', () => {
  it.each([
    ['mismatched tenantId', validCompleteRequirements({ tenantId: otherId })],
    ['mismatched runId', validCompleteRequirements({ runId: otherId })],
    ['mismatched snapshotId', validCompleteRequirements({ snapshotId: otherId })],
    ['mismatched headSha', validCompleteRequirements({ headSha: otherHeadSha })],
    ['mismatched formatVersion', validCompleteRequirements({ formatVersion: 2 })],
  ] as const)(
    'rejects rehashed artifact with %s without calling loader, repairing data, or disclosing text',
    async (_label, requirements) => {
      const artifact = encodeArtifact(requirements);
      const store = storedRepository(artifact);
      const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
      const loader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async () => validCompleteRequirements()),
      };

      let caught: unknown;
      try {
        await consumeSharedPrContext(reader, store.repo, request, undefined, loader);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toContain('requirements binding rejected');
      expect(message).not.toContain(secretRequirementText);
      expect(message).not.toContain('REQ-1');
      expect(message).not.toContain(otherId);
      expect(message).not.toContain(otherHeadSha);
      expect(reader.read).toHaveBeenCalledTimes(1);
      expect(loader.load).not.toHaveBeenCalled();
      expect(store.repo.getOrCreate).toHaveBeenCalledTimes(1);
      expect(store.writes).not.toHaveBeenCalled();
      expect(store.getStored()).toBe(artifact);
    },
  );

  it.each([
    [
      'missing sourceDigest',
      {
        ...sectionBinding,
        status: 'complete',
        sourceId,
        items: baseItems,
      },
    ],
    [
      'duplicate item IDs',
      validCompleteRequirements({
        items: [
          { id: 'REQ-1', text: secretRequirementText },
          { id: 'REQ-1', text: 'Duplicate requirement text.' },
        ],
      }),
    ],
    [
      'unknown status carrying items',
      {
        ...sectionBinding,
        status: 'unknown',
        items: [{ id: 'REQ-1', text: secretRequirementText }],
      },
    ],
    ['partial status', validCompleteRequirements({ status: 'partial' })],
    ['missing requirements section', undefined],
  ] as const)(
    'rejects rehashed artifact with %s without calling loader, repairing data, or disclosing text',
    async (_label, requirements) => {
      const artifact = encodeArtifact(requirements);
      const store = storedRepository(artifact);
      const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
      const loader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async () => validCompleteRequirements()),
      };

      let caught: unknown;
      try {
        await consumeSharedPrContext(reader, store.repo, request, undefined, loader);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toMatch(/^Shared context requirements (section|item) rejected$/);
      expect(message).not.toContain(secretRequirementText);
      expect(message).not.toContain('REQ-1');
      expect(message).not.toContain(sourceId);
      expect(message).not.toContain(sourceDigest);
      expect(reader.read).toHaveBeenCalledTimes(1);
      expect(loader.load).not.toHaveBeenCalled();
      expect(store.repo.getOrCreate).toHaveBeenCalledTimes(1);
      expect(store.writes).not.toHaveBeenCalled();
      expect(store.getStored()).toBe(artifact);
    },
  );

  it('rejects rehashed artifact when auxiliary is missing without calling loader', async () => {
    const payload = {
      formatVersion: 1,
      binding,
      captureContentHash: admittedCapture.contentHash,
      diff: '',
      headFiles: [],
    };
    const encodedContext = DOMAIN + JSON.stringify(payload);
    const artifact = Object.freeze({
      formatVersion: 1 as const,
      encodedContext,
      contextHash: createHash('sha256').update(encodedContext, 'utf8').digest('hex'),
      byteLength: Buffer.byteLength(encodedContext, 'utf8'),
    });
    const store = storedRepository(artifact);
    const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
    const loader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => validCompleteRequirements()),
    };

    await expect(
      consumeSharedPrContext(reader, store.repo, request, undefined, loader),
    ).rejects.toThrow('Shared context requirements section rejected');
    expect(loader.load).not.toHaveBeenCalled();
    expect(store.writes).not.toHaveBeenCalled();
    expect(store.getStored()).toBe(artifact);
  });

  it('replays a valid complete artifact byte-for-byte after an authorized read', async () => {
    const artifact = encodeArtifact(validCompleteRequirements());
    const store = storedRepository(artifact);
    const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
    const loader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => validCompleteRequirements()),
    };

    const replayed = await consumeSharedPrContext(reader, store.repo, request, undefined, loader);
    expect(replayed).toEqual(artifact);
    expect(replayed.encodedContext).toBe(artifact.encodedContext);
    expect(replayed.contextHash).toBe(artifact.contextHash);
    expect(replayed.byteLength).toBe(artifact.byteLength);
    expect(reader.read).toHaveBeenCalledTimes(1);
    expect(loader.load).not.toHaveBeenCalled();
  });

  it('replays a valid unknown artifact byte-for-byte after an authorized read', async () => {
    const artifact = encodeArtifact({ ...sectionBinding, status: 'unknown' });
    const store = storedRepository(artifact);
    const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
    const loader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => validCompleteRequirements()),
    };

    const replayed = await consumeSharedPrContext(reader, store.repo, request, undefined, loader);
    expect(replayed).toEqual(artifact);
    expect(replayed.encodedContext).toBe(artifact.encodedContext);
    expect(replayed.contextHash).toBe(artifact.contextHash);
    expect(replayed.byteLength).toBe(artifact.byteLength);
    expect(reader.read).toHaveBeenCalledTimes(1);
    expect(loader.load).not.toHaveBeenCalled();
  });

  it('does not expose stored requirement data when capture access is denied', async () => {
    const artifact = encodeArtifact(validCompleteRequirements());
    const store = storedRepository(artifact);
    const denied = new Error('capture access denied');
    const reader = { read: vi.fn(async () => Promise.reject(denied)) };
    const loader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => validCompleteRequirements()),
    };

    await expect(
      consumeSharedPrContext(reader, store.repo, request, undefined, loader),
    ).rejects.toBe(denied);
    expect(store.repo.getOrCreate).not.toHaveBeenCalled();
    expect(loader.load).not.toHaveBeenCalled();
  });
});
