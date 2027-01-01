import {
  evaluationDocumentDigest,
  EvaluationStoreError,
  openEvaluationStore,
  type EvaluationReceipt,
  type EvaluationRuntimeProvenance,
  type EvaluationConfiguration,
  type TenantDatabase,
} from '@ctr/db';
import type { LoadedEvaluationCorpus } from './corpus.js';
import { replayRecordedEvaluation, type RecordedEvaluationOutput } from './recorded-replay.js';
import { EvaluationRuntimeError } from './runtime.js';

type RecordedEvaluationConfiguration = Extract<
  EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

export interface RecordedRunRequest {
  /** The caller must establish tenant authorization and trust the corpus and recordings. */
  readonly tenantId: string;
  readonly runId: string;
  readonly corpus: LoadedEvaluationCorpus;
  readonly configuration: RecordedEvaluationConfiguration;
  readonly runtimeProvenance: EvaluationRuntimeProvenance;
  readonly records: readonly RecordedEvaluationOutput[];
}

// Cloning first would invoke getters and discard non-enumerable fields.
function snapshotDocument<T>(value: T): T {
  evaluationDocumentDigest(value);
  return structuredClone(value);
}

/** Persist a trusted offline recording; no provider is executed or authenticated here. */
export async function runRecordedEvaluation(
  input: RecordedRunRequest,
  database: TenantDatabase,
  signal?: AbortSignal,
): Promise<EvaluationReceipt> {
  const start = performance.now();
  const stop = new AbortController();
  let stopped: 'cancelled' | 'timed_out' | undefined;
  const abort = (reason: 'cancelled' | 'timed_out') => {
    if (!stopped) {
      stopped = reason;
      stop.abort();
    }
  };
  const externalAbort = () => abort('cancelled');
  signal?.addEventListener('abort', externalAbort, { once: true });
  if (signal?.aborted) externalAbort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (stopped) throw new EvaluationRuntimeError(stopped);
    // Snapshot the trusted inputs before any asynchronous store operation.
    const { tenantId, runId } = input;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    if (!uuid.test(tenantId) || !uuid.test(runId))
      throw new EvaluationRuntimeError('invalid_input');
    let configuration: RecordedEvaluationConfiguration;
    let runtimeProvenance: EvaluationRuntimeProvenance;
    let corpus: LoadedEvaluationCorpus;
    let records: RecordedEvaluationOutput[];
    let corpusDigest: string;
    let configurationDigest: string;
    let replay: ReturnType<typeof replayRecordedEvaluation>;
    try {
      configuration = snapshotDocument(input.configuration);
      runtimeProvenance = snapshotDocument(input.runtimeProvenance);
      const { provenance, ...content } = input.corpus;
      corpus = { ...structuredClone(content), provenance: snapshotDocument(provenance) };
      const originals = input.records;
      if (!Array.isArray(originals)) throw new EvaluationRuntimeError('invalid_input');
      records = [];
      for (let index = 0; index < originals.length; index++) {
        const record: RecordedEvaluationOutput = { ...originals[index]! };
        const { result, publication } = record;
        records.push({ ...record, ...snapshotDocument({ result, publication }) });
      }
      if (
        runtimeProvenance.runnerVersion !== 'ctr-eval/recorded-reference-v1' ||
        records.some((record) => record.result.tenantId !== tenantId)
      )
        throw new EvaluationRuntimeError('invalid_input');
      corpusDigest = evaluationDocumentDigest(corpus.provenance);
      configurationDigest = evaluationDocumentDigest(configuration);
      replay = replayRecordedEvaluation(corpus, configuration, records);
    } catch (error) {
      if (stopped) throw new EvaluationRuntimeError(stopped);
      if (error instanceof EvaluationRuntimeError) throw error;
      throw new EvaluationRuntimeError('invalid_input');
    }
    const checkDeadline = () => {
      if (performance.now() - start >= configuration.totalTimeoutMs) abort('timed_out');
    };
    checkDeadline();
    if (stopped) throw new EvaluationRuntimeError(stopped);
    timer = setTimeout(
      () => abort('timed_out'),
      configuration.totalTimeoutMs - (performance.now() - start),
    );
    const store = openEvaluationStore(database);
    const claim = await store.begin(
      {
        tenantId,
        runId,
        corpusDigest,
        configurationDigest,
        corpusProvenance: corpus.provenance,
        configuration,
        runtimeProvenance,
        leaseMs: configuration.totalTimeoutMs + 5000,
      },
      stop.signal,
    );
    checkDeadline();
    if (claim.kind === 'busy') throw new EvaluationRuntimeError(stopped ?? 'busy');
    const finishStopped = async (epoch: string, reason: 'cancelled' | 'timed_out') => {
      const results = replay.results.map((result) => ({
        ...result,
        status: 'not_run' as const,
        resultDigest: null,
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        actualFindings: 0,
        falseBlock: false,
        inlineComments: 0,
        elapsedMs: 0,
        inputTokens: 0,
        outputTokens: 0,
      }));
      await store.finish(
        {
          tenantId,
          runId,
          epoch,
          outcome: { status: reason, metrics: null },
          results,
        },
        AbortSignal.timeout(5000),
      );
    };
    if (stopped && claim.kind === 'claimed') {
      await finishStopped(claim.epoch, stopped);
      throw new EvaluationRuntimeError(stopped);
    }
    if (stopped) throw new EvaluationRuntimeError(stopped);
    let receipt: EvaluationReceipt;
    if (claim.kind === 'replayed') {
      receipt = claim.receipt;
    } else {
      try {
        receipt = await store.finish(
          { tenantId, runId, epoch: claim.epoch, outcome: replay.outcome, results: replay.results },
          stop.signal,
        );
      } catch (error) {
        checkDeadline();
        if (stopped) await finishStopped(claim.epoch, stopped);
        throw error;
      }
    }
    checkDeadline();
    if (stopped && receipt.outcome.status === 'completed')
      throw new EvaluationRuntimeError(stopped);
    if (
      receipt.runId !== runId ||
      receipt.corpusDigest !== corpusDigest ||
      receipt.configurationDigest !== configurationDigest ||
      (claim.kind === 'claimed' && receipt.epoch !== claim.epoch) ||
      !Array.isArray(receipt.results)
    )
      throw new EvaluationRuntimeError('conflict');
    for (let index = 0; index < receipt.results.length; index++) {
      const current = receipt.results[index];
      if (!current || typeof current.caseId !== 'string')
        throw new EvaluationRuntimeError('conflict');
      if (index > 0 && !(receipt.results[index - 1]!.caseId < current.caseId))
        throw new EvaluationRuntimeError('conflict');
    }
    let receiptEvidenceDigest: string;
    try {
      receiptEvidenceDigest = evaluationDocumentDigest({
        outcome: receipt.outcome,
        results: receipt.results,
      });
    } catch {
      throw new EvaluationRuntimeError('conflict');
    }
    if (receipt.evidenceDigest !== receiptEvidenceDigest)
      throw new EvaluationRuntimeError('conflict');
    if (receipt.outcome.status === 'completed') {
      const expectedResults = [...replay.results].sort((a, b) =>
        a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
      );
      const expectedEvidenceDigest = evaluationDocumentDigest({
        outcome: replay.outcome,
        results: expectedResults,
      });
      if (receiptEvidenceDigest !== expectedEvidenceDigest)
        throw new EvaluationRuntimeError('conflict');
    }
    return receipt;
  } catch (error) {
    if (error instanceof EvaluationRuntimeError) throw error;
    if (
      error instanceof EvaluationStoreError &&
      ['conflict', 'stale_lease', 'invalid_baseline'].includes(error.reason)
    )
      throw new EvaluationRuntimeError(
        error.reason as 'conflict' | 'stale_lease' | 'invalid_baseline',
      );
    throw new EvaluationRuntimeError(stopped ?? 'unavailable');
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', externalAbort);
  }
}
