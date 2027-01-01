import type { EvaluationReceipt } from '@ctr/db';
import {
  fullSuiteResults,
  type ExpectedSuiteRun,
  type FullSuiteDelivery,
  type OwnerNotifier,
} from './full-suite-results.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';

/** The evaluation store's read boundary, injectable for offline reporting. */
export interface EvaluationReceiptReader {
  read(request: {
    readonly tenantId: string;
    readonly runId: string;
  }): Promise<EvaluationReceipt | undefined>;
}

export interface StoredSuiteRun {
  readonly runId: string;
  readonly configuration: ExpectedSuiteRun['configuration'];
}

/** Reads a trusted tenant's bounded roster, then builds the offline suite report. */
export async function storedSuiteReadback(input: {
  readonly tenantId: string;
  readonly runKind: 'nightly' | 'pre-release';
  readonly expected: readonly ExpectedSuiteRun[];
  readonly runs: readonly StoredSuiteRun[];
  readonly read: EvaluationReceiptReader['read'];
  readonly notifier: OwnerNotifier;
}): Promise<FullSuiteDelivery> {
  if (
    !input ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(input.tenantId) ||
    !Array.isArray(input.expected) ||
    input.expected.length > 1000 ||
    !Array.isArray(input.runs) ||
    input.runs.length > 10000 ||
    typeof input.read !== 'function'
  )
    throw new Error('Invalid stored suite readback input');

  const runIds = new Set<string>();
  for (const run of input.runs) {
    if (
      !run ||
      typeof run.runId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(run.runId) ||
      runIds.has(run.runId)
    )
      throw new Error('Invalid or duplicate stored suite run ID');
    runIds.add(run.runId);
  }

  const receipts: GroupedReceiptInput[] = [];
  for (const run of input.runs) {
    // Read exceptions deliberately propagate: a failed lookup is not an empty lookup.
    const receipt = await input.read({ tenantId: input.tenantId, runId: run.runId });
    if (receipt === undefined) continue;
    if (receipt.runId !== run.runId)
      throw new Error('Evaluation store returned a different run ID');
    receipts.push({ receipt, configuration: run.configuration });
  }

  return fullSuiteResults({
    runKind: input.runKind,
    expected: input.expected,
    receipts,
    notifier: input.notifier,
  });
}
