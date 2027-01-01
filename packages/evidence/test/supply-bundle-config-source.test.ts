import { describe, expect, it, vi } from 'vitest';
import { normalizeSarif } from '../src/sarif.js';
import {
  runSupplySnapshotBundleWithConfigSource,
  type SupplySnapshotBundleConfigPorts,
  type SupplySnapshotBundleConfigRequest,
} from '../src/supply-bundle-config-source.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

const snapshot = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  headSha: 'a'.repeat(40),
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};
const binding = {
  tenantId: snapshot.tenantId,
  reviewRunId: snapshot.reviewRunId,
  headSha: snapshot.headSha,
};

function setup() {
  const request: SupplySnapshotBundleConfigRequest = {
    repositoryIdentity: { baseRepositoryId: '10', headRepositoryId: '20' },
    reports: {
      pack: {
        schemaVersion: 1 as const,
        tools: {
          'osv-scanner': { version: '1.2.3', normalizer: 'sarif' as const },
          'trivy-filesystem': { version: '4.5.6', normalizer: 'sarif' as const },
        },
      },
      snapshot: { ...snapshot },
      expiresAt: '2030-01-01T00:00:00.000Z',
      changedFiles: [],
      tools: [
        {
          toolId: 'osv-scanner',
          version: '1.2.3',
          repositoryConfigRef: 'shared',
          platformConfigRef: 'shared',
          binding: { ...binding, artifactId: '33333333-3333-3333-3333-333333333333' },
        },
        {
          toolId: 'trivy-filesystem',
          version: '4.5.6',
          platformConfigRef: 'trivy-platform',
          binding: { ...binding, artifactId: '55555555-5555-5555-5555-555555555555' },
        },
      ],
    },
    sbom: {
      binding: { ...binding, artifactId: '66666666-6666-6666-6666-666666666666' },
      snapshot: { ...snapshot },
      tool: 'syft' as const,
      version: '1.2.3',
      repositoryConfigRef: 'shared',
      platformConfigRef: 'shared',
    },
  };
  const executeReports = vi.fn<SupplySnapshotBundleConfigPorts['reports']['execute']>(
    async (input) => ({
      status: 'succeeded',
      report: Buffer.from(
        JSON.stringify({
          version: '2.1.0',
          runs: [{ tool: { driver: { name: input.toolId, version: input.version } }, results: [] }],
        }),
      ),
    }),
  );
  const ingestReports = vi.fn<ToolPackPorts['ingest']>(
    async (input) => normalizeSarif(input.sarif!, input.provenance) as never,
  );
  const executeSbom = vi.fn<SupplySnapshotBundleConfigPorts['sbom']['execute']>(async (input) => ({
    status: 'succeeded',
    identity: input.identity,
    bytes: Buffer.from('synthetic sbom contents'),
  }));
  const storeSbom = vi.fn<SupplySnapshotBundleConfigPorts['sbom']['store']>(async (input) => ({
    status: 'stored',
    identity: input.identity,
    sha256: input.sha256,
    byteLength: input.bytes.byteLength,
  }));
  const ports: SupplySnapshotBundleConfigPorts = {
    reports: { execute: executeReports, ingest: ingestReports },
    sbom: { execute: executeSbom, store: storeSbom },
  };
  return { request, ports, executeReports, ingestReports, executeSbom, storeSbom };
}

