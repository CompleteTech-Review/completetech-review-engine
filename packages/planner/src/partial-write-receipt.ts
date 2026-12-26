import type { DiffEntry, ObjectKey } from './plan-object-diff.js';

export type ReceiptBinding = Readonly<{
  repository: string;
  session: string;
  version: number;
  digest: string;
}>;
export type Readback = Readonly<{ key: ObjectKey; id: string; digest: string }>;
export type ReceiptEvidence = Readonly<{ binding: ReceiptBinding; key: ObjectKey }> &
  (
    | Readonly<{ type: 'begin_write'; atMs: number }>
    | Readonly<{ type: 'read_back'; observation: Readback | null }>
  );
export type VerifiedObject = Readback &
  Readonly<{ action: DiffEntry['action']; startedAtMs: number | null }>;
export type PartialWriteReceipt = Readonly<{
  binding: ReceiptBinding;
  verified: readonly VerifiedObject[];
  counts: Readonly<Record<DiffEntry['action'], number>>;
  pending: readonly DiffEntry[];
  remaining: readonly DiffEntry[];
  firstUnresolved: Readonly<{ entry: DiffEntry; status: 'pending_readback' | 'remaining' }> | null;
}>;

/** Project ordered, scoped evidence. It does not authenticate the evidence or perform writes. */
export function projectPartialWriteReceipt(
  binding: ReceiptBinding,
  plan: readonly DiffEntry[],
  evidence: readonly ReceiptEvidence[],
): PartialWriteReceipt {
  const validText = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.trim() === value;
  if (
    !binding ||
    !validText(binding.repository) ||
    !validText(binding.session) ||
    !validText(binding.digest) ||
    !Number.isSafeInteger(binding.version) ||
    binding.version < 0
  )
    throw new Error('invalid binding');
  if (!Array.isArray(plan) || plan.length === 0 || !Array.isArray(evidence))
    throw new Error('invalid plan or evidence');
  const indexes = new Map<ObjectKey, number>();
  for (const entry of plan) {
    if (
      !entry ||
      typeof entry.key !== 'string' ||
      !/^(?:label|issue|milestone|sub_issue|blocked_by):\s*\S/.test(entry.key) ||
      typeof entry.digest !== 'string' ||
      !entry.digest.length ||
      !['create', 'update', 'no_op'].includes(entry.action) ||
      (entry.action !== 'create' && !validText(entry.id))
    )
      throw new Error('invalid plan entry');
    if (indexes.has(entry.key)) throw new Error('duplicate plan key');
    indexes.set(entry.key, indexes.size);
  }
  const verified: VerifiedObject[] = [];
  const ids = new Set<string>();
  let pendingAt: number | null = null;
  for (const event of evidence) {
    if (
      !event ||
      !event.binding ||
      event.binding.repository !== binding.repository ||
      event.binding.session !== binding.session ||
      event.binding.version !== binding.version ||
      event.binding.digest !== binding.digest
    )
      throw new Error('binding mismatch');
    const index = indexes.get(event.key);
    if (index === undefined || index > verified.length) throw new Error('out of order evidence');
    const entry = plan[index]!;
    const previous = verified[index];
    if (event.type === 'begin_write') {
      if (entry.action === 'no_op' || !Number.isSafeInteger(event.atMs) || event.atMs < 0)
        throw new Error('invalid write start');
      const started = previous ? previous.startedAtMs : pendingAt;
      if (started !== null) {
        if (started !== event.atMs) throw new Error('conflicting write start');
      } else {
        pendingAt = event.atMs;
      }
      continue;
    }
    if (event.type !== 'read_back') throw new Error('invalid evidence');
    const seen = event.observation;
    const matches =
      seen &&
      validText(seen.id) &&
      seen.key === entry.key &&
      seen.digest === entry.digest &&
      (entry.action === 'create' || seen.id === entry.id);
    if (previous) {
      if (!matches || seen.id !== previous.id) throw new Error('conflicting readback');
      continue;
    }
    if (entry.action !== 'no_op' && pendingAt === null) throw new Error('write has not started');
    if (!matches) {
      if (entry.action === 'no_op') throw new Error('readback mismatch');
      continue;
    }
    if (ids.has(seen.id)) throw new Error('duplicate object identity');
    ids.add(seen.id);
    verified.push({
      key: seen.key,
      id: seen.id,
      digest: seen.digest,
      action: entry.action,
      startedAtMs: pendingAt,
    });
    pendingAt = null;
  }
  const counts = { create: 0, update: 0, no_op: 0 };
  for (const object of verified) counts[object.action]++;
  const next = plan[verified.length];
  const pending = next && pendingAt !== null ? [{ ...next }] : [];
  const remaining = plan.slice(verified.length + pending.length).map((entry) => ({ ...entry }));
  const firstUnresolved = pending[0]
    ? { entry: pending[0], status: 'pending_readback' as const }
    : remaining[0]
      ? { entry: remaining[0], status: 'remaining' as const }
      : null;
  return { binding: { ...binding }, verified, counts, pending, remaining, firstUnresolved };
}
