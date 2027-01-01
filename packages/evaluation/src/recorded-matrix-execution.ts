import { evaluationDocumentDigest, type EvaluationReceipt, type TenantDatabase } from '@ctr/db';
import {
  groupedReceiptReport,
  type GroupedReceiptInput,
  type GroupedReceiptReport,
} from './grouped-receipt-report.js';
import {
  preflightRecordedMatrix,
  type RecordedMatrixPreflightInput,
} from './recorded-matrix-preflight.js';
import { runRecordedEvaluation, type RecordedRunRequest } from './recorded-run.js';
import { EvaluationRuntimeError } from './runtime.js';

type InterruptionReason = EvaluationRuntimeError['reason'] | 'invalid_receipt';

export type RecordedMatrixExecution =
  | {
      readonly status: 'complete';
      readonly receipts: readonly EvaluationReceipt[];
      readonly report: GroupedReceiptReport;
    }
  | {
      readonly status: 'interrupted';
      /** First cell without a verified receipt, even if its commit succeeded. */
      readonly runId: string;
      readonly reason: InterruptionReason;
      readonly receipts: readonly EvaluationReceipt[];
      readonly report: null;
    };

function checkedCell(
  request: RecordedRunRequest,
  returned: EvaluationReceipt,
): GroupedReceiptInput {
  // Reject non-document properties before detaching the receipt from the store.
  evaluationDocumentDigest(returned);
  const receipt = structuredClone(returned);
  const { configuration, corpus } = request;
  if (
    receipt.runId !== request.runId ||
    receipt.corpusDigest !== evaluationDocumentDigest(corpus.provenance) ||
    receipt.configurationDigest !== evaluationDocumentDigest(configuration) ||
    receipt.baselineRunId !== null ||
    evaluationDocumentDigest(receipt.runtimeProvenance) !==
      evaluationDocumentDigest(request.runtimeProvenance) ||
    receipt.results.length !== corpus.provenance.cases.length
  )
    throw new Error('Recorded matrix receipt mismatch');

  const scores = new Map(receipt.results.map((score) => [score.caseId, score]));
  for (const pin of corpus.provenance.cases) {
    const score = scores.get(pin.id);
    if (
      !score ||
      score.caseDigest !== pin.caseDigest ||
      score.headDigest !== pin.headDigest ||
      score.expectedFindings !== pin.expectedFindings
    )
      throw new Error('Recorded matrix case mismatch');
  }
  // Runs with identical corpus and configuration pins can have different recordings.
  if (receipt.outcome.status === 'completed') {
    for (const { caseId, result, publication, elapsedMs } of request.records) {
      const score = scores.get(caseId);
      if (
        score?.resultDigest !== evaluationDocumentDigest({ result, publication }) ||
        score.elapsedMs !== elapsedMs
      )
        throw new Error('Recorded matrix recording mismatch');
    }
  }

  // Validate the evidence and metrics before dispatching another cell. The
  // configuration comes from the preflight snapshot, independently of the store.
  const cell = { receipt, configuration };
  groupedReceiptReport([cell]);
  return cell;
}

/** The caller authorizes one tenant and supplies trusted recordings and inventory. */
export async function executeRecordedMatrix(
  input: RecordedMatrixPreflightInput,
  database: TenantDatabase,
  signal?: AbortSignal,
): Promise<RecordedMatrixExecution> {
  const requests = preflightRecordedMatrix(input);
  const cells: GroupedReceiptInput[] = [];
  const receipts = () => cells.map((cell) => cell.receipt);
  const interrupted = (runId: string, reason: InterruptionReason): RecordedMatrixExecution => ({
    status: 'interrupted',
    runId,
    reason,
    receipts: receipts(),
    report: null,
  });

  for (const request of requests) {
    if (signal?.aborted) return interrupted(request.runId, 'cancelled');
    let receipt: EvaluationReceipt;
    try {
      receipt = await runRecordedEvaluation(request, database, signal);
    } catch (error) {
      if (!(error instanceof EvaluationRuntimeError)) throw error;
      return interrupted(request.runId, error.reason);
    }
    try {
      cells.push(checkedCell(request, receipt));
    } catch {
      return interrupted(request.runId, 'invalid_receipt');
    }
  }

  return { status: 'complete', receipts: receipts(), report: groupedReceiptReport(cells) };
}
