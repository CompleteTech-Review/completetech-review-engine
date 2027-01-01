import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import { normalizeSarif } from '../src/sarif.js';
import { runPipelinePackReports, type PipelinePackRequest } from '../src/pipeline-pack.js';
import type { EvidenceRuntime } from '../src/runtime.js';
import type { ToolPackExecution, ToolPackPorts } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

const ids = ['actionlint', 'zizmor', 'hadolint'] as const;
const versions = { actionlint: '1.2.3', zizmor: '2.3.4', hadolint: '3.4.5' };
const tenantId = '11111111-1111-1111-1111-111111111111';
const snapshot = {
  tenantId,
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  headSha: 'a'.repeat(40),
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
} as const;
const changedFiles = [{ path: '.github/workflows/ci.yml', lines: [{ start: 7, end: 9 }] }] as const;
const configurationRef = 'trusted-pipeline-config';
const configurationDigest = 'c'.repeat(64);
const blobDigest = 'd'.repeat(64);
type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];
type SuccessfulOutcome = Extract<
  Awaited<ReturnType<typeof runPipelinePackReports>>[number],
  { status: 'succeeded' }
>;

function successful(
  outcomes: Awaited<ReturnType<typeof runPipelinePackReports>>,
): SuccessfulOutcome[] {
  return outcomes.filter((outcome): outcome is SuccessfulOutcome => outcome.status === 'succeeded');
}

function report(
  toolId: string,
  version: string,
  ruleId: string | null = `${toolId}-clean`,
): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: toolId, version } },
          results: ruleId
            ? [
                {
                  ruleId,
                  level: 'warning',
                  message: { text: `synthetic ${toolId} report for ${version}` },
                  locations: [
                    {
                      physicalLocation: {
                        artifactLocation: { uri: '.github/workflows/ci.yml' },
                        region: { startLine: 8 },
                      },
                    },
                  ],
                },
              ]
            : [],
        },
      ],
    }),
  );
}

function request(
  options: {
    readonly versions?: typeof versions;
    readonly packVersions?: typeof versions;
    readonly artifactSuffix?: string;
  } = {},
): PipelinePackRequest {
  const selected = options.versions ?? versions;
  const declared = options.packVersions ?? selected;
  return {
    pack: {
      schemaVersion: 1,
      tools: Object.fromEntries(
        ids.map((toolId) => [toolId, { version: declared[toolId], normalizer: 'sarif' as const }]),
      ),
    },
    snapshot,
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles,
    tools: ids.map((toolId, index) => ({
      toolId,
      version: selected[toolId],
      configurationRef,
      binding: {
        tenantId,
        reviewRunId: snapshot.reviewRunId,
        artifactId: `33333333-3333-3333-3333-${(options.artifactSuffix ?? '00000000000').slice(0, 11)}${index}`,
        headSha: snapshot.headSha,
      },
    })),
  };
}

function harness(behavior?: (input: ToolPackExecution) => Promise<Uint8Array | null>) {
  const store = new MemoryToolResultStore(1024 * 1024);
  const executed: ToolPackExecution[] = [];
  const ingested: IngestInput[] = [];
  const execute = vi.fn(async (input: ToolPackExecution) => {
    executed.push(input);
    const bytes = behavior ? await behavior(input) : report(input.toolId, input.version);
    return bytes ? { status: 'succeeded' as const, report: bytes } : { status: 'failed' as const };
  });
  const ingest = vi.fn(async (input: IngestInput) => {
    ingested.push(input);
    return normalizeSarif(input.sarif!, input.provenance) as never;
  });
  const ports: ToolPackPorts = {
    execute: createCachedToolPackExecutor({
      store,
      resolveDigests: () => ({ configDigest: configurationDigest, blobDigest }),
      execute,
    }),
    ingest,
  };
  return { store, execute, executed, ingest, ingested, ports };
}

