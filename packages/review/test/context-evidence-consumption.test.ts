import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type {
  ContextEvidenceBinding,
  TrustedContextEvidenceSource,
} from '../src/context-evidence-source.js';
import type {
  SharedPrContextArtifact,
  SharedPrContextArtifactRepository,
} from '../src/shared-pr-context-artifact.js';
import { SharedPrContextError } from '../src/shared-pr-context.js';
import {
  consumeSharedPrContext,
  type TrustedSharedContextReader,
  type TrustedSharedContextRequirementsLoader,
} from '../src/shared-pr-context-consumer.js';

const DOMAIN = 'ctr-shared-pr-context-v1\n';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

const headSha = 'a'.repeat(40);
const binding = {
  tenantId: id(1),
  runId: id(2),
  snapshotId: id(3),
  repositoryId: id(4),
  pullNumber: 7,
  headSha,
  app: 'review' as const,
  installationId: id(5),
  githubAppId: 11,
  githubInstallationId: 12,
  githubRepositoryId: 13,
  owner: 'fixture',
  repo: 'context-evidence',
};
const sectionBinding = {
  formatVersion: 1 as const,
  tenantId: binding.tenantId,
  runId: binding.runId,
  snapshotId: binding.snapshotId,
  headSha: binding.headSha,
};
const expectedLoaderBinding: ContextEvidenceBinding = {
  tenantId: binding.tenantId,
  runId: binding.runId,
  snapshotId: binding.snapshotId,
  headSha: binding.headSha,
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
  budgetBytes: 4_194_304,
};

const evidenceItems = [
  { id: 'EV-2', summary: 'Second observed fact.', provenance: 'fixture-check-b' },
  { id: 'EV-1', summary: 'First observed fact.', provenance: 'fixture-check-a' },
];
const evidenceDigest = sha256(JSON.stringify(evidenceItems));
const completeEvidence = (overrides: Record<string, unknown> = {}) => ({
  ...sectionBinding,
  status: 'complete',
  sourceId: 'fixture-evidence-v1',
  sourceDigest: evidenceDigest,
  items: evidenceItems,
  ...overrides,
});

const requirementItems = [{ id: 'REQ-1', text: 'Require bound evidence consumption.' }];
const completeRequirements = () => ({
  ...sectionBinding,
  status: 'complete',
  sourceId: 'fixture-requirements-v1',
  sourceDigest: sha256(JSON.stringify(requirementItems)),
  items: requirementItems,
});

function createReader(): TrustedSharedContextReader & {
  read: ReturnType<typeof vi.fn<TrustedSharedContextReader['read']>>;
} {
  return {
    read: vi.fn<TrustedSharedContextReader['read']>(async () => ({ binding, capture })),
  };
}

function createRepository(): SharedPrContextArtifactRepository & {
  committedKeys: () => string[];
  createCalls: () => number;
} {
  const entries = new Map<string, Promise<SharedPrContextArtifact>>();
  const committed = new Set<string>();
  let calls = 0;
  return {
    committedKeys: () => [...committed],
    createCalls: () => calls,
    async getOrCreate(key, create) {
      const k = JSON.stringify([key.tenantId, key.runId]);
      const existing = entries.get(k);
      if (existing) return existing;
      calls += 1;
      const pending = Promise.resolve().then(create);
      entries.set(k, pending);
      try {
        const artifact = await pending;
        committed.add(k);
        return artifact;
      } catch (error) {
        entries.delete(k);
        throw error;
      }
    },
  };
}

function decode(artifact: SharedPrContextArtifact) {
  return JSON.parse(artifact.encodedContext.slice(DOMAIN.length)) as {
    captureContentHash: string;
    auxiliary: {
      symbols: { status: string; items: unknown[] };
      requirements: Record<string, unknown>;
      evidence: Record<string, unknown>;
    };
  };
}

