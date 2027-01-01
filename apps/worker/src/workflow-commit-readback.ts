import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import type { PinnedNodeCompletionSnapshot } from './resume-pinned-node.js';
import type { WorkflowCompletionCommitRequest } from './workflow-completion-commit.js';

export interface WorkflowCommitReadbackScope {
  tenantId: string;
  runId: string;
  versionId: string;
}

export interface WorkflowCommitReadbackReader {
  readSnapshot(
    scope: WorkflowCommitReadbackScope,
  ): Promise<PinnedNodeCompletionSnapshot | undefined>;
}

export interface WorkflowCommitReadbackInput {
  selection: PinnedWorkflowSelection;
  runId: string;
  document: WorkflowDocument;
  contentDigest: string;
  /** The exact request captured when commitWorkflowNodeCompletion was called. */
  request: WorkflowCompletionCommitRequest;
  reader: WorkflowCommitReadbackReader;
  /**
   * Trusted output comparison supplied by the caller.
   * Must return `true` strictly when two output values are equivalent.
   */
  outputsEqual: (expected: unknown, observed: unknown) => boolean;
}

export type WorkflowCommitReadbackConflictReason =
  | 'invalid_snapshot'
  | 'binding_mismatch'
  | 'pin_mismatch'
  | 'invalid_ledger'
  | 'later_revision'
  | 'ledger_mismatch'
  | 'outputs_mismatch';

export type WorkflowCommitReadbackResult =
  | {
      kind: 'confirmed_committed';
      ledger: WorkflowCompletionLedger;
      outputs: Readonly<Record<string, unknown>>;
    }
  | {
      kind: 'unchanged_predecessor';
      ledger: WorkflowCompletionLedger;
    }
  | {
      kind: 'conflict';
      reason: WorkflowCommitReadbackConflictReason;
    }
  | {
      kind: 'unavailable';
      reason: 'not_found' | 'read_failed';
    };

function isNonEmptyTrimmedString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cloneLedger(ledger: WorkflowCompletionLedger): WorkflowCompletionLedger {
  return {
    key: ledger.key,
    version: ledger.version,
    contentDigest: ledger.contentDigest,
    records: ledger.records.map((record) => ({
      nodeId: record.nodeId,
      status: record.status,
    })),
  };
}

function cloneOutputMap(source: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const target: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    target[key] = source[key];
  }
  return target;
}

function ledgersEqual(left: WorkflowCompletionLedger, right: WorkflowCompletionLedger): boolean {
  if (
    left.key !== right.key ||
    left.version !== right.version ||
    left.contentDigest !== right.contentDigest ||
    left.records.length !== right.records.length
  ) {
    return false;
  }
  for (let i = 0; i < left.records.length; i += 1) {
    const a = left.records[i];
    const b = right.records[i];
    if (!a || !b || a.nodeId !== b.nodeId || a.status !== b.status) {
      return false;
    }
  }
  return true;
}

