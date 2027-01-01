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

const validText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

/** Project ordered, scoped evidence. It does not authenticate the evidence or perform writes. */
export function projectPartialWriteReceipt(
  bindingInput: ReceiptBinding,
  planInput: readonly DiffEntry[],
  evidenceInput: readonly ReceiptEvidence[],
): PartialWriteReceipt {
  if (!bindingInput) throw new Error('invalid binding');
  const binding = {
    repository: bindingInput.repository,
    session: bindingInput.session,
    version: bindingInput.version,
    digest: bindingInput.digest,
  };
  if (
    !validText(binding.repository) ||
    !validText(binding.session) ||
    !validText(binding.digest) ||
    !Number.isSafeInteger(binding.version) ||
    binding.version < 0
  )
    throw new Error('invalid binding');
  if (!Array.isArray(planInput) || planInput.length === 0 || !Array.isArray(evidenceInput))
    throw new Error('invalid plan or evidence');

  const plan: DiffEntry[] = [];
  const indexes = new Map<ObjectKey, number>();
  for (let position = 0; position < planInput.length; position++) {
    const source = planInput[position];
    if (!source) throw new Error('invalid plan entry');
    const key = source.key as ObjectKey;
    const digest = source.digest;
    const action = source.action;
    if (
      typeof key !== 'string' ||
      !/^(?:label|issue|milestone|sub_issue|blocked_by):\s*\S/.test(key) ||
      typeof digest !== 'string' ||
      !digest.length ||
      !['create', 'update', 'no_op'].includes(action)
    )
      throw new Error('invalid plan entry');
    let entry: DiffEntry;
    if (action === 'create') {
      entry = { key, digest, action };
    } else {
      const id = source.id;
      if (!validText(id)) throw new Error('invalid plan entry');
      entry = { key, digest, action, id };
    }
    if (indexes.has(key)) throw new Error('duplicate plan key');
    indexes.set(key, position);
    plan.push(entry);
  }

  const evidence: ReceiptEvidence[] = [];
  for (let position = 0; position < evidenceInput.length; position++) {
    const source = evidenceInput[position];
    if (!source) throw new Error('invalid evidence');
    const type = source.type;
    const key = source.key as ObjectKey;
    const sourceBinding = source.binding;
    if (!sourceBinding) throw new Error('binding mismatch');
    const eventBinding = {
      repository: sourceBinding.repository,
      session: sourceBinding.session,
      version: sourceBinding.version,
      digest: sourceBinding.digest,
    };
    if (
      eventBinding.repository !== binding.repository ||
      eventBinding.session !== binding.session ||
      eventBinding.version !== binding.version ||
      eventBinding.digest !== binding.digest
    )
      throw new Error('binding mismatch');
    if (type === 'begin_write') {
      const atMs = source.atMs;
      evidence.push({ binding: eventBinding, type, key, atMs });
    } else if (type === 'read_back') {
      const observation = source.observation;
      const copied = observation
        ? { key: observation.key, id: observation.id, digest: observation.digest }
        : null;
      evidence.push({ binding: eventBinding, type, key, observation: copied });
    } else {
      throw new Error('invalid evidence');
    }
  }

  const verified: VerifiedObject[] = [];
  const ids = new Set<string>();
  let pendingAt: number | null = null;
  for (const event of evidence) {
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
  const pending = next && pendingAt !== null ? [next] : [];
  const remaining = plan.slice(verified.length + pending.length);
  const firstUnresolved = pending[0]
    ? { entry: pending[0], status: 'pending_readback' as const }
    : remaining[0]
      ? { entry: remaining[0], status: 'remaining' as const }
      : null;
  return { binding, verified, counts, pending, remaining, firstUnresolved };
}