describe('context evidence consumption in consumeSharedPrContext', () => {
  it('preserves positional callers and defaults evidence to explicit unknown when omitted', async () => {
    const reader = createReader();
    const repo = createRepository();

    const artifact = await consumeSharedPrContext(reader, repo, request);
    const body = decode(artifact);

    expect(body.captureContentHash).toBe(capture.contentHash);
    expect(body.auxiliary.evidence).toEqual({ ...sectionBinding, status: 'unknown' });
    expect(body.auxiliary.requirements).toEqual({ ...sectionBinding, status: 'unknown' });
    expect(body.auxiliary.symbols.status).toBe('partial');
    expect(artifact.byteLength).toBe(Buffer.byteLength(artifact.encodedContext, 'utf8'));
    expect(artifact.contextHash).toBe(sha256(artifact.encodedContext));
    expect(repo.committedKeys()).toHaveLength(1);
  });

  it('encodes a complete evidence section, sorts items, and never reloads on replay', async () => {
    const reader = createReader();
    const repo = createRepository();
    const mutable = completeEvidence();
    const source: TrustedContextEvidenceSource = {
      load: vi.fn(async (receivedBinding) => {
        expect(Object.isFrozen(receivedBinding)).toBe(true);
        expect(receivedBinding).toEqual(expectedLoaderBinding);
        return mutable;
      }),
    };

    const first = await consumeSharedPrContext(reader, repo, request, undefined, undefined, source);
    (mutable.items[0] as { summary: string }).summary = 'mutated after commit';
    const body = decode(first);
    expect(body.auxiliary.evidence).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId: 'fixture-evidence-v1',
      sourceDigest: evidenceDigest,
      items: [
        { id: 'EV-1', summary: 'First observed fact.', provenance: 'fixture-check-a' },
        { id: 'EV-2', summary: 'Second observed fact.', provenance: 'fixture-check-b' },
      ],
    });
    expect(first.contextHash).toBe(sha256(first.encodedContext));

    // Replay with the same source returns the committed artifact without reloading.
    const replay = await consumeSharedPrContext(
      reader,
      repo,
      request,
      undefined,
      undefined,
      source,
    );
    expect(replay).toEqual(first);
    expect(source.load).toHaveBeenCalledTimes(1);
    expect(repo.createCalls()).toBe(1);
    expect(reader.read).toHaveBeenCalledTimes(2);

    // Replay omitting the source preserves the committed evidence.
    const omittedReplay = await consumeSharedPrContext(reader, repo, request);
    expect(omittedReplay).toEqual(first);
    expect(reader.read).toHaveBeenCalledTimes(3);

    // Revoking capture authority still blocks replay without calling the evidence source.
    const denied = new Error('capture grant revoked');
    reader.read.mockRejectedValueOnce(denied);
    await expect(
      consumeSharedPrContext(reader, repo, request, undefined, undefined, source),
    ).rejects.toBe(denied);
    expect(source.load).toHaveBeenCalledTimes(1);
  });

  it('preserves explicitly empty complete evidence as distinct from unknown', async () => {
    const emptyDigest = sha256('[]');
    const emptySource: TrustedContextEvidenceSource = {
      load: vi.fn(async () => completeEvidence({ items: [], sourceDigest: emptyDigest })),
    };

    const unknownArtifact = await consumeSharedPrContext(
      createReader(),
      createRepository(),
      request,
    );
    const emptyArtifact = await consumeSharedPrContext(
      createReader(),
      createRepository(),
      request,
      undefined,
      undefined,
      emptySource,
    );

    expect(decode(emptyArtifact).auxiliary.evidence).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId: 'fixture-evidence-v1',
      sourceDigest: emptyDigest,
      items: [],
    });
    expect(emptyArtifact.contextHash).not.toBe(unknownArtifact.contextHash);
    expect(emptySource.load).toHaveBeenCalledTimes(1);
  });

  it('invokes requirements loader and evidence source together inside artifact creation', async () => {
    const reader = createReader();
    const repo = createRepository();
    const order: string[] = [];
    const requirementsLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async (receivedBinding) => {
        order.push('requirements');
        expect(Object.isFrozen(receivedBinding)).toBe(true);
        return completeRequirements();
      }),
    };
    const evidenceSource: TrustedContextEvidenceSource = {
      load: vi.fn(async (receivedBinding) => {
        order.push('evidence');
        expect(Object.isFrozen(receivedBinding)).toBe(true);
        return completeEvidence();
      }),
    };

    const first = await consumeSharedPrContext(
      reader,
      repo,
      request,
      undefined,
      requirementsLoader,
      evidenceSource,
    );
    const body = decode(first);

    expect(order).toEqual(['requirements', 'evidence']);
    expect(body.auxiliary.requirements).toMatchObject({
      status: 'complete',
      sourceId: 'fixture-requirements-v1',
      items: requirementItems,
    });
    expect(body.auxiliary.evidence).toMatchObject({
      status: 'complete',
      sourceId: 'fixture-evidence-v1',
      items: [evidenceItems[1], evidenceItems[0]],
    });
    expect(body.auxiliary.symbols.status).toBe('partial');

    const replay = await consumeSharedPrContext(
      reader,
      repo,
      request,
      undefined,
      requirementsLoader,
      evidenceSource,
    );
    expect(replay).toEqual(first);
    expect(requirementsLoader.load).toHaveBeenCalledTimes(1);
    expect(evidenceSource.load).toHaveBeenCalledTimes(1);
  });

  it('changes the initial context digest when evidence differs', async () => {
    const withUnknown = await consumeSharedPrContext(createReader(), createRepository(), request);
    const withFirst = await consumeSharedPrContext(
      createReader(),
      createRepository(),
      request,
      undefined,
      undefined,
      { load: async () => completeEvidence() },
    );
    const changedItems = [
      { id: 'EV-1', summary: 'Different observed fact.', provenance: 'fixture-check-a' },
    ];
    const withSecond = await consumeSharedPrContext(
      createReader(),
      createRepository(),
      request,
      undefined,
      undefined,
      {
        load: async () =>
          completeEvidence({
            sourceDigest: sha256(JSON.stringify(changedItems)),
            items: changedItems,
          }),
      },
    );

    expect(
      new Set([withUnknown.contextHash, withFirst.contextHash, withSecond.contextHash]).size,
    ).toBe(3);
  });

  it.each([
    ['tenantId', { tenantId: id(99) }],
    ['runId', { runId: id(99) }],
    ['snapshotId', { snapshotId: id(99) }],
    ['headSha', { headSha: 'f'.repeat(40) }],
    ['formatVersion', { formatVersion: 2 }],
  ])(
    'rejects incorrect evidence binding (%s) without committing a partial artifact',
    async (_field, override) => {
      const reader = createReader();
      const repo = createRepository();
      const badSource: TrustedContextEvidenceSource = {
        load: vi.fn(async () => completeEvidence(override)),
      };

      await expect(
        consumeSharedPrContext(reader, repo, request, undefined, undefined, badSource),
      ).rejects.toThrow('binding rejected');
      expect(repo.committedKeys()).toEqual([]);

      // Repository key remains absent so a later valid attempt can commit.
      const goodSource: TrustedContextEvidenceSource = {
        load: vi.fn(async () => completeEvidence()),
      };
      const committed = await consumeSharedPrContext(
        reader,
        repo,
        request,
        undefined,
        undefined,
        goodSource,
      );
      expect(decode(committed).auxiliary.evidence.status).toBe('complete');
      expect(repo.committedKeys()).toHaveLength(1);
    },
  );

  it('aborts cleanly during evidence loading without committing a partial artifact', async () => {
    const reader = createReader();
    const repo = createRepository();
    const controller = new AbortController();
    const cancelledSource: TrustedContextEvidenceSource = {
      load: vi.fn(async (_receivedBinding, signal) => {
        expect(signal).toBe(controller.signal);
        controller.abort(new Error('evidence cancelled'));
        return completeEvidence();
      }),
    };

    await expect(
      consumeSharedPrContext(reader, repo, request, controller.signal, undefined, cancelledSource),
    ).rejects.toThrow('evidence cancelled');
    expect(repo.committedKeys()).toEqual([]);

    const fallback = await consumeSharedPrContext(reader, repo, request);
    expect(decode(fallback).auxiliary.evidence).toEqual({ ...sectionBinding, status: 'unknown' });
    expect(repo.committedKeys()).toHaveLength(1);
  });

  it('rejects excess encoded bytes caused by evidence without committing a partial artifact', async () => {
    const reader = createReader();
    const baseline = await consumeSharedPrContext(reader, createRepository(), request);
    const repo = createRepository();
    const oversizedSource: TrustedContextEvidenceSource = {
      load: vi.fn(async () => completeEvidence()),
    };

    // Budget equals the unknown baseline, so any complete evidence section exceeds it.
    await expect(
      consumeSharedPrContext(
        reader,
        repo,
        { ...request, budgetBytes: baseline.byteLength },
        undefined,
        undefined,
        oversizedSource,
      ),
    ).rejects.toBeInstanceOf(SharedPrContextError);
    await expect(
      consumeSharedPrContext(
        reader,
        repo,
        { ...request, budgetBytes: baseline.byteLength },
        undefined,
        undefined,
        oversizedSource,
      ),
    ).rejects.toMatchObject({ reason: 'budget_exceeded' });
    expect(repo.committedKeys()).toEqual([]);

    // With sufficient budget, the same key can now commit cleanly.
    const committed = await consumeSharedPrContext(
      reader,
      repo,
      request,
      undefined,
      undefined,
      oversizedSource,
    );
    expect(decode(committed).auxiliary.evidence.status).toBe('complete');
    expect(repo.committedKeys()).toHaveLength(1);
  });
});
