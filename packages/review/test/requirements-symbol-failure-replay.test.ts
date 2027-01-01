import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const observerMock = vi.hoisted(() => ({
  impl: null as
    ((input: { path: string; content: string }, signal?: AbortSignal) => Promise<unknown>) | null,
  calls: [] as Array<{ path: string; signal?: AbortSignal }>,
}));

vi.mock('../src/symbol-file-observer.js', () => {
  class SymbolFileError extends Error {
    constructor(readonly reason: string) {
      super(`Symbol file ${reason}`);
      this.name = 'SymbolFileError';
    }
  }
  return {
    SymbolFileError,
    observeSymbolFile: async (input: { path: string; content: string }, signal?: AbortSignal) => {
      observerMock.calls.push({ path: input.path, ...(signal ? { signal } : {}) });
      if (!observerMock.impl) {
        return { symbols: [] };
      }
      return observerMock.impl(input, signal);
    },
  };
});

import {
  consumeSharedPrContext,
  type TrustedSharedContextRequirementsLoader,
} from '../src/shared-pr-context-consumer.js';
import type {
  SharedPrContextArtifact,
  SharedPrContextArtifactRepository,
} from '../src/shared-pr-context-artifact.js';
import { SymbolFileError } from '../src/symbol-file-observer.js';

const ID = '00000000-0000-0000-0000-000000000001';
const HEAD_SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const BUDGET_BYTES = 4_194_304;
const DOMAIN = 'ctr-shared-pr-context-v1\n';
const SOURCE_ID = 'fixture-linked-requirements-v1';

const binding = {
  tenantId: ID,
  runId: ID,
  snapshotId: ID,
  repositoryId: ID,
  pullNumber: 101,
  headSha: HEAD_SHA,
  app: 'review' as const,
  installationId: ID,
  githubAppId: 1,
  githubInstallationId: 2,
  githubRepositoryId: 3,
  owner: 'owner',
  repo: 'repo',
};

const sectionBinding = {
  formatVersion: 1 as const,
  tenantId: binding.tenantId,
  runId: binding.runId,
  snapshotId: binding.snapshotId,
  headSha: binding.headSha,
};

const request = {
  tenantId: ID,
  runId: ID,
  expectedHeadSha: HEAD_SHA,
  budgetBytes: BUDGET_BYTES,
};

type RequirementItem = { id: string; text: string };

type DecodedContext = {
  formatVersion: number;
  captureContentHash: string;
  auxiliary: {
    symbols: {
      formatVersion: number;
      status: string;
      sourceId: string;
      sourceDigest: string;
      items: Array<{
        id: string;
        file: string;
        label: string;
        startLine: number;
        endLine: number;
      }>;
    };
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
    evidence: {
      formatVersion: number;
      status: string;
      tenantId: string;
      runId: string;
      snapshotId: string;
      headSha: string;
    };
  };
};

function blobSha(content: string): string {
  const bytes = Buffer.from(content, 'utf8');
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function makeFile(filename: string, content: string) {
  const lines = content.split('\n').length;
  return {
    filename,
    status: 'added' as const,
    sha: blobSha(content),
    additions: lines,
    deletions: 0,
    changes: lines,
    content,
  };
}

function makeCapture() {
  const files = [
    makeFile('src/01-first.ts', 'export function first() { return 1; }\n'),
    makeFile('src/02-second.ts', 'export function second() { return 2; }\n'),
    makeFile('src/03-third.ts', 'export function third() { return 3; }\n'),
  ];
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
    files,
    diff: '',
  });
  const contentHash = createHash('sha256').update(document, 'utf8').digest('hex');
  return {
    binding,
    capture: {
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
      contentHash,
    },
  };
}

function syntheticSymbol(file: string, label: string, startLine = 1) {
  const id = createHash('sha256')
    .update('ctr-symbol-file-item-v1\n' + JSON.stringify([file, 'function', label, 0, 1]), 'utf8')
    .digest('hex');
  return {
    id,
    file,
    kind: 'function' as const,
    label,
    startLine,
    endLine: startLine,
  };
}

