import {
  projectPartialWriteReceipt,
  type ReceiptBinding,
  type ReceiptEvidence,
  type PartialWriteReceipt,
} from './partial-write-receipt.js';
import type { DiffEntry, ObjectKey } from './plan-object-diff.js';

export type PacedWritePorts = Readonly<{
  persistEvidence: (evidence: ReceiptEvidence) => Promise<void>;
  write: (entry: DiffEntry) => Promise<void>;
  readBack: (
    key: ObjectKey,
  ) => Promise<Readonly<{ key: ObjectKey; id: string; digest: string }> | null>;
  clock: Readonly<{ now: () => number; waitUntil: (deadlineMs: number) => Promise<void> }>;
}>;

export type PacedWriteResult = Readonly<{
  receipt: PartialWriteReceipt;
  evidence: readonly ReceiptEvidence[];
  stoppedBecause: 'readback_unavailable' | 'readback_mismatch' | null;
}>;

/** Drive an already approved diff through injected ports, stopping whenever readback is uncertain. */
export async function driveProjectPartialWriteReceipt(
  input: Readonly<{
    binding: ReceiptBinding;
    plan: readonly DiffEntry[];
    evidence: readonly ReceiptEvidence[];
    ports: PacedWritePorts;
    minimumWriteIntervalMs?: number;
    notBeforeMs?: number;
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
  const evidence = [...input.evidence];
  let receipt = projectPartialWriteReceipt(input.binding, input.plan, evidence);
  let stoppedBecause: PacedWriteResult['stoppedBecause'] = null;

  while (receipt.verified.length < input.plan.length) {
    const entry = input.plan[receipt.verified.length]!;
    const isPending = receipt.pending.length > 0;
    if (!isPending && entry.action !== 'no_op') {
      const previousStart = [...receipt.verified]
        .reverse()
        .find(({ startedAtMs }) => startedAtMs !== null)?.startedAtMs;
      const deadline = Math.max(
        notBefore,
        previousStart === null || previousStart === undefined ? 0 : previousStart + interval,
      );
      await input.ports.clock.waitUntil(deadline);
      const atMs = input.ports.clock.now();
      if (!Number.isSafeInteger(atMs) || atMs < deadline)
        throw new Error('clock did not reach write deadline');
      const beginWrite: ReceiptEvidence = {
        binding: input.binding,
        type: 'begin_write',
        key: entry.key,
        atMs,
      };
      await input.ports.persistEvidence(beginWrite);
      evidence.push(beginWrite);
      receipt = projectPartialWriteReceipt(input.binding, input.plan, evidence);
      try {
        await input.ports.write(entry);
      } catch {
        // A rejected write may have reached the remote system; readback decides whether it did.
      }
    }

    let observation: Awaited<ReturnType<PacedWritePorts['readBack']>>;
    try {
      observation = await input.ports.readBack(entry.key);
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
    const readBack: ReceiptEvidence = {
      binding: input.binding,
      type: 'read_back',
      key: entry.key,
      observation,
    };
    const nextReceipt = projectPartialWriteReceipt(input.binding, input.plan, [
      ...evidence,
      readBack,
    ]);
    await input.ports.persistEvidence(readBack);
    evidence.push(readBack);
    receipt = nextReceipt;
    if (receipt.pending.length || receipt.firstUnresolved?.entry.key === entry.key) {
      if (stoppedBecause === null) stoppedBecause = 'readback_mismatch';
      break;
    }
  }

  return { receipt, evidence, stoppedBecause };
}
