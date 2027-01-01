import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import type { NormalizedJunit } from '../src/junit.js';
import {
  createEvidenceRuntime,
  type EvidenceRuntime,
  type EvidenceRuntimeOptions,
} from '../src/runtime.js';
import {
  createOfflineToolPackExecutor,
  type SandboxPackBackend,
  type SandboxPackSession,
} from '../src/sandbox-pack-executor.js';
import {
  runToolPackReport,
  type ToolPackRequest,
  type ValidatedToolPack,
} from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

const examplePack = JSON.parse(
  readFileSync(new URL('../../../schemas/examples/tool-pack.v1.json', import.meta.url), 'utf8'),
) as ValidatedToolPack;

const junitReport = new Uint8Array(
  readFileSync(new URL('../../../fixtures/evidence/junit-mixed.xml', import.meta.url)),
);

const TOOL_ID = 'example-tests';
const TOOL_VERSION = '0.4.0';
const CONFIG_REF = 'trusted-junit-v1';
const CONFIG_DIGEST = '1'.repeat(64);
const BLOB_DIGEST = '2'.repeat(64);
const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const REVIEW_RUN_ID = '22222222-2222-4222-8222-222222222222';
const SNAPSHOT_ID = '44444444-4444-4444-8444-444444444444';
const HEAD_SHA = 'a'.repeat(40);
const ARTIFACT_ONE = '33333333-3333-4333-8333-333333333333';
const ARTIFACT_TWO = '55555555-5555-4555-8555-555555555555';
const FIXED_NOW = Date.parse('2030-01-01T00:00:00.000Z');
const EXPIRES_AT = '2030-01-01T01:00:00.000Z';

const budgets = {
  cpuMillis: 1000,
  memoryBytes: 64_000_000,
  filesystemBytes: 128_000_000,
  timeMillis: 10_000,
};

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 10) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function makeRequest(
  options: {
    artifactId?: string;
    changedFiles?: ToolPackRequest['changedFiles'];
  } = {},
): ToolPackRequest {
  return {
    pack: examplePack,
    toolId: TOOL_ID,
    version: TOOL_VERSION,
    configurationRef: CONFIG_REF,
    snapshot: {
      tenantId: TENANT_ID,
      reviewRunId: REVIEW_RUN_ID,
      headSha: HEAD_SHA,
      snapshotId: SNAPSHOT_ID,
      contentHash: BLOB_DIGEST,
    },
    binding: {
      tenantId: TENANT_ID,
      reviewRunId: REVIEW_RUN_ID,
      artifactId: options.artifactId ?? ARTIFACT_ONE,
      headSha: HEAD_SHA,
    },
    expiresAt: EXPIRES_AT,
    changedFiles: options.changedFiles ?? [
      { path: 'src/parser.test.ts', lines: [{ start: 12, end: 12 }] },
    ],
  };
}

interface ScriptedSession {
  readonly session: SandboxPackSession;
  readonly run: ReturnType<typeof vi.fn>;
  readonly dispose: ReturnType<typeof vi.fn>;
}

function createScriptedSession(options: {
  report?: Uint8Array;
  repositoryRoot?: string;
  disposePromise?: Promise<void>;
}): ScriptedSession {
  const run = vi.fn(async () => ({
    status: 'succeeded' as const,
    report: options.report ?? junitReport,
    ...(options.repositoryRoot === undefined ? {} : { repositoryRoot: options.repositoryRoot }),
  }));
  const dispose = vi.fn(async () => {
    await options.disposePromise;
  });
  const session: SandboxPackSession = {
    isolation: 'gvisor',
    snapshotBinding: { snapshotId: SNAPSHOT_ID, contentHash: BLOB_DIGEST },
    run,
    dispose,
  };
  return { session, run, dispose };
}

