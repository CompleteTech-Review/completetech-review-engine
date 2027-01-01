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
import { runPipelinePackReports, type PipelinePackOutcome } from '../src/pipeline-pack.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

type MetadataStore = EvidenceRuntimeOptions['metadata'];
type Reservation = Parameters<MetadataStore['reserve']>[0];
type Metadata = Awaited<ReturnType<MetadataStore['reserve']>>;
type Binding = Parameters<MetadataStore['find']>[0];

type ToolId = (typeof ids)[number];
const ids = ['actionlint', 'zizmor', 'hadolint'] as const;

const baseTools = {
  actionlint: { version: '1.7.7', normalizer: 'sarif' as const },
  zizmor: { version: '1.12.1', normalizer: 'sarif' as const },
  hadolint: { version: '2.12.0', normalizer: 'sarif' as const },
} as const;

const nextVersions: Record<ToolId, string> = {
  actionlint: '1.7.8',
  zizmor: '1.12.2',
  hadolint: '2.12.1',
};

const ruleIds: Record<ToolId, string> = {
  actionlint: 'actionlint-rule',
  zizmor: 'zizmor-rule',
  hadolint: 'hadolint-rule',
};

const locations: Record<ToolId, { path: string; startLine: number }> = {
  actionlint: { path: '.github/workflows/ci.yml', startLine: 10 },
  zizmor: { path: '.github/workflows/release.yml', startLine: 18 },
  hadolint: { path: 'Dockerfile', startLine: 5 },
};

const initialChangedFiles = ids.map((toolId) => {
  const { path, startLine } = locations[toolId];
  return { path, lines: [{ start: startLine - 1, end: startLine + 1 }] };
});

const alternateChangedFiles = ids.map((toolId) => {
  const { path, startLine } = locations[toolId];
  return { path, lines: [{ start: startLine + 10, end: startLine + 12 }] };
});

const snapshotV1 = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'a'.repeat(40),
  snapshotId: '44444444-4444-4444-8444-444444444444',
  contentHash: 'b'.repeat(64),
};

const snapshotV2 = {
  tenantId: snapshotV1.tenantId,
  reviewRunId: snapshotV1.reviewRunId,
  headSha: 'c'.repeat(40),
  snapshotId: '55555555-5555-4555-8555-555555555555',
  contentHash: 'd'.repeat(64),
};

const expiresAt = '2030-01-01T01:00:00.000Z';

