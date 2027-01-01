import { performance } from 'node:perf_hooks';
import {
  evaluationDocumentDigest,
  EvaluationStoreError,
  openEvaluationStore,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
  type EvaluationStatus,
  type TenantDatabase,
} from '@ctr/db';
import { executeMockStage, type MockStageResult } from '@ctr/review';
import {
  EvaluationCorpusError,
  evaluationHeadSha,
  loadEvaluationCorpus,
  type LoadedEvaluationCase,
} from './corpus.js';
import { aggregateEvaluationScores, scoreEvaluationCase } from './scoring.js';
import { observeEvaluationRuntime } from './provenance.js';
import { comparePrecision, type RegressionPolicy } from './regression-policy.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function safeText(value: string): boolean {
  return !Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 32 || (code >= 127 && code <= 159) || (code >= 0xd800 && code <= 0xdfff);
  });
}
export class EvaluationRuntimeError extends Error {
  constructor(
    readonly reason:
      | 'invalid_input'
      | 'busy'
      | 'cancelled'
      | 'timed_out'
      | 'unavailable'
      | 'conflict'
      | 'stale_lease'
      | 'invalid_baseline',
  ) {
    super(`Evaluation runtime ${reason}`);
    this.name = 'EvaluationRuntimeError';
  }
}
export interface EvaluationRunRequest {
  /** Verified operator/server binding, never read from a corpus case. */
  readonly tenantId: string;
  readonly runId: string;
  readonly root: string;
  readonly manifestPath: string;
  readonly perCaseTimeoutMs?: number;
  readonly totalTimeoutMs?: number;
  readonly baselineRunId?: string;
}
export interface EvaluationReport {
  readonly receipt: EvaluationReceipt;
  readonly presetReport: {
    readonly version: 1;
    readonly preset: 'default';
    readonly status: EvaluationStatus;
    readonly metrics: EvaluationReceipt['outcome']['metrics'];
    readonly timeToFirstReview: null;
    readonly timeToFirstReviewStatus: 'not_measured';
    readonly costPerPr: null;
    readonly costPerPrStatus: 'not_measured';
  };
  readonly baseline: {
    readonly status: 'not_requested' | 'passed' | 'regressed' | 'not_comparable';
    readonly runId: string | null;
    readonly policy?: RegressionPolicy;
  };
}

function requestSnapshot(
  input: EvaluationRunRequest,
): Required<Omit<EvaluationRunRequest, 'baselineRunId'>> & { baselineRunId?: string } {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype)
    throw new EvaluationRuntimeError('invalid_input');
  const allowed = [
    'tenantId',
    'runId',
    'root',
    'manifestPath',
    'perCaseTimeoutMs',
    'totalTimeoutMs',
    'baselineRunId',
  ];
  const values: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string' || !allowed.includes(key))
      throw new EvaluationRuntimeError('invalid_input');
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable)
      throw new EvaluationRuntimeError('invalid_input');
    values[key] = descriptor.value;
  }
  const perCaseTimeoutMs =
    values['perCaseTimeoutMs'] === undefined ? 10000 : values['perCaseTimeoutMs'];
  const totalTimeoutMs = values['totalTimeoutMs'] === undefined ? 60000 : values['totalTimeoutMs'];
  if (
    typeof values['tenantId'] !== 'string' ||
    !UUID.test(values['tenantId']) ||
    typeof values['runId'] !== 'string' ||
    !UUID.test(values['runId']) ||
    !['root', 'manifestPath'].every(
      (key) =>
        typeof values[key] === 'string' &&
        values[key].length > 0 &&
        values[key].length <= 4096 &&
        safeText(values[key]),
    ) ||
    typeof perCaseTimeoutMs !== 'number' ||
    !Number.isSafeInteger(perCaseTimeoutMs) ||
    perCaseTimeoutMs < 1 ||
    perCaseTimeoutMs > 10000 ||
    typeof totalTimeoutMs !== 'number' ||
    !Number.isSafeInteger(totalTimeoutMs) ||
    totalTimeoutMs < 1 ||
    totalTimeoutMs > 60000 ||
    (values['baselineRunId'] !== undefined &&
      (typeof values['baselineRunId'] !== 'string' ||
        !UUID.test(values['baselineRunId']) ||
        values['baselineRunId'] === values['runId']))
  )
    throw new EvaluationRuntimeError('invalid_input');
  return Object.freeze({
    tenantId: values['tenantId'],
    runId: values['runId'],
    root: values['root'] as string,
    manifestPath: values['manifestPath'] as string,
    perCaseTimeoutMs,
    totalTimeoutMs,
    ...(values['baselineRunId'] === undefined
      ? {}
      : { baselineRunId: values['baselineRunId'] as string }),
  });
}

