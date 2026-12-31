import {
  projectPartialWriteReceipt,
  type Readback,
  type ReceiptBinding,
  type ReceiptEvidence,
  type PartialWriteReceipt,
} from './partial-write-receipt.js';
import type { DiffEntry, ObjectKey } from './plan-object-diff.js';

export type PacedWritePorts = Readonly<{
  persistEvidence: (evidence: ReceiptEvidence) => Promise<void>;
  write: (entry: DiffEntry) => Promise<void>;
  readBack: (key: ObjectKey) => Promise<Readback | null>;
  clock: Readonly<{ now: () => number; waitUntil: (deadlineMs: number) => Promise<void> }>;
}>;

export type PacedWriteResult = Readonly<{
  receipt: PartialWriteReceipt;
  evidence: readonly ReceiptEvidence[];
  stoppedBecause: 'readback_unavailable' | 'readback_mismatch' | null;
}>;

const MAX_DEADLINE_EXTENSIONS = 8;

function cloneBinding(binding: ReceiptBinding): ReceiptBinding {
  if (!binding || typeof binding !== 'object') return binding;
  return {
    repository: binding.repository,
    session: binding.session,
    version: binding.version,
    digest: binding.digest,
  };
}

function cloneDiffEntry(entry: DiffEntry): DiffEntry {
  if (!entry || typeof entry !== 'object') return entry;
  if (entry.action === 'create') {
    return { key: entry.key, digest: entry.digest, action: 'create' };
  }
  return { key: entry.key, digest: entry.digest, action: entry.action, id: entry.id };
}

function cloneReadback(observation: Readback | null): Readback | null {
  if (!observation || typeof observation !== 'object') return observation;
  return { key: observation.key, id: observation.id, digest: observation.digest };
}

function cloneEvidence(event: ReceiptEvidence): ReceiptEvidence {
  if (!event || typeof event !== 'object') return event;
  const binding = cloneBinding(event.binding);
  if (event.type === 'begin_write') {
    return { binding, type: 'begin_write', key: event.key, atMs: event.atMs };
  }
  if (event.type === 'read_back') {
    return {
      binding,
      type: 'read_back',
      key: event.key,
      observation: cloneReadback(event.observation),
    };
  }
  return { ...(event as object), binding } as ReceiptEvidence;
}

/** Drive an already approved diff through injected ports, stopping whenever readback is uncertain. */
export async function driveProjectPartialWriteReceipt(
  input: Readonly<{
    binding: ReceiptBinding;
    plan: readonly DiffEntry[];
    evidence: readonly ReceiptEvidence[];
    ports: PacedWritePorts;
    minimumWriteIntervalMs?: number;
    notBeforeMs?: number;
    writeDeadlineMs?: () => number | null;
  }>,
): Promise<PacedWriteResult> {
  const interval = input.minimumWriteIntervalMs ?? 0;
  const notBefore = input.notBeforeMs ?? 0;
  if (
    !Number.isSafeInteger(interval) ||
    interval < 0 ||
    !Number.isSafeInteger(notBefore) ||
    notBefore < 0
  )
    throw new Error('invalid pacing deadline');
  const binding = cloneBinding(input.binding);
  const plan = Array.isArray(input.plan) ? input.plan.map(cloneDiffEntry) : input.plan;
  const evidence: ReceiptEvidence[] = Array.isArray(input.evidence)
    ? input.evidence.map(cloneEvidence)
    : (input.evidence as ReceiptEvidence[]);
  let receipt = projectPartialWriteReceipt(binding, plan, evidence);
  const { ports } = input;
  const { clock } = ports;
  const waitUntil = clock.waitUntil.bind(clock);
  const now = clock.now.bind(clock);
  const persistEvidence = ports.persistEvidence.bind(ports);
  const write = ports.write.bind(ports);
  const readBack = ports.readBack.bind(ports);
  let stoppedBecause: PacedWriteResult['stoppedBecause'] = null;

  while (receipt.verified.length < plan.length) {
    const entry = plan[receipt.verified.length]!;
    const isPending = receipt.pending.length > 0;
    if (!isPending && entry.action !== 'no_op') {
      const previousStart = [...receipt.verified]
        .reverse()
        .find(({ startedAtMs }) => startedAtMs !== null)?.startedAtMs;
      const intervalDeadline =
        previousStart === null || previousStart === undefined ? 0 : previousStart + interval;
      if (!Number.isSafeInteger(intervalDeadline) || intervalDeadline < 0)
        throw new Error('invalid pacing deadline');
      const callerDeadline = (): number => {
        if (!input.writeDeadlineMs) return 0;
        let deadline: number | null;
        try {
          deadline = input.writeDeadlineMs();
        } catch {
          throw new Error('configured write deadline unavailable');
        }
        if (deadline === null) throw new Error('configured write deadline unavailable');
        if (!Number.isSafeInteger(deadline) || deadline < 0)
          throw new Error('invalid pacing deadline');
        return deadline;
      };
      let deadline = Math.max(notBefore, intervalDeadline, callerDeadline());
      let extensions = 0;
      let atMs: number;
      while (true) {
        await waitUntil(deadline);
        atMs = now();
        if (!Number.isSafeInteger(atMs) || atMs < deadline)
          throw new Error('clock did not reach write deadline');
        const refreshedDeadline = Math.max(notBefore, intervalDeadline, callerDeadline());
        if (refreshedDeadline <= atMs) break;
        extensions += 1;
        if (extensions > MAX_DEADLINE_EXTENSIONS) throw new Error('write deadline kept extending');
        deadline = refreshedDeadline;
      }
      const beginWrite: ReceiptEvidence = {
        binding: cloneBinding(binding),
        type: 'begin_write',
        key: entry.key,
        atMs,
      };
      await persistEvidence(cloneEvidence(beginWrite));
      evidence.push(beginWrite);
      receipt = projectPartialWriteReceipt(binding, plan, evidence);
      try {
        await write(cloneDiffEntry(entry));
      } catch {
        // A rejected write may have reached the remote system; readback decides whether it did.
      }
    }

    let observation: Readback | null;
    try {
      observation = cloneReadback(await readBack(entry.key));
    } catch {
      observation = null;
      stoppedBecause = 'readback_unavailable';
    }
    if (
      entry.action === 'no_op' &&
      (!observation ||
        observation.key !== entry.key ||
        observation.id !== entry.id ||
        observation.digest !== entry.digest)
    ) {
      stoppedBecause = stoppedBecause ?? 'readback_mismatch';
      break;
    }
    const readBackEvent: ReceiptEvidence = {
      binding: cloneBinding(binding),
      type: 'read_back',
      key: entry.key,
      observation,
    };
    const nextReceipt = projectPartialWriteReceipt(binding, plan, [...evidence, readBackEvent]);
    await persistEvidence(cloneEvidence(readBackEvent));
    evidence.push(readBackEvent);
    receipt = nextReceipt;
    if (receipt.pending.length || receipt.firstUnresolved?.entry.key === entry.key) {
      if (stoppedBecause === null) stoppedBecause = 'readback_mismatch';
      break;
    }
  }

  return { receipt, evidence: evidence.map(cloneEvidence), stoppedBecause };
}
