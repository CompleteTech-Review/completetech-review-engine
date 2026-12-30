import { createCipheriv, createDecipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { KeyService } from '../src/envelope.js';
import {
  artifactObjectKey,
  createEvidenceRuntime,
  digest,
  type EvidenceObjectStore,
  type EvidenceRuntimeOptions,
} from '../src/runtime.js';
import { runPipelinePackReports } from '../src/pipeline-pack.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

type MetadataStore = EvidenceRuntimeOptions['metadata'];
type Reservation = Parameters<MetadataStore['reserve']>[0];
type Metadata = Awaited<ReturnType<MetadataStore['reserve']>>;
type Binding = Parameters<MetadataStore['find']>[0];

const tools = {
  actionlint: { version: '1.7.7', normalizer: 'sarif' as const },
  zizmor: { version: '1.12.1', normalizer: 'sarif' as const },
  hadolint: { version: '2.12.0', normalizer: 'sarif' as const },
} as const;
const snapshot = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'a'.repeat(40),
  snapshotId: '44444444-4444-4444-8444-444444444444',
  contentHash: 'b'.repeat(64),
};
const ids = ['actionlint', 'zizmor', 'hadolint'] as const;
const changedFiles = [{ path: 'Dockerfile', lines: [{ start: 4, end: 6 }] }];
const expiresAt = '2030-01-01T01:00:00.000Z';

function harness() {
  const rows = new Map<string, Metadata>();
  const objects = new Map<string, Uint8Array>();
  const rowKey = (value: Binding) => `${value.tenantId}/${value.artifactId}`;
  const sameBinding = (a: Binding, b: Binding) =>
    a.tenantId === b.tenantId &&
    a.reviewRunId === b.reviewRunId &&
    a.artifactId === b.artifactId &&
    a.headSha === b.headSha;
  const metadata: MetadataStore = {
    reserve: vi.fn(async (reservation: Reservation) => {
      const previous = rows.get(rowKey(reservation));
      if (
        previous &&
        (!sameBinding(previous, reservation) ||
          previous.plaintextDigest !== reservation.plaintextDigest ||
          previous.plaintextBytes !== reservation.plaintextBytes ||
          previous.expiresAt !== reservation.expiresAt)
      )
        throw Object.assign(new Error('metadata conflict'), { reason: 'conflict' });
      const row = previous ?? { ...reservation, status: 'pending' as const, cipherDigest: null };
      rows.set(rowKey(row), row);
      return { ...row };
    }),
    find: vi.fn(async (binding: Binding) => {
      const row = rows.get(rowKey(binding));
      return row && sameBinding(row, binding) ? { ...row } : undefined;
    }),
    finalize: vi.fn(async (binding: Binding, cipherDigest: string) => {
      const row = rows.get(rowKey(binding));
      if (!row || !sameBinding(row, binding)) throw new Error('missing metadata');
      if (row.status === 'ready' && row.cipherDigest !== cipherDigest)
        throw Object.assign(new Error('metadata conflict'), { reason: 'conflict' });
      const ready = { ...row, status: 'ready' as const, cipherDigest };
      rows.set(rowKey(binding), ready);
      return { ...ready };
    }),
  };
  const objectStore: EvidenceObjectStore = {
    putIfAbsent: vi.fn(async (key: string, bytes: Uint8Array) => {
      if (objects.has(key)) return 'exists' as const;
      objects.set(key, Buffer.from(bytes));
      return 'created' as const;
    }),
    read: vi.fn(async (key: string) => {
      const bytes = objects.get(key);
      return bytes && Buffer.from(bytes);
    }),
  };
  const wrappingKey = Buffer.alloc(32, 0x73);
  let sequence = 0;
  const keyService: KeyService = {
    generate: vi.fn(async (context) => {
      const plaintext = Buffer.alloc(32, ++sequence);
      const nonce = Buffer.alloc(12, sequence);
      const cipher = createCipheriv('aes-256-gcm', wrappingKey, nonce);
      cipher.setAAD(Buffer.from(JSON.stringify(context)));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return {
        plaintext,
        wrapped: Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]),
        keyId: 'unit-only-key',
      };
    }),
    unwrap: vi.fn(async (wrapped, keyId, context) => {
      if (keyId !== 'unit-only-key') throw new Error('unknown key');
      const bytes = Buffer.from(wrapped);
      const decipher = createDecipheriv('aes-256-gcm', wrappingKey, bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(JSON.stringify(context)));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    }),
  };
  const runtime = createEvidenceRuntime({
    metadata,
    objects: objectStore,
    keys: keyService,
    capabilityKey: Buffer.alloc(32, 0x45),
    downloadOrigin: 'https://evidence.example.test',
    now: () => Date.parse('2030-01-01T00:00:00.000Z'),
  });
  return { runtime, metadata, objectStore, keyService, rows, objects };
}

