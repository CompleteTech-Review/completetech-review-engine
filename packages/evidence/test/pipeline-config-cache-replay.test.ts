import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import {
  runPipelinePackReportsWithConfig,
  type PipelinePackConfigRequest,
} from '../src/pipeline-pack-config.js';
import { normalizeSarif } from '../src/sarif.js';
import type { EvidenceRuntime } from '../src/runtime.js';
import type { ToolPackExecution, ToolPackPorts } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

const ids = ['actionlint', 'zizmor', 'hadolint'] as const;
const versions = { actionlint: '1.2.3', zizmor: '2.3.4', hadolint: '3.4.5' };
const tenantId = '11111111-1111-1111-1111-111111111111';
const headSha = 'a'.repeat(40);
const contentHash = 'b'.repeat(64);
type ConfigSource = 'repository' | 'platform';
type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];
type SelectedExecution = ToolPackExecution;

const refs: Record<ConfigSource, Record<(typeof ids)[number], string>> = {
  repository: { actionlint: 'repo-actionlint', zizmor: 'repo-zizmor', hadolint: 'repo-hadolint' },
  platform: {
    actionlint: 'platform-actionlint',
    zizmor: 'platform-zizmor',
    hadolint: 'platform-hadolint',
  },
};
const configDigests = Object.fromEntries(
  ids.flatMap((toolId) =>
    (['repository', 'platform'] as const).map((source) => [
      `${source}:${refs[source][toolId]}`,
      createHash('sha256').update(`${source}:${toolId}:trusted-synthetic-config`).digest('hex'),
    ]),
  ),
) as Record<string, string>;

