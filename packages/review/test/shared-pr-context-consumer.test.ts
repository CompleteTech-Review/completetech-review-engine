import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
const observerPause = vi.hoisted(() => ({
  entered: null as (() => void) | null,
  release: null as (() => void) | null,
}));
vi.mock('../src/symbol-file-observer.js', () => ({
  SymbolFileError: class SymbolFileError extends Error {},
  observeSymbolFile: async () => {
    observerPause.entered?.();
    await new Promise<void>((resolve) => {
      observerPause.release = resolve;
    });
    return { symbols: [] };
  },
}));
import {
  consumeSharedPrContext,
  type TrustedSharedContextRequirementsLoader,
} from '../src/shared-pr-context-consumer.js';
import type { SharedPrContextArtifactRepository } from '../src/shared-pr-context-artifact.js';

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
  contentHash: createHash('sha256').update(document).digest('hex'),
};
// Capture has a deliberately narrower binding than the run.
const {
  githubInstallationId: _i,
  githubRepositoryId: _r,
  owner: _o,
  repo: _p,
  ...admittedCapture
} = capture;
const request = { tenantId: id, runId: id, expectedHeadSha: headSha, budgetBytes: 4194304 };
function repository(): SharedPrContextArtifactRepository {
  let stored: Awaited<ReturnType<SharedPrContextArtifactRepository['getOrCreate']>> | undefined;
  return {
    async getOrCreate(_key, create) {
      return (stored ??= await create());
    },
  };
}

