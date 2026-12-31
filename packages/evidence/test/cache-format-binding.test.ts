import { createCipheriv, createDecipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import { COVERAGE_MAX_BYTES } from '../src/coverage.js';
import { openEnvelope, type KeyService } from '../src/envelope.js';
import { TOOL_JSON_MAX_BYTES } from '../src/json-normalizer.js';
import { JUNIT_MAX_BYTES } from '../src/junit.js';
import {
  artifactObjectKey,
  createEvidenceRuntime,
  digest,
  EvidenceRuntimeError,
  type EvidenceObjectStore,
  type EvidenceRuntimeOptions,
} from '../src/runtime.js';
import { SARIF_MAX_BYTES } from '../src/sarif.js';
import {
  runToolPackReport,
  ToolPackRunnerError,
  type ToolPackExecution,
  type ToolPackPorts,
  type ToolPackRequest,
} from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

type MetadataStore = EvidenceRuntimeOptions['metadata'];
type Binding = Parameters<MetadataStore['find']>[0];
type Reservation = Parameters<MetadataStore['reserve']>[0];
type Metadata = Awaited<ReturnType<MetadataStore['reserve']>>;
type Format = 'sarif' | 'junit' | 'lcov' | 'cobertura-xml' | 'eslint-json' | 'vitest-json';

const START = Date.parse('2030-01-01T00:00:00.000Z');
const EXPIRES_AT = new Date(START + 3_600_000).toISOString();
const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const SNAPSHOT_ID = '44444444-4444-4444-4444-444444444444';
const HEAD_SHA = 'c'.repeat(40);
const BLOB_DIGEST = 'b'.repeat(64);
const CONFIG_DIGEST = 'a'.repeat(64);
const VERSION = '1.2.3';
const CONFIG_REF = 'trusted-config-ref';
const CHANGED_FILES = [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }] as const;

const ARTIFACT_WARM = '33333333-3333-4333-8333-333333333331';
const ARTIFACT_SWITCHED = '33333333-3333-4333-8333-333333333332';
const ARTIFACT_RETURNED = '33333333-3333-4333-8333-333333333333';

const MAX_BYTES_BY_FORMAT: Record<Format, number> = {
  sarif: SARIF_MAX_BYTES,
  junit: JUNIT_MAX_BYTES,
  lcov: COVERAGE_MAX_BYTES,
  'cobertura-xml': COVERAGE_MAX_BYTES,
  'eslint-json': TOOL_JSON_MAX_BYTES,
  'vitest-json': TOOL_JSON_MAX_BYTES,
};

const EXPECTED_NORMALIZED_FORMAT: Record<Format, string> = {
  sarif: 'sarif-2.1.0',
  junit: 'junit-xml',
  lcov: 'lcov',
  'cobertura-xml': 'cobertura-xml',
  'eslint-json': 'eslint-json',
  'vitest-json': 'vitest-json',
};

function validReportBytes(toolId: string, format: Format): Uint8Array {
  const encoder = new TextEncoder();
  switch (format) {
    case 'sarif':
      return encoder.encode(
        JSON.stringify({
          version: '2.1.0',
          runs: [{ tool: { driver: { name: toolId, version: VERSION } }, results: [] }],
        }),
      );
    case 'junit':
      return encoder.encode(
        '<testsuite><testcase name="check" file="src/a.ts" line="1"/></testsuite>',
      );
    case 'lcov':
      return encoder.encode('SF:src/a.ts\nDA:1,1\nend_of_record\n');
    case 'cobertura-xml':
      return encoder.encode(
        '<coverage><packages><package><classes><class filename="src/a.ts"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>',
      );
    case 'eslint-json':
      return encoder.encode(
        JSON.stringify([{ filePath: 'src/a.ts', messages: [], errorCount: 0, warningCount: 0 }]),
      );
    case 'vitest-json':
      return encoder.encode(
        JSON.stringify({
          numTotalTestSuites: 1,
          numFailedTestSuites: 0,
          numPassedTestSuites: 1,
          numPendingTestSuites: 0,
          success: true,
          numTotalTests: 1,
          numPassedTests: 1,
          numFailedTests: 0,
          numPendingTests: 0,
          numTodoTests: 0,
          testResults: [
            {
              name: 'src/a.ts',
              status: 'passed',
              message: '',
              assertionResults: [{ fullName: 'check', status: 'passed', failureMessages: [] }],
            },
          ],
        }),
      );
  }
}

