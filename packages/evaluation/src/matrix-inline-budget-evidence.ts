import { auditRecordedInlineNoiseBudget } from './recorded-noise-budget-audit.js';
import {
  preflightRecordedMatrix,
  type RecordedMatrixPreflightInput,
} from './recorded-matrix-preflight.js';

export interface MatrixInlineBudgetEvidenceRun {
  readonly runId: string;
  readonly corpusDigest: string;
  readonly configurationDigest: string;
  readonly caseCount: number;
  readonly totals: {
    readonly evaluatedOccurrences: number;
    readonly configuredCap: number;
    readonly inlineComments: number;
    readonly summaryOnlyOccurrences: number;
  };
}

export interface MatrixInlineBudgetEvidence {
  readonly runs: readonly MatrixInlineBudgetEvidenceRun[];
}

/** Preflight and audit an entire recorded matrix before returning any evidence. */
export function matrixInlineBudgetEvidence(
  input: RecordedMatrixPreflightInput,
): MatrixInlineBudgetEvidence {
  const requests = preflightRecordedMatrix(input);
  const runs = requests.map((request): MatrixInlineBudgetEvidenceRun => {
    const audit = auditRecordedInlineNoiseBudget(
      request.corpus,
      request.configuration,
      request.records,
    );
    return {
      runId: request.runId,
      corpusDigest: audit.corpusDigest,
      configurationDigest: audit.configurationDigest,
      caseCount: audit.cases.length,
      totals: audit.totals,
    };
  });
  return { runs };
}