function makeRequest(options: {
  readonly repository: boolean;
  readonly runSuffix: string;
  readonly artifactSuffix: string;
  readonly missingPlatformTool?: (typeof ids)[number];
}): PipelinePackConfigRequest {
  return {
    pack: {
      schemaVersion: 1,
      tools: Object.fromEntries(
        ids.map((toolId) => [toolId, { version: versions[toolId], normalizer: 'sarif' as const }]),
      ),
    },
    snapshot: {
      tenantId,
      reviewRunId: `22222222-2222-2222-2222-${options.runSuffix}`,
      headSha,
      snapshotId: `44444444-4444-4444-4444-${options.runSuffix}`,
      contentHash,
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
    tools: ids.map((toolId, index) => ({
      toolId,
      version: versions[toolId],
      repositoryIdentity: {
        baseRepositoryId: '42',
        headRepositoryId: options.repository ? '42' : '43',
      },
      repositoryConfigRef: refs.repository[toolId],
      ...(toolId === options.missingPlatformTool
        ? {}
        : { platformConfigRef: refs.platform[toolId] }),
      binding: {
        tenantId,
        reviewRunId: `22222222-2222-2222-2222-${options.runSuffix}`,
        headSha,
        artifactId: `33333333-3333-3333-3333-${options.artifactSuffix.slice(0, 11)}${index}`,
      },
    })),
  };
}

function report(toolId: string, version: string, source: ConfigSource): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: toolId, version } },
          results: [
            {
              ruleId: `${source}-${toolId}-rule`,
              level: 'warning',
              message: { text: `synthetic ${source} configuration output` },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'src/example.ts' },
                    region: { startLine: 1 },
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

function sourceForRef(ref: string): ConfigSource {
  return ref.startsWith('platform-') ? 'platform' : 'repository';
}

function harness() {
  const store = new MemoryToolResultStore(1024 * 1024);
  const executed: Array<{ toolId: string; version: string; source: ConfigSource; ref: string }> =
    [];
  const resolved: Array<{ toolId: string; version: string; source: ConfigSource; ref: string }> =
    [];
  const ingested: IngestInput[] = [];
  const execute = vi.fn(async (input: SelectedExecution) => {
    const source = sourceForRef(input.configurationRef);
    executed.push({
      toolId: input.toolId,
      version: input.version,
      source,
      ref: input.configurationRef,
    });
    return {
      status: 'succeeded' as const,
      report: report(input.toolId, input.version, source),
    };
  });
  const resolveDigests = vi.fn((input: ToolPackExecution) => {
    const source = sourceForRef(input.configurationRef);
    resolved.push({
      toolId: input.toolId,
      version: input.version,
      source,
      ref: input.configurationRef,
    });
    return {
      configDigest: configDigests[`${source}:${input.configurationRef}`]!,
      blobDigest: input.snapshot.contentHash,
    };
  });
  const ingest = vi.fn(async (input: IngestInput) => {
    ingested.push(input);
    return normalizeSarif(input.sarif!, input.provenance) as never;
  });
  const ports: ToolPackPorts = {
    execute: createCachedToolPackExecutor({
      store,
      resolveDigests,
      execute: (input) => execute(input),
    }),
    ingest,
  };
  return { store, execute, resolveDigests, ingest, ingested, executed, resolved, ports };
}

describe('pipeline config cache replay', () => {
  it('isolates repository and platform bytes, reingests fork hits, and skips unavailable siblings', async () => {
    for (const toolId of ids) {
      expect(configDigests[`repository:${refs.repository[toolId]}`]).not.toBe(
        configDigests[`platform:${refs.platform[toolId]}`],
      );
    }
    const h = harness();
    const warm = makeRequest({
      repository: true,
      runSuffix: '000000000001',
      artifactSuffix: '000000000001',
    });
    const warmResult = await runPipelinePackReportsWithConfig(warm, h.ports);
    expect(warmResult.map((item) => item.configuration)).toEqual(
      ids.map((toolId) => ({
        status: 'selected',
        source: 'repository',
        configurationRef: refs.repository[toolId],
      })),
    );
    expect(h.resolved).toEqual(
      ids.map((toolId) => ({
        toolId,
        version: versions[toolId],
        source: 'repository',
        ref: refs.repository[toolId],
      })),
    );
    expect(warmResult.map((item) => item.status)).toEqual(ids.map(() => 'succeeded'));

    const fork = makeRequest({
      repository: false,
      runSuffix: '000000000002',
      artifactSuffix: '000000000002',
    });
    const forkResult = await runPipelinePackReportsWithConfig(fork, h.ports);
    expect(forkResult.map((item) => item.configuration)).toEqual(
      ids.map((toolId) => ({
        status: 'selected',
        source: 'platform',
        configurationRef: refs.platform[toolId],
      })),
    );
    expect(h.resolved).toHaveLength(6);
    expect(h.resolved.slice(3)).toEqual(
      ids.map((toolId) => ({
        toolId,
        version: versions[toolId],
        source: 'platform',
        ref: refs.platform[toolId],
      })),
    );
    expect(h.executed).toEqual([
      ...ids.map((toolId) => ({
        toolId,
        version: versions[toolId],
        source: 'repository',
        ref: refs.repository[toolId],
      })),
      ...ids.map((toolId) => ({
        toolId,
        version: versions[toolId],
        source: 'platform',
        ref: refs.platform[toolId],
      })),
    ]);
    for (const item of forkResult) {
      expect(item).toMatchObject({
        status: 'succeeded',
        evidence: { results: [{ ruleId: `platform-${item.toolId}-rule` }] },
      });
    }

    const repeat = makeRequest({
      repository: false,
      runSuffix: '000000000003',
      artifactSuffix: '000000000003',
    });
    const repeatResult = await runPipelinePackReportsWithConfig(repeat, h.ports);
    expect(repeatResult.map((item) => item.status)).toEqual(ids.map(() => 'succeeded'));
    expect(h.execute).toHaveBeenCalledTimes(6);
    expect(h.resolved).toHaveLength(9);
    expect(h.store.metrics('actionlint')).toEqual({ hits: 1, misses: 2, evictions: 0 });
    expect(h.store.metrics('zizmor')).toEqual({ hits: 1, misses: 2, evictions: 0 });
    expect(h.store.metrics('hadolint')).toEqual({ hits: 1, misses: 2, evictions: 0 });
    expect(h.ingest).toHaveBeenCalledTimes(9);
    expect(h.ingested.slice(6).map((input) => input.binding)).toEqual(
      repeat.tools.map((tool) => tool.binding),
    );
    expect(h.ingested.slice(6).map((input) => input.toolPack)).toEqual(
      ids.map((toolId) => ({
        toolId,
        version: versions[toolId],
        normalizer: 'sarif',
        configurationRef: refs.platform[toolId],
        snapshot: repeat.snapshot,
      })),
    );
    expect(h.ingested.slice(3, 6).map((input) => input.sarif)).toEqual(
      ids.map((toolId) => report(toolId, versions[toolId], 'platform')),
    );

    const partial = makeRequest({
      repository: false,
      runSuffix: '000000000004',
      artifactSuffix: '000000000004',
      missingPlatformTool: 'zizmor',
    });
    const partialResult = await runPipelinePackReportsWithConfig(partial, h.ports);
    expect(partialResult.map((item) => item.configuration)).toEqual([
      { status: 'selected', source: 'platform', configurationRef: refs.platform.actionlint },
      { status: 'unavailable', reason: 'platform_config_unavailable' },
      { status: 'selected', source: 'platform', configurationRef: refs.platform.hadolint },
    ]);
    expect(partialResult.map((item) => item.status)).toEqual([
      'succeeded',
      'unavailable',
      'succeeded',
    ]);
    expect(h.execute).toHaveBeenCalledTimes(6);
    expect(h.resolved).toHaveLength(11);
    expect(h.resolveDigests).toHaveBeenCalledTimes(11);
    expect(h.ingest).toHaveBeenCalledTimes(11);
    expect(h.ingested.slice(-2).map((input) => input.binding)).toEqual([
      partial.tools[0]!.binding,
      partial.tools[2]!.binding,
    ]);
    expect(h.store.metrics('actionlint')).toEqual({ hits: 2, misses: 2, evictions: 0 });
    expect(h.store.metrics('zizmor')).toEqual({ hits: 1, misses: 2, evictions: 0 });
    expect(h.store.metrics('hadolint')).toEqual({ hits: 2, misses: 2, evictions: 0 });
  });
});
