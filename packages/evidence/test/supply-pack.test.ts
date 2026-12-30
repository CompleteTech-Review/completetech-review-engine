import { describe, expect, it, vi } from 'vitest';
import { runSupplyPackReports } from '../src/supply-pack.js';
import { normalizeSarif } from '../src/sarif.js';
import { EvidenceRuntimeError } from '../src/runtime.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

const baseBinding = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  artifactId: '33333333-3333-3333-3333-333333333333',
  headSha: 'a'.repeat(40),
};
const snapshot = {
  tenantId: baseBinding.tenantId,
  reviewRunId: baseBinding.reviewRunId,
  headSha: baseBinding.headSha,
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};
const ids = ['osv-scanner', 'trivy-filesystem'] as const;

function setup() {
  const request = {
    pack: {
      schemaVersion: 1 as const,
      tools: Object.fromEntries(
        ids.map((id) => [id, { version: '1.2.3', normalizer: 'sarif' as const }]),
      ),
    },
    snapshot: { ...snapshot },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
    tools: ids.map((toolId, i) => ({
      toolId,
      version: '1.2.3',
      configurationRef: `supply-config-${i + 1}`,
      binding: {
        ...baseBinding,
        artifactId:
          `${i + 3}`.repeat(8) +
          '-' +
          `${i + 3}`.repeat(4) +
          '-' +
          `${i + 3}`.repeat(4) +
          '-' +
          `${i + 3}`.repeat(4) +
          '-' +
          `${i + 3}`.repeat(12),
      },
    })),
  };
  const execute = vi.fn<ToolPackPorts['execute']>(async (input) => ({
    status: 'succeeded',
    report: Buffer.from(
      JSON.stringify({
        version: '2.1.0',
        runs: [
          {
            tool: { driver: { name: input.toolId, version: input.version } },
            results: [
              {
                ruleId: 'GHSA-example-0001',
                level: 'warning',
                message: { text: 'vulnerable dependency' },
                locations: [
                  {
                    physicalLocation: {
                      artifactLocation: { uri: 'package-lock.json' },
                      region: { startLine: 1 },
                    },
                  },
                ],
              },
            ],
          },
        ],
      }),
    ),
  }));
  const ingest = vi.fn<ToolPackPorts['ingest']>(
    async (input) => normalizeSarif(input.sarif!, input.provenance) as never,
  );
  return { request, execute, ingest };
}

