import { describe, expect, it, vi } from 'vitest';
import { runThreatPack } from '../src/threat-pack.js';
import { normalizeSarif } from '../src/sarif.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const binding = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  artifactId: '33333333-3333-3333-3333-333333333333',
  headSha: 'a'.repeat(40),
};
const snapshot = {
  tenantId: binding.tenantId,
  reviewRunId: binding.reviewRunId,
  headSha: binding.headSha,
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};
function setup() {
  const request = {
    pack: {
      schemaVersion: 1 as const,
      tools: {
        semgrep: { version: '1.2.3', normalizer: 'sarif' as const },
        gitleaks: { version: '2.3.4', normalizer: 'sarif' as const },
      },
    },
    versions: { semgrep: '1.2.3', gitleaks: '2.3.4' },
    snapshot,
    repositoryIdentity: { baseRepositoryId: '1', headRepositoryId: '1' },
    repositoryConfigRef: 'same',
    platformConfigRef: 'same',
    bindings: {
      semgrep: binding,
      gitleaks: { ...binding, artifactId: '55555555-5555-5555-5555-555555555555' },
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
  };
  const execute = vi.fn(async (input: { toolId: string; version: string }) => ({
    status: 'succeeded' as const,
    report: Buffer.from(
      JSON.stringify({
        version: '2.1.0',
        runs: [
          {
            tool: { driver: { name: input.toolId, version: input.version } },
            results: [
              {
                ruleId: 'rule',
                level: 'warning',
                message: { text: 'synthetic' },
                locations: [
                  {
                    physicalLocation: {
                      artifactLocation: { uri: 'src/a.ts' },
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
  const ingest = vi.fn(
    async (input: Parameters<EvidenceRuntime['ingest']>[0]) =>
      normalizeSarif(input.sarif!, input.provenance) as never,
  );
  return { request, execute, ingest };
}

describe('threat pack composition', () => {
  it.each([
    ['1', 'repository'],
    ['2', 'platform'],
  ] as const)('binds source on head repository %s', async (head, source) => {
    const s = setup();
    s.request.repositoryIdentity.headRepositoryId = head;
    const result = await runThreatPack(s.request, s);
    expect(result.status).toBe('complete');
    expect(s.execute).toHaveBeenCalledTimes(2);
    for (const [input] of s.execute.mock.calls)
      expect(input).toMatchObject({
        configuration: { source, configurationRef: 'same' },
        snapshot,
      });
    if (result.status !== 'complete') throw new Error('expected complete');
    expect(result.reports.semgrep.evidence).toMatchObject({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool: { name: 'semgrep', version: '1.2.3' },
      results: [{ ruleId: 'rule' }],
    });
    expect(result.reports.gitleaks.evidence).toMatchObject({
      source: 'static_tool',
      tool: { name: 'gitleaks', version: '2.3.4' },
    });
  });
  it('rejects missing identity and missing platform config without side effects', async () => {
    const s = setup();
    s.request.repositoryIdentity.headRepositoryId = '';
    expect(await runThreatPack(s.request, s)).toMatchObject({
      status: 'unavailable',
      reason: 'repository_identity_unknown',
    });
    s.request.repositoryIdentity.headRepositoryId = '2';
    s.request.platformConfigRef = '';
    expect(await runThreatPack(s.request, s)).toMatchObject({
      status: 'unavailable',
      reason: 'platform_config_unavailable',
    });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });
  it('rejects either invalid pin or unsupported normalizer before executing', async () => {
    for (const change of ['version', 'mismatch', 'normalizer', 'missing'] as const) {
      const s = setup();
      if (change === 'version') s.request.versions.gitleaks = '1.x';
      if (change === 'mismatch') s.request.versions.gitleaks = '2.3.5';
      if (change === 'normalizer')
        Object.assign(s.request.pack.tools.gitleaks, { normalizer: 'junit' });
      if (change === 'missing')
        delete (s.request.pack.tools as Partial<typeof s.request.pack.tools>).gitleaks;
      expect(await runThreatPack(s.request, s)).toMatchObject({
        status: 'unavailable',
        reason: 'invalid_pack',
      });
      expect(s.execute).not.toHaveBeenCalled();
      expect(s.ingest).not.toHaveBeenCalled();
    }
  });
  it('rejects mismatched bindings before either executor runs', async () => {
    const s = setup();
    s.request.bindings.gitleaks.headSha = 'c'.repeat(40);
    expect(await runThreatPack(s.request, s)).toMatchObject({
      status: 'unavailable',
      reason: 'invalid_binding',
    });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });
  it('exposes normalization failure while continuing the other report', async () => {
    const s = setup();
    const execute = vi.fn(async (input: Parameters<typeof s.execute>[0]) =>
      input.toolId === 'semgrep'
        ? { status: 'succeeded' as const, report: Buffer.from('{') }
        : s.execute(input),
    );
    expect(await runThreatPack(s.request, { ...s, execute })).toMatchObject({
      status: 'partial',
      reports: {
        semgrep: { status: 'failed', reason: 'ingestion_failed' },
        gitleaks: { status: 'succeeded' },
      },
    });
  });
  it('returns partial failure while retaining the successful report', async () => {
    const s = setup();
    const execute = vi.fn(async (input: Parameters<typeof s.execute>[0]) =>
      input.toolId === 'gitleaks' ? { status: 'failed' as const } : s.execute(input),
    );
    const result = await runThreatPack(s.request, { ...s, execute });
    expect(result).toMatchObject({
      status: 'partial',
      reports: {
        semgrep: { status: 'succeeded', evidence: { evidenceLevel: 'static_tool' } },
        gitleaks: { status: 'failed', reason: 'execution_failed' },
      },
    });
  });
  it('does not start or ingest after cancellation', async () => {
    const s = setup();
    const controller = new AbortController();
    controller.abort();
    expect(await runThreatPack(s.request, s, controller.signal)).toMatchObject({
      status: 'unavailable',
      reason: 'cancelled',
    });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
    const during = new AbortController();
    const result = await runThreatPack(
      s.request,
      {
        ...s,
        execute: async (input) => {
          during.abort();
          return s.execute(input);
        },
      },
      during.signal,
    );
    expect(result).toMatchObject({
      status: 'partial',
      reports: {
        semgrep: { status: 'failed', reason: 'cancelled' },
        gitleaks: { status: 'failed', reason: 'cancelled' },
      },
    });
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(s.ingest).not.toHaveBeenCalled();
  });
  it('copies all inputs before yielding to a concurrent mutation', async () => {
    const s = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const execute = vi.fn(async (input: Parameters<typeof s.execute>[0]) => {
      await gate;
      return s.execute(input);
    });
    const request = structuredClone(s.request);
    const pending = runThreatPack(request, { ...s, execute });
    request.snapshot.headSha = 'c'.repeat(40);
    request.versions.gitleaks = '9.9.9';
    request.repositoryIdentity.headRepositoryId = '2';
    request.bindings.gitleaks.headSha = 'c'.repeat(40);
    release();
    expect(await pending).toMatchObject({
      status: 'complete',
      reports: { gitleaks: { receipt: { version: '2.3.4', snapshot } } },
    });
    expect(execute.mock.calls[1]![0]).toMatchObject({
      configuration: { source: 'repository' },
      snapshot,
    });
  });
});
