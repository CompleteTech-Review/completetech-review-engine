import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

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

import { consumeSharedPrContext } from '../src/shared-pr-context-consumer.js';
import type { SharedPrContextArtifactRepository } from '../src/shared-pr-context-artifact.js';
import { SymbolFileError } from '../src/symbol-file-observer.js';
import { SharedPrContextError } from '../src/shared-pr-context.js';

const ID = '00000000-0000-0000-0000-000000000001';
const HEAD_SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const BUDGET_BYTES = 4_194_304;

const binding = {
  tenantId: ID,
  runId: ID,
  snapshotId: ID,
  repositoryId: ID,
  pullNumber: 42,
  headSha: HEAD_SHA,
  app: 'review' as const,
  installationId: ID,
  githubAppId: 1,
  githubInstallationId: 2,
  githubRepositoryId: 3,
  owner: 'owner',
  repo: 'repo',
};

type CaptureFile = {
  filename: string;
  status: 'added' | 'removed' | 'modified';
  sha: string;
  additions: number;
  deletions: number;
  changes: number;
  content: string | null;
};

function blobSha(content: string): string {
  const bytes = Buffer.from(content, 'utf8');
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function makeFile(
  filename: string,
  content: string,
  status: 'added' | 'modified' = 'added',
): CaptureFile {
  const lineCount = content.split('\n').length;
  return {
    filename,
    status,
    sha: blobSha(content),
    additions: lineCount,
    deletions: 0,
    changes: lineCount,
    content,
  };
}

function makeRemovedFile(filename: string): CaptureFile {
  return {
    filename,
    status: 'removed',
    sha: 'c'.repeat(40),
    additions: 0,
    deletions: 1,
    changes: 1,
    content: null,
  };
}

function makeAbsentContentFile(filename: string): CaptureFile {
  return {
    filename,
    status: 'modified',
    sha: 'd'.repeat(40),
    additions: 1,
    deletions: 0,
    changes: 1,
    content: null,
  };
}

function makeCapture(files: CaptureFile[], diff = '') {
  const sorted = [...files].sort((a, b) =>
    a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0,
  );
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
    files: sorted,
    diff,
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

function memoryRepository() {
  let stored: Awaited<ReturnType<SharedPrContextArtifactRepository['getOrCreate']>> | undefined;
  let createCalls = 0;
  const repo: SharedPrContextArtifactRepository = {
    async getOrCreate(_key, create) {
      if (stored !== undefined) return stored;
      createCalls++;
      stored = await create();
      return stored;
    },
  };
  return {
    repo,
    hasStored: () => stored !== undefined,
    createCalls: () => createCalls,
  };
}

function decodeBody(encodedContext: string) {
  expect(encodedContext.startsWith('ctr-shared-pr-context-v1\n')).toBe(true);
  return JSON.parse(encodedContext.slice('ctr-shared-pr-context-v1\n'.length)) as {
    formatVersion: number;
    captureContentHash: string;
    headFiles: Array<{
      filename: string;
      status: string;
      availability: string;
      content: string | null;
    }>;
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
      requirements: { status: string };
      evidence: { status: string };
    };
  };
}

function expectedSymbolId(
  path: string,
  kind: 'function' | 'class' | 'interface' | 'type' | 'enum' | 'variable',
  label: string,
  content: string,
  snippet: string,
): string {
  const start = content.indexOf(snippet);
  if (start < 0) throw new Error(`Snippet not found: ${snippet}`);
  const end = start + snippet.length;
  return createHash('sha256')
    .update('ctr-symbol-file-item-v1\n' + JSON.stringify([path, kind, label, start, end]), 'utf8')
    .digest('hex');
}

function syntheticSymbol(file: string, index: number) {
  const label = `sym_${index}`;
  const id = createHash('sha256')
    .update(
      'ctr-symbol-file-item-v1\n' + JSON.stringify([file, 'function', label, index, index + 1]),
      'utf8',
    )
    .digest('hex');
  return {
    id,
    file,
    kind: 'function' as const,
    label,
    startLine: index + 1,
    endLine: index + 1,
  };
}

const request = {
  tenantId: ID,
  runId: ID,
  expectedHeadSha: HEAD_SHA,
  budgetBytes: BUDGET_BYTES,
};

describe('context symbol coverage replay', () => {
  it('documents the prefix used to hash symbol IDs', () => {
    const doc = readFileSync(
      new URL('../../../docs/architecture/context-symbol-coverage-replay.md', import.meta.url),
      'utf8',
    );
    const formula = doc.match(/sha256\(("[^"]+") \+ JSON\.stringify/);
    expect(formula).not.toBeNull();
    const prefix = JSON.parse(formula![1]!) as string;
    const path = 'src/example.ts';
    const content = 'function example() {}';
    const documentedId = createHash('sha256')
      .update(prefix + JSON.stringify([path, 'function', 'example', 0, content.length]), 'utf8')
      .digest('hex');
    expect(documentedId).toBe(expectedSymbolId(path, 'function', 'example', content, content));
  });

  describe('deterministic observer double', () => {
    it('applies the 20 eligible file cap across a mixed change set and keeps recoverable failures partial', async () => {
      observerMock.calls = [];
      const extensions = ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts'];
      const eligibleFiles = Array.from({ length: 22 }, (_, i) => {
        const ext = extensions[i % extensions.length]!;
        const name = `src/f${String(i + 1).padStart(2, '0')}.${ext}`;
        return makeFile(name, `export const v${i + 1} = ${i + 1};\n`);
      });
      const failingFile = eligibleFiles[4]!.filename;
      const mixedFiles: CaptureFile[] = [
        makeRemovedFile('src/deleted.ts'),
        makeFile('docs/readme.md', '# Notes\n'),
        makeFile('data/config.json', '{}\n'),
        makeFile('scripts/tool.py', 'print(1)\n'),
        ...eligibleFiles,
      ];
      const admitted = makeCapture(mixedFiles);
      const reader = { read: vi.fn(async () => admitted) };
      const store = memoryRepository();

      observerMock.impl = async ({ path }) => {
        if (path === failingFile) throw new SymbolFileError('unavailable');
        return { symbols: [syntheticSymbol(path, 1)] };
      };

      const artifact = await consumeSharedPrContext(reader, store.repo, request);
      const observedPaths = observerMock.calls.map((c) => c.path);

      // Removed and unsupported files never reach the observer.
      expect(observedPaths).not.toContain('src/deleted.ts');
      expect(observedPaths).not.toContain('docs/readme.md');
      expect(observedPaths).not.toContain('data/config.json');
      expect(observedPaths).not.toContain('scripts/tool.py');

      // Recoverable failure counts toward the 20-file cap; files 21 and 22 are skipped.
      expect(observedPaths).toHaveLength(20);
      expect(observedPaths).toContain(failingFile);
      expect(observedPaths).not.toContain(eligibleFiles[20]!.filename);
      expect(observedPaths).not.toContain(eligibleFiles[21]!.filename);

      const body = decodeBody(artifact.encodedContext);
      expect(body.captureContentHash).toBe(admitted.capture.contentHash);
      expect(body.auxiliary.symbols.status).toBe('partial');
      expect(body.auxiliary.symbols.sourceId).toBe('typescript-top-level-head-files-v1');
      expect(body.auxiliary.symbols.sourceDigest).toBe(admitted.capture.contentHash);
      expect(body.auxiliary.symbols.items).toHaveLength(19);
      expect(body.auxiliary.symbols.items.map((item) => item.file)).not.toContain(failingFile);
      expect(body.auxiliary.symbols.items.map((item) => item.file)).not.toContain(
        eligibleFiles[20]!.filename,
      );
      expect(body.auxiliary.symbols.items.map((item) => item.file)).not.toContain(
        eligibleFiles[21]!.filename,
      );

      // Removed file stays labelled unavailable in headFiles.
      const removedHead = body.headFiles.find((f) => f.filename === 'src/deleted.ts');
      expect(removedHead).toMatchObject({
        status: 'removed',
        availability: 'unavailable',
        content: null,
      });

      // Items are canonically sorted by stable ID.
      const ids = body.auxiliary.symbols.items.map((i) => i.id);
      expect(ids).toEqual([...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));

      // Requirements and evidence remain unknown.
      expect(body.auxiliary.requirements.status).toBe('unknown');
      expect(body.auxiliary.evidence.status).toBe('unknown');
    });

    it('skips absent content during observation and rejects non-removed null content without committing', async () => {
      observerMock.calls = [];
      const admitted = makeCapture([
        makeAbsentContentFile('src/absent.ts'),
        makeFile('src/present.ts', 'export const ok = 1;\n'),
      ]);
      const reader = { read: vi.fn(async () => admitted) };
      const store = memoryRepository();

      observerMock.impl = async ({ path }) => ({ symbols: [syntheticSymbol(path, 1)] });

      await expect(consumeSharedPrContext(reader, store.repo, request)).rejects.toThrow(
        SharedPrContextError,
      );
      expect(observerMock.calls.map((c) => c.path)).toEqual(['src/present.ts']);
      expect(store.hasStored()).toBe(false);
    });

    it('accepts exactly 1000 aggregate symbol items and rejects 1001 without committing', async () => {
      const files = [
        makeFile('src/a.ts', 'export const a = 1;\n'),
        makeFile('src/b.ts', 'export const b = 2;\n'),
        makeFile('src/c.ts', 'export const c = 3;\n'),
      ];
      const admitted = makeCapture(files);
      const reader = { read: vi.fn(async () => admitted) };

      // Exact boundary: 500 + 500 + 0 = 1000 items.
      observerMock.calls = [];
      observerMock.impl = async ({ path }) => {
        if (path === 'src/a.ts') {
          return { symbols: Array.from({ length: 500 }, (_, i) => syntheticSymbol(path, i)) };
        }
        if (path === 'src/b.ts') {
          return { symbols: Array.from({ length: 500 }, (_, i) => syntheticSymbol(path, 500 + i)) };
        }
        return { symbols: [] };
      };
      const exactStore = memoryRepository();
      const exact = await consumeSharedPrContext(reader, exactStore.repo, request);
      const exactBody = decodeBody(exact.encodedContext);
      expect(exactBody.auxiliary.symbols.items).toHaveLength(1000);
      expect(exactBody.auxiliary.symbols.status).toBe('partial');

      // Over boundary: 500 + 501 = 1001 items rejects before observing src/c.ts or committing.
      observerMock.calls = [];
      observerMock.impl = async ({ path }) => {
        if (path === 'src/a.ts') {
          return { symbols: Array.from({ length: 500 }, (_, i) => syntheticSymbol(path, i)) };
        }
        return { symbols: Array.from({ length: 501 }, (_, i) => syntheticSymbol(path, 500 + i)) };
      };
      const overStore = memoryRepository();
      await expect(consumeSharedPrContext(reader, overStore.repo, request)).rejects.toThrow(
        'Shared context symbol limit exceeded',
      );
      expect(observerMock.calls.map((c) => c.path)).toEqual(['src/a.ts', 'src/b.ts']);
      expect(overStore.hasStored()).toBe(false);
    });

    it('stops midway on cancellation without observing remaining files or committing', async () => {
      observerMock.calls = [];
      const admitted = makeCapture([
        makeFile('src/01-one.ts', 'export const one = 1;\n'),
        makeFile('src/02-two.ts', 'export const two = 2;\n'),
        makeFile('src/03-three.ts', 'export const three = 3;\n'),
      ]);
      const reader = { read: vi.fn(async () => admitted) };
      const store = memoryRepository();
      const controller = new AbortController();

      observerMock.impl = async ({ path }) => {
        if (path === 'src/02-two.ts') {
          controller.abort(new Error('cancelled midway'));
        }
        return { symbols: [syntheticSymbol(path, 1)] };
      };

      await expect(
        consumeSharedPrContext(reader, store.repo, request, controller.signal),
      ).rejects.toThrow('cancelled midway');
      expect(observerMock.calls.map((c) => c.path)).toEqual(['src/01-one.ts', 'src/02-two.ts']);
      expect(store.hasStored()).toBe(false);

      // A later non-cancelled attempt can still create and commit the artifact.
      observerMock.calls = [];
      observerMock.impl = async ({ path }) => ({ symbols: [syntheticSymbol(path, 1)] });
      const committed = await consumeSharedPrContext(reader, store.repo, request);
      expect(store.hasStored()).toBe(true);
      expect(observerMock.calls.map((c) => c.path)).toEqual([
        'src/01-one.ts',
        'src/02-two.ts',
        'src/03-three.ts',
      ]);
      expect(decodeBody(committed.encodedContext).auxiliary.symbols.items).toHaveLength(3);
    });

    it('propagates non-SymbolFileError failures without committing', async () => {
      observerMock.calls = [];
      const admitted = makeCapture([makeFile('src/fatal.ts', 'export const x = 1;\n')]);
      const reader = { read: vi.fn(async () => admitted) };
      const store = memoryRepository();
      const fatal = new Error('unexpected observer crash');

      observerMock.impl = async () => {
        throw fatal;
      };

      await expect(consumeSharedPrContext(reader, store.repo, request)).rejects.toBe(fatal);
      expect(store.hasStored()).toBe(false);
    });

    it('reuses committed bytes without reparsing after revoked and renewed authorization', async () => {
      observerMock.calls = [];
      const admitted = makeCapture([
        makeFile('src/a.ts', 'export const a = 1;\n'),
        makeFile('src/b.ts', 'export const b = 2;\n'),
      ]);
      const reader = { read: vi.fn(async () => admitted) };
      const store = memoryRepository();

      observerMock.impl = async ({ path }) => ({ symbols: [syntheticSymbol(path, 1)] });

      const first = await consumeSharedPrContext(reader, store.repo, request);
      expect(observerMock.calls).toHaveLength(2);
      expect(store.createCalls()).toBe(1);

      // Revoked authorization denies access without reading the store or reparsing.
      const denied = new Error('capture access denied');
      reader.read.mockRejectedValueOnce(denied);
      await expect(consumeSharedPrContext(reader, store.repo, request)).rejects.toBe(denied);
      expect(observerMock.calls).toHaveLength(2);
      expect(store.createCalls()).toBe(1);

      // Renewed authorization returns the exact committed artifact without reparsing.
      const second = await consumeSharedPrContext(reader, store.repo, request);
      expect(second).toEqual(first);
      expect(reader.read).toHaveBeenCalledTimes(3);
      expect(observerMock.calls).toHaveLength(2);
      expect(store.createCalls()).toBe(1);
    });
  });

  describe('actual TypeScript fixture via built consumer worker', () => {
    it('maps top-level declarations, omits out-of-scope syntax, survives invalid files, and replays identically', async () => {
      const { consumeSharedPrContext: consumeBuilt } =
        await import('../dist/shared-pr-context-consumer.js');

      const fixturePath = 'src/greeting.ts';
      const fixtureFn = [
        'export function greet(name: string): string {',
        '  function nestedHelper(): string {',
        '    return name.trim();',
        '  }',
        '  return `Hello, ${nestedHelper()}`;',
        '}',
      ].join('\n');
      const fixtureClass = [
        'export class Greeter {',
        '  format(name: string): string {',
        '    return greet(name);',
        '  }',
        '}',
      ].join('\n');
      const fixtureInterface = ['export interface GreetingOptions {', '  loud: boolean;', '}'].join(
        '\n',
      );
      const fixtureType = "export type GreetingMode = 'plain' | 'loud';";
      const fixtureEnum = ['export enum GreetingTone {', '  Warm,', '  Formal,', '}'].join('\n');
      const fixtureVar = "DEFAULT_GREETING = 'Hello'";
      const fixtureContent = [
        "import { helper } from './helper.js';",
        fixtureFn,
        fixtureClass,
        fixtureInterface,
        fixtureType,
        fixtureEnum,
        `export const ${fixtureVar};`,
        'namespace Hidden {',
        '  export const hiddenValue = helper();',
        '}',
        '',
      ].join('\n');

      const invalidSyntax = 'export function broken( { return 1;';
      const admitted = makeCapture([
        makeRemovedFile('src/removed.ts'),
        makeFile('docs/guide.md', '# Guide\n'),
        makeFile('src/broken.ts', invalidSyntax),
        makeFile(fixturePath, fixtureContent),
      ]);
      const reader = { read: vi.fn(async () => admitted) };
      const store = memoryRepository();

      const first = await consumeBuilt(reader, store.repo, request);
      const body = decodeBody(first.encodedContext);

      expect(body.captureContentHash).toBe(admitted.capture.contentHash);
      expect(body.auxiliary.symbols.status).toBe('partial');
      expect(body.auxiliary.symbols.sourceId).toBe('typescript-top-level-head-files-v1');
      expect(body.auxiliary.symbols.sourceDigest).toBe(admitted.capture.contentHash);
      expect(body.auxiliary.requirements.status).toBe('unknown');
      expect(body.auxiliary.evidence.status).toBe('unknown');

      const expectedItems = [
        {
          id: expectedSymbolId(fixturePath, 'function', 'greet', fixtureContent, fixtureFn),
          file: fixturePath,
          label: 'greet',
          startLine: 2,
          endLine: 7,
        },
        {
          id: expectedSymbolId(fixturePath, 'class', 'Greeter', fixtureContent, fixtureClass),
          file: fixturePath,
          label: 'Greeter',
          startLine: 8,
          endLine: 12,
        },
        {
          id: expectedSymbolId(
            fixturePath,
            'interface',
            'GreetingOptions',
            fixtureContent,
            fixtureInterface,
          ),
          file: fixturePath,
          label: 'GreetingOptions',
          startLine: 13,
          endLine: 15,
        },
        {
          id: expectedSymbolId(fixturePath, 'type', 'GreetingMode', fixtureContent, fixtureType),
          file: fixturePath,
          label: 'GreetingMode',
          startLine: 16,
          endLine: 16,
        },
        {
          id: expectedSymbolId(fixturePath, 'enum', 'GreetingTone', fixtureContent, fixtureEnum),
          file: fixturePath,
          label: 'GreetingTone',
          startLine: 17,
          endLine: 20,
        },
        {
          id: expectedSymbolId(
            fixturePath,
            'variable',
            'DEFAULT_GREETING',
            fixtureContent,
            fixtureVar,
          ),
          file: fixturePath,
          label: 'DEFAULT_GREETING',
          startLine: 21,
          endLine: 21,
        },
      ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

      expect(body.auxiliary.symbols.items).toEqual(expectedItems);

      // Omitted syntax and removed/unsupported/failed files emit no items.
      const labels = new Set(body.auxiliary.symbols.items.map((item) => item.label));
      for (const omitted of [
        'helper',
        'nestedHelper',
        'format',
        'Hidden',
        'hiddenValue',
        'broken',
      ]) {
        expect(labels.has(omitted)).toBe(false);
      }
      const files = new Set(body.auxiliary.symbols.items.map((item) => item.file));
      expect([...files]).toEqual([fixturePath]);

      // Revoked then renewed authorization returns the exact committed artifact and digest.
      const denied = new Error('capture access denied');
      reader.read.mockRejectedValueOnce(denied);
      await expect(consumeBuilt(reader, store.repo, request)).rejects.toBe(denied);
      const replayed = await consumeBuilt(reader, store.repo, request);
      expect(replayed).toEqual(first);
      expect(store.createCalls()).toBe(1);

      // Re-running on a fresh repository produces identical stable IDs and context hash.
      const fresh = await consumeBuilt(
        { read: vi.fn(async () => admitted) },
        memoryRepository().repo,
        request,
      );
      expect(fresh).toEqual(first);
    });
  });
});