function createHarness(sessions: readonly ScriptedSession[], budgetBytes = junitReport.byteLength) {
  let nextSession = 0;
  const backend: SandboxPackBackend = {
    acquire: vi.fn(async () => {
      const scripted = sessions[nextSession];
      if (!scripted) throw new Error('Unexpected sandbox acquisition');
      nextSession += 1;
      return scripted.session;
    }),
  };

  const store = new MemoryToolResultStore(budgetBytes);
  const offlineExecute = createOfflineToolPackExecutor({ backend, budgets });
  const execute = createCachedToolPackExecutor({
    store,
    resolveDigests: (input) => ({
      configDigest: CONFIG_DIGEST,
      blobDigest: input.snapshot.contentHash,
    }),
    execute: offlineExecute,
  });

  type Row = Awaited<ReturnType<EvidenceRuntimeOptions['metadata']['reserve']>>;
  const rows = new Map<string, Row>();
  const objectsMap = new Map<string, Uint8Array>();
  const rowKey = (binding: {
    tenantId: string;
    reviewRunId: string;
    headSha: string;
    artifactId: string;
  }) => `${binding.tenantId}:${binding.reviewRunId}:${binding.headSha}:${binding.artifactId}`;

  const metadata: EvidenceRuntimeOptions['metadata'] = {
    reserve: vi.fn(async (value) => {
      const key = rowKey(value);
      const existing = rows.get(key);
      if (existing) {
        if (
          existing.plaintextDigest !== value.plaintextDigest ||
          existing.plaintextBytes !== value.plaintextBytes ||
          existing.expiresAt !== value.expiresAt
        ) {
          throw Object.assign(new Error('conflict'), { reason: 'conflict' });
        }
        return { ...existing };
      }
      const created: Row = { ...value, status: 'pending', cipherDigest: null };
      rows.set(key, created);
      return { ...created };
    }),
    find: vi.fn(async (binding) => {
      const existing = rows.get(rowKey(binding));
      return existing ? { ...existing } : undefined;
    }),
    finalize: vi.fn(async (binding, cipherDigest) => {
      const key = rowKey(binding);
      const existing = rows.get(key)!;
      const ready: Row = { ...existing, status: 'ready', cipherDigest };
      rows.set(key, ready);
      return { ...ready };
    }),
  };

  const objects: EvidenceRuntimeOptions['objects'] = {
    read: vi.fn(async (key) => objectsMap.get(key)),
    putIfAbsent: vi.fn(async (key, bytes) => {
      if (objectsMap.has(key)) return 'exists';
      objectsMap.set(key, Uint8Array.from(bytes));
      return 'created';
    }),
  };

  const keys: EvidenceRuntimeOptions['keys'] = {
    generate: vi.fn(async () => ({
      plaintext: Buffer.alloc(32, 1),
      wrapped: Buffer.alloc(32, 2),
      keyId: 'local-test-key',
    })),
    unwrap: vi.fn(async () => Buffer.alloc(32, 1)),
  };

  const runtime = createEvidenceRuntime({
    metadata,
    objects,
    keys,
    capabilityKey: Buffer.alloc(32, 7),
    downloadOrigin: 'https://evidence.test',
    now: () => FIXED_NOW,
  });

  const ingestedInputs: Parameters<EvidenceRuntime['ingest']>[0][] = [];
  const ingest = vi.fn(
    async (input: Parameters<EvidenceRuntime['ingest']>[0], signal?: AbortSignal) => {
      ingestedInputs.push(input);
      return runtime.ingest(input, signal);
    },
  );

  const readArtifact = async (binding: ToolPackRequest['binding']) => {
    const url = await runtime.issueDownload(binding);
    const plaintext = await runtime.download(url, binding);
    return JSON.parse(Buffer.from(plaintext).toString('utf8')) as NormalizedJunit & {
      toolPack: Record<string, unknown>;
    };
  };

  return {
    backend,
    store,
    execute,
    ingest,
    ingestedInputs,
    metadata,
    objects,
    runtime,
    readArtifact,
  };
}