describe('trusted shared context consumer', () => {
  it('accepts the exact local envelope limit and rejects one encoded byte more without truncation', async () => {
    const read = (diff: string) => {
      const source = JSON.stringify({ ...JSON.parse(document), diff });
      return {
        async read() {
          return {
            binding,
            capture: {
              ...admittedCapture,
              document: source,
              contentHash: createHash('sha256').update(source).digest('hex'),
            },
          };
        },
      };
    };
    const empty = await consumeSharedPrContext(read(''), repository(), request);
    // A newline expands to two JSON bytes. The admitted diff still fits in 2 MiB.
    const room = request.budgetBytes - empty.byteLength;
    const diff = '\n'.repeat(Math.floor(room / 2)) + 'x'.repeat(room % 2);
    expect(Buffer.byteLength(diff + 'x')).toBeLessThanOrEqual(2 * 1024 * 1024);
    const repo = repository();
    await expect(consumeSharedPrContext(read(diff + 'x'), repo, request)).rejects.toMatchObject({
      reason: 'budget_exceeded',
    });
    const stored = await consumeSharedPrContext(read(diff), repo, request);
    expect(stored.byteLength).toBe(4 * 1024 * 1024);
    expect(JSON.parse(stored.encodedContext.split('\n')[1]!).diff).toBe(diff);
  });

  it('rechecks authority, reuses committed bytes, and marks absent facts unknown', async () => {
    const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
    const repo = repository();
    const first = await consumeSharedPrContext(reader, repo, request);
    const second = await consumeSharedPrContext(reader, repo, request);
    expect(second).toEqual(first);
    expect(reader.read).toHaveBeenCalledTimes(2);
    const body = JSON.parse(first.encodedContext.split('\n').slice(1).join('\n'));
    expect(body.auxiliary.symbols.status).toBe('partial');
    expect(body.auxiliary.requirements.status).toBe('unknown');
    expect(body.auxiliary.evidence.status).toBe('unknown');
    expect(body.auxiliary.requirements).not.toHaveProperty('items');
  });

  it('does not read or replace a committed artifact when capture access is revoked', async () => {
    const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
    const repo = { getOrCreate: vi.fn(repository().getOrCreate) };
    const first = await consumeSharedPrContext(reader, repo, request);
    const denied = new Error('capture access denied');
    reader.read.mockRejectedValueOnce(denied);

    await expect(consumeSharedPrContext(reader, repo, request)).rejects.toBe(denied);
    expect(repo.getOrCreate).toHaveBeenCalledTimes(1);
    await expect(consumeSharedPrContext(reader, repo, request)).resolves.toEqual(first);
    expect(repo.getOrCreate).toHaveBeenCalledTimes(2);
  });
  it('derives bounded symbol observations from an admitted TypeScript head file', async () => {
    // The built worker is used here because the observer starts an owned Node worker.
    const { consumeSharedPrContext: consumeBuilt } =
      await import('../dist/shared-pr-context-consumer.js');
    const content = 'export function example() { return 1; }\n';
    const fileSha = createHash('sha1')
      .update(`blob ${Buffer.byteLength(content)}\0`)
      .update(content)
      .digest('hex');
    const source = JSON.parse(document);
    source.files = [
      {
        filename: 'src/example.ts',
        status: 'added',
        sha: fileSha,
        additions: 1,
        deletions: 0,
        changes: 1,
        content,
      },
    ];
    const updated = JSON.stringify(source);
    const reader = {
      read: async () => ({
        binding,
        capture: {
          ...admittedCapture,
          document: updated,
          contentHash: createHash('sha256').update(updated).digest('hex'),
        },
      }),
    };
    const result = await consumeBuilt(reader, repository(), request);
    const body = JSON.parse(result.encodedContext.split('\n').slice(1).join('\n'));
    expect(body.auxiliary.symbols.status).toBe('partial');
    expect(body.auxiliary.symbols.items).toMatchObject([
      { file: 'src/example.ts', label: 'example', startLine: 1, endLine: 1 },
    ]);
  });

  it('stops after a cancelled capture read without creating an artifact', async () => {
    const controller = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reader = {
      read: vi.fn(async (_request, _signal?: AbortSignal) => {
        await gate;
        return { binding, capture: admittedCapture };
      }),
    };
    const repo = { getOrCreate: vi.fn(repository().getOrCreate) };
    const pending = consumeSharedPrContext(reader, repo, request, controller.signal);
    expect(reader.read.mock.calls[0]![1]).toBe(controller.signal);
    controller.abort(new Error('cancelled capture'));
    release();
    await expect(pending).rejects.toThrow('cancelled capture');
    expect(repo.getOrCreate).not.toHaveBeenCalled();
  });

  it('does not build an artifact after cancellation during source loading', async () => {
    const controller = new AbortController();
    const reader = { read: async () => ({ binding, capture: admittedCapture }) };
    const repo: SharedPrContextArtifactRepository = {
      async getOrCreate(_key, create, signal) {
        expect(signal).toBe(controller.signal);
        controller.abort(new Error('cancelled artifact'));
        return create();
      },
    };
    await expect(consumeSharedPrContext(reader, repo, request, controller.signal)).rejects.toThrow(
      'cancelled artifact',
    );
  });

  it('rejects stale capture on reuse and a different run binding', async () => {
    const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
    const repo = repository();
    await consumeSharedPrContext(reader, repo, request);
    reader.read.mockResolvedValueOnce({
      binding,
      capture: { ...admittedCapture, contentHash: 'b'.repeat(64) },
    });
    await expect(consumeSharedPrContext(reader, repo, request)).rejects.toThrow('capture binding');
    reader.read.mockResolvedValueOnce({
      binding: { ...binding, tenantId: '00000000-0000-0000-0000-000000000002' },
      capture: admittedCapture,
    });
    await expect(consumeSharedPrContext(reader, repo, request)).rejects.toThrow('run binding');
  });

  describe('optional linked-requirements loader', () => {
    const sourceId = 'fixture-linked-requirements-v1';
    const items = [
      { id: 'REQ-2', text: 'Second requirement text.' },
      { id: 'REQ-1', text: 'First requirement text.' },
    ];
    const sourceDigest = createHash('sha256').update(JSON.stringify(items)).digest('hex');
    const sectionBinding = {
      formatVersion: 1 as const,
      tenantId: binding.tenantId,
      runId: binding.runId,
      snapshotId: binding.snapshotId,
      headSha: binding.headSha,
    };
    const completeSection = (overrides: Record<string, unknown> = {}) => ({
      ...sectionBinding,
      status: 'complete',
      sourceId,
      sourceDigest,
      items,
      ...overrides,
    });

    it('includes validated requirements in budgeted hashed bytes and skips reloading on replay', async () => {
      const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
      const repo = repository();
      const loader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async (receivedBinding) => {
          expect(Object.isFrozen(receivedBinding)).toBe(true);
          expect(receivedBinding).toEqual({
            tenantId: binding.tenantId,
            runId: binding.runId,
            snapshotId: binding.snapshotId,
            headSha: binding.headSha,
          });
          return completeSection();
        }),
      };

      const first = await consumeSharedPrContext(reader, repo, request, undefined, loader);
      const second = await consumeSharedPrContext(reader, repo, request, undefined, loader);

      expect(second).toEqual(first);
      expect(reader.read).toHaveBeenCalledTimes(2);
      expect(loader.load).toHaveBeenCalledTimes(1);
      expect(first.byteLength).toBe(Buffer.byteLength(first.encodedContext, 'utf8'));
      expect(first.contextHash).toBe(
        createHash('sha256').update(first.encodedContext, 'utf8').digest('hex'),
      );

      const body = JSON.parse(first.encodedContext.split('\n').slice(1).join('\n'));
      expect(body.auxiliary.requirements).toEqual({
        ...sectionBinding,
        status: 'complete',
        sourceId,
        sourceDigest,
        items: [
          { id: 'REQ-1', text: 'First requirement text.' },
          { id: 'REQ-2', text: 'Second requirement text.' },
        ],
      });
      expect(body.auxiliary.symbols.status).toBe('partial');
      expect(body.auxiliary.evidence.status).toBe('unknown');

      // Omitting the loader on replay returns the already committed artifact without changing it.
      const third = await consumeSharedPrContext(reader, repo, request);
      expect(third).toEqual(first);
      expect(reader.read).toHaveBeenCalledTimes(3);

      // Revoking capture authority blocks replay without invoking the loader.
      const denied = new Error('capture access denied');
      reader.read.mockRejectedValueOnce(denied);
      await expect(consumeSharedPrContext(reader, repo, request, undefined, loader)).rejects.toBe(
        denied,
      );
      expect(loader.load).toHaveBeenCalledTimes(1);
    });

    it('snapshots requirement items before symbol observation and reauthorizes replay', async () => {
      const source = JSON.parse(document);
      const fileContent = 'export {};';
      const fileSha = createHash('sha1')
        .update(`blob ${Buffer.byteLength(fileContent)}\0`)
        .update(fileContent)
        .digest('hex');
      source.files = [
        {
          filename: 'src/example.ts',
          status: 'added',
          sha: fileSha,
          additions: 1,
          deletions: 0,
          changes: 1,
          content: fileContent,
        },
      ];
      const updated = JSON.stringify(source);
      const reader = {
        read: vi.fn(async () => ({
          binding,
          capture: {
            ...admittedCapture,
            document: updated,
            contentHash: createHash('sha256').update(updated).digest('hex'),
          },
        })),
      };
      const originalItems = [
        { id: 'REQ-1', text: 'Initial requirement.' },
        { id: 'REQ-2', text: 'Second initial requirement.' },
      ];
      const loader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async () => completeSection({ items: originalItems })),
      };
      const repo = repository();
      let entered!: () => void;
      const observing = new Promise<void>((resolve) => {
        entered = resolve;
      });
      observerPause.entered = entered;
      const firstPending = consumeSharedPrContext(reader, repo, request, undefined, loader);
      await observing;
      originalItems[0]!.text = 'Changed while observing.';
      originalItems[1] = { id: 'REQ-3', text: 'Replacement item.' };
      observerPause.release?.();
      const first = await firstPending;
      observerPause.entered = null;
      observerPause.release = null;

      const expectedItems = [
        { id: 'REQ-1', text: 'Initial requirement.' },
        { id: 'REQ-2', text: 'Second initial requirement.' },
      ];
      const body = JSON.parse(first.encodedContext.split('\n').slice(1).join('\n'));
      expect(body.auxiliary.requirements.items).toEqual(expectedItems);
      expect(first.contextHash).toBe(
        createHash('sha256').update(first.encodedContext, 'utf8').digest('hex'),
      );

      const second = await consumeSharedPrContext(reader, repo, request, undefined, loader);
      expect(second).toEqual(first);
      expect(reader.read).toHaveBeenCalledTimes(2);
      expect(loader.load).toHaveBeenCalledTimes(1);
    });

    it('never invokes the loader when capture authorization fails or binding mismatches', async () => {
      const denied = new Error('capture access denied');
      const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
      const loader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async () => completeSection()),
      };
      const repo = repository();

      reader.read.mockRejectedValueOnce(denied);
      await expect(consumeSharedPrContext(reader, repo, request, undefined, loader)).rejects.toBe(
        denied,
      );
      expect(loader.load).not.toHaveBeenCalled();

      reader.read.mockResolvedValueOnce({
        binding: { ...binding, runId: '00000000-0000-0000-0000-000000000002' },
        capture: admittedCapture,
      });
      await expect(
        consumeSharedPrContext(reader, repo, request, undefined, loader),
      ).rejects.toThrow('run binding');
      expect(loader.load).not.toHaveBeenCalled();
    });

    it('accepts an explicit unknown section from the loader with exact binding', async () => {
      const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
      const loader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async () => ({ ...sectionBinding, status: 'unknown' })),
      };
      const artifact = await consumeSharedPrContext(
        reader,
        repository(),
        request,
        undefined,
        loader,
      );
      const body = JSON.parse(artifact.encodedContext.split('\n').slice(1).join('\n'));
      expect(body.auxiliary.requirements).toEqual({ ...sectionBinding, status: 'unknown' });
      expect(body.auxiliary.requirements).not.toHaveProperty('items');
      expect(body.auxiliary.requirements).not.toHaveProperty('sourceId');
      expect(body.auxiliary.requirements).not.toHaveProperty('sourceDigest');
    });

    it.each([
      ['tenantId', { tenantId: '00000000-0000-0000-0000-000000000002' }],
      ['runId', { runId: '00000000-0000-0000-0000-000000000002' }],
      ['snapshotId', { snapshotId: '00000000-0000-0000-0000-000000000002' }],
      ['headSha', { headSha: 'b'.repeat(40) }],
      ['formatVersion', { formatVersion: 2 }],
    ] as const)('rejects misbound %s without committing', async (_label, override) => {
      const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
      const repo = repository();
      const badLoader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async () => completeSection(override)),
      };
      await expect(
        consumeSharedPrContext(reader, repo, request, undefined, badLoader),
      ).rejects.toThrow('requirements binding rejected');

      // Repository remains uncommitted and accepts a valid subsequent attempt.
      const goodLoader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async () => completeSection()),
      };
      const committed = await consumeSharedPrContext(reader, repo, request, undefined, goodLoader);
      const body = JSON.parse(committed.encodedContext.split('\n').slice(1).join('\n'));
      expect(body.auxiliary.requirements.status).toBe('complete');
    });

    it.each([
      ['null value', null],
      ['partial status', completeSection({ status: 'partial' })],
      ['missing sourceId', { ...sectionBinding, status: 'complete', sourceDigest, items }],
      ['blank sourceId', completeSection({ sourceId: '   ' })],
      ['invalid sourceDigest', completeSection({ sourceDigest: 'not-a-sha256' })],
      ['uppercase sourceDigest', completeSection({ sourceDigest: sourceDigest.toUpperCase() })],
      ['extra key on complete', completeSection({ extra: true })],
      ['extra key on unknown', { ...sectionBinding, status: 'unknown', items: [] }],
      ['non-array items', completeSection({ items: 'bad' })],
      [
        'unexpected item field',
        completeSection({ items: [{ id: 'REQ-1', text: 'One.', extra: true }] }),
      ],
      ['blank item id', completeSection({ items: [{ id: ' ', text: 'One.' }] })],
      [
        'oversized item text',
        completeSection({ items: [{ id: 'REQ-1', text: 'x'.repeat(16385) }] }),
      ],
      [
        'sparse items',
        completeSection({
          items: Object.assign(new Array(1), { 1: { id: 'REQ-1', text: 'One.' } }),
        }),
      ],
      [
        'duplicate item id',
        completeSection({
          items: [
            { id: 'REQ-1', text: 'One.' },
            { id: 'REQ-1', text: 'Two.' },
          ],
        }),
      ],
    ])('rejects malformed load (%s) without committing', async (_label, payload) => {
      const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
      const repo = repository();
      const badLoader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async () => payload),
      };
      await expect(
        consumeSharedPrContext(reader, repo, request, undefined, badLoader),
      ).rejects.toThrow();

      // Nothing was committed; a subsequent omit-loader call still writes unknown.
      const fallback = await consumeSharedPrContext(reader, repo, request);
      const body = JSON.parse(fallback.encodedContext.split('\n').slice(1).join('\n'));
      expect(body.auxiliary.requirements).toEqual({ ...sectionBinding, status: 'unknown' });
    });

    it('propagates unavailable loader failure without committing and permits retry', async () => {
      const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
      const repo = repository();
      const unavailable = new Error('requirements source unavailable');
      const loader: TrustedSharedContextRequirementsLoader = {
        load: vi
          .fn<TrustedSharedContextRequirementsLoader['load']>()
          .mockRejectedValueOnce(unavailable)
          .mockResolvedValueOnce(completeSection()),
      };
      await expect(consumeSharedPrContext(reader, repo, request, undefined, loader)).rejects.toBe(
        unavailable,
      );
      const retried = await consumeSharedPrContext(reader, repo, request, undefined, loader);
      expect(loader.load).toHaveBeenCalledTimes(2);
      const body = JSON.parse(retried.encodedContext.split('\n').slice(1).join('\n'));
      expect(body.auxiliary.requirements.status).toBe('complete');
    });

    it('stops after cancellation during requirements loading without committing', async () => {
      const controller = new AbortController();
      const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
      const repo = repository();
      const loader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async (_binding, signal) => {
          expect(signal).toBe(controller.signal);
          controller.abort(new Error('cancelled requirements'));
          return completeSection();
        }),
      };
      await expect(
        consumeSharedPrContext(reader, repo, request, controller.signal, loader),
      ).rejects.toThrow('cancelled requirements');

      const fallback = await consumeSharedPrContext(reader, repo, request);
      const body = JSON.parse(fallback.encodedContext.split('\n').slice(1).join('\n'));
      expect(body.auxiliary.requirements.status).toBe('unknown');
    });

    it('rejects oversized requirements sections against the v1 byte budget without committing', async () => {
      const reader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
      const largeSection = completeSection({
        items: [{ id: 'REQ-BIG', text: 'r'.repeat(1024) }],
      });
      const loader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async () => largeSection),
      };
      const baseline = await consumeSharedPrContext(reader, repository(), request);
      const withRequirements = await consumeSharedPrContext(
        reader,
        repository(),
        request,
        undefined,
        loader,
      );
      expect(withRequirements.byteLength).toBeGreaterThan(baseline.byteLength);

      const repo = repository();
      await expect(
        consumeSharedPrContext(
          reader,
          repo,
          { ...request, budgetBytes: withRequirements.byteLength - 1 },
          undefined,
          loader,
        ),
      ).rejects.toMatchObject({ reason: 'budget_exceeded' });

      const exact = await consumeSharedPrContext(
        reader,
        repo,
        { ...request, budgetBytes: withRequirements.byteLength },
        undefined,
        loader,
      );
      expect(exact).toEqual(withRequirements);
    });

    it('rejects a response matching only a mutated replacement request without loading or committing', async () => {
      const otherId = '00000000-0000-0000-0000-000000000002';
      const otherHeadSha = 'b'.repeat(40);
      const otherBinding = {
        ...binding,
        tenantId: otherId,
        runId: otherId,
        headSha: otherHeadSha,
      };
      const otherCapture = {
        ...admittedCapture,
        tenantId: otherId,
        runId: otherId,
        headSha: otherHeadSha,
      };
      let entered!: () => void;
      let release!: () => void;
      const reading = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reader = {
        read: vi.fn(async () => {
          entered();
          await gate;
          return { binding: otherBinding, capture: otherCapture };
        }),
      };
      const repo = { getOrCreate: vi.fn(repository().getOrCreate) };
      const loader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async () => completeSection()),
      };
      const callerRequest = { ...request };

      const pending = consumeSharedPrContext(reader, repo, callerRequest, undefined, loader);
      await reading;
      expect(reader.read).toHaveBeenCalledWith(
        {
          tenantId: request.tenantId,
          runId: request.runId,
          expectedHeadSha: request.expectedHeadSha,
        },
        undefined,
      );
      callerRequest.tenantId = otherId;
      callerRequest.runId = otherId;
      callerRequest.expectedHeadSha = otherHeadSha;
      callerRequest.budgetBytes = request.budgetBytes + 1024;
      release();

      await expect(pending).rejects.toThrow('run binding');
      expect(loader.load).not.toHaveBeenCalled();
      expect(repo.getOrCreate).not.toHaveBeenCalled();
    });

    it('uses the initial request binding and budget when mutated while paused and replays identical bytes', async () => {
      const otherId = '00000000-0000-0000-0000-000000000002';
      const otherHeadSha = 'b'.repeat(40);
      const largeSection = completeSection({
        items: [{ id: 'REQ-BIG', text: 'r'.repeat(1024) }],
      });
      const loader: TrustedSharedContextRequirementsLoader = {
        load: vi.fn(async () => largeSection),
      };
      const baselineReader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
      const withRequirements = await consumeSharedPrContext(
        baselineReader,
        repository(),
        request,
        undefined,
        loader,
      );
      loader.load = vi.fn(async () => largeSection);

      let entered!: () => void;
      let release!: () => void;
      const reading = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reader = {
        read: vi.fn(async () => {
          entered();
          await gate;
          return { binding, capture: admittedCapture };
        }),
      };
      const repo = repository();
      const callerRequest = {
        ...request,
        budgetBytes: withRequirements.byteLength - 1,
      };

      const pending = consumeSharedPrContext(reader, repo, callerRequest, undefined, loader);
      await reading;
      callerRequest.tenantId = otherId;
      callerRequest.runId = otherId;
      callerRequest.expectedHeadSha = otherHeadSha;
      callerRequest.budgetBytes = withRequirements.byteLength + 1024;
      release();

      await expect(pending).rejects.toMatchObject({ reason: 'budget_exceeded' });
      expect(reader.read).toHaveBeenCalledTimes(1);
      expect(loader.load).toHaveBeenCalledTimes(1);

      // Nothing was committed; retrying with the exact budget succeeds and replay skips reloading.
      const retryReader = { read: vi.fn(async () => ({ binding, capture: admittedCapture })) };
      const exact = await consumeSharedPrContext(
        retryReader,
        repo,
        { ...request, budgetBytes: withRequirements.byteLength },
        undefined,
        loader,
      );
      expect(exact).toEqual(withRequirements);
      expect(loader.load).toHaveBeenCalledTimes(2);

      const replay = await consumeSharedPrContext(
        retryReader,
        repo,
        { ...request, budgetBytes: withRequirements.byteLength },
        undefined,
        loader,
      );
      expect(replay).toEqual(exact);
      expect(retryReader.read).toHaveBeenCalledTimes(2);
      expect(loader.load).toHaveBeenCalledTimes(2);
    });
  });
});
