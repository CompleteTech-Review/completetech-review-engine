import { describe, expect, it, vi } from 'vitest';
import { runSupplySnapshotBundle, type SupplySnapshotBundlePorts } from '../src/supply-snapshot.js';
import { normalizeSarif } from '../src/sarif.js';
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
  const request = {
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
          configurationRef: 'osv-config',
          binding: { ...binding, artifactId: '33333333-3333-3333-3333-333333333333' },
        },
        {
          toolId: 'trivy-filesystem',
          version: '4.5.6',
          configurationRef: 'trivy-config',
          binding: { ...binding, artifactId: '55555555-5555-5555-5555-555555555555' },
        },
      ],
    },
    sbom: {
      binding: { ...binding, artifactId: '66666666-6666-6666-6666-666666666666' },
      snapshot: { ...snapshot },
      tool: 'syft' as const,
      version: '1.2.3',
      configurationRef: 'syft-config',
    },
  };
  const execute = vi.fn<ToolPackPorts['execute']>(async (input) => ({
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
  const executeSbom = vi.fn<SupplySnapshotBundlePorts['sbom']['execute']>(async (input) => ({
    status: 'succeeded',
    identity: input.identity,
    bytes: Buffer.from('synthetic sbom contents'),
  }));
  const storeSbom = vi.fn<SupplySnapshotBundlePorts['sbom']['store']>(async (input) => ({
    status: 'stored',
    identity: input.identity,
    sha256: input.sha256,
    byteLength: input.bytes.byteLength,
  }));
  return {
    request,
    ports: { reports: { execute, ingest }, sbom: { execute: executeSbom, store: storeSbom } },
    execute,
    ingest,
    executeSbom,
    storeSbom,
  };
}

describe('SupplyShield snapshot bundle', () => {
  it('runs synthetic scanner reports and stores opaque SBOM with separated outcomes', async () => {
    const s = setup();
    const result = await runSupplySnapshotBundle(s.request, s.ports);
    expect(result.reports.map((item) => item.status)).toEqual(['succeeded', 'succeeded']);
    expect(result.sbom).toMatchObject({ status: 'stored', receipt: { status: 'stored' } });
    expect(JSON.stringify(result)).not.toContain('synthetic sbom contents');
  });

  it('rejects a swapped snapshot before either path starts', async () => {
    const s = setup();
    s.request.sbom.snapshot.snapshotId = '77777777-7777-7777-7777-777777777777';
    await expect(runSupplySnapshotBundle(s.request, s.ports)).rejects.toMatchObject({
      reason: 'invalid_request',
    });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.executeSbom).not.toHaveBeenCalled();
  });

  it('rejects artifact ID reuse across scanner and SBOM paths before either starts', async () => {
    const s = setup();
    s.request.sbom.binding.artifactId = s.request.reports.tools[0]!.binding.artifactId;
    await expect(runSupplySnapshotBundle(s.request, s.ports)).rejects.toMatchObject({
      reason: 'invalid_request',
    });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.executeSbom).not.toHaveBeenCalled();
  });

  it('rejects a scanner version mismatch before either path starts', async () => {
    const s = setup();
    s.request.reports.tools[0]!.version = '9.9.9';
    await expect(runSupplySnapshotBundle(s.request, s.ports)).rejects.toMatchObject({
      reason: 'invalid_request',
    });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.executeSbom).not.toHaveBeenCalled();
    expect(s.storeSbom).not.toHaveBeenCalled();
  });

  it('returns explicit partial outcomes and hides storage errors and invalid report bytes', async () => {
    const s = setup();
    s.execute.mockImplementation(async (input) =>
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
    s.storeSbom.mockRejectedValue(new Error('private storage detail'));
    const result = await runSupplySnapshotBundle(s.request, s.ports);
    expect(result.reports).toMatchObject([
      { toolId: 'osv-scanner', status: 'failed', reason: 'invalid_report' },
      { toolId: 'trivy-filesystem', status: 'succeeded' },
    ]);
    expect(result.sbom).toEqual({ status: 'failed', reason: 'storage_unavailable' });
    expect(JSON.stringify(result)).not.toContain('private storage detail');
  });

  it('cancels before dispatch without side effects', async () => {
    const s = setup();
    const controller = new AbortController();
    controller.abort();
    const result = await runSupplySnapshotBundle(s.request, s.ports, controller.signal);
    expect(
      result.reports.every((item) => item.status === 'failed' && item.reason === 'cancelled'),
    ).toBe(true);
    expect(result.sbom).toEqual({ status: 'failed', reason: 'cancelled' });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.executeSbom).not.toHaveBeenCalled();
  });
});
