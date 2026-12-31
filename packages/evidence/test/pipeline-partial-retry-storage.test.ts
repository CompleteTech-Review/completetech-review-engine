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

const tools = {
  actionlint: { version: '1.7.7', normalizer: 'sarif' as const },
  zizmor: { version: '1.12.1', normalizer: 'sarif' as const },
  hadolint: { version: '2.12.0', normalizer: 'sarif' as const },
} as const;

type ToolId = (typeof ids)[number];
const ids = ['actionlint', 'zizmor', 'hadolint'] as const;

const locations: Record<ToolId, { path: string; startLine: number }> = {
  actionlint: { path: '.github/workflows/ci.yml', startLine: 10 },
  zizmor: { path: '.github/workflows/release.yml', startLine: 18 },
  hadolint: { path: 'Dockerfile', startLine: 5 },
};

const changedFiles = ids.map((toolId) => {
  const { path, startLine } = locations[toolId];
  return { path, lines: [{ start: startLine - 1, end: startLine + 1 }] };
});

const snapshot = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'a'.repeat(40),
  snapshotId: '44444444-4444-4444-8444-444444444444',
  contentHash: 'b'.repeat(64),
};

const otherHeadSha = 'c'.repeat(40);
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

function report(toolId: ToolId, version: string, ruleId = `${toolId}-rule`) {
  const { path, startLine } = locations[toolId];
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

function request(configurationRef = 'pipelineguard-v1') {
  return {
    pack: { schemaVersion: 1 as const, tools },
    snapshot: { ...snapshot },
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

function cleanExecutor() {
  return vi.fn<ToolPackPorts['execute']>(async ({ toolId, version }) => ({
    status: 'succeeded',
    report: report(toolId as ToolId, version),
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

type SucceededOutcome = Extract<PipelinePackOutcome, { status: 'succeeded' }>;

describe('PipelineGuard partial retry storage recovery', () => {
  const failureCases = ids.flatMap((failedTool) => [
    { failedTool, mode: 'execution' as const, expectedReason: 'execution_failed' as const },
    { failedTool, mode: 'normalization' as const, expectedReason: 'ingestion_failed' as const },
  ]);

  it.each(failureCases)(
    'recovers $failedTool after $mode failure without re-running siblings or allowing head reuse',
    async ({ failedTool, mode, expectedReason }) => {
      // Establish a clean baseline execution for comparison.
      const cleanState = harness();
      const cleanReq = request();
      const cleanOutcomes = await runPipelinePackReports(cleanReq, {
        execute: cleanExecutor(),
        ingest: cleanState.runtime.ingest,
      });
      expect(cleanOutcomes.every((outcome) => outcome.status === 'succeeded')).toBe(true);
      const cleanByTool = new Map(
        cleanOutcomes.map((outcome) => [outcome.toolId as ToolId, outcome as SucceededOutcome]),
      );

      // First attempt: two siblings succeed and reach storage while failedTool fails.
      const state = harness();
      const req = request();
      const executionCounts = new Map<string, number>();
      const firstExecute = vi.fn<ToolPackPorts['execute']>(async ({ toolId, version }) => {
        executionCounts.set(toolId, (executionCounts.get(toolId) ?? 0) + 1);
        if (toolId === failedTool) {
          return mode === 'execution'
            ? { status: 'failed' }
            : { status: 'succeeded', report: Buffer.from('{malformed SARIF') };
        }
        return { status: 'succeeded', report: report(toolId as ToolId, version) };
      });

      const firstOutcomes = await runPipelinePackReports(req, {
        execute: firstExecute,
        ingest: state.runtime.ingest,
      });

      const siblingIds = ids.filter((id) => id !== failedTool);
      const failedSelection = req.tools.find((selection) => selection.toolId === failedTool)!;
      const outcomeByTool = new Map<ToolId, PipelinePackOutcome>(
        firstOutcomes.map((outcome) => [outcome.toolId as ToolId, outcome]),
      );

      expect(outcomeByTool.get(failedTool)).toEqual({
        toolId: failedTool,
        status: 'failed',
        reason: expectedReason,
      });
      for (const siblingId of siblingIds) {
        expect(outcomeByTool.get(siblingId)).toMatchObject({
          toolId: siblingId,
          status: 'succeeded',
          evidence: { status: 'ready' },
        });
      }
      expect(state.objects.size).toBe(2);
      expect(state.rows.size).toBe(2);
      expect(state.keyService.generate).toHaveBeenCalledTimes(2);
      expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(2);
      expect(
        [...state.rows.values()].some(
          (row) => row.artifactId === failedSelection.binding.artifactId,
        ),
      ).toBe(false);
      await expect(state.runtime.issueDownload(failedSelection.binding)).rejects.toMatchObject({
        reason: 'denied',
      });

      const siblingBytesBeforeRetry = new Map(
        siblingIds.map((siblingId) => {
          const selection = req.tools.find((item) => item.toolId === siblingId)!;
          const key = artifactObjectKey(selection.binding);
          return [key, Buffer.from(state.objects.get(key)!)];
        }),
      );

      // Resubmit only the failed selection against the same snapshot with a corrected report.
      const retryExecute = vi.fn<ToolPackPorts['execute']>(async ({ toolId, version }) => {
        executionCounts.set(toolId, (executionCounts.get(toolId) ?? 0) + 1);
        return { status: 'succeeded', report: report(toolId as ToolId, version) };
      });
      const retryReq = {
        ...req,
        tools: [failedSelection],
      };
      const retryOutcomes = await runPipelinePackReports(retryReq, {
        execute: retryExecute,
        ingest: state.runtime.ingest,
      });

      expect(retryOutcomes).toHaveLength(1);
      expect(retryOutcomes[0]).toMatchObject({
        toolId: failedTool,
        status: 'succeeded',
        receipt: {
          toolId: failedTool,
          version: tools[failedTool].version,
          normalizer: 'sarif',
          configurationRef: `pipelineguard-v1-${failedTool}`,
          snapshot,
        },
        evidence: { status: 'ready' },
      });

      // Siblings were never executed again and their stored bytes remain untouched.
      expect(retryExecute).toHaveBeenCalledTimes(1);
      expect(retryExecute.mock.calls.map(([input]) => input.toolId)).toEqual([failedTool]);
      expect(executionCounts.get(failedTool)).toBe(2);
      for (const siblingId of siblingIds) {
        expect(executionCounts.get(siblingId)).toBe(1);
      }
      expect(state.objects.size).toBe(3);
      expect(state.rows.size).toBe(3);
      expect(state.keyService.generate).toHaveBeenCalledTimes(3);
      expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(3);
      for (const [key, bytes] of siblingBytesBeforeRetry) {
        expect(Buffer.from(state.objects.get(key)!)).toEqual(bytes);
      }

      // Compare recovered receipts and normalized artifacts to the clean execution.
      const recoveredByTool = new Map<ToolId, SucceededOutcome>([
        ...siblingIds.map(
          (siblingId) => [siblingId, outcomeByTool.get(siblingId) as SucceededOutcome] as const,
        ),
        [failedTool, retryOutcomes[0] as SucceededOutcome],
      ]);

      for (const toolId of ids) {
        const selection = req.tools.find((item) => item.toolId === toolId)!;
        const cleanOutcome = cleanByTool.get(toolId)!;
        const recoveredOutcome = recoveredByTool.get(toolId)!;

        expect(recoveredOutcome.receipt).toEqual(cleanOutcome.receipt);
        expect(recoveredOutcome.receipt).toMatchObject({
          toolId,
          version: tools[toolId].version,
          normalizer: 'sarif',
          configurationRef: `pipelineguard-v1-${toolId}`,
          snapshot,
        });

        const key = artifactObjectKey(selection.binding);
        expect(Buffer.from(state.objects.get(key)!).includes(Buffer.from(`${toolId}-rule`))).toBe(
          false,
        );

        const cleanArtifact = await readNormalized(cleanState, selection.binding);
        const recoveredArtifact = await readNormalized(state, selection.binding);
        expect(recoveredArtifact).toEqual(cleanArtifact);
        expect(recoveredArtifact).toMatchObject({
          schemaVersion: 1,
          sourceDigest: digest(report(toolId, tools[toolId].version)),
          source: 'static_tool',
          evidenceLevel: 'static_tool',
          tier: 0,
          tool: { name: toolId, version: tools[toolId].version },
          toolPack: cleanOutcome.receipt,
          results: [
            {
              ruleId: `${toolId}-rule`,
              path: locations[toolId].path,
              startLine: locations[toolId].startLine,
              endLine: locations[toolId].startLine,
            },
          ],
        });
      }

      // A different head cannot reuse successful sibling bindings.
      const differentHeadExecute = vi.fn<ToolPackPorts['execute']>(async ({ toolId, version }) => ({
        status: 'succeeded',
        report: report(toolId as ToolId, version),
      }));
      for (const siblingId of siblingIds) {
        const siblingSelection = req.tools.find((item) => item.toolId === siblingId)!;
        const siblingKey = artifactObjectKey(siblingSelection.binding);
        const beforeBytes = Buffer.from(state.objects.get(siblingKey)!);
        const reusedBinding = {
          ...siblingSelection.binding,
          headSha: otherHeadSha,
        };
        const reusedReq = {
          ...req,
          snapshot: { ...snapshot, headSha: otherHeadSha },
          tools: [{ ...siblingSelection, binding: reusedBinding }],
        };
        const reusedOutcomes = await runPipelinePackReports(reusedReq, {
          execute: differentHeadExecute,
          ingest: state.runtime.ingest,
        });
        expect(reusedOutcomes).toEqual([
          { toolId: siblingId, status: 'failed', reason: 'ingestion_failed' },
        ]);
        expect(Buffer.from(state.objects.get(siblingKey)!)).toEqual(beforeBytes);
        await expect(state.runtime.issueDownload(reusedBinding)).rejects.toMatchObject({
          reason: 'denied',
        });
      }
      expect(state.objects.size).toBe(3);
      expect(state.rows.size).toBe(3);
      expect(state.keyService.generate).toHaveBeenCalledTimes(3);
      expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(3);
    },
  );
});
