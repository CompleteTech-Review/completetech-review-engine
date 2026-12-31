import { describe, expect, it, vi } from 'vitest';
import {
  createOfflineToolPackExecutor,
  type SandboxPackBackend,
  type SandboxPackRequest,
  type SandboxPackSession,
} from '../src/sandbox-pack-executor.js';
import {
  evaluateSandboxEgress,
  type SandboxEgressAuditRecord,
  type SandboxEgressPolicy,
} from '../src/sandbox-egress-policy.js';
import {
  runToolPackReport,
  ToolPackRunnerError,
  type ToolPackRequest,
} from '../src/tool-pack-runner.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const budgets = {
  cpuMillis: 800,
  memoryBytes: 48_000_000,
  filesystemBytes: 96_000_000,
  timeMillis: 8_000,
};
const report = new TextEncoder().encode(
  JSON.stringify({
    version: '2.1.0',
    runs: [{ tool: { driver: { name: 'example', version: '1.2.3' } }, results: [] }],
  }),
);
const policy: SandboxEgressPolicy = {
  revision: 'contract-7',
  destinations: [
    { purpose: 'vulnerability-database', origin: 'https://vuln.example.test' },
    { purpose: 'package-metadata', origin: 'https://packages.example.test' },
    { purpose: 'pricing', origin: 'https://prices.example.test' },
  ],
};

function request(
  tenant: string,
  run: string,
  snapshotId: string,
  contentHash: string,
): ToolPackRequest {
  const binding = {
    tenantId: tenant,
    reviewRunId: run,
    artifactId: `${tenant.slice(0, 8)}-3333-3333-3333-333333333333`,
    headSha: 'a'.repeat(40),
  };
  return {
    pack: { schemaVersion: 1, tools: { example: { version: '1.2.3', normalizer: 'sarif' } } },
    toolId: 'example',
    version: '1.2.3',
    configurationRef: 'trusted-config-v3',
    snapshot: {
      tenantId: tenant,
      reviewRunId: run,
      headSha: binding.headSha,
      snapshotId,
      contentHash,
    },
    binding,
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [{ path: 'src/inert.ts', lines: [{ start: 1, end: 1 }] }],
  };
}

function makeHarness(
  onRun: (input: SandboxPackRequest) => ReturnType<SandboxPackSession['run']> = async () => ({
    status: 'succeeded',
    report,
  }),
) {
  const acquired: SandboxPackRequest[] = [];
  const sessions: SandboxPackSession[] = [];
  const backend: SandboxPackBackend = {
    acquire: vi.fn(async (input) => {
      acquired.push(input);
      const session: SandboxPackSession = {
        isolation: 'microvm',
        snapshotBinding: {
          snapshotId: input.snapshot.snapshotId,
          contentHash: input.snapshot.contentHash,
        },
        run: () => onRun(input),
        dispose: vi.fn(async () => undefined),
      };
      sessions.push(session);
      return session;
    }),
  };
  const ingest = vi.fn(
    async (_input: Parameters<EvidenceRuntime['ingest']>[0], _signal?: AbortSignal) =>
      ({}) as Awaited<ReturnType<EvidenceRuntime['ingest']>>,
  );
  const execute = createOfflineToolPackExecutor({ backend, budgets });
  return { acquired, backend, sessions, ingest, execute };
}

const tenantA = request(
  '11111111-1111-1111-1111-111111111111',
  '22222222-2222-2222-2222-222222222222',
  '44444444-4444-4444-4444-444444444444',
  'b'.repeat(64),
);
const tenantB = request(
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  'cccccccc-cccc-cccc-cccc-cccccccccccc',
  'd'.repeat(64),
);