function makeRequest(toolId: string, normalizer: Format, artifactId: string): ToolPackRequest {
  return {
    pack: {
      schemaVersion: 1,
      tools: { [toolId]: { version: VERSION, normalizer } },
    },
    toolId,
    version: VERSION,
    configurationRef: CONFIG_REF,
    snapshot: {
      tenantId: TENANT_ID,
      reviewRunId: RUN_ID,
      headSha: HEAD_SHA,
      snapshotId: SNAPSHOT_ID,
      contentHash: BLOB_DIGEST,
    },
    binding: {
      tenantId: TENANT_ID,
      reviewRunId: RUN_ID,
      artifactId,
      headSha: HEAD_SHA,
    },
    expiresAt: EXPIRES_AT,
    changedFiles: CHANGED_FILES,
  };
}

const sameBinding = (a: Binding, b: Binding) =>
  a.tenantId === b.tenantId &&
  a.reviewRunId === b.reviewRunId &&
  a.headSha === b.headSha &&
  a.artifactId === b.artifactId;

/** Local unit-only EvidenceRuntime harness with real AES-256-GCM envelope wrapping. */
function createLocalHarness(options: { budgetBytes: number; execute: ToolPackPorts['execute'] }) {
  const rows = new Map<string, Metadata>();
  const objects = new Map<string, Uint8Array>();
  const rowKey = (value: Binding) => `${value.tenantId}/${value.artifactId}`;

  const metadata: MetadataStore = {
    reserve: vi.fn(async (reservation: Reservation) => {
      const previous = rows.get(rowKey(reservation));
      if (
        previous &&
        (!sameBinding(previous, reservation) ||
          previous.plaintextDigest !== reservation.plaintextDigest ||
          previous.plaintextBytes !== reservation.plaintextBytes ||
          previous.expiresAt !== reservation.expiresAt)
      )
        throw Object.assign(new Error('conflict'), { reason: 'conflict' });
      const row = previous ?? { ...reservation, status: 'pending' as const, cipherDigest: null };
      rows.set(rowKey(row), row);
      return { ...row };
    }),
    find: vi.fn(async (value: Binding) => {
      const row = rows.get(rowKey(value));
      return row && sameBinding(row, value) ? { ...row } : undefined;
    }),
    finalize: vi.fn(async (value: Binding, cipherDigest: string) => {
      const row = rows.get(rowKey(value));
      if (!row || !sameBinding(row, value)) throw new Error('missing metadata');
      const ready = { ...row, status: 'ready' as const, cipherDigest };
      rows.set(rowKey(value), ready);
      return { ...ready };
    }),
  };

  const objectStore: EvidenceObjectStore = {
    putIfAbsent: vi.fn(async (key: string, bytes: Uint8Array) => {
      if (objects.has(key)) return 'exists';
      objects.set(key, Buffer.from(bytes));
      return 'created';
    }),
    read: vi.fn(async (key: string) => {
      const value = objects.get(key);
      return value ? Buffer.from(value) : undefined;
    }),
  };

  const wrappingKey = Buffer.alloc(32, 0x42);
  let sequence = 0;
  const keyService: KeyService = {
    generate: vi.fn(async (context: Readonly<Record<string, string>>) => {
      const plaintext = Buffer.alloc(32, ++sequence);
      const nonce = Buffer.alloc(12, sequence);
      const cipher = createCipheriv('aes-256-gcm', wrappingKey, nonce);
      cipher.setAAD(Buffer.from(JSON.stringify(context)));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const wrapped = Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
      return { plaintext, wrapped, keyId: 'unit-only-wrapping-key' };
    }),
    unwrap: vi.fn(
      async (wrapped: Uint8Array, keyId: string, context: Readonly<Record<string, string>>) => {
        if (keyId !== 'unit-only-wrapping-key') throw new Error('unknown key');
        const nonce = wrapped.subarray(0, 12);
        const tag = wrapped.subarray(12, 28);
        const ciphertext = wrapped.subarray(28);
        const decipher = createDecipheriv('aes-256-gcm', wrappingKey, nonce);
        decipher.setAAD(Buffer.from(JSON.stringify(context)));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      },
    ),
  };

  const runtime = createEvidenceRuntime({
    now: () => START,
    capabilityKey: Buffer.alloc(32, 0x24),
    downloadOrigin: 'https://evidence.example.test',
    metadata,
    objects: objectStore,
    keys: keyService,
  });

  const store = new MemoryToolResultStore(options.budgetBytes);
  const digestCalls: ToolPackExecution[] = [];
  const resolveDigests = vi.fn((input: ToolPackExecution) => {
    digestCalls.push(input);
    return { configDigest: CONFIG_DIGEST, blobDigest: input.snapshot.contentHash };
  });
  const cachedExecute = createCachedToolPackExecutor({
    store,
    resolveDigests,
    execute: options.execute,
  });
  const ingest = vi.fn(runtime.ingest);
  const run = (request: ToolPackRequest) =>
    runToolPackReport(request, { execute: cachedExecute, ingest });

  const readStoredPayload = async (row: Metadata) => {
    const sealed = objects.get(artifactObjectKey(row));
    expect(sealed).toBeDefined();
    const plaintext = await openEnvelope(
      sealed!,
      {
        tenantId: row.tenantId,
        reviewRunId: row.reviewRunId,
        headSha: row.headSha,
        artifactId: row.artifactId,
        plaintextDigest: row.plaintextDigest,
        expiresAt: row.expiresAt,
      },
      keyService,
    );
    return JSON.parse(new TextDecoder().decode(plaintext)) as Record<string, unknown>;
  };

  return {
    store,
    metadata,
    objects,
    objectStore,
    digestCalls,
    resolveDigests,
    ingest,
    run,
    readStoredPayload,
    close: () => runtime.close(),
  };
}

