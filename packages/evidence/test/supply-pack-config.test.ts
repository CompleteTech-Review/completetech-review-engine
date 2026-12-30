import { describe, expect, it, vi } from 'vitest';
import { runSupplyPackReportsWithConfigSource } from '../src/supply-pack-config.js';
import { normalizeSarif } from '../src/sarif.js';
import type { SupplyPackConfigPorts, SupplyPackConfigRequest } from '../src/supply-pack-config.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

const binding = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  artifactId: '33333333-3333-3333-3333-333333333333',
  headSha: 'a'.repeat(40),
};
const snapshot = {
  ...binding,
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};
function setup() {
  const request: SupplyPackConfigRequest = {
    pack: {
      schemaVersion: 1 as const,
      tools: {
        'osv-scanner': { version: '1.2.3', normalizer: 'sarif' as const },
        'trivy-filesystem': { version: '2.3.4', normalizer: 'sarif' as const },
      },
    },
    snapshot,
    repositoryIdentity: { baseRepositoryId: '10', headRepositoryId: '20' },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
    tools: [
      {
        toolId: 'osv-scanner',
        version: '1.2.3',
        repositoryConfigRef: 'shared',
        platformConfigRef: 'shared',
        binding,
      },
      {
        toolId: 'trivy-filesystem',
        version: '2.3.4',
        platformConfigRef: 'platform-v2',
        binding: { ...binding, artifactId: '55555555-5555-5555-5555-555555555555' },
      },
    ],
  };
  const execute = vi.fn<SupplyPackConfigPorts['execute']>(async (input) => ({
    status: 'succeeded',
    report: Buffer.from(
      JSON.stringify({
        version: '2.1.0',
        runs: [{ tool: { driver: { name: input.toolId, version: input.version } }, results: [] }],
      }),
    ),
  }));
  const ingest = vi.fn<ToolPackPorts['ingest']>(
    async (input) => normalizeSarif(input.sarif!, input.provenance) as never,
  );
  return { request, execute, ingest };
}

describe('SupplyShield configuration source composition', () => {
  it('uses platform references for a fork, preserving colliding refs as distinct namespaces, pins and bindings', async () => {
    const s = setup();
    const result = await runSupplyPackReportsWithConfigSource(s.request, s);
    expect(result.status).toBe('complete');
    expect(s.execute.mock.calls.map(([input]) => input.configuration)).toEqual([
      { source: 'platform', configurationRef: 'shared' },
      { source: 'platform', configurationRef: 'platform-v2' },
    ]);
    if (result.status !== 'complete') throw new Error('expected complete');
    expect(result.outcomes.map(({ configuration }) => configuration)).toEqual([
      { source: 'platform', configurationRef: 'shared' },
      { source: 'platform', configurationRef: 'platform-v2' },
    ]);
    expect(result.outcomes.map((outcome) => outcome.status)).toEqual(['succeeded', 'succeeded']);
    expect(s.execute.mock.calls.map(([input]) => input.version)).toEqual(['1.2.3', '2.3.4']);
    expect(s.ingest.mock.calls.map(([input]) => input.binding.artifactId)).toEqual([
      binding.artifactId,
      '55555555-5555-5555-5555-555555555555',
    ]);
  });
  it('selects repository refs on same repository and preflights every selection before effects', async () => {
    const s = setup();
    const same = await runSupplyPackReportsWithConfigSource(
      { ...s.request, repositoryIdentity: { baseRepositoryId: '10', headRepositoryId: '10' } },
      s,
    );
    expect(same.status).toBe('complete');
    if (same.status !== 'complete') throw new Error('expected complete');
    expect(same.outcomes[0]).toMatchObject({
      configuration: { source: 'repository', configurationRef: 'shared' },
    });
    const bad = setup();
    const { platformConfigRef: _platformConfigRef, ...withoutPlatform } = bad.request.tools[1]!;
    const badRequest = {
      ...bad.request,
      tools: [bad.request.tools[0]!, withoutPlatform],
    };
    expect(await runSupplyPackReportsWithConfigSource(badRequest, bad)).toEqual({
      status: 'unavailable',
      reason: 'platform_config_unavailable',
    });
    expect(bad.execute).not.toHaveBeenCalled();
    expect(bad.ingest).not.toHaveBeenCalled();
  });
  it('rejects unknown repository identity before execution', async () => {
    const s = setup();
    expect(
      await runSupplyPackReportsWithConfigSource(
        { ...s.request, repositoryIdentity: { headRepositoryId: '20' } },
        s,
      ),
    ).toEqual({
      status: 'unavailable',
      reason: 'repository_identity_unknown',
    });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });
});
