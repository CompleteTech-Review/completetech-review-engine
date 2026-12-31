import { createCipheriv, createDecipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { KeyService } from '../src/envelope.js';
import {
  artifactObjectKey,
  createEvidenceRuntime,
  type EvidenceObjectStore,
  type EvidenceRuntimeOptions,
} from '../src/runtime.js';
import { runToolPackReport } from '../src/tool-pack-runner.js';

type MetadataStore = EvidenceRuntimeOptions['metadata'];
type Reservation = Parameters<MetadataStore['reserve']>[0];
type Metadata = Awaited<ReturnType<MetadataStore['reserve']>>;
type Binding = Parameters<MetadataStore['find']>[0];
type Stage = 'reservation' | 'object write' | 'completion';

const snapshot = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  snapshotId: '44444444-4444-4444-8444-444444444444',
  contentHash: 'b'.repeat(64),
};
const sarif = (toolId: string) =>
  Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name: toolId, version: '1.0.0' } }, results: [] }],
    }),
  );

function barrier() {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    entered,
    release,
    pause: async () => {
      enter();
      await waiting;
    },
  };
}

function harness(pausedStage: Stage) {
  const rows = new Map<string, Metadata>();
  const objects = new Map<string, Uint8Array>();
  const rowKey = (value: Binding) => `${value.tenantId}/${value.artifactId}`;
  const sameBinding = (a: Binding, b: Binding) =>
    a.tenantId === b.tenantId &&
    a.reviewRunId === b.reviewRunId &&
    a.artifactId === b.artifactId &&
    a.headSha === b.headSha;
  const gates = { reservation: barrier(), 'object write': barrier(), completion: barrier() };
  const seenSignals: AbortSignal[] = [];
  const watch = async (stage: Stage, signal?: AbortSignal) => {
    if (signal) seenSignals.push(signal);
    if (stage === pausedStage) await gates[stage].pause();
  };
  const metadata: MetadataStore = {
    reserve: vi.fn(async (reservation: Reservation, signal?: AbortSignal) => {
      await watch('reservation', signal);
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
    finalize: vi.fn(async (binding: Binding, cipherDigest: string, signal?: AbortSignal) => {
      const row = rows.get(rowKey(binding));
      if (!row || !sameBinding(row, binding)) throw new Error('missing metadata');
      const ready = { ...row, status: 'ready' as const, cipherDigest };
      rows.set(rowKey(row), ready);
      await watch('completion', signal);
      return { ...ready };
    }),
  };
  const objectStore: EvidenceObjectStore = {
    putIfAbsent: vi.fn(async (key: string, bytes: Uint8Array, signal?: AbortSignal) => {
      if (objects.has(key)) return 'exists' as const;
      if (pausedStage === 'object write') {
        if (signal) seenSignals.push(signal);
        const copied = Buffer.from(bytes);
        await gates['object write'].pause();
        objects.set(key, copied);
        return 'created' as const;
      }
      if (signal) seenSignals.push(signal);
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
  const keys: KeyService = {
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
    keys,
    capabilityKey: Buffer.alloc(32, 0x45),
    downloadOrigin: 'https://evidence.example.test',
    now: () => Date.parse('2030-01-01T00:00:00.000Z'),
  });
  return { runtime, metadata, objectStore, rows, objects, gates, seenSignals };
}

function request(toolId: string, artifactId: string) {
  return {
    pack: {
      schemaVersion: 1 as const,
      tools: { [toolId]: { version: '1.0.0', normalizer: 'sarif' as const } },
    },
    toolId,
    version: '1.0.0',
    configurationRef: `${toolId}-config`,
    snapshot,
    binding: {
      tenantId: snapshot.tenantId,
      reviewRunId: snapshot.reviewRunId,
      headSha: snapshot.headSha,
      artifactId,
    },
    expiresAt: '2030-01-01T01:00:00.000Z',
    changedFiles: [],
  };
}

describe('tool-pack ingestion cancellation and replay', () => {
  it.each([
    ['reservation', 'pending', false],
    ['object write', 'pending', true],
    ['completion', 'ready', true],
  ] as const)(
    'cancels at %s, records completed storage effects, and replays',
    async (stage, expectedStatus, objectWritten) => {
      const state = harness(stage);
      const target = request('actionlint', '33333333-3333-4333-8333-333333333331');
      const sibling = request('zizmor', '33333333-3333-4333-8333-333333333332');
      const controller = new AbortController();
      const execute = vi.fn(async ({ toolId }: { toolId: string }) => ({
        status: 'succeeded' as const,
        report: sarif(toolId),
      }));
      const running = runToolPackReport(
        target,
        { execute, ingest: state.runtime.ingest },
        controller.signal,
      );
      await state.gates[stage].entered;
      controller.abort();
      state.gates[stage].release();
      await expect(running).rejects.toMatchObject({ reason: 'cancelled' });

      const key = artifactObjectKey(target.binding);
      expect(
        state.rows.get(`${target.binding.tenantId}/${target.binding.artifactId}`)?.status,
      ).toBe(expectedStatus);
      expect(state.objects.has(key)).toBe(objectWritten);
      expect(state.seenSignals).toContain(controller.signal);
      expect(execute).toHaveBeenCalledTimes(1);

      const replay = await runToolPackReport(target, { execute, ingest: state.runtime.ingest });
      expect(replay.evidence.status).toBe('ready');
      const siblingResult = await runToolPackReport(sibling, {
        execute,
        ingest: state.runtime.ingest,
      });
      expect(siblingResult.evidence.status).toBe('ready');
      expect(
        state.rows.get(`${target.binding.tenantId}/${target.binding.artifactId}`)?.status,
      ).toBe('ready');
      expect(state.objects.has(artifactObjectKey(sibling.binding))).toBe(true);
      expect(execute).toHaveBeenCalledTimes(3);
      if (stage === 'completion') {
        expect(state.metadata.finalize).toHaveBeenCalledTimes(2);
        expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(2);
      }
    },
  );
});
