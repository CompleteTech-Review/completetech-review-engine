import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import type { LoadedEvaluationCorpus } from './corpus.js';
import { replayRecordedEvaluation, type RecordedEvaluationOutput } from './recorded-replay.js';

type RecordedEvaluationConfiguration = Extract<
  EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

export interface RecordedNoiseBudgetCase {
  readonly caseId: string;
  readonly evaluatedOccurrences: number;
  readonly configuredCap: number;
  readonly inlineComments: number;
  readonly summaryOnlyOccurrences: number;
  readonly capReached: boolean;
  readonly status: 'zero_budget' | 'no_findings' | 'findings';
}

export interface RecordedNoiseBudgetAudit {
  readonly corpusDigest: string;
  readonly configurationDigest: string;
  readonly cases: readonly RecordedNoiseBudgetCase[];
  readonly totals: {
    readonly evaluatedOccurrences: number;
    readonly configuredCap: number;
    readonly inlineComments: number;
    readonly summaryOnlyOccurrences: number;
  };
}

function invalid(): never {
  throw new Error('Recorded evaluation invalid input');
}

// Cloning first would invoke getters and discard non-enumerable fields.
function snapshotDocument<T>(value: T): { readonly value: T; readonly digest: string } {
  const digest = evaluationDocumentDigest(value);
  return { value: structuredClone(value), digest };
}

/** Replay one trusted recording completely before reporting its published noise budget. */
export function auditRecordedInlineNoiseBudget(
  corpus: LoadedEvaluationCorpus,
  configuration: RecordedEvaluationConfiguration,
  records: readonly RecordedEvaluationOutput[],
): RecordedNoiseBudgetAudit {
  const capturedConfiguration = snapshotDocument(configuration);
  const { provenance, ...content } = corpus;
  const capturedProvenance = snapshotDocument(provenance);
  const capturedCorpus: LoadedEvaluationCorpus = {
    ...structuredClone(content),
    provenance: capturedProvenance.value,
  };
  if (
    !Array.isArray(records) ||
    !Array.isArray(capturedCorpus.cases) ||
    capturedCorpus.cases.length < 1 ||
    capturedCorpus.cases.length > 32 ||
    records.length !== capturedCorpus.cases.length
  )
    invalid();
  const capturedRecords: RecordedEvaluationOutput[] = [];
  for (let index = 0; index < records.length; index++) {
    const record: RecordedEvaluationOutput = { ...records[index]! };
    const { result, publication } = record;
    capturedRecords.push({
      ...record,
      ...snapshotDocument({ result, publication }).value,
    });
  }
  const replay = replayRecordedEvaluation(
    capturedCorpus,
    capturedConfiguration.value,
    capturedRecords,
  );
  const byId = new Map(capturedRecords.map((record) => [record.caseId, record]));
  const cases = replay.results.map((result): RecordedNoiseBudgetCase => {
    const record = byId.get(result.caseId);
    if (!record) invalid();
    const { findings } = record.publication.summary;
    const evaluatedOccurrences = record.publication.noiseBudget.evaluated;
    const inlineComments = record.publication.review.comments.length;
    const summaryOnlyOccurrences = record.publication.noiseBudget.summaryFindingIds.length;
    const configuredCap = record.publication.noiseBudget.maxInlineComments;
    if (
      evaluatedOccurrences !== findings.total ||
      inlineComments !== findings.inline ||
      summaryOnlyOccurrences !== findings.summaryOnly ||
      evaluatedOccurrences !== result.actualFindings ||
      inlineComments !== result.inlineComments ||
      evaluatedOccurrences !== inlineComments + summaryOnlyOccurrences
    )
      invalid();
    return {
      caseId: result.caseId,
      evaluatedOccurrences,
      configuredCap,
      inlineComments,
      summaryOnlyOccurrences,
      capReached: evaluatedOccurrences > 0 && inlineComments >= configuredCap,
      status:
        configuredCap === 0
          ? 'zero_budget'
          : evaluatedOccurrences === 0
            ? 'no_findings'
            : 'findings',
    };
  });
  const totals = cases.reduce(
    (sum, item) => ({
      evaluatedOccurrences: sum.evaluatedOccurrences + item.evaluatedOccurrences,
      configuredCap: sum.configuredCap + item.configuredCap,
      inlineComments: sum.inlineComments + item.inlineComments,
      summaryOnlyOccurrences: sum.summaryOnlyOccurrences + item.summaryOnlyOccurrences,
    }),
    { evaluatedOccurrences: 0, configuredCap: 0, inlineComments: 0, summaryOnlyOccurrences: 0 },
  );
  if (
    totals.inlineComments / replay.results.length !== replay.outcome.metrics?.inlineCommentsPerPr ||
    cases.reduce((sum, item) => sum + item.evaluatedOccurrences, 0) !==
      replay.results.reduce((sum, item) => sum + item.actualFindings, 0)
  )
    invalid();
  return {
    corpusDigest: capturedProvenance.digest,
    configurationDigest: capturedConfiguration.digest,
    cases,
    totals,
  };
}
