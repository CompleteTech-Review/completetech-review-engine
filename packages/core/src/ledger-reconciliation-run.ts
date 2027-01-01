import type { LedgerMismatchDecision } from './ledger-mismatch-hold.js';
import {
  collectLedgerMismatch,
  type LedgerPageReader,
  type LedgerSnapshotPageLimits,
} from './ledger-snapshot-pages.js';

export interface LedgerReconciliationTarget {
  tenantId: string;
  snapshotId: string;
  previousHold: boolean;
  ledgerReader: LedgerPageReader;
  sourceReader: LedgerPageReader;
}

export interface LedgerReconciliationRecord {
  tenantId: string;
  snapshotId: string;
  previousHold: boolean;
  decision: LedgerMismatchDecision;
}

export type LedgerReconciliationRecorder = (
  record: LedgerReconciliationRecord,
) => Promise<void> | void;

export interface RunLedgerReconciliationInput {
  targets: readonly LedgerReconciliationTarget[];
  recordResult: LedgerReconciliationRecorder;
  limits?: LedgerSnapshotPageLimits;
  maxTargets?: number;
}

export type LedgerReconciliationStatus = 'clean' | 'mismatch' | 'unavailable' | 'recording_failed';

export interface LedgerReconciliationOutcome {
  status: LedgerReconciliationStatus;
  tenantId: string;
  snapshotId: string;
  decision: LedgerMismatchDecision;
}

export interface LedgerReconciliationSummary {
  total: number;
  clean: number;
  mismatch: number;
  unavailable: number;
  recordingFailed: number;
}

export interface LedgerReconciliationRunResult {
  outcomes: readonly LedgerReconciliationOutcome[];
  summary: LedgerReconciliationSummary;
}

const DEFAULT_MAX_TARGETS = 100;
const MAX_TARGETS = 1_000;

function isValidMaxTargets(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_TARGETS
  );
}

function cloneDecision(decision: LedgerMismatchDecision): LedgerMismatchDecision {
  return {
    observation: decision.observation,
    hold: decision.hold,
    alert: decision.alert ? { code: decision.alert.code } : null,
  };
}

function captureLimits(limits: LedgerSnapshotPageLimits | undefined): LedgerSnapshotPageLimits {
  if (!limits) return {};
  const captured: LedgerSnapshotPageLimits = {};
  if (limits.maxPagesPerStream !== undefined) captured.maxPagesPerStream = limits.maxPagesPerStream;
  if (limits.maxEntriesPerStream !== undefined) {
    captured.maxEntriesPerStream = limits.maxEntriesPerStream;
  }
  return captured;
}

function captureTargets(
  rawTargets: readonly LedgerReconciliationTarget[],
  maxTargets: number,
): LedgerReconciliationTarget[] {
  if (!Array.isArray(rawTargets)) {
    throw new Error('Reconciliation targets must be an array');
  }
  const count = rawTargets.length;
  if (count > maxTargets) {
    throw new Error(`Reconciliation target count exceeds limit of ${maxTargets}`);
  }
  const seenTenants = new Set<string>();
  const captured: LedgerReconciliationTarget[] = [];
  for (let index = 0; index < count; index += 1) {
    if (!Object.hasOwn(rawTargets, index)) {
      throw new Error('Reconciliation targets must be a dense array');
    }
    const raw = rawTargets[index];
    if (typeof raw !== 'object' || raw === null) {
      throw new Error('Reconciliation target must be an object');
    }
    const tenantId = raw.tenantId;
    const snapshotId = raw.snapshotId;
    const previousHold = raw.previousHold;
    const ledgerReader = raw.ledgerReader;
    const sourceReader = raw.sourceReader;
    if (
      typeof tenantId !== 'string' ||
      !tenantId.trim() ||
      typeof snapshotId !== 'string' ||
      !snapshotId.trim() ||
      typeof previousHold !== 'boolean' ||
      typeof ledgerReader !== 'function' ||
      typeof sourceReader !== 'function'
    ) {
      throw new Error('Invalid reconciliation target binding');
    }
    if (seenTenants.has(tenantId)) {
      throw new Error('Duplicate tenant in reconciliation batch');
    }
    seenTenants.add(tenantId);
    captured.push({ tenantId, snapshotId, previousHold, ledgerReader, sourceReader });
  }
  return captured;
}

/** Run offline snapshot reconciliation across a bounded batch of unique tenant bindings. */
export async function runLedgerReconciliation(
  input: RunLedgerReconciliationInput,
): Promise<LedgerReconciliationRunResult> {
  if (typeof input !== 'object' || input === null) {
    throw new Error('Reconciliation input must be an object');
  }
  const recordResult = input.recordResult;
  if (typeof recordResult !== 'function') {
    throw new Error('Reconciliation recorder must be a function');
  }
  const maxTargets = input.maxTargets === undefined ? DEFAULT_MAX_TARGETS : input.maxTargets;
  if (!isValidMaxTargets(maxTargets)) {
    throw new Error(`maxTargets must be an integer between 1 and ${MAX_TARGETS}`);
  }
  const targets = captureTargets(input.targets, maxTargets);
  const limits = captureLimits(input.limits);

  const outcomes: LedgerReconciliationOutcome[] = [];
  const summary: LedgerReconciliationSummary = {
    total: targets.length,
    clean: 0,
    mismatch: 0,
    unavailable: 0,
    recordingFailed: 0,
  };

  for (const target of targets) {
    const decision = cloneDecision(
      await collectLedgerMismatch(
        {
          tenantId: target.tenantId,
          snapshotId: target.snapshotId,
          ledgerReader: target.ledgerReader,
          sourceReader: target.sourceReader,
          previousHold: target.previousHold,
        },
        limits,
      ),
    );
    const record: LedgerReconciliationRecord = {
      tenantId: target.tenantId,
      snapshotId: target.snapshotId,
      previousHold: target.previousHold,
      decision: cloneDecision(decision),
    };
    let recorded = false;
    try {
      await recordResult(record);
      recorded = true;
    } catch {
      // Handled below as recording_failed without exposing raw error details.
    }
    if (!recorded) {
      summary.recordingFailed += 1;
      outcomes.push({
        status: 'recording_failed',
        tenantId: target.tenantId,
        snapshotId: target.snapshotId,
        decision,
      });
      continue;
    }
    if (decision.observation === 'clean') {
      summary.clean += 1;
    } else if (decision.observation === 'mismatch') {
      summary.mismatch += 1;
    } else {
      summary.unavailable += 1;
    }
    outcomes.push({
      status: decision.observation,
      tenantId: target.tenantId,
      snapshotId: target.snapshotId,
      decision,
    });
  }

  return { outcomes, summary };
}
