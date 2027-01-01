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

function snapshotRecords(
  corpus: LoadedEvaluationCorpus,
  records: readonly RecordedEvaluationOutput[],
): RecordedEvaluationOutput[] {
  // Enforce replay's case bound before reading or cloning any entries.
  const count = Array.isArray(records) ? records.length : 0;
  if (count < 1 || count > 32 || !Array.isArray(corpus.cases) || count !== corpus.cases.length)
    throw new Error('Recorded evaluation invalid input');

  const snapshot: RecordedEvaluationOutput[] = [];
  for (let index = 0; index < count; index++) {
    if (!Object.hasOwn(records, index)) throw new Error('Recorded evaluation invalid input');
    const record = records[index];
    // Capture only the enumerable wrapper fields replay uses, each exactly once.
    const read = <K extends keyof RecordedEvaluationOutput>(
      key: K,
    ): RecordedEvaluationOutput[K] => {
      if (!record || !Object.prototype.propertyIsEnumerable.call(record, key))
        throw new Error('Recorded evaluation invalid input');
      return record[key];
    };
    const binding = {
      caseId: read('caseId'),
      caseDigest: read('caseDigest'),
      headDigest: read('headDigest'),
      corpusDigest: read('corpusDigest'),
      configurationDigest: read('configurationDigest'),
      elapsedMs: read('elapsedMs'),
    };
    const evidence = { result: read('result'), publication: read('publication') };
    // Validate before cloning so getters and hidden fields cannot disappear.
    // Replay bounds each evidence pair separately, excluding its wrapper.
    evaluationDocumentDigest(evidence);
    snapshot.push({ ...binding, ...structuredClone(evidence) });
  }
  return snapshot;
}

/** Replay one trusted recording completely before reporting its published noise budget. */
export function auditRecordedInlineNoiseBudget(
  corpus: LoadedEvaluationCorpus,
  configuration: RecordedEvaluationConfiguration,
  records: readonly RecordedEvaluationOutput[],
): RecordedNoiseBudgetAudit {
  const snapshot = snapshotRecords(corpus, records);
  const replay = replayRecordedEvaluation(corpus, configuration, snapshot);
  const byId = new Map(snapshot.map((record) => [record.caseId, record]));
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