function buildSourceReport(toolId: ToolId, version: string): Buffer {
  const { path, startLine } = locations[toolId];
  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: toolId, version } },
          results: [
            {
              ruleId: ruleIds[toolId],
              level: 'warning',
              message: { text: `Synthetic ${toolId} finding` },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: path },
                    region: { startLine },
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

function createBindingAllocator() {
  let nextId = 0;
  const issuedKeys = new Set<string>();
  const issuedIds = new Set<string>();
  return {
    issuedKeys,
    issuedIds,
    next(snapshot: typeof snapshotV1): Binding {
      nextId += 1;
      const artifactId = `33333333-3333-4333-8333-${String(nextId).padStart(12, '0')}`;
      const binding: Binding = {
        tenantId: snapshot.tenantId,
        reviewRunId: snapshot.reviewRunId,
        headSha: snapshot.headSha,
        artifactId,
      };
      issuedIds.add(artifactId);
      issuedKeys.add(artifactObjectKey(binding));
      return binding;
    },
  };
}

function packWithSingleChange(changedTool: ToolId) {
  return {
    schemaVersion: 1 as const,
    tools: {
      ...baseTools,
      [changedTool]: {
        version: nextVersions[changedTool],
        normalizer: 'sarif' as const,
      },
    },
  };
}

function replayingExecutor() {
  return vi.fn<ToolPackPorts['execute']>(async ({ toolId, version }) => ({
    status: 'succeeded',
    report: buildSourceReport(toolId as ToolId, version),
  }));
}

async function readNormalized(
  state: ReturnType<typeof harness>,
  binding: Binding,
): Promise<Record<string, unknown>> {
  const url = await state.runtime.issueDownload(binding);
  const plaintext = await state.runtime.download(url, binding);
  try {
    return JSON.parse(Buffer.from(plaintext).toString()) as Record<string, unknown>;
  } finally {
    plaintext.fill(0);
  }
}

async function assertStoredReport(
  state: ReturnType<typeof harness>,
  toolId: ToolId,
  binding: Binding,
  outcome: PipelinePackOutcome,
  expectedVersion: string,
  expectedSnapshot: typeof snapshotV1,
  expectedConfigRef: string,
) {
  expect(outcome).toMatchObject({
    toolId,
    status: 'succeeded',
    receipt: {
      toolId,
      version: expectedVersion,
      normalizer: 'sarif',
      configurationRef: expectedConfigRef,
      snapshot: expectedSnapshot,
    },
    evidence: { status: 'ready' },
  });
  if (outcome.status !== 'succeeded') throw new Error(`expected succeeded outcome for ${toolId}`);

  const key = artifactObjectKey(binding);
  const ciphertext = state.objects.get(key)!;
  expect(Buffer.from(ciphertext).includes(Buffer.from(ruleIds[toolId]))).toBe(false);

  const stored = await readNormalized(state, binding);
  const { path, startLine } = locations[toolId];
  expect(stored).toMatchObject({
    schemaVersion: 1,
    sourceDigest: digest(buildSourceReport(toolId, expectedVersion)),
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    tier: 0,
    tool: { name: toolId, version: expectedVersion },
    toolPack: outcome.receipt,
    results: [{ ruleId: ruleIds[toolId], path, startLine, endLine: startLine }],
  });
  return stored;
}

describe('PipelineGuard pin rollover storage replay', () => {
  it.each(ids)(
    'rolls over %s across two snapshots while rejecting stale selections and preserving prior reports',
    async (changedTool) => {
      const state = harness();
      const bindings = createBindingAllocator();
      const execute = replayingExecutor();

      const packV1 = { schemaVersion: 1 as const, tools: baseTools };
      const packV2 = packWithSingleChange(changedTool);

      // Run 1: baseline snapshot with original pins.
      const run1Tools = ids.map((toolId) => ({
        toolId,
        version: baseTools[toolId].version,
        configurationRef: `pipelineguard-v1-${toolId}`,
        binding: bindings.next(snapshotV1),
      }));
      const run1Results = await runPipelinePackReports(
        {
          pack: packV1,
          snapshot: snapshotV1,
          expiresAt,
          changedFiles: initialChangedFiles,
          tools: run1Tools,
        },
        { execute, ingest: state.runtime.ingest },
      );

      expect(run1Results.map(({ status }) => status)).toEqual([
        'succeeded',
        'succeeded',
        'succeeded',
      ]);
      expect(execute).toHaveBeenCalledTimes(3);
      expect(state.objects.size).toBe(3);
      expect(state.rows.size).toBe(3);

      const run1Artifacts = new Map<ToolId, Record<string, unknown>>();
      for (const [index, selection] of run1Tools.entries()) {
        const stored = await assertStoredReport(
          state,
          selection.toolId,
          selection.binding,
          run1Results[index]!,
          baseTools[selection.toolId].version,
          snapshotV1,
          selection.configurationRef,
        );
        run1Artifacts.set(selection.toolId, stored);
      }

      const originalRun1Bytes = new Map(
        run1Tools.map((selection) => {
          const key = artifactObjectKey(selection.binding);
          return [key, Buffer.from(state.objects.get(key)!)];
        }),
      );

      // Run 2: second snapshot with only one declared pin updated, reusing identical source bytes and rule IDs.
      const run2Tools = ids.map((toolId) => ({
        toolId,
        version: packV2.tools[toolId].version,
        configurationRef: `pipelineguard-v2-${toolId}`,
        binding: bindings.next(snapshotV2),
      }));
      const run2Results = await runPipelinePackReports(
        {
          pack: packV2,
          snapshot: snapshotV2,
          expiresAt,
          changedFiles: initialChangedFiles,
          tools: run2Tools,
        },
        { execute, ingest: state.runtime.ingest },
      );

      expect(run2Results.map(({ status }) => status)).toEqual([
        'succeeded',
        'succeeded',
        'succeeded',
      ]);
      expect(execute).toHaveBeenCalledTimes(6);
      expect(state.objects.size).toBe(6);
      expect(state.rows.size).toBe(6);

      for (const [index, selection] of run2Tools.entries()) {
        const stored = await assertStoredReport(
          state,
          selection.toolId,
          selection.binding,
          run2Results[index]!,
          packV2.tools[selection.toolId].version,
          snapshotV2,
          selection.configurationRef,
        );
        const prior = run1Artifacts.get(selection.toolId)!;
        // Identical finding rule IDs and locations across both snapshots; unchanged tools reuse identical source bytes.
        expect(stored.results).toEqual(prior.results);
        if (selection.toolId === changedTool) {
          expect(stored.sourceDigest).not.toBe(prior.sourceDigest);
        } else {
          expect(stored.sourceDigest).toBe(prior.sourceDigest);
        }
      }

      const originalRun2Bytes = new Map(
        run2Tools.map((selection) => {
          const key = artifactObjectKey(selection.binding);
          return [key, Buffer.from(state.objects.get(key)!)];
        }),
      );

      // Run 3: old selection for changedTool against packV2; only changedTool fails with no artifact written.
      execute.mockClear();
      const staleTools = ids.map((toolId) => ({
        toolId,
        version: baseTools[toolId].version,
        configurationRef: `pipelineguard-stale-${toolId}`,
        binding: bindings.next(snapshotV2),
      }));
      const staleResults = await runPipelinePackReports(
        {
          pack: packV2,
          snapshot: snapshotV2,
          expiresAt,
          changedFiles: initialChangedFiles,
          tools: staleTools,
        },
        { execute, ingest: state.runtime.ingest },
      );

      const siblingIds = ids.filter((toolId) => toolId !== changedTool);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(execute.mock.calls.map(([input]) => input.toolId).sort()).toEqual(
        [...siblingIds].sort(),
      );
      expect(state.objects.size).toBe(8);
      expect(state.rows.size).toBe(8);

      for (const [index, selection] of staleTools.entries()) {
        const outcome = staleResults[index]!;
        if (selection.toolId === changedTool) {
          expect(outcome).toEqual({
            toolId: changedTool,
            status: 'failed',
            reason: 'invalid',
          });
          expect(state.objects.has(artifactObjectKey(selection.binding))).toBe(false);
          expect(
            [...state.rows.values()].some((row) => row.artifactId === selection.binding.artifactId),
          ).toBe(false);
          await expect(state.runtime.issueDownload(selection.binding)).rejects.toMatchObject({
            reason: 'denied',
          });
        } else {
          await assertStoredReport(
            state,
            selection.toolId,
            selection.binding,
            outcome,
            packV2.tools[selection.toolId].version,
            snapshotV2,
            selection.configurationRef,
          );
        }
      }

      // Run 4: reordered selections and a different changed-line window against packV2.
      execute.mockClear();
      const reorderedIds = [...ids].reverse();
      const reorderedTools = reorderedIds.map((toolId) => ({
        toolId,
        version: baseTools[toolId].version,
        configurationRef: `pipelineguard-reordered-${toolId}`,
        binding: bindings.next(snapshotV2),
      }));
      const reorderedResults = await runPipelinePackReports(
        {
          pack: packV2,
          snapshot: snapshotV2,
          expiresAt,
          changedFiles: alternateChangedFiles,
          tools: reorderedTools,
        },
        { execute, ingest: state.runtime.ingest },
      );

      expect(reorderedResults.map(({ toolId }) => toolId)).toEqual(reorderedIds);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(execute.mock.calls.map(([input]) => input.toolId).sort()).toEqual(
        [...siblingIds].sort(),
      );
      expect(state.objects.size).toBe(10);
      expect(state.rows.size).toBe(10);

      for (const [index, selection] of reorderedTools.entries()) {
        const outcome = reorderedResults[index]!;
        if (selection.toolId === changedTool) {
          expect(outcome).toEqual({
            toolId: changedTool,
            status: 'failed',
            reason: 'invalid',
          });
          expect(state.objects.has(artifactObjectKey(selection.binding))).toBe(false);
          expect(
            [...state.rows.values()].some((row) => row.artifactId === selection.binding.artifactId),
          ).toBe(false);
          await expect(state.runtime.issueDownload(selection.binding)).rejects.toMatchObject({
            reason: 'denied',
          });
        } else {
          const stored = await assertStoredReport(
            state,
            selection.toolId,
            selection.binding,
            outcome,
            packV2.tools[selection.toolId].version,
            snapshotV2,
            selection.configurationRef,
          );
          const prior = run1Artifacts.get(selection.toolId)!;
          expect(stored.sourceDigest).toBe(prior.sourceDigest);
          expect(stored.results).toEqual(prior.results);
        }
      }

      // Every invocation used a distinct admitted artifact binding and key.
      expect(bindings.issuedIds.size).toBe(12);
      expect(bindings.issuedKeys.size).toBe(12);

      // Original stored reports from Run 1 and Run 2 remain byte-for-byte unchanged.
      for (const [key, bytes] of originalRun1Bytes) {
        expect(Buffer.from(state.objects.get(key)!)).toEqual(bytes);
      }
      for (const [key, bytes] of originalRun2Bytes) {
        expect(Buffer.from(state.objects.get(key)!)).toEqual(bytes);
      }
      expect(state.keyService.generate).toHaveBeenCalledTimes(10);
      expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(10);
    },
  );
});
