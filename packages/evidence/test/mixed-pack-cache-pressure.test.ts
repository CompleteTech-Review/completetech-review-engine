import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import { createToolCacheReport } from '../src/tool-cache-report.js';
import {
  runPipelinePackReportsWithConfig,
  type PipelinePackConfigRequest,
} from '../src/pipeline-pack-config.js';
import {
  runSupplyPackReportsWithConfigSource,
  type SupplyPackConfigPorts,
} from '../src/supply-pack-config.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const otherTenantId = '55555555-5555-4555-8555-555555555555';
const reviewRunId = '22222222-2222-4222-8222-222222222222';
const headSha = 'a'.repeat(40);
const blobOne = 'b'.repeat(64);
const blobTwo = 'c'.repeat(64);
const configDigests = new Map([
  ['pipeline-platform', '1'.repeat(64)],
  ['supply-platform', '2'.repeat(64)],
  ['supply-platform-v2', '3'.repeat(64)],
]);
const report = new TextEncoder().encode('synthetic root-independent report bytes');
const byteBudget = report.byteLength * 2;

function pipelineRequest(
  contentHash = blobOne,
  currentTenantId = tenantId,
): PipelinePackConfigRequest {
  const binding = { tenantId: currentTenantId, reviewRunId, headSha };
  return {
    pack: {
      schemaVersion: 1,
      tools: { actionlint: { version: '1.2.3', normalizer: 'sarif' } },
    },
    snapshot: { ...binding, snapshotId: '44444444-4444-4444-8444-444444444444', contentHash },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
    tools: [
      {
        toolId: 'actionlint',
        version: '1.2.3',
        repositoryIdentity: { baseRepositoryId: '42', headRepositoryId: '43' },
        platformConfigRef: 'pipeline-platform',
        binding: { ...binding, artifactId: '33333333-3333-4333-8333-333333333333' },
      },
    ],
  };
}

function supplyRequest(
  contentHash = blobOne,
  currentTenantId = tenantId,
  platformConfigRef = 'supply-platform',
) {
  const binding = { tenantId: currentTenantId, reviewRunId, headSha };
  return {
    pack: {
      schemaVersion: 1 as const,
      tools: { 'osv-scanner': { version: '2.3.4', normalizer: 'sarif' as const } },
    },
    snapshot: { ...binding, snapshotId: '66666666-6666-4666-8666-666666666666', contentHash },
    repositoryIdentity: { baseRepositoryId: '10', headRepositoryId: '20' },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
    tools: [
      {
        toolId: 'osv-scanner',
        version: '2.3.4',
        platformConfigRef,
        binding: { ...binding, artifactId: '77777777-7777-4777-8777-777777777777' },
      },
    ],
  };
}

describe('shared cache pressure across PipelineGuard and SupplyShield', () => {
  it('replays both packs across cross-pack eviction and preserves ingestion on hits', async () => {
    const store = new MemoryToolResultStore(byteBudget);
    const invocations: string[] = [];
    const ingest = vi.fn<ToolPackPorts['ingest']>(async () => ({ accepted: true }) as never);
    const cachedExecute = createCachedToolPackExecutor({
      store,
      resolveDigests: (input) => ({
        configDigest: configDigests.get(input.configurationRef)!,
        blobDigest: input.snapshot.contentHash,
      }),
      execute: async (input) => {
        invocations.push(`${input.toolId}:${input.snapshot.contentHash}:${input.configurationRef}`);
        return { status: 'succeeded', report };
      },
    });
    const pipelinePorts = { execute: cachedExecute, ingest };
    const supplyPorts = {
      ingest,
      execute: ((input, signal) =>
        cachedExecute(input, signal)) satisfies SupplyPackConfigPorts['execute'],
    } satisfies SupplyPackConfigPorts;

    const runPipeline = (contentHash = blobOne, currentTenantId = tenantId) =>
      runPipelinePackReportsWithConfig(
        pipelineRequest(contentHash, currentTenantId),
        pipelinePorts,
      );
    const runSupply = (
      contentHash = blobOne,
      currentTenantId = tenantId,
      platformConfigRef = 'supply-platform',
    ) =>
      runSupplyPackReportsWithConfigSource(
        supplyRequest(contentHash, currentTenantId, platformConfigRef),
        supplyPorts,
      );

    await runPipeline(); // PipelineGuard miss.
    await runSupply(); // SupplyShield miss; fills the budget.
    await runPipeline(); // Refresh PipelineGuard's entry before pressure.
    await runPipeline(blobTwo); // PipelineGuard's new report evicts SupplyShield's older entry.
    await runPipeline(); // Retained PipelineGuard report hits.
    await runSupply(); // Evicted SupplyShield report executes again.

    expect(invocations).toEqual([
      `actionlint:${blobOne}:pipeline-platform`,
      `osv-scanner:${blobOne}:supply-platform`,
      `actionlint:${blobTwo}:pipeline-platform`,
      `osv-scanner:${blobOne}:supply-platform`,
    ]);
    expect(ingest).toHaveBeenCalledTimes(6);
    expect(store.bytesUsed).toBe(byteBudget);

    // Same tenant, tool, version and blob with a different selected configuration must miss.
    await runSupply(blobOne, tenantId, 'supply-platform-v2');
    // A same-blob request from another tenant also misses, even with matching configuration.
    await runSupply(blobOne, otherTenantId, 'supply-platform');
    expect(invocations.slice(-2)).toEqual([
      `osv-scanner:${blobOne}:supply-platform-v2`,
      `osv-scanner:${blobOne}:supply-platform`,
    ]);
    expect(ingest).toHaveBeenCalledTimes(8);

    const cacheReport = createToolCacheReport(store, ['actionlint', 'osv-scanner']);
    expect(cacheReport).toEqual({
      tools: [
        { toolId: 'actionlint', hits: 2, misses: 2, evictions: 2, hitRate: 0.5 },
        { toolId: 'osv-scanner', hits: 0, misses: 4, evictions: 2, hitRate: 0 },
      ],
      retainedOutputBytes: byteBudget,
      byteBudget,
    });
    expect(cacheReport.retainedOutputBytes).toBe(store.bytesUsed);
    expect(cacheReport.retainedOutputBytes).toBeLessThanOrEqual(byteBudget);
  });
});
