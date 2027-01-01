import { driveProjectPartialWriteReceipt, type PacedWritePorts } from './paced-plan-writes.js';
import {
  projectPartialWriteReceipt,
  type PartialWriteReceipt,
  type ReceiptBinding,
  type ReceiptEvidence,
} from './partial-write-receipt.js';
import type { DiffEntry } from './plan-object-diff.js';

export type AcknowledgedWriteApproval = Readonly<{
  acknowledged: true;
  binding: ReceiptBinding;
  plan: readonly DiffEntry[];
  mode: 'write' | 'dry_run';
}>;

export type ApprovedPacedWriteResult = Readonly<{
  receipt: PartialWriteReceipt;
  evidence: readonly ReceiptEvidence[];
  status: 'completed' | 'incomplete' | 'approval_required' | 'binding_changed' | 'dry_run';
  stoppedBecause: 'readback_unavailable' | 'readback_mismatch' | null;
}>;

function sameBinding(a: ReceiptBinding, b: ReceiptBinding): boolean {
  return (
    a.repository === b.repository &&
    a.session === b.session &&
    a.version === b.version &&
    a.digest === b.digest
  );
}

function samePlan(a: readonly DiffEntry[], b: readonly DiffEntry[]): boolean {
  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((entry, index) => {
      const approved = b[index];
      return (
        !!approved &&
        entry.key === approved.key &&
        entry.digest === approved.digest &&
        entry.action === approved.action &&
        (entry.action === 'create' || (approved.action !== 'create' && entry.id === approved.id))
      );
    })
  );
}

/** Internal offline composition of an acknowledged approval and the paced receipt driver. */
export async function driveApprovedProjectPartialWriteReceipt(
  input: Readonly<{
    binding: ReceiptBinding;
    plan: readonly DiffEntry[];
    evidence: readonly ReceiptEvidence[];
    approval: AcknowledgedWriteApproval | null;
    readCurrentBinding: () => Promise<ReceiptBinding>;
    ports: PacedWritePorts;
    minimumWriteIntervalMs?: number;
    notBeforeMs?: number;
  }>,
): Promise<ApprovedPacedWriteResult> {
  const binding = { ...input.binding };
  const plan = input.plan.map((entry) => ({ ...entry })) as DiffEntry[];
  const evidence = input.evidence.map((event) => ({
    ...event,
    binding: { ...event.binding },
    ...(event.type === 'read_back' && event.observation
      ? { observation: { ...event.observation } }
      : {}),
  })) as ReceiptEvidence[];
  const receipt = () => projectPartialWriteReceipt(binding, plan, evidence);
  const approval = input.approval;

  if (
    !approval ||
    approval.acknowledged !== true ||
    !['write', 'dry_run'].includes(approval.mode) ||
    !sameBinding(approval.binding, binding) ||
    !samePlan(plan, approval.plan)
  ) {
    return { receipt: receipt(), evidence, status: 'approval_required', stoppedBecause: null };
  }
  if (approval.mode === 'dry_run') {
    return { receipt: receipt(), evidence, status: 'dry_run', stoppedBecause: null };
  }

  const currentMatches = async () => {
    try {
      return sameBinding(await input.readCurrentBinding(), binding);
    } catch {
      return false;
    }
  };
  if (!(await currentMatches())) {
    return { receipt: receipt(), evidence, status: 'binding_changed', stoppedBecause: null };
  }

  let bindingChanged = false;
  const persistEvidence = async (event: ReceiptEvidence) => {
    if (bindingChanged) throw new Error('approved binding changed');
    await input.ports.persistEvidence(event);
    evidence.push(event);
  };
  const ports: PacedWritePorts = {
    ...input.ports,
    persistEvidence,
    clock: {
      ...input.ports.clock,
      waitUntil: async (deadline) => {
        await input.ports.clock.waitUntil(deadline);
        if (!(await currentMatches())) throw new Error('approved binding changed');
      },
    },
    write: async (entry) => {
      if (!(await currentMatches())) {
        bindingChanged = true;
        return;
      }
      await input.ports.write(entry);
    },
  };

  try {
    const result = await driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence,
      ports,
      ...(input.minimumWriteIntervalMs === undefined
        ? {}
        : { minimumWriteIntervalMs: input.minimumWriteIntervalMs }),
      ...(input.notBeforeMs === undefined ? {} : { notBeforeMs: input.notBeforeMs }),
    });
    return {
      receipt: result.receipt,
      evidence: result.evidence,
      status: result.receipt.firstUnresolved ? 'incomplete' : 'completed',
      stoppedBecause: result.stoppedBecause,
    };
  } catch (error) {
    if (error instanceof Error && error.message === 'approved binding changed') {
      return {
        receipt: receipt(),
        evidence: [...evidence],
        status: 'binding_changed',
        stoppedBecause: null,
      };
    }
    throw error;
  }
}