describe('sandbox run isolation contract', () => {
  it('keeps concurrent same-tool requests bound to their own read-only snapshots and explicit limits', async () => {
    const h = makeHarness();
    await Promise.all([
      runToolPackReport(tenantA, { execute: h.execute, ingest: h.ingest }),
      runToolPackReport(tenantB, { execute: h.execute, ingest: h.ingest }),
    ]);

    expect(h.acquired).toHaveLength(2);
    expect(h.acquired.map((entry) => entry.tool)).toEqual([
      { id: 'example', version: '1.2.3' },
      { id: 'example', version: '1.2.3' },
    ]);
    expect(h.acquired.map((entry) => entry.snapshot)).toEqual([
      {
        tenantId: tenantA.snapshot.tenantId,
        reviewRunId: tenantA.snapshot.reviewRunId,
        snapshotId: tenantA.snapshot.snapshotId,
        contentHash: tenantA.snapshot.contentHash,
        headSha: tenantA.snapshot.headSha,
        access: 'read-only',
      },
      {
        tenantId: tenantB.snapshot.tenantId,
        reviewRunId: tenantB.snapshot.reviewRunId,
        snapshotId: tenantB.snapshot.snapshotId,
        contentHash: tenantB.snapshot.contentHash,
        headSha: tenantB.snapshot.headSha,
        access: 'read-only',
      },
    ]);
    for (const value of h.acquired) {
      expect(value).toMatchObject({
        scratch: { access: 'read-write', fresh: true },
        budgets,
        egress: 'proxy-only',
      });
      expect(Object.keys(value)).toEqual([
        'tool',
        'configurationRef',
        'snapshot',
        'scratch',
        'maxReportBytes',
        'budgets',
        'egress',
      ]);
      expect(JSON.stringify(value)).not.toMatch(/credential|token|secret|password/iu);
    }
    expect(h.sessions).toHaveLength(2);
    expect(h.sessions[0]).not.toBe(h.sessions[1]);
    for (const session of h.sessions) expect(session.dispose).toHaveBeenCalledOnce();
    expect(h.ingest).toHaveBeenCalledTimes(2);
  });

  it('denies an unlisted destination with a run-bound audit record and permits allowed metadata', async () => {
    const records: SandboxEgressAuditRecord[] = [];
    const audit = {
      record: (entry: SandboxEgressAuditRecord) => {
        records.push(entry);
      },
    };
    const h = makeHarness(async (input) => {
      const decision = await evaluateSandboxEgress(
        {
          runId: input.snapshot.reviewRunId,
          policy,
          destination:
            input.snapshot.tenantId === tenantA.snapshot.tenantId
              ? 'https://outside.example.test/data'
              : 'https://packages.example.test/index.json',
          purpose: 'package-metadata',
        },
        audit,
      );
      return decision.allowed ? { status: 'succeeded', report } : { status: 'failed' };
    });
    const results = await Promise.allSettled([
      runToolPackReport(tenantA, { execute: h.execute, ingest: h.ingest }),
      runToolPackReport(tenantB, { execute: h.execute, ingest: h.ingest }),
    ]);
    expect(records).toEqual([
      {
        version: '1.0.0',
        runId: tenantA.snapshot.reviewRunId,
        policyRevision: policy.revision,
        purpose: 'package-metadata',
        destinationOrigin: 'https://outside.example.test',
        reason: 'destination-not-allowed',
      },
    ]);
    expect(results.map(({ status }) => status)).toEqual(['rejected', 'fulfilled']);
    expect(h.ingest).toHaveBeenCalledOnce();
    expect(h.ingest.mock.calls[0]![0].binding.tenantId).toBe(tenantB.snapshot.tenantId);
  });

  it.each(['cpu', 'memory', 'filesystem', 'time'] as const)(
    'does not ingest partial output after a %s budget failure and releases only that run',
    async (resource) => {
      const failure = new Error(`${resource} budget exhausted`);
      Object.assign(failure, { resource, partialReport: report });
      const h = makeHarness(async (input) => {
        if (input.snapshot.tenantId === tenantA.snapshot.tenantId) throw failure;
        return { status: 'succeeded', report };
      });
      // The failure carries inert partial bytes, which must never reach ingestion.
      const outcomes = await Promise.allSettled([
        runToolPackReport(tenantA, { execute: h.execute, ingest: h.ingest }),
        runToolPackReport(tenantB, { execute: h.execute, ingest: h.ingest }),
      ]);
      expect(outcomes[0]).toMatchObject({
        status: 'rejected',
        reason: expect.objectContaining({ reason: 'execution_failed' }),
      });
      expect(outcomes[1]?.status).toBe('fulfilled');
      expect(h.sessions).toHaveLength(2);
      for (const session of h.sessions) expect(session.dispose).toHaveBeenCalledOnce();
      expect(h.ingest).toHaveBeenCalledOnce();
      expect(h.ingest.mock.calls[0]![0].binding.tenantId).toBe(tenantB.snapshot.tenantId);
      expect(failure).toMatchObject({ resource, partialReport: report });
    },
  );

  it('fails closed when acquisition cannot honor a required isolation restriction', async () => {
    const h = makeHarness();
    vi.mocked(h.backend.acquire).mockRejectedValueOnce(new Error('proxy-only egress unavailable'));
    await expect(
      runToolPackReport(tenantA, { execute: h.execute, ingest: h.ingest }),
    ).rejects.toBeInstanceOf(ToolPackRunnerError);
    expect(h.ingest).not.toHaveBeenCalled();
    expect(h.sessions).toHaveLength(0);
  });
});