function outputsMatch(
  expected: Readonly<Record<string, unknown>>,
  observed: Readonly<Record<string, unknown>>,
  outputsEqual: (expected: unknown, observed: unknown) => boolean,
): boolean {
  const expectedKeys = Object.keys(expected);
  const observedKeys = Object.keys(observed);
  if (expectedKeys.length !== observedKeys.length) {
    return false;
  }
  for (const key of expectedKeys) {
    if (!Object.hasOwn(observed, key)) {
      return false;
    }
    try {
      if (outputsEqual(expected[key], observed[key]) !== true) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Reconcile an `acknowledgement_unknown` outcome from `commitWorkflowNodeCompletion`
 * by performing one read-only snapshot readback.
 *
 * Never invokes node handlers, commits, or retries. Confirms only an exact readback
 * of the captured proposed ledger and outputs.
 */
export async function reconcileWorkflowCommitReadback(
  input: WorkflowCommitReadbackInput,
): Promise<WorkflowCommitReadbackResult> {
  const runId = input.runId;
  if (!isNonEmptyTrimmedString(runId)) {
    throw new Error('Invalid run id');
  }
  const selection = {
    tenantId: input.selection.tenantId,
    versionId: input.selection.versionId,
    templateKey: input.selection.templateKey,
    expectedDigest: input.selection.expectedDigest,
  };
  if (
    !isNonEmptyTrimmedString(selection.tenantId) ||
    !isNonEmptyTrimmedString(selection.versionId)
  ) {
    throw new Error('Invalid pinned workflow selection');
  }
  const contentDigest = input.contentDigest;
  if (typeof contentDigest !== 'string' || !/^[0-9a-f]{64}$/.test(contentDigest)) {
    throw new Error('Invalid workflow content digest');
  }
  if (typeof input.outputsEqual !== 'function') {
    throw new Error('Invalid output comparator');
  }

  const document = WorkflowDocumentSchema.parse(input.document);
  if (selection.templateKey !== document.key || selection.expectedDigest !== contentDigest) {
    throw new Error('Pinned workflow selection does not match document');
  }

  const rawRequest = input.request;
  if (
    !rawRequest ||
    rawRequest.tenantId !== selection.tenantId ||
    rawRequest.runId !== runId ||
    rawRequest.versionId !== selection.versionId
  ) {
    throw new Error('Commit request binding mismatch');
  }
  if (!rawRequest.expectedLedger || !rawRequest.ledger || !isPlainRecord(rawRequest.outputs)) {
    throw new Error('Invalid commit request');
  }

  const expectedLedger = cloneLedger(rawRequest.expectedLedger);
  const proposedLedger = cloneLedger(rawRequest.ledger);
  const proposedOutputs = cloneOutputMap(rawRequest.outputs);

  if (
    expectedLedger.key !== document.key ||
    expectedLedger.version !== document.version ||
    expectedLedger.contentDigest !== contentDigest ||
    proposedLedger.key !== document.key ||
    proposedLedger.version !== document.version ||
    proposedLedger.contentDigest !== contentDigest
  ) {
    throw new Error('Commit request ledger does not match pinned workflow');
  }

  const predecessorReplay = replayWorkflowGraph(document, contentDigest, expectedLedger);
  replayWorkflowGraph(document, contentDigest, proposedLedger);

  if (
    proposedLedger.records.length !== expectedLedger.records.length + 1 ||
    expectedLedger.records.some((record, index) => {
      const candidate = proposedLedger.records[index];
      return !candidate || candidate.nodeId !== record.nodeId || candidate.status !== record.status;
    })
  ) {
    throw new Error('Commit request ledger is not a single advancement from predecessor');
  }

  const appended = proposedLedger.records[proposedLedger.records.length - 1]!;
  if (!predecessorReplay.ready.includes(appended.nodeId)) {
    throw new Error('Commit request node was not ready in predecessor ledger');
  }
  if (appended.status === 'failed' && Object.hasOwn(proposedOutputs, appended.nodeId)) {
    throw new Error('Failed completion request must not include node output');
  }

  let observed: PinnedNodeCompletionSnapshot | undefined;
  try {
    observed = await input.reader.readSnapshot({
      tenantId: selection.tenantId,
      runId,
      versionId: selection.versionId,
    });
  } catch {
    return { kind: 'unavailable', reason: 'read_failed' };
  }

  if (observed === undefined || observed === null) {
    return { kind: 'unavailable', reason: 'not_found' };
  }

  if (
    !observed.ledger ||
    !observed.ledger.ledger ||
    !Array.isArray(observed.ledger.ledger.records) ||
    !observed.outputs ||
    !isPlainRecord(observed.outputs.values)
  ) {
    return { kind: 'conflict', reason: 'invalid_snapshot' };
  }

  if (
    observed.ledger.tenantId !== selection.tenantId ||
    observed.outputs.tenantId !== selection.tenantId ||
    observed.ledger.runId !== runId ||
    observed.outputs.runId !== runId ||
    observed.ledger.versionId !== selection.versionId ||
    observed.outputs.versionId !== selection.versionId
  ) {
    return { kind: 'conflict', reason: 'binding_mismatch' };
  }

  const observedLedger = cloneLedger(observed.ledger.ledger);
  if (
    observedLedger.key !== document.key ||
    observedLedger.version !== document.version ||
    observedLedger.contentDigest !== contentDigest
  ) {
    return { kind: 'conflict', reason: 'pin_mismatch' };
  }

  try {
    replayWorkflowGraph(document, contentDigest, observedLedger);
  } catch {
    return { kind: 'conflict', reason: 'invalid_ledger' };
  }

  if (ledgersEqual(observedLedger, proposedLedger)) {
    const observedOutputs = cloneOutputMap(observed.outputs.values);
    if (!outputsMatch(proposedOutputs, observedOutputs, input.outputsEqual)) {
      return { kind: 'conflict', reason: 'outputs_mismatch' };
    }
    return {
      kind: 'confirmed_committed',
      ledger: observedLedger,
      outputs: observedOutputs,
    };
  }

  if (ledgersEqual(observedLedger, expectedLedger)) {
    return {
      kind: 'unchanged_predecessor',
      ledger: observedLedger,
    };
  }

  if (observedLedger.records.length > proposedLedger.records.length) {
    return { kind: 'conflict', reason: 'later_revision' };
  }

  return { kind: 'conflict', reason: 'ledger_mismatch' };
}