describe('PipelineGuard pinned tool cache version replay', () => {
  it('replays warm bytes, requires changed-pin evidence, and matches a cold revert', async () => {
    const h = harness();
    const firstRequest = request();
    const first = await runPipelinePackReports(firstRequest, h.ports);
    const second = await runPipelinePackReports(firstRequest, h.ports);

    expect(first.map(({ status }) => status)).toEqual(ids.map(() => 'succeeded'));
    expect(second.map(({ status }) => status)).toEqual(ids.map(() => 'succeeded'));
    expect(h.execute).toHaveBeenCalledTimes(3);
    expect(h.ingest).toHaveBeenCalledTimes(6);
    expect(h.executed.map(({ toolId, version }) => [toolId, version])).toEqual(
      ids.map((toolId) => [toolId, versions[toolId]]),
    );
    expect(
      h.ingested.slice(3).map(({ toolPack, provenance }) => ({ toolPack, provenance })),
    ).toEqual(
      ids.map((toolId) => ({
        toolPack: {
          toolId,
          version: versions[toolId],
          normalizer: 'sarif',
          configurationRef,
          snapshot,
        },
        provenance: { toolName: toolId, toolVersion: versions[toolId], tier: 0 },
      })),
    );
    expect(successful(second).map(({ evidence }) => evidence)).toEqual(
      successful(first).map(({ evidence }) => evidence),
    );

    const upgradedVersions = { ...versions, actionlint: '1.2.4' };
    const upgraded = await runPipelinePackReports(request({ versions: upgradedVersions }), h.ports);
    expect(upgraded.map(({ status }) => status)).toEqual(ids.map(() => 'succeeded'));
    expect(h.execute).toHaveBeenCalledTimes(4);
    expect(h.executed[3]).toMatchObject({ toolId: 'actionlint', version: '1.2.4', snapshot });
    const upgradedActionlint = h.ingested.find(
      ({ toolPack }) => toolPack?.toolId === 'actionlint' && toolPack.version === '1.2.4',
    );
    expect(upgradedActionlint?.provenance).toEqual({
      toolName: 'actionlint',
      toolVersion: '1.2.4',
      tier: 0,
    });
    expect(upgradedActionlint?.toolPack).toMatchObject({ toolId: 'actionlint', version: '1.2.4' });
    expect(h.store.metrics('actionlint')).toEqual({ hits: 1, misses: 2, evictions: 0 });
    expect(h.store.metrics('zizmor')).toEqual({ hits: 2, misses: 1, evictions: 0 });
    expect(h.store.metrics('hadolint')).toEqual({ hits: 2, misses: 1, evictions: 0 });

    const failedUpgradeVersions = { ...versions, actionlint: '1.2.5' };
    const failedHarness = harness(async (input) => {
      if (input.toolId === 'actionlint' && input.version === '1.2.5') return null;
      if (input.toolId === 'actionlint' && input.version === '1.2.3')
        return report(input.toolId, input.version, null);
      return report(input.toolId, input.version);
    });
    await runPipelinePackReports(request(), failedHarness.ports);
    const failed = await runPipelinePackReports(
      request({ versions: failedUpgradeVersions }),
      failedHarness.ports,
    );
    expect(failed.map(({ status }) => status)).toEqual(['failed', 'succeeded', 'succeeded']);
    expect(failed[0]).toEqual({
      toolId: 'actionlint',
      status: 'failed',
      reason: 'execution_failed',
    });
    expect(failedHarness.execute).toHaveBeenCalledTimes(4);
    expect(failedHarness.store.metrics('actionlint')).toEqual({ hits: 0, misses: 2, evictions: 0 });
    expect(
      failedHarness.ingested.some(
        ({ toolPack, provenance }) =>
          toolPack?.toolId === 'actionlint' && provenance.toolVersion === '1.2.5',
      ),
    ).toBe(false);
    expect(failedHarness.ingested).toHaveLength(5);

    const reverted = await runPipelinePackReports(request(), h.ports);
    const cold = harness();
    const coldReverted = await runPipelinePackReports(request(), cold.ports);
    expect(successful(reverted).map(({ evidence }) => evidence)).toEqual(
      successful(coldReverted).map(({ evidence }) => evidence),
    );
    expect(h.execute).toHaveBeenCalledTimes(4);
    expect(cold.execute).toHaveBeenCalledTimes(3);
    expect(successful(reverted).map(({ receipt }) => receipt)).toEqual(
      successful(coldReverted).map(({ receipt }) => receipt),
    );
  });

  it('keeps incomplete and cancelled updates from producing successful evidence', async () => {
    const h = harness();
    const incompleteVersions = { ...versions, actionlint: '1.2.4' };
    const incomplete = await runPipelinePackReports(
      request({ versions: incompleteVersions, packVersions: versions }),
      h.ports,
    );
    expect(incomplete.map(({ status }) => status)).toEqual(['failed', 'succeeded', 'succeeded']);
    expect(h.execute).toHaveBeenCalledTimes(2);
    expect(h.ingested).toHaveLength(2);

    const cancelledHarness = harness();
    const controller = new AbortController();
    controller.abort();
    const cancelled = await runPipelinePackReports(
      request({ versions: incompleteVersions }),
      cancelledHarness.ports,
      controller.signal,
    );
    expect(
      cancelled.map((outcome) => [
        outcome.status,
        outcome.status === 'failed' ? outcome.reason : null,
      ]),
    ).toEqual(ids.map(() => ['failed', 'cancelled']));
    expect(cancelledHarness.execute).not.toHaveBeenCalled();
    expect(cancelledHarness.ingest).not.toHaveBeenCalled();
  });
});