function unscored(
  item: LoadedEvaluationCase,
  status: Exclude<EvaluationStatus, 'completed'> | 'not_run',
  stage?: MockStageResult,
  elapsedMs = 0,
): EvaluationCaseResult {
  return {
    caseId: item.id,
    caseDigest: item.caseDigest,
    headDigest: item.headDigest,
    resultDigest: stage ? evaluationDocumentDigest(stage) : null,
    status,
    truePositives: 0,
    falsePositives: 0,
    falseNegatives: 0,
    blockingTruePositives: 0,
    blockingFalsePositives: 0,
    expectedFindings: item.expected.length,
    actualFindings: 0,
    clean: item.expected.length === 0,
    falseBlock: false,
    inlineComments: 0,
    elapsedMs,
    inputTokens: 0,
    outputTokens: 0,
  };
}

function matchesReceiptBinding(
  receipt: EvaluationReceipt,
  expectedRunId: string,
  corpusDigest: string,
  configurationDigest: string,
): boolean {
  if (
    receipt.runId !== expectedRunId ||
    receipt.corpusDigest !== corpusDigest ||
    receipt.configurationDigest !== configurationDigest
  )
    return false;
  try {
    return evaluationDocumentDigest(receipt.configuration) === configurationDigest;
  } catch {
    return false;
  }
}

