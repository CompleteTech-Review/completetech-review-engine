import {
  evaluationDocumentDigest,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import {
  disciplineCorpusMetrics,
  type DisciplineCaseAssignment,
  type DisciplineCorpusIdentity,
} from './discipline-corpus-metrics.js';
import { groupedReceiptReport, type GroupedReceiptInput } from './grouped-receipt-report.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

export interface DisciplineReceiptsInput {
  /** Trusted corpus identity and assignments, supplied independently of run output. */
  readonly corpus: DisciplineCorpusIdentity;
  readonly assignments: readonly DisciplineCaseAssignment[];
  /** Receipts and pinned configurations from one trusted tenant. */
  readonly runs: readonly {
    readonly receipt: EvaluationReceipt;
    readonly configuration: RecordedConfiguration;
  }[];
}

export interface DisciplineReceiptsReport {
  readonly version: 1;
  readonly corpus: DisciplineCorpusIdentity;
  readonly rows: readonly {
    readonly runId: string;
    readonly configuration: RecordedConfiguration;
    readonly discipline: string;
    readonly cleanCases: number;
    readonly falseBlocks: number;
    readonly falseBlockRate: number | null;
  }[];
  readonly incompleteRuns: readonly {
    readonly runId: string;
    readonly status: string;
    readonly configuration: RecordedConfiguration;
  }[];
}

function reference(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(value);
}

/** Offline composition of trusted recorded receipts and independently supplied discipline labels. */
export function disciplineReceipts(input: DisciplineReceiptsInput): DisciplineReceiptsReport {
  evaluationDocumentDigest(input.corpus);
  evaluationDocumentDigest(input.assignments);
  if (
    !input.corpus ||
    !reference(input.corpus.id) ||
    !reference(input.corpus.revision) ||
    typeof input.corpus.digest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(input.corpus.digest) ||
    !Array.isArray(input.assignments) ||
    input.assignments.length < 1 ||
    input.assignments.length > 32 ||
    !Array.isArray(input.runs) ||
    input.runs.length > 10000
  )
    throw new Error('Invalid discipline receipt input');

  const assignedCaseIds = new Set<string>();
  for (const assignment of input.assignments) {
    if (
      !assignment ||
      !reference(assignment.caseId) ||
      !reference(assignment.discipline) ||
      assignedCaseIds.has(assignment.caseId)
    )
      throw new Error('Invalid discipline receipt assignments');
    assignedCaseIds.add(assignment.caseId);
  }

  const receiptInputs: GroupedReceiptInput[] = input.runs.map((run) => ({
    receipt: run.receipt,
    configuration: run.configuration,
  }));
  // Validate every recorded receipt, including incomplete runs and exact replays.
  groupedReceiptReport(receiptInputs);

  const seen = new Map<string, EvaluationReceipt>();
  const rows: DisciplineReceiptsReport['rows'][number][] = [];
  const incompleteRuns: DisciplineReceiptsReport['incompleteRuns'][number][] = [];
  for (const run of input.runs) {
    const { receipt, configuration } = run;
    if (receipt.corpusDigest !== input.corpus.digest) throw new Error('Corpus digest mismatch');
    if (seen.has(receipt.runId)) continue;
    seen.set(receipt.runId, receipt);
    if (receipt.outcome.status !== 'completed') {
      incompleteRuns.push({
        runId: receipt.runId,
        status: receipt.outcome.status,
        configuration,
      });
      continue;
    }

    const report = disciplineCorpusMetrics({
      corpus: input.corpus,
      assignments: input.assignments,
      results: receipt.results,
    });
    for (const group of report.disciplines) {
      rows.push({
        runId: receipt.runId,
        configuration,
        discipline: group.discipline,
        cleanCases: group.metrics.cleanCases,
        falseBlocks: group.metrics.falseBlocks,
        falseBlockRate: group.metrics.falseBlockRate,
      });
    }
  }

  rows.sort((a, b) =>
    a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : a.discipline.localeCompare(b.discipline),
  );
  incompleteRuns.sort((a, b) => (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0));
  return {
    version: 1,
    corpus: Object.freeze({ ...input.corpus }),
    rows: Object.freeze(rows.map((row) => Object.freeze(row))),
    incompleteRuns: Object.freeze(incompleteRuns.map((run) => Object.freeze(run))),
  };
}