function makeRequirementsSection(items: RequirementItem[], sourceId = SOURCE_ID) {
  const sourceDigest = createHash('sha256').update(JSON.stringify(items), 'utf8').digest('hex');
  return {
    ...sectionBinding,
    status: 'complete' as const,
    sourceId,
    sourceDigest,
    items,
  };
}

function sortById<T extends { id: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function memoryRepository() {
  let stored: SharedPrContextArtifact | undefined;
  let getOrCreateCalls = 0;
  let createAttempts = 0;
  let commits = 0;
  const repo: SharedPrContextArtifactRepository = {
    async getOrCreate(_key, create) {
      getOrCreateCalls++;
      if (stored !== undefined) return stored;
      createAttempts++;
      const created = await create();
      stored = created;
      commits++;
      return created;
    },
  };
  return {
    repo,
    hasStored: () => stored !== undefined,
    stored: () => stored,
    getOrCreateCalls: () => getOrCreateCalls,
    createAttempts: () => createAttempts,
    commits: () => commits,
  };
}

function recordingLoader(
  responses: Array<ReturnType<typeof makeRequirementsSection>>,
): TrustedSharedContextRequirementsLoader & {
  calls: Array<{
    binding: Readonly<{ tenantId: string; runId: string; snapshotId: string; headSha: string }>;
    signal?: AbortSignal;
    returnedDigest: string;
  }>;
} {
  const calls: Array<{
    binding: Readonly<{ tenantId: string; runId: string; snapshotId: string; headSha: string }>;
    signal?: AbortSignal;
    returnedDigest: string;
  }> = [];
  let index = 0;
  return {
    calls,
    async load(receivedBinding, signal) {
      expect(Object.isFrozen(receivedBinding)).toBe(true);
      const next = responses[index++];
      if (!next) {
        throw new Error(`Unexpected requirements load call #${index}`);
      }
      calls.push({
        binding: receivedBinding,
        ...(signal ? { signal } : {}),
        returnedDigest: next.sourceDigest,
      });
      return next;
    },
  };
}

function decodeContext(artifact: SharedPrContextArtifact): DecodedContext {
  expect(artifact.formatVersion).toBe(1);
  expect(artifact.encodedContext.startsWith(DOMAIN)).toBe(true);
  expect(artifact.byteLength).toBe(Buffer.byteLength(artifact.encodedContext, 'utf8'));
  expect(artifact.contextHash).toBe(
    createHash('sha256').update(artifact.encodedContext, 'utf8').digest('hex'),
  );
  return JSON.parse(artifact.encodedContext.slice(DOMAIN.length)) as DecodedContext;
}

describe('requirements load followed by symbol observer failure replay', () => {
  beforeEach(() => {
    observerMock.calls = [];
    observerMock.impl = null;
  });

  it('commits partial symbols with exact requirement provenance, bytes and hash after a recoverable SymbolFileError', async () => {
    const admitted = makeCapture();
    const reader = { read: vi.fn(async () => admitted) };
    const store = memoryRepository();
    const reqItems = [
      { id: 'REQ-2', text: 'Second linked requirement.' },
      { id: 'REQ-1', text: 'First linked requirement.' },
    ];
    const section = makeRequirementsSection(reqItems);
    const otherSection = makeRequirementsSection([{ id: 'REQ-9', text: 'Unused retry digest.' }]);
    const loader = recordingLoader([section, otherSection]);

    const firstSymbol = syntheticSymbol('src/01-first.ts', 'first');
    const thirdSymbol = syntheticSymbol('src/03-third.ts', 'third');

    observerMock.impl = async ({ path }) => {
      if (path === 'src/01-first.ts') return { symbols: [firstSymbol] };
      if (path === 'src/02-second.ts') throw new SymbolFileError('unavailable');
      return { symbols: [thirdSymbol] };
    };

    const created = await consumeSharedPrContext(reader, store.repo, request, undefined, loader);

    expect(loader.calls).toHaveLength(1);
    expect(loader.calls[0]!.binding).toEqual({
      tenantId: binding.tenantId,
      runId: binding.runId,
      snapshotId: binding.snapshotId,
      headSha: binding.headSha,
    });
    expect(observerMock.calls.map((c) => c.path)).toEqual([
      'src/01-first.ts',
      'src/02-second.ts',
      'src/03-third.ts',
    ]);
    expect(store.commits()).toBe(1);

    const body = decodeContext(created);
    expect(body.captureContentHash).toBe(admitted.capture.contentHash);
    expect(body.auxiliary.requirements).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId: SOURCE_ID,
      sourceDigest: section.sourceDigest,
      items: sortById(reqItems),
    });
    expect(body.auxiliary.symbols).toEqual({
      ...sectionBinding,
      status: 'partial',
      sourceId: 'typescript-top-level-head-files-v1',
      sourceDigest: admitted.capture.contentHash,
      items: sortById([
        {
          id: firstSymbol.id,
          file: firstSymbol.file,
          label: firstSymbol.label,
          startLine: firstSymbol.startLine,
          endLine: firstSymbol.endLine,
        },
        {
          id: thirdSymbol.id,
          file: thirdSymbol.file,
          label: thirdSymbol.label,
          startLine: thirdSymbol.startLine,
          endLine: thirdSymbol.endLine,
        },
      ]),
    });
    expect(body.auxiliary.evidence).toEqual({ ...sectionBinding, status: 'unknown' });

    // A later authorized replay returns the committed bytes and digest without reloading or reparsing.
    const replayed = await consumeSharedPrContext(reader, store.repo, request, undefined, loader);
    expect(replayed).toEqual(created);
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(loader.calls).toHaveLength(1);
    expect(observerMock.calls).toHaveLength(3);
  });

  it('leaves nothing reusable on cancellation after one successful file and commits only the retry digest', async () => {
    const admitted = makeCapture();
    const reader = { read: vi.fn(async () => admitted) };
    const store = memoryRepository();
    const cancelledItems = [{ id: 'REQ-A', text: 'Attempt one requirement.' }];
    const winningItems = [{ id: 'REQ-B', text: 'Winning retry requirement.' }];
    const cancelledSection = makeRequirementsSection(cancelledItems);
    const winningSection = makeRequirementsSection(winningItems);
    expect(winningSection.sourceDigest).not.toBe(cancelledSection.sourceDigest);
    const loader = recordingLoader([cancelledSection, winningSection]);

    const firstSymbol = syntheticSymbol('src/01-first.ts', 'first');
    const secondSymbol = syntheticSymbol('src/02-second.ts', 'second');
    const thirdSymbol = syntheticSymbol('src/03-third.ts', 'third');

    const controller = new AbortController();
    const cancelReason = new Error('cancelled after first file');
    observerMock.impl = async ({ path }) => {
      if (path === 'src/01-first.ts') return { symbols: [firstSymbol] };
      if (path === 'src/02-second.ts') {
        controller.abort(cancelReason);
        return { symbols: [secondSymbol] };
      }
      return { symbols: [thirdSymbol] };
    };

    await expect(
      consumeSharedPrContext(reader, store.repo, request, controller.signal, loader),
    ).rejects.toBe(cancelReason);

    expect(loader.calls).toHaveLength(1);
    expect(loader.calls[0]!.signal).toBe(controller.signal);
    expect(loader.calls[0]!.returnedDigest).toBe(cancelledSection.sourceDigest);
    expect(observerMock.calls.map((c) => c.path)).toEqual(['src/01-first.ts', 'src/02-second.ts']);
    expect(observerMock.calls[0]!.signal).toBe(controller.signal);
    expect(observerMock.calls[1]!.signal).toBe(controller.signal);
    expect(store.createAttempts()).toBe(1);
    expect(store.commits()).toBe(0);
    expect(store.hasStored()).toBe(false);

    // Retry with a different valid requirements digest succeeds and commits the winning artifact.
    observerMock.calls = [];
    observerMock.impl = async ({ path }) => {
      if (path === 'src/01-first.ts') return { symbols: [firstSymbol] };
      if (path === 'src/02-second.ts') return { symbols: [secondSymbol] };
      return { symbols: [thirdSymbol] };
    };

    const winner = await consumeSharedPrContext(reader, store.repo, request, undefined, loader);
    expect(loader.calls).toHaveLength(2);
    expect(loader.calls[1]!.returnedDigest).toBe(winningSection.sourceDigest);
    expect(observerMock.calls.map((c) => c.path)).toEqual([
      'src/01-first.ts',
      'src/02-second.ts',
      'src/03-third.ts',
    ]);
    expect(store.createAttempts()).toBe(2);
    expect(store.commits()).toBe(1);
    expect(store.stored()).toEqual(winner);

    const body = decodeContext(winner);
    expect(body.captureContentHash).toBe(admitted.capture.contentHash);
    expect(body.auxiliary.requirements).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId: SOURCE_ID,
      sourceDigest: winningSection.sourceDigest,
      items: winningItems,
    });
    expect(body.auxiliary.symbols.status).toBe('partial');
    expect(body.auxiliary.symbols.items).toHaveLength(3);
    expect(body.auxiliary.evidence).toEqual({ ...sectionBinding, status: 'unknown' });

    // A subsequent authorized read returns only the winning artifact without reloading or reparsing.
    const replayed = await consumeSharedPrContext(reader, store.repo, request, undefined, loader);
    expect(replayed).toEqual(winner);
    expect(reader.read).toHaveBeenCalledTimes(3);
    expect(loader.calls).toHaveLength(2);
    expect(observerMock.calls).toHaveLength(3);
  });

  it('prefers cancellation over a simultaneous SymbolFileError and leaves nothing reusable', async () => {
    const admitted = makeCapture();
    const reader = { read: vi.fn(async () => admitted) };
    const store = memoryRepository();
    const firstSection = makeRequirementsSection([{ id: 'REQ-A', text: 'Aborted attempt.' }]);
    const retrySection = makeRequirementsSection([{ id: 'REQ-B', text: 'Retry winner.' }]);
    const loader = recordingLoader([firstSection, retrySection]);

    const controller = new AbortController();
    const cancelReason = new Error('cancelled during recoverable failure');
    observerMock.impl = async ({ path }) => {
      if (path === 'src/01-first.ts') return { symbols: [syntheticSymbol(path, 'first')] };
      controller.abort(cancelReason);
      throw new SymbolFileError('unavailable');
    };

    await expect(
      consumeSharedPrContext(reader, store.repo, request, controller.signal, loader),
    ).rejects.toBe(cancelReason);
    expect(observerMock.calls.map((c) => c.path)).toEqual(['src/01-first.ts', 'src/02-second.ts']);
    expect(store.hasStored()).toBe(false);
    expect(store.commits()).toBe(0);

    observerMock.calls = [];
    observerMock.impl = async ({ path }) => ({ symbols: [syntheticSymbol(path, 'ok')] });
    const winner = await consumeSharedPrContext(reader, store.repo, request, undefined, loader);
    const body = decodeContext(winner);
    expect(body.auxiliary.requirements.sourceDigest).toBe(retrySection.sourceDigest);
    expect(loader.calls).toHaveLength(2);

    const replayed = await consumeSharedPrContext(reader, store.repo, request, undefined, loader);
    expect(replayed).toEqual(winner);
    expect(loader.calls).toHaveLength(2);
  });

  it('leaves nothing reusable on a fatal observer error after one successful file and commits only the retry digest', async () => {
    const admitted = makeCapture();
    const reader = { read: vi.fn(async () => admitted) };
    const store = memoryRepository();
    const failedItems = [{ id: 'REQ-A', text: 'Fatal attempt requirement.' }];
    const winningItems = [{ id: 'REQ-B', text: 'Winning retry requirement.' }];
    const failedSection = makeRequirementsSection(failedItems);
    const winningSection = makeRequirementsSection(winningItems);
    expect(winningSection.sourceDigest).not.toBe(failedSection.sourceDigest);
    const loader = recordingLoader([failedSection, winningSection]);

    const firstSymbol = syntheticSymbol('src/01-first.ts', 'first');
    const secondSymbol = syntheticSymbol('src/02-second.ts', 'second');
    const thirdSymbol = syntheticSymbol('src/03-third.ts', 'third');
    const fatalError = new Error('fatal symbol observer crash');

    observerMock.impl = async ({ path }) => {
      if (path === 'src/01-first.ts') return { symbols: [firstSymbol] };
      if (path === 'src/02-second.ts') throw fatalError;
      return { symbols: [thirdSymbol] };
    };

    await expect(
      consumeSharedPrContext(reader, store.repo, request, undefined, loader),
    ).rejects.toBe(fatalError);

    expect(loader.calls).toHaveLength(1);
    expect(loader.calls[0]!.returnedDigest).toBe(failedSection.sourceDigest);
    expect(observerMock.calls.map((c) => c.path)).toEqual(['src/01-first.ts', 'src/02-second.ts']);
    expect(store.createAttempts()).toBe(1);
    expect(store.commits()).toBe(0);
    expect(store.hasStored()).toBe(false);

    // Retry with a different valid requirements digest succeeds and commits the winning artifact.
    observerMock.calls = [];
    observerMock.impl = async ({ path }) => {
      if (path === 'src/01-first.ts') return { symbols: [firstSymbol] };
      if (path === 'src/02-second.ts') return { symbols: [secondSymbol] };
      return { symbols: [thirdSymbol] };
    };

    const winner = await consumeSharedPrContext(reader, store.repo, request, undefined, loader);
    expect(loader.calls).toHaveLength(2);
    expect(loader.calls[1]!.returnedDigest).toBe(winningSection.sourceDigest);
    expect(observerMock.calls.map((c) => c.path)).toEqual([
      'src/01-first.ts',
      'src/02-second.ts',
      'src/03-third.ts',
    ]);
    expect(store.createAttempts()).toBe(2);
    expect(store.commits()).toBe(1);
    expect(store.stored()).toEqual(winner);

    const body = decodeContext(winner);
    expect(body.captureContentHash).toBe(admitted.capture.contentHash);
    expect(body.auxiliary.requirements).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId: SOURCE_ID,
      sourceDigest: winningSection.sourceDigest,
      items: winningItems,
    });
    expect(body.auxiliary.symbols.status).toBe('partial');
    expect(body.auxiliary.symbols.items).toHaveLength(3);
    expect(body.auxiliary.evidence).toEqual({ ...sectionBinding, status: 'unknown' });

    // A revoked read denies access without touching the loader or observer; renewing returns the winner.
    const denied = new Error('capture access denied');
    reader.read.mockRejectedValueOnce(denied);
    await expect(
      consumeSharedPrContext(reader, store.repo, request, undefined, loader),
    ).rejects.toBe(denied);
    expect(loader.calls).toHaveLength(2);
    expect(observerMock.calls).toHaveLength(3);

    const replayed = await consumeSharedPrContext(reader, store.repo, request, undefined, loader);
    expect(replayed).toEqual(winner);
    expect(reader.read).toHaveBeenCalledTimes(4);
    expect(loader.calls).toHaveLength(2);
    expect(observerMock.calls).toHaveLength(3);
  });
});