describe('SupplyShield snapshot bundle configuration source', () => {
  it('selects platform namespace on a fork for every report tool and Syft even when opaque refs collide', async () => {
    const s = setup();
    const result = await runSupplySnapshotBundleWithConfigSource(s.request, s.ports);

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') throw new Error('expected complete');

    expect(s.executeReports.mock.calls.map(([input]) => input.configuration)).toEqual([
      { source: 'platform', configurationRef: 'shared' },
      { source: 'platform', configurationRef: 'trivy-platform' },
    ]);
    expect(s.executeSbom.mock.calls.map(([input]) => input.configuration)).toEqual([
      { source: 'platform', configurationRef: 'shared' },
    ]);

    expect(
      result.reports.map((item) => ({ status: item.status, configuration: item.configuration })),
    ).toEqual([
      { status: 'succeeded', configuration: { source: 'platform', configurationRef: 'shared' } },
      {
        status: 'succeeded',
        configuration: { source: 'platform', configurationRef: 'trivy-platform' },
      },
    ]);
    expect(result.sbom).toMatchObject({
      status: 'stored',
      configuration: { source: 'platform', configurationRef: 'shared' },
      receipt: { status: 'stored', identity: { tool: 'syft', configurationRef: 'shared' } },
    });
    expect(JSON.stringify(result)).not.toContain('synthetic sbom contents');
    expect(Object.isFrozen(result.sbom.configuration)).toBe(true);
    expect(Object.isFrozen(result.reports[0]!.configuration)).toBe(true);
  });

  it('selects repository namespace on same-repository snapshots and falls back to platform when absent', async () => {
    const s = setup();
    const sameRequest: SupplySnapshotBundleConfigRequest = {
      ...s.request,
      repositoryIdentity: { baseRepositoryId: '10', headRepositoryId: '10' },
    };
    const result = await runSupplySnapshotBundleWithConfigSource(sameRequest, s.ports);

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') throw new Error('expected complete');

    expect(s.executeReports.mock.calls.map(([input]) => input.configuration)).toEqual([
      { source: 'repository', configurationRef: 'shared' },
      { source: 'platform', configurationRef: 'trivy-platform' },
    ]);
    expect(s.executeSbom.mock.calls.map(([input]) => input.configuration)).toEqual([
      { source: 'repository', configurationRef: 'shared' },
    ]);
    expect(result.reports.map((item) => item.configuration)).toEqual([
      { source: 'repository', configurationRef: 'shared' },
      { source: 'platform', configurationRef: 'trivy-platform' },
    ]);
    expect(result.sbom.configuration).toEqual({
      source: 'repository',
      configurationRef: 'shared',
    });
  });

  it('prevents all dispatch when platform configuration is missing for a report tool on a fork', async () => {
    const s = setup();
    const { platformConfigRef: _omitted, ...withoutPlatform } = s.request.reports.tools[1]!;
    const badRequest: SupplySnapshotBundleConfigRequest = {
      ...s.request,
      reports: {
        ...s.request.reports,
        tools: [s.request.reports.tools[0]!, withoutPlatform],
      },
    };
    const result = await runSupplySnapshotBundleWithConfigSource(badRequest, s.ports);
    expect(result).toEqual({ status: 'unavailable', reason: 'platform_config_unavailable' });
    expect(s.executeReports).not.toHaveBeenCalled();
    expect(s.ingestReports).not.toHaveBeenCalled();
    expect(s.executeSbom).not.toHaveBeenCalled();
    expect(s.storeSbom).not.toHaveBeenCalled();
  });

  it('prevents all dispatch when Syft platform configuration is unavailable on a fork', async () => {
    const s = setup();
    const { platformConfigRef: _omitted, ...sbomWithoutPlatform } = s.request.sbom;
    const badRequest: SupplySnapshotBundleConfigRequest = {
      ...s.request,
      sbom: sbomWithoutPlatform,
    };
    const result = await runSupplySnapshotBundleWithConfigSource(badRequest, s.ports);
    expect(result).toEqual({ status: 'unavailable', reason: 'platform_config_unavailable' });
    expect(s.executeReports).not.toHaveBeenCalled();
    expect(s.ingestReports).not.toHaveBeenCalled();
    expect(s.executeSbom).not.toHaveBeenCalled();
    expect(s.storeSbom).not.toHaveBeenCalled();
  });

  it('prevents all dispatch when repository identity is unknown or Syft repository config is invalid', async () => {
    const unknown = setup();
    const unknownResult = await runSupplySnapshotBundleWithConfigSource(
      { ...unknown.request, repositoryIdentity: { headRepositoryId: '20' } },
      unknown.ports,
    );
    expect(unknownResult).toEqual({
      status: 'unavailable',
      reason: 'repository_identity_unknown',
    });
    expect(unknown.executeReports).not.toHaveBeenCalled();
    expect(unknown.ingestReports).not.toHaveBeenCalled();
    expect(unknown.executeSbom).not.toHaveBeenCalled();
    expect(unknown.storeSbom).not.toHaveBeenCalled();

    const invalidSyft = setup();
    const invalidResult = await runSupplySnapshotBundleWithConfigSource(
      {
        ...invalidSyft.request,
        repositoryIdentity: { baseRepositoryId: '10', headRepositoryId: '10' },
        sbom: { ...invalidSyft.request.sbom, repositoryConfigRef: '../bad-ref' },
      },
      invalidSyft.ports,
    );
    expect(invalidResult).toEqual({
      status: 'unavailable',
      reason: 'repository_config_invalid',
    });
    expect(invalidSyft.executeReports).not.toHaveBeenCalled();
    expect(invalidSyft.ingestReports).not.toHaveBeenCalled();
    expect(invalidSyft.executeSbom).not.toHaveBeenCalled();
    expect(invalidSyft.storeSbom).not.toHaveBeenCalled();
  });

  it('preserves snapshot and artifact ID validation before any executor runs', async () => {
    const swapped = setup();
    const swappedRequest: SupplySnapshotBundleConfigRequest = {
      ...swapped.request,
      sbom: {
        ...swapped.request.sbom,
        snapshot: {
          ...swapped.request.sbom.snapshot,
          snapshotId: '77777777-7777-7777-7777-777777777777',
        },
      },
    };
    await expect(
      runSupplySnapshotBundleWithConfigSource(swappedRequest, swapped.ports),
    ).rejects.toMatchObject({ reason: 'invalid_request' });
    expect(swapped.executeReports).not.toHaveBeenCalled();
    expect(swapped.executeSbom).not.toHaveBeenCalled();

    const reused = setup();
    const reusedRequest: SupplySnapshotBundleConfigRequest = {
      ...reused.request,
      sbom: {
        ...reused.request.sbom,
        binding: {
          ...reused.request.sbom.binding,
          artifactId: reused.request.reports.tools[0]!.binding.artifactId,
        },
      },
    };
    await expect(
      runSupplySnapshotBundleWithConfigSource(reusedRequest, reused.ports),
    ).rejects.toMatchObject({ reason: 'invalid_request' });
    expect(reused.executeReports).not.toHaveBeenCalled();
    expect(reused.executeSbom).not.toHaveBeenCalled();
  });

  it('preserves sibling report and SBOM outcomes and selections when one report fails', async () => {
    const s = setup();
    s.executeReports.mockImplementation(async (input) =>
      input.toolId === 'osv-scanner'
        ? { status: 'succeeded', report: new Uint8Array() }
        : {
            status: 'succeeded',
            report: Buffer.from(
              JSON.stringify({
                version: '2.1.0',
                runs: [
                  { tool: { driver: { name: input.toolId, version: input.version } }, results: [] },
                ],
              }),
            ),
          },
    );
    const result = await runSupplySnapshotBundleWithConfigSource(s.request, s.ports);

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') throw new Error('expected complete');

    expect(result.reports).toMatchObject([
      {
        toolId: 'osv-scanner',
        status: 'failed',
        reason: 'invalid_report',
        configuration: { source: 'platform', configurationRef: 'shared' },
      },
      {
        toolId: 'trivy-filesystem',
        status: 'succeeded',
        configuration: { source: 'platform', configurationRef: 'trivy-platform' },
      },
    ]);
    expect(result.sbom).toMatchObject({
      status: 'stored',
      configuration: { source: 'platform', configurationRef: 'shared' },
      receipt: { status: 'stored' },
    });
  });

  it('cancels before dispatch without side effects while preserving selected configurations', async () => {
    const s = setup();
    const controller = new AbortController();
    controller.abort();
    const result = await runSupplySnapshotBundleWithConfigSource(
      s.request,
      s.ports,
      controller.signal,
    );

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') throw new Error('expected complete');

    expect(result.reports).toMatchObject([
      {
        toolId: 'osv-scanner',
        status: 'failed',
        reason: 'cancelled',
        configuration: { source: 'platform', configurationRef: 'shared' },
      },
      {
        toolId: 'trivy-filesystem',
        status: 'failed',
        reason: 'cancelled',
        configuration: { source: 'platform', configurationRef: 'trivy-platform' },
      },
    ]);
    expect(result.sbom).toEqual({
      status: 'failed',
      reason: 'cancelled',
      configuration: { source: 'platform', configurationRef: 'shared' },
    });
    expect(s.executeReports).not.toHaveBeenCalled();
    expect(s.ingestReports).not.toHaveBeenCalled();
    expect(s.executeSbom).not.toHaveBeenCalled();
    expect(s.storeSbom).not.toHaveBeenCalled();
  });
});