/** Fixed local-reference execution; corpus data cannot choose a model, tenant or executable. */
export async function runEvaluation(
  input: EvaluationRunRequest,
  database: TenantDatabase,
  signal?: AbortSignal,
): Promise<EvaluationReport> {
  const request = requestSnapshot(input);
  const stopping = new AbortController();
  let stopped: 'cancelled' | 'timed_out' | undefined;
  const stop = (reason: 'cancelled' | 'timed_out'): void => {
    if (stopped) return;
    stopped = reason;
    stopping.abort();
  };
  const externalAbort = (): void => stop('cancelled');
  const start = performance.now();
  const timer = setTimeout(() => stop('timed_out'), request.totalTimeoutMs);
  signal?.addEventListener('abort', externalAbort, { once: true });
  if (signal?.aborted) externalAbort();
  try {
    if (stopped) throw new EvaluationRuntimeError(stopped);
    const corpus = await loadEvaluationCorpus(request.root, request.manifestPath, stopping.signal);
    const runtimeProvenance = await observeEvaluationRuntime();
    if (stopped) throw new EvaluationRuntimeError(stopped);
    const configuration: EvaluationConfiguration = Object.freeze({
      mode: 'mock-default-v1',
      agent: 'mock-reviewer',
      agentVersion: '1.0.0',
      model: 'ctr-mock/heuristic-v1',
      preset: 'default',
      perCaseTimeoutMs: request.perCaseTimeoutMs,
      totalTimeoutMs: request.totalTimeoutMs,
    });
    const corpusDigest = evaluationDocumentDigest(corpus.provenance);
    const configurationDigest = evaluationDocumentDigest(configuration);
    const store = openEvaluationStore(database);
    const claim = await store.begin(
      {
        tenantId: request.tenantId,
        runId: request.runId,
        corpusDigest,
        configurationDigest,
        corpusProvenance: corpus.provenance,
        configuration,
        runtimeProvenance,
        leaseMs: request.totalTimeoutMs + 5000,
        ...(request.baselineRunId === undefined ? {} : { baselineRunId: request.baselineRunId }),
      },
      stopping.signal,
    );
    if (claim.kind === 'busy') throw new EvaluationRuntimeError('busy');
    let receipt: EvaluationReceipt;
    if (claim.kind === 'replayed') {
      if (stopped) throw new EvaluationRuntimeError(stopped);
      receipt = claim.receipt;
    } else {
      const results: EvaluationCaseResult[] = [];
      let status: EvaluationStatus = 'completed';
      for (const [index, item] of corpus.cases.entries()) {
        if (stopped || status !== 'completed') {
          results.push(unscored(item, 'not_run'));
          continue;
        }
        const remaining = Math.floor(request.totalTimeoutMs - (performance.now() - start));
        if (remaining < 1) {
          stop('timed_out');
          results.push(unscored(item, 'not_run'));
          continue;
        }
        const before = performance.now();
        const stage = await executeMockStage(
          {
            tenantId: request.tenantId,
            repository: item.repository,
            // Internal positive sequence for the existing pipeline, not a real GitHub PR.
            pullRequestNumber: index + 1,
            headSha: evaluationHeadSha(item.headDigest),
            files: [{ path: item.path, content: item.headContent }],
          },
          Math.min(request.perCaseTimeoutMs, remaining),
          stopping.signal,
        );
        const elapsedMs = performance.now() - before;
        if (stage.executionStatus !== 'completed') {
          status = stage.executionStatus;
          results.push(unscored(item, status, stage, elapsedMs));
          continue;
        }
        const result = stage.evidence.result;
        const publication = stage.evidence.publication;
        if (
          !result ||
          !publication ||
          !['approved', 'approved_with_notes', 'changes_requested'].includes(
            result.workflowState.state,
          ) ||
          result.decision.outcome === 'incomplete'
        ) {
          status = result?.workflowState.state === 'failed' ? 'failed' : 'incomplete';
          results.push(unscored(item, status, stage, elapsedMs));
          continue;
        }
        results.push(scoreEvaluationCase(item, result, publication, elapsedMs));
      }
      if (stopped) status = stopped;
      // A cancellation record may need its own short persistence grace period after
      // the actual owned worker has already terminated. It is never a success path.
      const finalizeSignal = stopped ? AbortSignal.timeout(5000) : stopping.signal;
      receipt = await store.finish(
        {
          tenantId: request.tenantId,
          runId: request.runId,
          epoch: claim.epoch,
          outcome: {
            status,
            metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
          },
          results,
        },
        finalizeSignal,
      );
    }
    // Both first completion and replay must bind the receipt to this invocation's
    // requested run, corpus, configuration and baseline association before reporting
    // a preset label or requesting a baseline comparison.
    const expectedBaselineRunId = request.baselineRunId ?? null;
    if (
      !matchesReceiptBinding(receipt, request.runId, corpusDigest, configurationDigest) ||
      receipt.baselineRunId !== expectedBaselineRunId
    )
      throw new EvaluationRuntimeError('conflict');
    const presetReport: EvaluationReport['presetReport'] = {
      version: 1,
      preset: configuration.preset,
      status: receipt.outcome.status,
      metrics: receipt.outcome.status === 'completed' ? receipt.outcome.metrics : null,
      timeToFirstReview: null,
      timeToFirstReviewStatus: 'not_measured',
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    };
    // A confirmed terminal row can outlive a disconnect, but this invocation must
    // not report completion after cancellation won the response boundary.
    if (stopped && receipt.outcome.status === 'completed')
      throw new EvaluationRuntimeError(stopped);
    const baseline = { status: 'not_requested' as const, runId: null };
    if (!request.baselineRunId) return { receipt, presetReport, baseline };
    const original = await store.baseline(
      request.tenantId,
      request.baselineRunId,
      corpusDigest,
      configurationDigest,
      stopping.signal,
    );
    if (stopped && receipt.outcome.status === 'completed')
      throw new EvaluationRuntimeError(stopped);
    if (
      original.runId === request.runId ||
      !matchesReceiptBinding(original, request.baselineRunId, corpusDigest, configurationDigest)
    )
      throw new EvaluationRuntimeError('invalid_baseline');
    const comparison = comparePrecision(receipt, original);
    return { receipt, presetReport, baseline: { ...comparison, runId: original.runId } };
  } catch (error) {
    if (error instanceof EvaluationRuntimeError) throw error;
    if (error instanceof EvaluationCorpusError)
      throw new EvaluationRuntimeError(
        error.reason === 'cancelled' ? (stopped ?? 'cancelled') : 'invalid_input',
      );
    if (
      error instanceof EvaluationStoreError &&
      ['conflict', 'stale_lease', 'invalid_baseline'].includes(error.reason)
    )
      throw new EvaluationRuntimeError(
        error.reason as 'conflict' | 'stale_lease' | 'invalid_baseline',
      );
    // A transport/native exception must never disclose a corpus path or credential.
    throw new EvaluationRuntimeError(stopped ?? 'unavailable');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', externalAbort);
  }
}