const FORMAT_PAIRS: ReadonlyArray<readonly [string, Format, Format]> = [
  ['example', 'sarif', 'junit'],
  ['example', 'junit', 'lcov'],
  ['example', 'lcov', 'cobertura-xml'],
  ['example', 'cobertura-xml', 'sarif'],
  ['eslint', 'eslint-json', 'sarif'],
  ['vitest', 'vitest-json', 'junit'],
];

describe('cache format binding through pack runner and local ingest', () => {
  it('documents the exact byte ceilings across supported formats', () => {
    expect(SARIF_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(TOOL_JSON_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(JUNIT_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(COVERAGE_MAX_BYTES).toBe(16 * 1024 * 1024);

    expect(MAX_BYTES_BY_FORMAT.sarif).toBe(MAX_BYTES_BY_FORMAT['eslint-json']);
    expect(MAX_BYTES_BY_FORMAT['eslint-json']).toBe(MAX_BYTES_BY_FORMAT['vitest-json']);
    expect(MAX_BYTES_BY_FORMAT.lcov).toBe(MAX_BYTES_BY_FORMAT['cobertura-xml']);
    expect(MAX_BYTES_BY_FORMAT.junit).toBeGreaterThan(MAX_BYTES_BY_FORMAT.sarif);
    expect(MAX_BYTES_BY_FORMAT.lcov).toBeGreaterThan(MAX_BYTES_BY_FORMAT.junit);
  });

  it.each(FORMAT_PAIRS)(
    'prevents %s bytes cached as %s from becoming %s evidence and reuses them on return',
    async (toolId, warmFormat, switchedFormat) => {
      const warmBytes = validReportBytes(toolId, warmFormat);
      const executeCalls: ToolPackExecution[] = [];
      const execute = vi.fn(async (input: ToolPackExecution) => {
        executeCalls.push(input);
        return { status: 'succeeded' as const, report: warmBytes };
      });
      const h = createLocalHarness({ budgetBytes: warmBytes.byteLength, execute });

      try {
        const warmReq = makeRequest(toolId, warmFormat, ARTIFACT_WARM);
        const switchedReq = makeRequest(toolId, switchedFormat, ARTIFACT_SWITCHED);
        const returnedReq = makeRequest(toolId, warmFormat, ARTIFACT_RETURNED);

        // 1. Warm the cache with valid bytes for warmFormat.
        const warmResult = await h.run(warmReq);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(executeCalls[0]?.maxReportBytes).toBe(MAX_BYTES_BY_FORMAT[warmFormat]);
        expect('normalizer' in executeCalls[0]!).toBe(false);
        expect(h.ingest).toHaveBeenCalledTimes(1);
        expect(h.store.metrics(toolId)).toEqual({ hits: 0, misses: 1, evictions: 0 });
        expect(h.store.bytesUsed).toBe(warmBytes.byteLength);

        const warmRow = warmResult.evidence as Metadata;
        expect(warmRow.status).toBe('ready');
        const warmPayload = await h.readStoredPayload(warmRow);
        expect(warmPayload).toMatchObject({
          schemaVersion: 1,
          sourceDigest: digest(warmBytes),
          format: EXPECTED_NORMALIZED_FORMAT[warmFormat],
          toolPack: {
            toolId,
            version: VERSION,
            normalizer: warmFormat,
            configurationRef: CONFIG_REF,
            snapshot: warmReq.snapshot,
          },
        });

        // 2. Switch normalizer while identity, version, configDigest and blobDigest stay constant.
        //    Because normalizer is omitted from ToolPackExecution and ToolResultKey, the cache
        //    serves the warmFormat bytes as a hit; local ingest must reject them without side effects.
        await expect(h.run(switchedReq)).rejects.toBeInstanceOf(EvidenceRuntimeError);
        await expect(h.run(switchedReq)).rejects.toMatchObject({ reason: 'invalid' });

        // Execution count stays at 1; both switched lookups were cache hits that failed ingest.
        expect(execute).toHaveBeenCalledTimes(1);
        expect(h.ingest).toHaveBeenCalledTimes(3);
        expect(h.metadata.reserve).toHaveBeenCalledTimes(1);
        expect(h.objectStore.putIfAbsent).toHaveBeenCalledTimes(1);
        expect(h.objects.has(artifactObjectKey(switchedReq.binding))).toBe(false);
        expect(await h.metadata.find(switchedReq.binding)).toBeUndefined();
        expect(h.store.metrics(toolId)).toEqual({ hits: 2, misses: 1, evictions: 0 });

        // 3. Return to the original declaration: cached bytes are still intact and reusable.
        const returnedResult = await h.run(returnedReq);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(h.ingest).toHaveBeenCalledTimes(4);
        expect(h.metadata.reserve).toHaveBeenCalledTimes(2);
        expect(h.objectStore.putIfAbsent).toHaveBeenCalledTimes(2);
        expect(h.store.metrics(toolId)).toEqual({ hits: 3, misses: 1, evictions: 0 });

        const returnedRow = returnedResult.evidence as Metadata;
        expect(returnedRow.status).toBe('ready');
        expect(returnedRow.artifactId).toBe(ARTIFACT_RETURNED);
        const returnedPayload = await h.readStoredPayload(returnedRow);
        expect(returnedPayload).toMatchObject({
          schemaVersion: 1,
          sourceDigest: digest(warmBytes),
          format: EXPECTED_NORMALIZED_FORMAT[warmFormat],
          toolPack: {
            toolId,
            version: VERSION,
            normalizer: warmFormat,
            configurationRef: CONFIG_REF,
            snapshot: returnedReq.snapshot,
          },
        });

        // Confirm digest resolver never saw normalizer, only the runner execution projection.
        expect(h.digestCalls).toHaveLength(4);
        for (const call of h.digestCalls) {
          expect(Object.keys(call).sort()).toEqual([
            'configurationRef',
            'maxReportBytes',
            'snapshot',
            'toolId',
            'version',
          ]);
        }
        expect(h.digestCalls[0]?.maxReportBytes).toBe(MAX_BYTES_BY_FORMAT[warmFormat]);
        expect(h.digestCalls[1]?.maxReportBytes).toBe(MAX_BYTES_BY_FORMAT[switchedFormat]);
        expect(h.digestCalls[3]?.maxReportBytes).toBe(MAX_BYTES_BY_FORMAT[warmFormat]);
      } finally {
        h.close();
      }
    },
  );

  it('rejects cached lcov bytes above SARIF_MAX_BYTES at the runner before ingest on downgrade', async () => {
    const base = 'SF:src/a.ts\nDA:1,1\nend_of_record\n';
    const targetSize = SARIF_MAX_BYTES + 1;
    const paddingLength = targetSize - Buffer.byteLength(base) - 2; // '#' + '\n'
    const lcovBytes = Buffer.from(`#${'p'.repeat(paddingLength)}\n${base}`);
    expect(lcovBytes.byteLength).toBe(targetSize);
    expect(lcovBytes.byteLength).toBeLessThanOrEqual(COVERAGE_MAX_BYTES);

    const execute = vi.fn(async () => ({ status: 'succeeded' as const, report: lcovBytes }));
    const h = createLocalHarness({ budgetBytes: lcovBytes.byteLength, execute });

    try {
      const warmReq = makeRequest('example', 'lcov', ARTIFACT_WARM);
      const downgradedReq = makeRequest('example', 'sarif', ARTIFACT_SWITCHED);
      const returnedReq = makeRequest('example', 'lcov', ARTIFACT_RETURNED);

      // Warm under lcov (16 MiB ceiling).
      const warmResult = await h.run(warmReq);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(h.ingest).toHaveBeenCalledTimes(1);
      expect(h.store.metrics('example')).toEqual({ hits: 0, misses: 1, evictions: 0 });
      expect((warmResult.evidence as Metadata).status).toBe('ready');

      // Switch to sarif (4 MiB ceiling): cache hits, runner rejects before ingest.
      await expect(h.run(downgradedReq)).rejects.toBeInstanceOf(ToolPackRunnerError);
      await expect(h.run(downgradedReq)).rejects.toMatchObject({ reason: 'invalid_report' });

      expect(execute).toHaveBeenCalledTimes(1);
      expect(h.ingest).toHaveBeenCalledTimes(1);
      expect(h.metadata.reserve).toHaveBeenCalledTimes(1);
      expect(h.objectStore.putIfAbsent).toHaveBeenCalledTimes(1);
      expect(h.objects.has(artifactObjectKey(downgradedReq.binding))).toBe(false);
      expect(h.store.metrics('example')).toEqual({ hits: 2, misses: 1, evictions: 0 });

      // Return to lcov: cached bytes are still valid and ingested cleanly.
      const returnedResult = await h.run(returnedReq);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(h.ingest).toHaveBeenCalledTimes(2);
      expect(h.metadata.reserve).toHaveBeenCalledTimes(2);
      expect(h.objectStore.putIfAbsent).toHaveBeenCalledTimes(2);
      expect(h.store.metrics('example')).toEqual({ hits: 3, misses: 1, evictions: 0 });

      const returnedPayload = await h.readStoredPayload(returnedResult.evidence as Metadata);
      expect(returnedPayload).toMatchObject({
        schemaVersion: 1,
        sourceDigest: digest(lcovBytes),
        format: 'lcov',
        toolPack: {
          toolId: 'example',
          version: VERSION,
          normalizer: 'lcov',
          configurationRef: CONFIG_REF,
        },
      });
    } finally {
      h.close();
    }
  });
});
