import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import { normalizeSarif } from '../src/sarif.js';
import { indexChangedLines, matchChange } from '../src/changed-lines.js';
import {
  deliverToolCacheReport,
  type ToolCacheReportSink,
} from '../src/tool-cache-report-delivery.js';
import type { ToolCacheReport } from '../src/tool-cache-report.js';
import { runSupplyPackReports } from '../src/supply-pack.js';
import type { ToolPackExecution, ToolPackPorts } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

const ids = ['osv-scanner', 'trivy-filesystem'] as const;
const tenantId = '11111111-1111-1111-1111-111111111111';
const headSha = 'a'.repeat(40);
const initialBlob = 'b'.repeat(64);
const changedBlob = 'c'.repeat(64);
const version = '1.2.3';
function syntheticReport(toolId: (typeof ids)[number]): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: toolId, version } },
          results: [
            {
              ruleId: 'synthetic-supply-check',
              level: 'warning',
              message: { text: 'synthetic finding' },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'package-lock.json' },
                    region: { startLine: 8 },
                  },
                },
              ],
            },
          ],
        },
      ],
    }),
  );
}

function makeRequest(runNumber: number, changedLine: number, contentHash = initialBlob) {
  const suffix = String(runNumber).padStart(12, '0');
  return {
    pack: {
      schemaVersion: 1 as const,
      tools: Object.fromEntries(
        ids.map((toolId) => [toolId, { version, normalizer: 'sarif' as const }]),
      ),
    },
    snapshot: {
      tenantId,
      reviewRunId: `22222222-2222-2222-2222-${suffix}`,
      headSha,
      snapshotId: `44444444-4444-4444-4444-${suffix}`,
      contentHash,
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [
      { path: 'package-lock.json', lines: [{ start: changedLine, end: changedLine }] },
    ],
    tools: ids.map((toolId, index) => ({
      toolId,
      version,
      configurationRef: `supply-config-${index + 1}`,
      binding: {
        tenantId,
        reviewRunId: `22222222-2222-2222-2222-${suffix}`,
        artifactId: `${String(index + 3).repeat(8)}-${String(index + 3).repeat(4)}-${String(index + 3).repeat(4)}-${String(index + 3).repeat(4)}-${String(index + 3).repeat(12)}`,
        headSha,
      },
    })),
  };
}

describe('SupplyShield cache replay and delivery', () => {
  it('replays current diff evidence, isolates config, attributes eviction, and keeps delivered reports stable', async () => {
    const reportSizes = ids.map((toolId) => syntheticReport(toolId).byteLength);
    const byteBudget = reportSizes.reduce((total, size) => total + size, 0);
    const store = new MemoryToolResultStore(byteBudget);
    const configDigests: Record<(typeof ids)[number], string> = {
      'osv-scanner': '1'.repeat(64),
      'trivy-filesystem': '2'.repeat(64),
    };
    const executions: ToolPackExecution[] = [];
    const execute: ToolPackPorts['execute'] = vi.fn(async (input) => {
      executions.push(input);
      return {
        status: 'succeeded' as const,
        report: syntheticReport(input.toolId as (typeof ids)[number]),
      };
    });
    const cachedExecute = createCachedToolPackExecutor({
      store,
      resolveDigests: (input) => ({
        configDigest: configDigests[input.toolId as (typeof ids)[number]]!,
        blobDigest: input.snapshot.contentHash,
      }),
      execute,
    });
    const ingested: Array<{ toolId: string; change: string | undefined }> = [];
    const run = (runNumber: number, line: number, blob = initialBlob) => {
      const request = makeRequest(runNumber, line, blob);
      const currentIngest: ToolPackPorts['ingest'] = async (input) => {
        const selectedTool = input.provenance.toolName as (typeof ids)[number];
        const evidence = normalizeSarif(input.sarif!, input.provenance);
        const finding = evidence.results[0];
        ingested.push({
          toolId: selectedTool,
          change: finding
            ? matchChange(indexChangedLines(request.changedFiles), finding.path, finding.startLine)
            : undefined,
        });
        return evidence as never;
      };
      return runSupplyPackReports(request, { execute: cachedExecute, ingest: currentIngest });
    };

    const cold = await run(1, 3);
    expect(cold.every((result) => result.status === 'succeeded')).toBe(true);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(store.metrics('osv-scanner')).toEqual({ hits: 0, misses: 1, evictions: 0 });
    expect(store.metrics('trivy-filesystem')).toEqual({ hits: 0, misses: 1, evictions: 0 });

    const replay = await run(2, 8);
    expect(replay.every((result) => result.status === 'succeeded')).toBe(true);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(ingested.slice(2).map((item) => item.change)).toEqual(['changed_line', 'changed_line']);

    configDigests['osv-scanner'] = '3'.repeat(64);
    const changedConfig = await run(3, 8);
    expect(changedConfig.every((result) => result.status === 'succeeded')).toBe(true);
    expect(executions.map((item) => item.toolId)).toEqual([
      'osv-scanner',
      'trivy-filesystem',
      'osv-scanner',
    ]);
    expect(store.metrics('osv-scanner')).toEqual({ hits: 1, misses: 2, evictions: 1 });
    expect(store.metrics('trivy-filesystem')).toEqual({ hits: 2, misses: 1, evictions: 0 });

    const eviction = await run(4, 8, changedBlob);
    expect(eviction.every((result) => result.status === 'succeeded')).toBe(true);
    expect(executions.map((item) => item.toolId)).toEqual([
      'osv-scanner',
      'trivy-filesystem',
      'osv-scanner',
      'osv-scanner',
      'trivy-filesystem',
    ]);
    expect(store.metrics('osv-scanner')).toEqual({ hits: 1, misses: 3, evictions: 2 });
    expect(store.metrics('trivy-filesystem')).toEqual({ hits: 2, misses: 2, evictions: 1 });
    expect(store.bytesUsed).toBe(byteBudget);

    let captured!: ToolCacheReport;
    let rejectSink!: (reason?: unknown) => void;
    const sink: ToolCacheReportSink = (snapshot) => {
      captured = snapshot;
      return new Promise<void>((_resolve, reject) => {
        rejectSink = reject;
      });
    };
    const delivery = deliverToolCacheReport(store, ids, sink);
    const beforeUpdate = structuredClone(captured);
    expect(
      captured.tools.map(({ toolId, hits, misses, evictions }) => ({
        toolId,
        hits,
        misses,
        evictions,
      })),
    ).toEqual(ids.map((toolId) => ({ toolId, ...store.metrics(toolId) })));
    const concurrent = await run(5, 8, 'd'.repeat(64));
    expect(concurrent.every((result) => result.status === 'succeeded')).toBe(true);
    expect(captured).toEqual(beforeUpdate);
    rejectSink(new Error('synthetic sink failure'));
    const failedDelivery = await delivery;
    expect(failedDelivery).toEqual({
      status: 'failed',
      reason: 'sink_rejected',
      report: beforeUpdate,
    });
    expect(captured).toEqual(beforeUpdate);
    expect(concurrent.map((result) => result.status)).toEqual(['succeeded', 'succeeded']);
  });
});