function report(toolId: string, version: string, ruleId: string) {
  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: toolId, version } },
          results: [
            {
              ruleId,
              level: 'warning',
              message: { text: `Synthetic ${toolId} finding` },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'Dockerfile' },
                    region: { startLine: 5 },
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

function request(configurationRef = 'pipelineguard-v1') {
  return {
    pack: { schemaVersion: 1 as const, tools },
    snapshot,
    expiresAt,
    changedFiles,
    tools: ids.map((toolId, index) => ({
      toolId,
      version: tools[toolId].version,
      configurationRef: `${configurationRef}-${toolId}`,
      binding: {
        tenantId: snapshot.tenantId,
        reviewRunId: snapshot.reviewRunId,
        headSha: snapshot.headSha,
        artifactId: `33333333-3333-4333-8333-00000000000${index + 1}`,
      },
    })),
  };
}

function executor() {
  return vi.fn<ToolPackPorts['execute']>(async ({ toolId, version }) => ({
    status: 'succeeded',
    report: report(toolId, version, `${toolId}-rule`),
  }));
}

describe('PipelineGuard runtime storage roundtrip', () => {
  it('stores separately pinned reports and attributes findings to admitted changed lines', async () => {
    const state = harness();
    const execute = executor();
    const req = request();
    const results = await runPipelinePackReports(req, { execute, ingest: state.runtime.ingest });

    expect(results.map(({ status }) => status)).toEqual(['succeeded', 'succeeded', 'succeeded']);
    expect(execute).toHaveBeenCalledTimes(3);
    expect(state.objects.size).toBe(3);
    for (const [index, toolId] of ids.entries()) {
      const selection = req.tools[index]!;
      const outcome = results[index]!;
      expect(outcome).toMatchObject({
        toolId,
        status: 'succeeded',
        receipt: {
          toolId,
          version: tools[toolId].version,
          normalizer: 'sarif',
          configurationRef: `pipelineguard-v1-${toolId}`,
          snapshot,
        },
        evidence: { status: 'ready' },
      });
      if (outcome.status !== 'succeeded') throw new Error('expected stored report');
      const key = artifactObjectKey(selection.binding);
      const ciphertext = state.objects.get(key)!;
      expect(Buffer.from(ciphertext).includes(Buffer.from(`${toolId}-rule`))).toBe(false);
      const url = await state.runtime.issueDownload(selection.binding);
      const plaintext = await state.runtime.download(url, selection.binding);
      try {
        const stored = JSON.parse(Buffer.from(plaintext).toString()) as Record<string, unknown>;
        expect(stored).toMatchObject({
          schemaVersion: 1,
          sourceDigest: digest(report(toolId, tools[toolId].version, `${toolId}-rule`)),
          source: 'static_tool',
          evidenceLevel: 'static_tool',
          tier: 0,
          tool: { name: toolId, version: tools[toolId].version },
          toolPack: outcome.receipt,
          results: [{ ruleId: `${toolId}-rule`, path: 'Dockerfile', startLine: 5, endLine: 5 }],
        });
      } finally {
        plaintext.fill(0);
      }
    }
    expect(new Set(req.tools.map(({ binding }) => artifactObjectKey(binding))).size).toBe(3);
  });

  it('keeps valid sibling receipts when a pin conflicts and another report is malformed', async () => {
    const state = harness();
    const req = request();
    const first = await runPipelinePackReports(req, {
      execute: executor(),
      ingest: state.runtime.ingest,
    });
    expect(first.every(({ status }) => status === 'succeeded')).toBe(true);
    const priorBytes = new Map(state.objects);

    const baseline = request();
    const changed = {
      ...baseline,
      pack: {
        ...baseline.pack,
        tools: {
          ...baseline.pack.tools,
          actionlint: { version: '1.7.8', normalizer: 'sarif' as const },
        },
      },
      tools: baseline.tools.map((selection) =>
        selection.toolId === 'actionlint' ? { ...selection, version: '1.7.8' } : selection,
      ),
    };
    changed.tools[1]!.binding.artifactId = '66666666-6666-4666-8666-666666666666';
    const execute = vi.fn<ToolPackPorts['execute']>(async ({ toolId, version }) => ({
      status: 'succeeded',
      report:
        toolId === 'zizmor'
          ? Buffer.from('{malformed SARIF')
          : report(toolId, version, `${toolId}-rule`),
    }));
    const results = await runPipelinePackReports(changed, {
      execute,
      ingest: state.runtime.ingest,
    });

    expect(results).toMatchObject([
      { toolId: 'actionlint', status: 'failed', reason: 'ingestion_failed' },
      { toolId: 'zizmor', status: 'failed', reason: 'ingestion_failed' },
      {
        toolId: 'hadolint',
        status: 'succeeded',
        receipt: {
          toolId: 'hadolint',
          version: tools.hadolint.version,
          configurationRef: 'pipelineguard-v1-hadolint',
        },
        evidence: { status: 'ready' },
      },
    ]);
    // The conflicting actionlint object is unchanged, malformed zizmor wrote nothing, and hadolint replayed.
    expect(state.objects.size).toBe(3);
    for (const [key, bytes] of priorBytes) expect(state.objects.get(key)).toEqual(bytes);
    const malformedBinding = changed.tools[1]!.binding;
    expect(
      [...state.rows.values()].some((row) => row.artifactId === malformedBinding.artifactId),
    ).toBe(false);
    await expect(state.runtime.issueDownload(malformedBinding)).rejects.toMatchObject({
      reason: 'denied',
    });
    expect(state.keyService.generate).toHaveBeenCalledTimes(3);
    expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(3);
  });
});
