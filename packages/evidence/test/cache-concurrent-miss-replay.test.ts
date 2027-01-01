import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import { createToolCacheReport } from '../src/tool-cache-report.js';
import type { ToolPackExecution, ToolPackPorts } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

const encoder = new TextEncoder();
const TENANT_A = '11111111-1111-1111-1111-111111111111';
const TENANT_B = '22222222-2222-2222-2222-222222222222';
const CONFIG_A = 'a'.repeat(64);
const CONFIG_B = 'b'.repeat(64);
const BLOB_A = 'c'.repeat(64);
const BLOB_B = 'd'.repeat(64);
const BLOB_C = 'e'.repeat(64);

const equivalentReport = () => encoder.encode('{"tool":"eslint","findings":[]}');
const pressureReport = () => encoder.encode('{"tool":"eslint","findings":[1]}');

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function execution(
  options: {
    tenantId?: string;
    toolId?: string;
    version?: string;
    configurationRef?: string;
    contentHash?: string;
    maxReportBytes?: number;
  } = {},
): ToolPackExecution {
  return {
    toolId: options.toolId ?? 'eslint',
    version: options.version ?? '1.2.3',
    configurationRef: options.configurationRef ?? 'config-a',
    snapshot: {
      tenantId: options.tenantId ?? TENANT_A,
      reviewRunId: '33333333-3333-3333-3333-333333333333',
      headSha: 'f'.repeat(40),
      snapshotId: '44444444-4444-4444-4444-444444444444',
      contentHash: options.contentHash ?? BLOB_A,
    },
    maxReportBytes: options.maxReportBytes ?? 1024,
  };
}

function createHarness(byteBudget: number, execute: ToolPackPorts['execute']) {
  const store = new MemoryToolResultStore(byteBudget);
  const configByRef = new Map<string, string>([
    ['config-a', CONFIG_A],
    ['config-b', CONFIG_B],
  ]);
  const cachedExecute = createCachedToolPackExecutor({
    store,
    resolveDigests: (input) => ({
      configDigest: configByRef.get(input.configurationRef) ?? CONFIG_A,
      blobDigest: input.snapshot.contentHash,
    }),
    execute,
  });
  return { store, cachedExecute };
}

