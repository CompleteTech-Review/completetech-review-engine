import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationOutcome,
  type EvaluationConfiguration,
} from '@ctr/db';
import type { DryRunPayload, MockReviewResult } from '@ctr/review';
import type { LoadedEvaluationCorpus } from './corpus.js';
import { aggregateEvaluationScores, scoreEvaluationCase } from './scoring.js';

type RecordedEvaluationConfiguration = Extract<
  EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

/** Synthetic evidence supplied by a trusted caller, not an execution request. */
export interface RecordedEvaluationOutput {
  readonly caseId: string;
  readonly caseDigest: string;
  readonly headDigest: string;
  readonly corpusDigest: string;
  readonly configurationDigest: string;
  readonly result: MockReviewResult;
  readonly publication: DryRunPayload;
  readonly elapsedMs: number;
}

export function replayRecordedEvaluation(
  corpus: LoadedEvaluationCorpus,
  configuration: RecordedEvaluationConfiguration,
  records: readonly RecordedEvaluationOutput[],
): { readonly results: readonly EvaluationCaseResult[]; readonly outcome: EvaluationOutcome } {
  const invalid = (): never => {
    throw new Error('Recorded evaluation invalid input');
  };
  const reference = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$/;
  const keys = [
    'mode',
    'agent',
    'agentVersion',
    'preset',
    'presetVersion',
    'model',
    'modelVersion',
    'perCaseTimeoutMs',
    'totalTimeoutMs',
  ];
  // Hashing first also rejects non-JSON values, accessors and oversized documents.
  const configurationDigest = evaluationDocumentDigest(configuration);
  const corpusDigest = evaluationDocumentDigest(corpus.provenance);
  if (
    configuration.mode !== 'recorded-reference-v1' ||
    Object.keys(configuration).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(configuration, key)) ||
    ![
      configuration.agent,
      configuration.agentVersion,
      configuration.preset,
      configuration.presetVersion,
      configuration.model,
      configuration.modelVersion,
    ].every((value) => typeof value === 'string' && reference.test(value)) ||
    !Number.isSafeInteger(configuration.perCaseTimeoutMs) ||
    configuration.perCaseTimeoutMs < 1 ||
    configuration.perCaseTimeoutMs > 10000 ||
    !Number.isSafeInteger(configuration.totalTimeoutMs) ||
    configuration.totalTimeoutMs < 1 ||
    configuration.totalTimeoutMs > 60000 ||
    corpus.id !== corpus.provenance.id ||
    corpus.revision !== corpus.provenance.revision ||
    corpus.provenance.format !== 'companion-v1+exact-matchers/v1' ||
    !Array.isArray(corpus.cases) ||
    !Array.isArray(corpus.provenance.cases) ||
    corpus.cases.length < 1 ||
    corpus.cases.length > 32 ||
    corpus.cases.length !== corpus.provenance.cases.length ||
    !Array.isArray(records) ||
    records.length !== corpus.cases.length
  )
    invalid();
  const pins = new Map(corpus.provenance.cases.map((item) => [item.id, item]));
  const byId = new Map<string, RecordedEvaluationOutput>();
  if (pins.size !== corpus.cases.length) invalid();
  for (const record of records) {
    if (
      !record ||
      byId.has(record.caseId) ||
      record.corpusDigest !== corpusDigest ||
      record.configurationDigest !== configurationDigest
    )
      invalid();
    byId.set(record.caseId, record);
  }
  const seen = new Set<string>();
  for (const item of corpus.cases) {
    const pin = pins.get(item.id);
    const record = byId.get(item.id);
    if (
      seen.has(item.id) ||
      !pin ||
      !record ||
      pin.caseDigest !== item.caseDigest ||
      pin.baseDigest !== item.baseDigest ||
      pin.headDigest !== item.headDigest ||
      pin.diffDigest !== item.diffDigest ||
      pin.expectedFindings !== item.expected.length ||
      record.caseDigest !== item.caseDigest ||
      record.headDigest !== item.headDigest
    )
      invalid();
    seen.add(item.id);
  }
  const results = corpus.cases.map((item) => {
    const record = byId.get(item.id)!;
    return scoreEvaluationCase(item, record.result, record.publication, record.elapsedMs);
  });
  return { results, outcome: { status: 'completed', metrics: aggregateEvaluationScores(results) } };
}
