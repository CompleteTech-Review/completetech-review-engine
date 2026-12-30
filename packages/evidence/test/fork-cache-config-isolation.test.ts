import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import type { EvidenceRuntime } from '../src/runtime.js';
import { normalizeSarif } from '../src/sarif.js';
import { runThreatPack, type ThreatPackPorts, type ThreatPackRequest } from '../src/threat-pack.js';
import type { ToolPackExecution } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

type ConfigSource = 'repository' | 'platform';
type ThreatExecution = Parameters<ThreatPackPorts['execute']>[0];
type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];

const SHARED_REF = 'shared-threat-config';
const TENANT_ID = '11111111-1111-1111-1111-111111111111';
const HEAD_SHA = 'a'.repeat(40);
const BLOB_HASH = 'b'.repeat(64);
const BASE_REPO_ID = '101';
const FORK_REPO_ID = '202';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const SYNTHETIC_CATALOGS: Readonly<
  Record<
    ConfigSource,
    Readonly<
      Record<
        string,
        {
          readonly policy: string;
          readonly digest: string;
        }
      >
    >
  >
> = {
  repository: {
    [SHARED_REF]: {
      policy: 'namespace=repository;rules=repo-custom-v1',
      digest: sha256('namespace=repository;rules=repo-custom-v1'),
    },
  },
  platform: {
    [SHARED_REF]: {
      policy: 'namespace=platform;rules=platform-enforced-v1',
      digest: sha256('namespace=platform;rules=platform-enforced-v1'),
    },
  },
};

function getConfiguration(input: ToolPackExecution): ThreatExecution['configuration'] {
  if (!('configuration' in input)) {
    throw new Error('Missing configuration selection on execution input');
  }
  const { configuration } = input as ThreatExecution;
  if (
    !configuration ||
    (configuration.source !== 'repository' && configuration.source !== 'platform') ||
    typeof configuration.configurationRef !== 'string'
  ) {
    throw new Error('Invalid configuration selection on execution input');
  }
  return configuration;
}

function makeSarif(toolId: string, version: string, source: ConfigSource): Uint8Array {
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
              message: { text: `synthetic ${source} finding for ${toolId}` },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'src/app.ts' },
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