describe('concurrent cache miss replay', () => {
  it.each([
    { label: 'first settles before second', settleOrder: ['first', 'second'] as const },
    { label: 'second settles before first', settleOrder: ['second', 'first'] as const },
  ])('handles overlapping identical misses when both succeed ($label)', async ({ settleOrder }) => {
    const reportSize = equivalentReport().byteLength;
    const otherReport = pressureReport();
    const budget = otherReport.byteLength;
    const gates = { first: deferred<void>(), second: deferred<void>() };
    const started: string[] = [];

    const execute = vi
      .fn<ToolPackPorts['execute']>()
      .mockImplementationOnce(async () => {
        started.push('first');
        await gates.first.promise;
        return { status: 'succeeded', report: equivalentReport() };
      })
      .mockImplementationOnce(async () => {
        started.push('second');
        await gates.second.promise;
        return { status: 'succeeded', report: equivalentReport() };
      })
      .mockImplementationOnce(async () => ({ status: 'succeeded', report: otherReport }))
      .mockImplementationOnce(async () => ({
        status: 'succeeded',
        report: equivalentReport(),
      }));

    const { store, cachedExecute } = createHarness(budget, execute);
    const input = execution();

    const firstPromise = cachedExecute(input);
    const secondPromise = cachedExecute(input);

    // Both requests missed the same key before either execution finished.
    expect(started).toEqual(['first', 'second']);
    expect(store.bytesUsed).toBe(0);
    expect(store.metrics('eslint')).toEqual({ hits: 0, misses: 2, evictions: 0 });
    expect(createToolCacheReport(store, ['eslint']).tools[0]?.hitRate).toBe(0);

    for (const which of settleOrder) {
      gates[which].resolve();
      await Promise.resolve();
    }

    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);
    expect(firstResult).toEqual({ status: 'succeeded', report: equivalentReport() });
    expect(secondResult).toEqual({ status: 'succeeded', report: equivalentReport() });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(store.bytesUsed).toBe(reportSize);
    expect(store.metrics('eslint')).toEqual({ hits: 0, misses: 2, evictions: 0 });

    // Mutating returned byte views after misses does not alter stored bytes.
    if (firstResult.status === 'succeeded') firstResult.report[0] = 0;
    if (secondResult.status === 'succeeded') secondResult.report[1] = 0;

    // Next call hits the single retained entry without invoking the executor.
    const hitResult = await cachedExecute(input);
    expect(hitResult).toEqual({ status: 'succeeded', report: equivalentReport() });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(store.bytesUsed).toBe(reportSize);
    expect(store.metrics('eslint')).toEqual({ hits: 1, misses: 2, evictions: 0 });
    expect(createToolCacheReport(store, ['eslint'])).toEqual({
      tools: [{ toolId: 'eslint', hits: 1, misses: 2, evictions: 0, hitRate: 1 / 3 }],
      retainedOutputBytes: reportSize,
      byteBudget: budget,
    });

    // Mutating a returned byte view from a cache hit does not alter stored bytes.
    if (hitResult.status === 'succeeded') hitResult.report.fill(0);
    const secondHit = await cachedExecute(input);
    expect(secondHit).toEqual({ status: 'succeeded', report: equivalentReport() });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(store.metrics('eslint')).toEqual({ hits: 2, misses: 2, evictions: 0 });
    expect(createToolCacheReport(store, ['eslint']).tools[0]?.hitRate).toBe(0.5);

    // A different key of size equal to the budget evicts exactly one retained entry.
    const pressureInput = execution({ contentHash: BLOB_B });
    const pressureResult = await cachedExecute(pressureInput);
    expect(pressureResult).toEqual({ status: 'succeeded', report: otherReport });
    expect(execute).toHaveBeenCalledTimes(3);
    expect(store.bytesUsed).toBe(otherReport.byteLength);
    expect(store.metrics('eslint')).toEqual({ hits: 2, misses: 3, evictions: 1 });
    expect(createToolCacheReport(store, ['eslint']).tools[0]?.hitRate).toBe(2 / 5);

    // The original key now misses and re-executes, evicting the pressure entry.
    const replayResult = await cachedExecute(input);
    expect(replayResult).toEqual({ status: 'succeeded', report: equivalentReport() });
    expect(execute).toHaveBeenCalledTimes(4);
    expect(store.bytesUsed).toBe(reportSize);
    expect(store.metrics('eslint')).toEqual({ hits: 2, misses: 4, evictions: 2 });
    expect(createToolCacheReport(store, ['eslint']).tools[0]?.hitRate).toBe(2 / 6);
  });

  it.each([
    { label: 'cancelled settles first', cancelledFirst: true },
    { label: 'successful settles first', cancelledFirst: false },
  ])(
    'handles one cancelled and one successful overlapping miss ($label)',
    async ({ cancelledFirst }) => {
      const reportSize = equivalentReport().byteLength;
      const otherReport = pressureReport();
      const budget = otherReport.byteLength;
      const cancelledGate = deferred<void>();
      const successfulGate = deferred<void>();
      const controller = new AbortController();
      const started: string[] = [];

      const execute = vi
        .fn<ToolPackPorts['execute']>()
        .mockImplementationOnce(async () => {
          started.push('cancelled');
          await cancelledGate.promise;
          return {
            status: 'succeeded',
            report: encoder.encode('cancelled-output-should-not-store'),
          };
        })
        .mockImplementationOnce(async () => {
          started.push('successful');
          await successfulGate.promise;
          return { status: 'succeeded', report: equivalentReport() };
        })
        .mockImplementationOnce(async () => ({ status: 'succeeded', report: otherReport }));

      const { store, cachedExecute } = createHarness(budget, execute);
      const input = execution();

      const cancelledPromise = cachedExecute(input, controller.signal);
      const successfulPromise = cachedExecute(input);
      expect(started).toEqual(['cancelled', 'successful']);
      expect(store.metrics('eslint')).toEqual({ hits: 0, misses: 2, evictions: 0 });

      if (cancelledFirst) {
        controller.abort();
        cancelledGate.resolve();
        expect(await cancelledPromise).toEqual({ status: 'failed' });
        expect(store.bytesUsed).toBe(0);

        successfulGate.resolve();
        expect(await successfulPromise).toEqual({
          status: 'succeeded',
          report: equivalentReport(),
        });
      } else {
        successfulGate.resolve();
        expect(await successfulPromise).toEqual({
          status: 'succeeded',
          report: equivalentReport(),
        });
        expect(store.bytesUsed).toBe(reportSize);

        controller.abort();
        cancelledGate.resolve();
        expect(await cancelledPromise).toEqual({ status: 'failed' });
      }

      expect(execute).toHaveBeenCalledTimes(2);
      expect(store.bytesUsed).toBe(reportSize);

      const hitResult = await cachedExecute(input);
      expect(hitResult).toEqual({ status: 'succeeded', report: equivalentReport() });
      expect(execute).toHaveBeenCalledTimes(2);
      expect(store.metrics('eslint')).toEqual({ hits: 1, misses: 2, evictions: 0 });
      expect(createToolCacheReport(store, ['eslint']).tools[0]?.hitRate).toBe(1 / 3);

      const pressureResult = await cachedExecute(execution({ contentHash: BLOB_B }));
      expect(pressureResult).toEqual({ status: 'succeeded', report: otherReport });
      expect(store.bytesUsed).toBe(otherReport.byteLength);
      expect(store.metrics('eslint')).toEqual({ hits: 1, misses: 3, evictions: 1 });
      expect(createToolCacheReport(store, ['eslint']).tools[0]?.hitRate).toBe(1 / 4);
    },
  );

  it.each([
    { label: 'failed settles first', failedFirst: true },
    { label: 'successful settles first', failedFirst: false },
  ])('handles one failed and one successful overlapping miss ($label)', async ({ failedFirst }) => {
    const reportSize = equivalentReport().byteLength;
    const otherReport = pressureReport();
    const budget = otherReport.byteLength;
    const failedGate = deferred<void>();
    const successfulGate = deferred<void>();
    const started: string[] = [];

    const execute = vi
      .fn<ToolPackPorts['execute']>()
      .mockImplementationOnce(async () => {
        started.push('failed');
        await failedGate.promise;
        return { status: 'failed' };
      })
      .mockImplementationOnce(async () => {
        started.push('successful');
        await successfulGate.promise;
        return { status: 'succeeded', report: equivalentReport() };
      })
      .mockImplementationOnce(async () => ({ status: 'succeeded', report: otherReport }));

    const { store, cachedExecute } = createHarness(budget, execute);
    const input = execution();

    const failedPromise = cachedExecute(input);
    const successfulPromise = cachedExecute(input);
    expect(started).toEqual(['failed', 'successful']);
    expect(store.metrics('eslint')).toEqual({ hits: 0, misses: 2, evictions: 0 });

    if (failedFirst) {
      failedGate.resolve();
      expect(await failedPromise).toEqual({ status: 'failed' });
      expect(store.bytesUsed).toBe(0);

      successfulGate.resolve();
      expect(await successfulPromise).toEqual({ status: 'succeeded', report: equivalentReport() });
    } else {
      successfulGate.resolve();
      expect(await successfulPromise).toEqual({ status: 'succeeded', report: equivalentReport() });
      expect(store.bytesUsed).toBe(reportSize);

      failedGate.resolve();
      expect(await failedPromise).toEqual({ status: 'failed' });
    }

    expect(execute).toHaveBeenCalledTimes(2);
    expect(store.bytesUsed).toBe(reportSize);

    const hitResult = await cachedExecute(input);
    expect(hitResult).toEqual({ status: 'succeeded', report: equivalentReport() });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(store.metrics('eslint')).toEqual({ hits: 1, misses: 2, evictions: 0 });
    expect(createToolCacheReport(store, ['eslint']).tools[0]?.hitRate).toBe(1 / 3);

    const pressureResult = await cachedExecute(execution({ contentHash: BLOB_B }));
    expect(pressureResult).toEqual({ status: 'succeeded', report: otherReport });
    expect(store.bytesUsed).toBe(otherReport.byteLength);
    expect(store.metrics('eslint')).toEqual({ hits: 1, misses: 3, evictions: 1 });
    expect(createToolCacheReport(store, ['eslint']).tools[0]?.hitRate).toBe(1 / 4);
  });

  it('isolates concurrent misses across tenant and configuration identities', async () => {
    const reportSize = equivalentReport().byteLength;
    const otherReport = pressureReport();
    // Fits two equivalent reports, or one equivalent report plus the larger pressure report.
    const budget = reportSize + otherReport.byteLength;
    const gates = {
      tenantA: deferred<void>(),
      tenantB: deferred<void>(),
      configB: deferred<void>(),
    };

    const execute = vi
      .fn<ToolPackPorts['execute']>()
      .mockImplementationOnce(async () => {
        await gates.tenantA.promise;
        return { status: 'succeeded', report: equivalentReport() };
      })
      .mockImplementationOnce(async () => {
        await gates.tenantB.promise;
        return { status: 'succeeded', report: equivalentReport() };
      })
      .mockImplementationOnce(async () => {
        await gates.configB.promise;
        return { status: 'succeeded', report: equivalentReport() };
      })
      .mockImplementationOnce(async () => ({ status: 'succeeded', report: otherReport }));

    const { store, cachedExecute } = createHarness(budget, execute);
    const tenantAConfigA = execution({ tenantId: TENANT_A, configurationRef: 'config-a' });
    const tenantBConfigA = execution({ tenantId: TENANT_B, configurationRef: 'config-a' });
    const tenantAConfigB = execution({ tenantId: TENANT_A, configurationRef: 'config-b' });

    const pendingTenantA = cachedExecute(tenantAConfigA);
    const pendingTenantB = cachedExecute(tenantBConfigA);
    gates.tenantA.resolve();
    gates.tenantB.resolve();

    const [tenantAResult, tenantBResult] = await Promise.all([pendingTenantA, pendingTenantB]);
    expect(tenantAResult).toEqual({ status: 'succeeded', report: equivalentReport() });
    expect(tenantBResult).toEqual({ status: 'succeeded', report: equivalentReport() });
    expect(store.bytesUsed).toBe(reportSize * 2);
    expect(store.metrics('eslint')).toEqual({ hits: 0, misses: 2, evictions: 0 });

    // Mutating tenant A's returned byte view leaves both tenants' stored bytes intact.
    if (tenantAResult.status === 'succeeded') tenantAResult.report.fill(0);

    // Refresh tenant A so tenant B is the least recently used entry.
    expect(await cachedExecute(tenantAConfigA)).toEqual({
      status: 'succeeded',
      report: equivalentReport(),
    });
    expect(await cachedExecute(tenantBConfigA)).toEqual({
      status: 'succeeded',
      report: equivalentReport(),
    });
    expect(store.metrics('eslint')).toEqual({ hits: 2, misses: 2, evictions: 0 });

    // A different configuration identity misses and evicts the LRU tenant entry (tenant A).
    const pendingConfigB = cachedExecute(tenantAConfigB);
    gates.configB.resolve();
    expect(await pendingConfigB).toEqual({ status: 'succeeded', report: equivalentReport() });
    expect(store.bytesUsed).toBe(reportSize * 2);
    expect(store.metrics('eslint')).toEqual({ hits: 2, misses: 3, evictions: 1 });

    // Tenant B and tenant A with config B both hit; neither requires re-execution.
    expect(await cachedExecute(tenantBConfigA)).toEqual({
      status: 'succeeded',
      report: equivalentReport(),
    });
    expect(await cachedExecute(tenantAConfigB)).toEqual({
      status: 'succeeded',
      report: equivalentReport(),
    });
    expect(execute).toHaveBeenCalledTimes(3);
    expect(store.metrics('eslint')).toEqual({ hits: 4, misses: 3, evictions: 1 });

    // Eviction under pressure from a third key removes the LRU entry (tenant B) only.
    const pressureResult = await cachedExecute(
      execution({ tenantId: TENANT_A, configurationRef: 'config-b', contentHash: BLOB_C }),
    );
    expect(pressureResult).toEqual({ status: 'succeeded', report: otherReport });
    expect(store.bytesUsed).toBe(reportSize + otherReport.byteLength);
    expect(store.metrics('eslint')).toEqual({ hits: 4, misses: 4, evictions: 2 });

    // Tenant A with config B remains retained and hits.
    expect(await cachedExecute(tenantAConfigB)).toEqual({
      status: 'succeeded',
      report: equivalentReport(),
    });
    expect(execute).toHaveBeenCalledTimes(4);
    expect(store.metrics('eslint')).toEqual({ hits: 5, misses: 4, evictions: 2 });
    expect(createToolCacheReport(store, ['eslint'])).toEqual({
      tools: [{ toolId: 'eslint', hits: 5, misses: 4, evictions: 2, hitRate: 5 / 9 }],
      retainedOutputBytes: reportSize + otherReport.byteLength,
      byteBudget: budget,
    });
  });

  it('keeps hit and miss counters separate per tool with independent hit-rate denominators', async () => {
    const reportBytes = equivalentReport();
    const otherBytes = pressureReport();
    const budget = reportBytes.byteLength + otherBytes.byteLength;
    const execute = vi
      .fn<ToolPackPorts['execute']>()
      .mockImplementationOnce(async () => ({ status: 'succeeded', report: equivalentReport() }))
      .mockImplementationOnce(async () => ({ status: 'succeeded', report: pressureReport() }));

    const { store, cachedExecute } = createHarness(budget, execute);
    const eslintInput = execution({ toolId: 'eslint' });
    const otherToolInput = execution({ toolId: 'semgrep' });

    await cachedExecute(eslintInput);
    await cachedExecute(eslintInput);
    await cachedExecute(otherToolInput);

    expect(createToolCacheReport(store, ['eslint', 'semgrep', 'trivy'])).toEqual({
      tools: [
        { toolId: 'eslint', hits: 1, misses: 1, evictions: 0, hitRate: 0.5 },
        { toolId: 'semgrep', hits: 0, misses: 1, evictions: 0, hitRate: 0 },
        { toolId: 'trivy', hits: 0, misses: 0, evictions: 0, hitRate: null },
      ],
      retainedOutputBytes: budget,
      byteBudget: budget,
    });
  });
});
