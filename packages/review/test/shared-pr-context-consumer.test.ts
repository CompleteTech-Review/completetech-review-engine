import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { consumeSharedPrContext } from '../src/shared-pr-context-consumer.js';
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
});
