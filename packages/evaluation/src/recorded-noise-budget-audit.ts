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

/** Replay one trusted recording completely before reporting its published noise budget. */
export function auditRecordedInlineNoiseBudget(
  corpus: LoadedEvaluationCorpus,
  configuration: RecordedEvaluationConfiguration,
  records: readonly RecordedEvaluationOutput[],
): RecordedNoiseBudgetAudit {
  // Validate and copy once so replay and the reported rows use identical plain data.
  evaluationDocumentDigest(records);
  const recording = structuredClone(records);
  const replay = replayRecordedEvaluation(corpus, configuration, recording);
  const byId = new Map(recording.map((record) => [record.caseId, record]));
  const cases = replay.results.map((result): RecordedNoiseBudgetCase => {
    const record = byId.get(result.caseId);
    if (!record) throw new Error('Recorded evaluation invalid input');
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
      throw new Error('Recorded evaluation invalid input');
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
    throw new Error('Recorded evaluation invalid input');
  return {
    corpusDigest: evaluationDocumentDigest(corpus.provenance),
    configurationDigest: evaluationDocumentDigest(configuration),
    cases,
    totals,
  };
}