function makeRequest(options: {
  headRepositoryId: string;
  reviewRunId: string;
  snapshotId: string;
  semgrepArtifactId: string;
  gitleaksArtifactId: string;
  platformConfigRef?: string;
}): ThreatPackRequest {
  const baseBinding = {
    tenantId: TENANT_ID,
    reviewRunId: options.reviewRunId,
    headSha: HEAD_SHA,
  };
  return {
    pack: {
      schemaVersion: 1,
      tools: {
        semgrep: { version: '1.2.3', normalizer: 'sarif' },
        gitleaks: { version: '2.3.4', normalizer: 'sarif' },
      },
    },
    versions: { semgrep: '1.2.3', gitleaks: '2.3.4' },
    snapshot: {
      tenantId: TENANT_ID,
      reviewRunId: options.reviewRunId,
      headSha: HEAD_SHA,
      snapshotId: options.snapshotId,
      contentHash: BLOB_HASH,
    },
    repositoryIdentity: {
      baseRepositoryId: BASE_REPO_ID,
      headRepositoryId: options.headRepositoryId,
    },
    repositoryConfigRef: SHARED_REF,
    ...(options.platformConfigRef === undefined
      ? {}
      : { platformConfigRef: options.platformConfigRef }),
    bindings: {
      semgrep: { ...baseBinding, artifactId: options.semgrepArtifactId },
      gitleaks: { ...baseBinding, artifactId: options.gitleaksArtifactId },
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
  };
}

function createHarness() {
  const store = new MemoryToolResultStore(1024 * 1024);
  const executeCalls: Array<{
    toolId: string;
    source: ConfigSource;
    configurationRef: string;
    configDigest: string;
  }> = [];
  const ingested: IngestInput[] = [];

  const underlyingExecute = vi.fn(async (input: ThreatExecution, _signal?: AbortSignal) => {
    const entry =
      SYNTHETIC_CATALOGS[input.configuration.source][input.configuration.configurationRef];
    if (!entry) {
      return { status: 'failed' as const };
    }
    executeCalls.push({
      toolId: input.toolId,
      source: input.configuration.source,
      configurationRef: input.configuration.configurationRef,
      configDigest: entry.digest,
    });
    return {
      status: 'succeeded' as const,
      report: makeSarif(input.toolId, input.version, input.configuration.source),
    };
  });

  const resolveDigests = vi.fn((input: ToolPackExecution) => {
    const configuration = getConfiguration(input);
    const entry = SYNTHETIC_CATALOGS[configuration.source][configuration.configurationRef];
    if (!entry) {
      throw new Error(
        `Missing configuration "${configuration.configurationRef}" in ${configuration.source} namespace`,
      );
    }
    return {
      configDigest: entry.digest,
      blobDigest: input.snapshot.contentHash,
    };
  });

  const cachedExecute = createCachedToolPackExecutor({
    store,
    resolveDigests,
    execute: (input, signal) => underlyingExecute(input as ThreatExecution, signal),
  });

  const ingest = vi.fn(async (input: IngestInput) => {
    ingested.push(input);
    return normalizeSarif(input.sarif!, input.provenance) as never;
  });

  const ports: ThreatPackPorts = {
    execute: cachedExecute,
    ingest,
  };

  return { store, executeCalls, underlyingExecute, resolveDigests, ingested, ingest, ports };
}

describe('fork cache configuration isolation', () => {
  it('isolates cached reports by namespace digest and re-ingests hits under fresh bindings', async () => {
    expect(SYNTHETIC_CATALOGS.repository[SHARED_REF]!.digest).not.toBe(
      SYNTHETIC_CATALOGS.platform[SHARED_REF]!.digest,
    );

    const h = createHarness();

    // 1. Warm cache on a same-repository run using the shared textual reference.
    const sameRepoRequest = makeRequest({
      headRepositoryId: BASE_REPO_ID,
      reviewRunId: '22222222-2222-2222-2222-222222222221',
      snapshotId: '44444444-4444-4444-4444-444444444441',
      semgrepArtifactId: '33333333-3333-3333-3333-333333333331',
      gitleaksArtifactId: '55555555-5555-5555-5555-555555555551',
      platformConfigRef: SHARED_REF,
    });
    const sameRepoResult = await runThreatPack(sameRepoRequest, h.ports);
    expect(sameRepoResult.status).toBe('complete');
    if (sameRepoResult.status !== 'complete') throw new Error('expected complete');
    expect(sameRepoResult.configuration).toEqual({
      source: 'repository',
      configurationRef: SHARED_REF,
    });
    expect(h.executeCalls).toEqual([
      {
        toolId: 'semgrep',
        source: 'repository',
        configurationRef: SHARED_REF,
        configDigest: SYNTHETIC_CATALOGS.repository[SHARED_REF]!.digest,
      },
      {
        toolId: 'gitleaks',
        source: 'repository',
        configurationRef: SHARED_REF,
        configDigest: SYNTHETIC_CATALOGS.repository[SHARED_REF]!.digest,
      },
    ]);
    expect(sameRepoResult.reports.semgrep.evidence).toMatchObject({
      source: 'static_tool',
      results: [{ ruleId: 'repository-semgrep-rule' }],
    });
    expect(sameRepoResult.reports.gitleaks.evidence).toMatchObject({
      source: 'static_tool',
      results: [{ ruleId: 'repository-gitleaks-rule' }],
    });
    expect(h.store.metrics('semgrep')).toEqual({ hits: 0, misses: 1, evictions: 0 });
    expect(h.store.metrics('gitleaks')).toEqual({ hits: 0, misses: 1, evictions: 0 });

    // 2. Process identical blob bytes from a fork in the same tenant.
    const forkRequest = makeRequest({
      headRepositoryId: FORK_REPO_ID,
      reviewRunId: '22222222-2222-2222-2222-222222222222',
      snapshotId: '44444444-4444-4444-4444-444444444442',
      semgrepArtifactId: '33333333-3333-3333-3333-333333333332',
      gitleaksArtifactId: '55555555-5555-5555-5555-555555555552',
      platformConfigRef: SHARED_REF,
    });
    const forkResult = await runThreatPack(forkRequest, h.ports);
    expect(forkResult.status).toBe('complete');
    if (forkResult.status !== 'complete') throw new Error('expected complete');
    expect(forkResult.configuration).toEqual({
      source: 'platform',
      configurationRef: SHARED_REF,
    });
    expect(h.underlyingExecute).toHaveBeenCalledTimes(4);
    expect(h.executeCalls.slice(2)).toEqual([
      {
        toolId: 'semgrep',
        source: 'platform',
        configurationRef: SHARED_REF,
        configDigest: SYNTHETIC_CATALOGS.platform[SHARED_REF]!.digest,
      },
      {
        toolId: 'gitleaks',
        source: 'platform',
        configurationRef: SHARED_REF,
        configDigest: SYNTHETIC_CATALOGS.platform[SHARED_REF]!.digest,
      },
    ]);
    expect(forkResult.reports.semgrep.evidence).toMatchObject({
      source: 'static_tool',
      results: [{ ruleId: 'platform-semgrep-rule' }],
    });
    expect(forkResult.reports.gitleaks.evidence).toMatchObject({
      source: 'static_tool',
      results: [{ ruleId: 'platform-gitleaks-rule' }],
    });
    expect(h.store.metrics('semgrep')).toEqual({ hits: 0, misses: 2, evictions: 0 });
    expect(h.store.metrics('gitleaks')).toEqual({ hits: 0, misses: 2, evictions: 0 });

    // 3. Repeat the fork with fresh artifact bindings and verify cache hits still ingest.
    const forkRepeatRequest = makeRequest({
      headRepositoryId: FORK_REPO_ID,
      reviewRunId: '22222222-2222-2222-2222-222222222223',
      snapshotId: '44444444-4444-4444-4444-444444444443',
      semgrepArtifactId: '33333333-3333-3333-3333-333333333333',
      gitleaksArtifactId: '55555555-5555-5555-5555-555555555553',
      platformConfigRef: SHARED_REF,
    });
    const forkRepeatResult = await runThreatPack(forkRepeatRequest, h.ports);
    expect(forkRepeatResult.status).toBe('complete');
    if (forkRepeatResult.status !== 'complete') throw new Error('expected complete');
    expect(forkRepeatResult.configuration).toEqual({
      source: 'platform',
      configurationRef: SHARED_REF,
    });
    // Both tools hit the platform cache entries; no additional execution occurred.
    expect(h.underlyingExecute).toHaveBeenCalledTimes(4);
    expect(h.store.metrics('semgrep')).toEqual({ hits: 1, misses: 2, evictions: 0 });
    expect(h.store.metrics('gitleaks')).toEqual({ hits: 1, misses: 2, evictions: 0 });
    expect(forkRepeatResult.reports.semgrep.evidence).toMatchObject({
      source: 'static_tool',
      results: [{ ruleId: 'platform-semgrep-rule' }],
    });
    expect(forkRepeatResult.reports.gitleaks.evidence).toMatchObject({
      source: 'static_tool',
      results: [{ ruleId: 'platform-gitleaks-rule' }],
    });
    // All 6 runs invoked ingestion, and the last 2 carry the fresh fork bindings.
    expect(h.ingest).toHaveBeenCalledTimes(6);
    expect(h.ingested.slice(4).map((item) => item.binding)).toEqual([
      forkRepeatRequest.bindings.semgrep,
      forkRepeatRequest.bindings.gitleaks,
    ]);
    expect(h.ingested.slice(4).map((item) => item.toolPack)).toEqual([
      {
        toolId: 'semgrep',
        version: '1.2.3',
        normalizer: 'sarif',
        configurationRef: SHARED_REF,
        snapshot: forkRepeatRequest.snapshot,
      },
      {
        toolId: 'gitleaks',
        version: '2.3.4',
        normalizer: 'sarif',
        configurationRef: SHARED_REF,
        snapshot: forkRepeatRequest.snapshot,
      },
    ]);
  });

  it('rejects a fork run with missing platform configuration before any executor call', async () => {
    for (const platformConfigRef of [undefined, ''] as const) {
      const h = createHarness();
      const request = makeRequest({
        headRepositoryId: FORK_REPO_ID,
        reviewRunId: '22222222-2222-2222-2222-222222222224',
        snapshotId: '44444444-4444-4444-4444-444444444444',
        semgrepArtifactId: '33333333-3333-3333-3333-333333333334',
        gitleaksArtifactId: '55555555-5555-5555-5555-555555555554',
        ...(platformConfigRef === undefined ? {} : { platformConfigRef }),
      });

      const result = await runThreatPack(request, h.ports);
      expect(result).toEqual({
        status: 'unavailable',
        reason: 'platform_config_unavailable',
      });
      expect(h.resolveDigests).not.toHaveBeenCalled();
      expect(h.underlyingExecute).not.toHaveBeenCalled();
      expect(h.ingest).not.toHaveBeenCalled();
      expect(h.store.bytesUsed).toBe(0);
    }
  });
});