describe('sandbox disposal and bounded report cache integration', () => {
  it('holds valid report bytes out of cache and ingestion until disposal succeeds', async () => {
    const gate = deferred();
    const first = createScriptedSession({ disposePromise: gate.promise });
    const h = createHarness([first]);
    try {
      const request = makeRequest();
      let settled = false;
      const running = runToolPackReport(request, { execute: h.execute, ingest: h.ingest }).finally(
        () => {
          settled = true;
        },
      );

      await flushMicrotasks();

      expect(first.run).toHaveBeenCalledOnce();
      expect(first.dispose).toHaveBeenCalledOnce();
      expect(settled).toBe(false);
      expect(h.store.bytesUsed).toBe(0);
      expect(h.store.metrics(TOOL_ID)).toEqual({ hits: 0, misses: 1, evictions: 0 });
      expect(h.ingest).not.toHaveBeenCalled();
      expect(h.metadata.reserve).not.toHaveBeenCalled();
      expect(h.objects.putIfAbsent).not.toHaveBeenCalled();

      gate.resolve();
      const result = await running;

      expect(settled).toBe(true);
      expect(h.store.bytesUsed).toBe(junitReport.byteLength);
      expect(h.ingest).toHaveBeenCalledOnce();
      expect(h.objects.putIfAbsent).toHaveBeenCalledOnce();
      const stored = await h.readArtifact(request.binding);
      expect(stored.format).toBe('junit-xml');
      expect(stored.toolPack).toEqual(result.receipt);
    } finally {
      h.runtime.close();
    }
  });

  it('rejects disposal without caching or ingesting and acquires a fresh session on retry', async () => {
    const gate = deferred();
    const failed = createScriptedSession({ disposePromise: gate.promise });
    const retry = createScriptedSession({});
    const h = createHarness([failed, retry]);
    try {
      const request = makeRequest();
      const running = runToolPackReport(request, { execute: h.execute, ingest: h.ingest });
      const rejection = expect(running).rejects.toMatchObject({ reason: 'execution_failed' });

      await flushMicrotasks();
      expect(failed.run).toHaveBeenCalledOnce();
      expect(failed.dispose).toHaveBeenCalledOnce();
      expect(h.store.bytesUsed).toBe(0);
      expect(h.ingest).not.toHaveBeenCalled();

      gate.reject(new Error('cleanup failed'));
      await rejection;

      expect(h.store.bytesUsed).toBe(0);
      expect(h.ingest).not.toHaveBeenCalled();
      expect(h.metadata.reserve).not.toHaveBeenCalled();

      const result = await runToolPackReport(request, { execute: h.execute, ingest: h.ingest });

      expect(h.backend.acquire).toHaveBeenCalledTimes(2);
      expect(retry.run).toHaveBeenCalledOnce();
      expect(retry.dispose).toHaveBeenCalledOnce();
      expect(h.store.bytesUsed).toBe(junitReport.byteLength);
      expect(h.store.metrics(TOOL_ID)).toEqual({ hits: 0, misses: 2, evictions: 0 });
      expect(h.ingest).toHaveBeenCalledOnce();
      const stored = await h.readArtifact(request.binding);
      expect(stored.toolPack).toEqual(result.receipt);
    } finally {
      h.runtime.close();
    }
  });

  it('cancels during the disposal wait without caching or ingesting and retries with a fresh session', async () => {
    const gate = deferred();
    const cancelledSession = createScriptedSession({ disposePromise: gate.promise });
    const retry = createScriptedSession({});
    const h = createHarness([cancelledSession, retry]);
    try {
      const controller = new AbortController();
      const request = makeRequest();
      let settled = false;
      const running = runToolPackReport(
        request,
        { execute: h.execute, ingest: h.ingest },
        controller.signal,
      ).finally(() => {
        settled = true;
      });
      const rejection = expect(running).rejects.toMatchObject({ reason: 'cancelled' });

      await flushMicrotasks();
      expect(cancelledSession.run).toHaveBeenCalledOnce();
      expect(cancelledSession.dispose).toHaveBeenCalledOnce();

      controller.abort();
      await flushMicrotasks();

      expect(settled).toBe(false);
      expect(h.store.bytesUsed).toBe(0);
      expect(h.ingest).not.toHaveBeenCalled();

      gate.resolve();
      await rejection;

      expect(settled).toBe(true);
      expect(h.store.bytesUsed).toBe(0);
      expect(h.ingest).not.toHaveBeenCalled();
      expect(h.metadata.reserve).not.toHaveBeenCalled();

      const result = await runToolPackReport(request, { execute: h.execute, ingest: h.ingest });

      expect(h.backend.acquire).toHaveBeenCalledTimes(2);
      expect(retry.run).toHaveBeenCalledOnce();
      expect(retry.dispose).toHaveBeenCalledOnce();
      expect(h.store.bytesUsed).toBe(junitReport.byteLength);
      expect(h.store.metrics(TOOL_ID)).toEqual({ hits: 0, misses: 2, evictions: 0 });
      expect(h.ingest).toHaveBeenCalledOnce();
      const stored = await h.readArtifact(request.binding);
      expect(stored.toolPack).toEqual(result.receipt);
    } finally {
      h.runtime.close();
    }
  });

  it('replays a warm cache entry against new changed lines with no further acquisition', async () => {
    const cold = createScriptedSession({});
    const h = createHarness([cold]);
    try {
      const firstRequest = makeRequest({
        artifactId: ARTIFACT_ONE,
        changedFiles: [{ path: 'src/parser.test.ts', lines: [{ start: 12, end: 12 }] }],
      });
      const secondRequest = makeRequest({
        artifactId: ARTIFACT_TWO,
        changedFiles: [{ path: 'src/parser.test.ts', lines: [{ start: 30, end: 30 }] }],
      });

      const firstResult = await runToolPackReport(firstRequest, {
        execute: h.execute,
        ingest: h.ingest,
      });
      const secondResult = await runToolPackReport(secondRequest, {
        execute: h.execute,
        ingest: h.ingest,
      });

      expect(h.backend.acquire).toHaveBeenCalledTimes(1);
      expect(h.store.metrics(TOOL_ID)).toEqual({ hits: 1, misses: 1, evictions: 0 });
      expect(h.ingest).toHaveBeenCalledTimes(2);

      const firstArtifact = await h.readArtifact(firstRequest.binding);
      const secondArtifact = await h.readArtifact(secondRequest.binding);

      expect(firstArtifact.summary.failingOnChangedLines).toBe(0);
      expect(firstArtifact.testCases.find((tc) => tc.name === 'parses a header')?.change).toBe(
        'changed_line',
      );
      expect(firstArtifact.testCases.find((tc) => tc.line === 30)?.change).toBe('changed_file');
      expect(firstArtifact.toolPack).toEqual(firstResult.receipt);

      expect(secondArtifact.summary.failingOnChangedLines).toBe(1);
      expect(secondArtifact.testCases.find((tc) => tc.name === 'parses a header')?.change).toBe(
        'changed_file',
      );
      expect(secondArtifact.testCases.find((tc) => tc.line === 30)?.change).toBe('changed_line');
      expect(secondArtifact.toolPack).toEqual(secondResult.receipt);
    } finally {
      h.runtime.close();
    }
  });

  it('keeps a root-dependent report outside the shared cache while awaiting disposal', async () => {
    const gate = deferred();
    const first = createScriptedSession({
      repositoryRoot: '/trusted/checkout',
      disposePromise: gate.promise,
    });
    const second = createScriptedSession({
      repositoryRoot: '/trusted/checkout',
    });
    const h = createHarness([first, second]);
    try {
      const firstRequest = makeRequest({ artifactId: ARTIFACT_ONE });
      const secondRequest = makeRequest({ artifactId: ARTIFACT_TWO });

      const running = runToolPackReport(firstRequest, { execute: h.execute, ingest: h.ingest });
      await flushMicrotasks();

      expect(first.run).toHaveBeenCalledOnce();
      expect(first.dispose).toHaveBeenCalledOnce();
      expect(h.store.bytesUsed).toBe(0);
      expect(h.ingest).not.toHaveBeenCalled();

      gate.resolve();
      await running;

      expect(h.store.bytesUsed).toBe(0);
      expect(h.store.metrics(TOOL_ID)).toEqual({ hits: 0, misses: 1, evictions: 0 });
      expect(h.ingest).toHaveBeenCalledOnce();
      const firstInput = h.ingestedInputs[0];
      expect(
        firstInput && 'report' in firstInput
          ? firstInput.report?.options?.repositoryRoot
          : undefined,
      ).toBe('/trusted/checkout');

      await runToolPackReport(secondRequest, { execute: h.execute, ingest: h.ingest });

      expect(h.backend.acquire).toHaveBeenCalledTimes(2);
      expect(second.run).toHaveBeenCalledOnce();
      expect(second.dispose).toHaveBeenCalledOnce();
      expect(h.store.bytesUsed).toBe(0);
      expect(h.store.metrics(TOOL_ID)).toEqual({ hits: 0, misses: 2, evictions: 0 });
      expect(h.ingest).toHaveBeenCalledTimes(2);
    } finally {
      h.runtime.close();
    }
  });
});
