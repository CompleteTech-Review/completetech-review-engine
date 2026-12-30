import type { SharedPrContextRunBinding } from './shared-pr-context-artifact.js';

const SHA256 = /^[0-9a-f]{64}$/;
const UNKNOWN_KEYS = ['formatVersion', 'status', 'tenantId', 'runId', 'snapshotId', 'headSha'];
const COMPLETE_KEYS = [...UNKNOWN_KEYS, 'sourceId', 'sourceDigest', 'items'];
const ITEM_KEYS = ['id', 'summary', 'provenance'];

export type ContextEvidenceBinding = Readonly<
  Pick<SharedPrContextRunBinding, 'tenantId' | 'runId' | 'snapshotId' | 'headSha'>
>;

export interface TrustedContextEvidenceSource {
  load(binding: ContextEvidenceBinding, signal?: AbortSignal): Promise<unknown>;
}

function reject(reason: string): never {
  throw new Error(`Shared context evidence ${reason}`);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === expected.length &&
    keys.every((key) => typeof key === 'string' && expected.includes(key))
  );
}

function validText(value: unknown, maxBytes: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    Buffer.byteLength(value, 'utf8') <= maxBytes &&
    !value.includes(String.fromCharCode(0)) &&
    !/[\uD800-\uDFFF]/u.test(value)
  );
}

/** Loads bounded, detached pre-stage evidence from a locally composed trusted source. */
export async function loadContextEvidenceSection(
  binding: ContextEvidenceBinding,
  source?: TrustedContextEvidenceSource,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const expected = Object.freeze({
    formatVersion: 1 as const,
    tenantId: binding.tenantId,
    runId: binding.runId,
    snapshotId: binding.snapshotId,
    headSha: binding.headSha,
  });
  if (!source) return { ...expected, status: 'unknown' as const };

  const raw = await source.load(
    Object.freeze({
      tenantId: expected.tenantId,
      runId: expected.runId,
      snapshotId: expected.snapshotId,
      headSha: expected.headSha,
    }),
    signal,
  );
  signal?.throwIfAborted();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) reject('section rejected');
  const section = raw as Record<string, unknown>;
  if (
    section.formatVersion !== expected.formatVersion ||
    section.tenantId !== expected.tenantId ||
    section.runId !== expected.runId ||
    section.snapshotId !== expected.snapshotId ||
    section.headSha !== expected.headSha
  )
    reject('binding rejected');
  if (section.status === 'unknown') {
    if (!exactKeys(section, UNKNOWN_KEYS)) reject('section rejected');
    return { ...expected, status: 'unknown' as const };
  }
  if (section.status !== 'complete' || !exactKeys(section, COMPLETE_KEYS))
    reject('section rejected');
  if (
    !validText(section.sourceId, 256) ||
    typeof section.sourceDigest !== 'string' ||
    !SHA256.test(section.sourceDigest) ||
    !Array.isArray(section.items) ||
    section.items.length > 1000
  )
    reject('section rejected');

  const seen = new Set<string>();
  const items = Array.from(section.items, (rawItem) => {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) reject('item rejected');
    const item = rawItem as Record<string, unknown>;
    if (
      !exactKeys(item, ITEM_KEYS) ||
      !validText(item.id, 256) ||
      !validText(item.summary, 16384) ||
      !validText(item.provenance, 1024) ||
      seen.has(item.id)
    )
      reject('item rejected');
    seen.add(item.id);
    return { id: item.id, summary: item.summary, provenance: item.provenance };
  });
  signal?.throwIfAborted();
  return {
    ...expected,
    status: 'complete' as const,
    sourceId: section.sourceId,
    sourceDigest: section.sourceDigest,
    items,
  };
}