describe('SupplyShield offline reports', () => {
  it('returns receipts and tier-zero static_tool evidence for each declared tool', async () => {
    const s = setup();
    const results = await runSupplyPackReports(s.request, s);
    expect(results).toHaveLength(2);
    results.forEach((result, i) =>
      expect(result).toMatchObject({
        toolId: ids[i],
        status: 'succeeded',
        receipt: {
          toolId: ids[i],
          version: '1.2.3',
          normalizer: 'sarif',
          configurationRef: `supply-config-${i + 1}`,
          snapshot,
        },
        evidence: {
          source: 'static_tool',
          evidenceLevel: 'static_tool',
          tier: 0,
          tool: { name: ids[i], version: '1.2.3' },
          results: [{ path: 'package-lock.json', ruleId: 'GHSA-example-0001' }],
        },
      }),
    );
    expect(s.ingest.mock.calls.map(([input]) => input.provenance)).toEqual([
      { toolName: 'osv-scanner', toolVersion: '1.2.3', tier: 0 },
      { toolName: 'trivy-filesystem', toolVersion: '1.2.3', tier: 0 },
    ]);
  });

  it('rejects unknown tools, syft, empty, sparse and duplicate selections before execution', async () => {
    const s = setup();
    for (const tools of [
      [{ ...s.request.tools[0]!, toolId: 'syft' }],
      [{ ...s.request.tools[0]!, toolId: 'dependency-review-api' }],
      [{ ...s.request.tools[0]!, toolId: 'other' }],
      [s.request.tools[0]!, s.request.tools[0]!],
      [],
    ]) {
      await expect(runSupplyPackReports({ ...s.request, tools }, s)).rejects.toMatchObject({
        reason: 'invalid',
      });
    }
    delete s.request.tools[1];
    await expect(runSupplyPackReports(s.request, s)).rejects.toMatchObject({ reason: 'invalid' });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });

  it('rejects duplicate artifact IDs before execution', async () => {
    const s = setup();
    s.request.tools[1]!.binding.artifactId = s.request.tools[0]!.binding.artifactId;
    await expect(runSupplyPackReports(s.request, s)).rejects.toMatchObject({ reason: 'invalid' });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });

  it('rejects mismatched heads, tenants, runs and invalid snapshot fields before execution', async () => {
    const s = setup();
    await expect(
      runSupplyPackReports(
        {
          ...s.request,
          tools: [
            s.request.tools[0]!,
            {
              ...s.request.tools[1]!,
              binding: { ...s.request.tools[1]!.binding, headSha: 'c'.repeat(40) },
            },
          ],
        },
        s,
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });
    await expect(
      runSupplyPackReports(
        {
          ...s.request,
          tools: [
            s.request.tools[0]!,
            {
              ...s.request.tools[1]!,
              binding: {
                ...s.request.tools[1]!.binding,
                tenantId: '99999999-9999-9999-9999-999999999999',
              },
            },
          ],
        },
        s,
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });
    await expect(
      runSupplyPackReports(
        {
          ...s.request,
          tools: [
            s.request.tools[0]!,
            {
              ...s.request.tools[1]!,
              binding: {
                ...s.request.tools[1]!.binding,
                reviewRunId: '99999999-9999-9999-9999-999999999999',
              },
            },
          ],
        },
        s,
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });
    await expect(
      runSupplyPackReports({ ...s.request, snapshot: { ...snapshot, contentHash: 'invalid' } }, s),
    ).rejects.toMatchObject({ reason: 'invalid' });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });

  it('rejects wrong versions, missing declarations, non-SARIF normalizers and bad config refs before execution', async () => {
    const s = setup();
    await expect(
      runSupplyPackReports(
        {
          ...s.request,
          tools: [s.request.tools[0]!, { ...s.request.tools[1]!, version: '9.9.9' }],
        },
        s,
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });

    const missingPack = {
      schemaVersion: 1 as const,
      tools: { 'osv-scanner': { version: '1.2.3', normalizer: 'sarif' as const } },
    };
    await expect(
      runSupplyPackReports({ ...s.request, pack: missingPack }, s),
    ).rejects.toMatchObject({ reason: 'invalid' });

    const nonSarifPack = {
      schemaVersion: 1 as const,
      tools: {
        'osv-scanner': { version: '1.2.3', normalizer: 'sarif' as const },
        'trivy-filesystem': { version: '1.2.3', normalizer: 'junit' as const },
      },
    };
    await expect(
      runSupplyPackReports({ ...s.request, pack: nonSarifPack }, s),
    ).rejects.toMatchObject({ reason: 'invalid' });

    await expect(
      runSupplyPackReports(
        {
          ...s.request,
          tools: [s.request.tools[0]!, { ...s.request.tools[1]!, configurationRef: '../bad ref' }],
        },
        s,
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });

    await expect(
      runSupplyPackReports(
        {
          ...s.request,
          tools: [s.request.tools[0]!, { ...s.request.tools[1]!, version: '1.2.3-rc.1' }],
        },
        s,
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });

    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });

  it('reports invalid changed lines for every tool before dispatch', async () => {
    const s = setup();
    for (const changedFiles of [
      [{ path: './package-lock.json', lines: [] }],
      [{ path: 'package-lock.json', lines: [{ start: 2, end: 1 }] }],
    ]) {
      const results = await runSupplyPackReports({ ...s.request, changedFiles }, s);
      expect(results).toEqual(
        ids.map((toolId) => ({ toolId, status: 'failed', reason: 'invalid' })),
      );
    }
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });

  it('reports separate outcomes when one report is missing or invalid so it cannot look clean', async () => {
    const s = setup();
    const original = s.execute.getMockImplementation()!;
    s.execute.mockImplementation(async (input, signal) =>
      input.toolId === 'osv-scanner'
        ? { status: 'succeeded', report: new Uint8Array() }
        : original(input, signal),
    );
    const missingResults = await runSupplyPackReports(s.request, s);
    expect(missingResults).toMatchObject([
      { toolId: 'osv-scanner', status: 'failed', reason: 'invalid_report' },
      { toolId: 'trivy-filesystem', status: 'succeeded', receipt: { toolId: 'trivy-filesystem' } },
    ]);

    s.execute.mockImplementation(async (input, signal) =>
      input.toolId === 'trivy-filesystem'
        ? {
            status: 'succeeded',
            report: Buffer.from(
              JSON.stringify({
                version: '2.1.0',
                runs: [
                  {
                    tool: { driver: { name: 'trivy-filesystem', version: '9.9.9' } },
                    results: [],
                  },
                ],
              }),
            ),
          }
        : original(input, signal),
    );
    const wrongSarifResults = await runSupplyPackReports(s.request, s);
    expect(wrongSarifResults).toMatchObject([
      { toolId: 'osv-scanner', status: 'succeeded', receipt: { toolId: 'osv-scanner' } },
      { toolId: 'trivy-filesystem', status: 'failed', reason: 'ingestion_failed' },
    ]);
  });

  it('reports failed execution without calling ingest or hiding the failure', async () => {
    const s = setup();
    s.execute.mockImplementation(async (input) =>
      input.toolId === 'osv-scanner'
        ? { status: 'failed' }
        : {
            status: 'succeeded',
            report: Buffer.from(
              JSON.stringify({
                version: '2.1.0',
                runs: [
                  {
                    tool: { driver: { name: input.toolId, version: input.version } },
                    results: [],
                  },
                ],
              }),
            ),
          },
    );
    const results = await runSupplyPackReports(s.request, s);
    expect(results).toMatchObject([
      { toolId: 'osv-scanner', status: 'failed', reason: 'execution_failed' },
      {
        toolId: 'trivy-filesystem',
        status: 'succeeded',
        receipt: { toolId: 'trivy-filesystem' },
        evidence: { tier: 0, results: [] },
      },
    ]);
    expect(s.ingest).toHaveBeenCalledTimes(1);
  });

  it('handles pre-aborted signals and cancellation during ingestion', async () => {
    const s = setup();
    const preAborted = new AbortController();
    preAborted.abort();
    const preResults = await runSupplyPackReports(s.request, s, preAborted.signal);
    expect(preResults).toEqual(
      ids.map((toolId) => ({ toolId, status: 'failed', reason: 'cancelled' })),
    );
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();

    const controller = new AbortController();
    s.ingest.mockImplementation(async () => {
      controller.abort();
      throw new EvidenceRuntimeError('cancelled');
    });
    const results = await runSupplyPackReports(s.request, s, controller.signal);
    expect(results).toEqual(
      ids.map((toolId) => ({ toolId, status: 'failed', reason: 'cancelled' })),
    );
    expect(s.ingest).toHaveBeenCalled();
  });

  it('freezes the snapshot, pack and selection before concurrent calls yield', async () => {
    const s = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const original = s.execute.getMockImplementation()!;
    s.execute.mockImplementation(async (input, signal) => {
      await gate;
      return original(input, signal);
    });
    const pending = runSupplyPackReports(s.request, s);
    s.request.snapshot.headSha = 'c'.repeat(40);
    s.request.tools[1]!.version = '9.9.9';
    s.request.pack.tools['trivy-filesystem']!.version = '9.9.9';
    release();
    const results = await pending;
    expect(results.every((r) => r.status === 'succeeded')).toBe(true);
    expect(s.execute.mock.calls.map(([input]) => input.snapshot.headSha)).toEqual(
      ids.map(() => snapshot.headSha),
    );
  });
});
