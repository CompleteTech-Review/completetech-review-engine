import {
  evaluationDocumentDigest,
  type EvaluationConfiguration,
  type EvaluationRuntimeProvenance,
} from '@ctr/db';
import type { LoadedEvaluationCorpus } from './corpus.js';
import { replayRecordedEvaluation, type RecordedEvaluationOutput } from './recorded-replay.js';
import type { RecordedRunRequest } from './recorded-run.js';

type RecordedEvaluationConfiguration = Extract<
  EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const RECORDED_RUNNER_VERSION = 'ctr-eval/recorded-reference-v1';

/** Upper bound on the number of runs accepted in a single offline preflight batch. */
export const MAX_RECORDED_MATRIX_RUNS = 32;

const EXPECTED_RUN_KEYS = ['runId', 'configurationDigest'] as const;
const INPUT_KEYS = ['tenantId', 'corpus', 'expectedRuns', 'requests'] as const;
const REQUEST_KEYS = [
  'tenantId',
  'runId',
  'corpus',
  'configuration',
  'runtimeProvenance',
  'records',
] as const;
const RECORD_KEYS = [
  'caseId',
  'caseDigest',
  'headDigest',
  'corpusDigest',
  'configurationDigest',
  'result',
  'publication',
  'elapsedMs',
] as const;

export interface RecordedMatrixExpectedRun {
  readonly runId: string;
  readonly configurationDigest: string;
}

export interface RecordedMatrixPreflightInput {
  /** Trusted single-tenant binding expected across every request and recording. */
  readonly tenantId: string;
  /** Trusted single-tenant corpus that every request must match exactly. */
  readonly corpus: LoadedEvaluationCorpus;
  /** Explicit inventory of expected run IDs and configuration digests; defines output order. */
  readonly expectedRuns: readonly RecordedMatrixExpectedRun[];
  /** Candidate recorded evaluation requests to validate before any persistence begins. */
  readonly requests: readonly RecordedRunRequest[];
}

export class RecordedMatrixPreflightError extends Error {
  constructor(
    readonly reason:
      | 'invalid_input'
      | 'corpus_mismatch'
      | 'tenant_mismatch'
      | 'duplicate_run_id'
      | 'missing_run'
      | 'unexpected_run'
      | 'configuration_mismatch'
      | 'replay_failed',
    readonly detail?: string,
  ) {
    super(
      detail
        ? `Recorded matrix preflight ${reason}: ${detail}`
        : `Recorded matrix preflight ${reason}`,
    );
    this.name = 'RecordedMatrixPreflightError';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function readOwnDataProperty(target: Record<string, unknown>, key: string, label: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) {
    throw new RecordedMatrixPreflightError('invalid_input', `${label}.${key} must be enumerable`);
  }
  return descriptor.value;
}

function readExactObject(
  value: unknown,
  keys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new RecordedMatrixPreflightError('invalid_input', `${label} must be a plain object`);
  }
  const ownKeys = Reflect.ownKeys(value);
  if (
    ownKeys.length !== keys.length ||
    ownKeys.some((key) => typeof key !== 'string' || !keys.includes(key))
  ) {
    throw new RecordedMatrixPreflightError('invalid_input', `${label} has unexpected keys`);
  }
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    out[key] = readOwnDataProperty(value, key, label);
  }
  return out;
}

function readDenseArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new RecordedMatrixPreflightError('invalid_input', `${label} must be an array`);
  }
  if (
    Reflect.ownKeys(value).some((key) => typeof key !== 'string') ||
    Object.getOwnPropertyNames(value).length !== value.length + 1
  ) {
    throw new RecordedMatrixPreflightError('invalid_input', `${label} must be a dense array`);
  }
  const out: unknown[] = [];
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) {
      throw new RecordedMatrixPreflightError(
        'invalid_input',
        `${label}[${index}] must be a data property`,
      );
    }
    out.push(descriptor.value);
  }
  return out;
}

// Digest before cloning so accessors, symbols, non-enumerable fields and oversized payloads fail.
function snapshotDocument<T>(
  value: T,
  label: string,
): { readonly value: T; readonly digest: string } {
  try {
    const digest = evaluationDocumentDigest(value);
    return { value: structuredClone(value), digest };
  } catch {
    throw new RecordedMatrixPreflightError('invalid_input', `${label} failed document validation`);
  }
}

function requireString(value: unknown, pattern: RegExp, label: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new RecordedMatrixPreflightError('invalid_input', `${label} is invalid`);
  }
  return value;
}

function snapshotCorpus(
  value: unknown,
  label: string,
): {
  readonly corpus: LoadedEvaluationCorpus;
  readonly provenanceDigest: string;
  readonly fullDigest: string;
} {
  const { value: corpus, digest: fullDigest } = snapshotDocument(
    value as LoadedEvaluationCorpus,
    label,
  );
  if (!isPlainObject(corpus) || !('provenance' in corpus) || !isPlainObject(corpus.provenance)) {
    throw new RecordedMatrixPreflightError('invalid_input', `${label} is missing provenance`);
  }
  const { digest: provenanceDigest } = snapshotDocument(corpus.provenance, `${label}.provenance`);
  return { corpus, provenanceDigest, fullDigest };
}

/**
 * Validate a bounded batch of recorded evaluation requests entirely offline before
 * a caller begins persisting any run via `runRecordedEvaluation`.
 *
 * Performs no storage, network, or provider work and makes no atomicity claim:
 * callers remain responsible for tenant authorization and per-run persistence.
 */
export function preflightRecordedMatrix(input: RecordedMatrixPreflightInput): RecordedRunRequest[] {
  const root = readExactObject(input, INPUT_KEYS, 'input');
  const tenantId = requireString(root.tenantId, UUID, 'input.tenantId');
  const expectedCorpus = snapshotCorpus(root.corpus, 'input.corpus');
  const rawExpectedRuns = readDenseArray(root.expectedRuns, 'input.expectedRuns');
  const rawRequests = readDenseArray(root.requests, 'input.requests');

  if (rawExpectedRuns.length < 1 || rawExpectedRuns.length > MAX_RECORDED_MATRIX_RUNS) {
    throw new RecordedMatrixPreflightError(
      'invalid_input',
      `expectedRuns length must be between 1 and ${MAX_RECORDED_MATRIX_RUNS}`,
    );
  }
  if (rawRequests.length > MAX_RECORDED_MATRIX_RUNS) {
    throw new RecordedMatrixPreflightError(
      'invalid_input',
      `requests length must not exceed ${MAX_RECORDED_MATRIX_RUNS}`,
    );
  }

  const expectedOrder: string[] = [];
  const expectedConfigByRunId = new Map<string, string>();
  for (let index = 0; index < rawExpectedRuns.length; index++) {
    const entry = readExactObject(
      rawExpectedRuns[index],
      EXPECTED_RUN_KEYS,
      `expectedRuns[${index}]`,
    );
    const runId = requireString(entry.runId, UUID, `expectedRuns[${index}].runId`);
    const configurationDigest = requireString(
      entry.configurationDigest,
      SHA256_HEX,
      `expectedRuns[${index}].configurationDigest`,
    );
    if (expectedConfigByRunId.has(runId)) {
      throw new RecordedMatrixPreflightError('duplicate_run_id', `expectedRuns ${runId}`);
    }
    expectedOrder.push(runId);
    expectedConfigByRunId.set(runId, configurationDigest);
  }

  const validatedByRunId = new Map<string, RecordedRunRequest>();
  for (let index = 0; index < rawRequests.length; index++) {
    const label = `requests[${index}]`;
    const req = readExactObject(rawRequests[index], REQUEST_KEYS, label);
    const requestTenantId = requireString(req.tenantId, UUID, `${label}.tenantId`);
    if (requestTenantId !== tenantId) {
      throw new RecordedMatrixPreflightError('tenant_mismatch', label);
    }
    const runId = requireString(req.runId, UUID, `${label}.runId`);
    if (validatedByRunId.has(runId)) {
      throw new RecordedMatrixPreflightError('duplicate_run_id', `requests ${runId}`);
    }
    const expectedConfigurationDigest = expectedConfigByRunId.get(runId);
    if (expectedConfigurationDigest === undefined) {
      throw new RecordedMatrixPreflightError('unexpected_run', runId);
    }

    const requestCorpus = snapshotCorpus(req.corpus, `${label}.corpus`);
    if (
      requestCorpus.provenanceDigest !== expectedCorpus.provenanceDigest ||
      requestCorpus.fullDigest !== expectedCorpus.fullDigest
    ) {
      throw new RecordedMatrixPreflightError('corpus_mismatch', runId);
    }

    const configuration = snapshotDocument(
      req.configuration as RecordedEvaluationConfiguration,
      `${label}.configuration`,
    );
    if (configuration.digest !== expectedConfigurationDigest) {
      throw new RecordedMatrixPreflightError('configuration_mismatch', runId);
    }

    const runtimeProvenance = snapshotDocument(
      req.runtimeProvenance as EvaluationRuntimeProvenance,
      `${label}.runtimeProvenance`,
    );
    if (
      !isPlainObject(runtimeProvenance.value) ||
      runtimeProvenance.value.runnerVersion !== RECORDED_RUNNER_VERSION
    ) {
      throw new RecordedMatrixPreflightError('invalid_input', `${label}.runtimeProvenance`);
    }

    const rawRecords = readDenseArray(req.records, `${label}.records`);
    const records: RecordedEvaluationOutput[] = [];
    for (let recordIndex = 0; recordIndex < rawRecords.length; recordIndex++) {
      const recordLabel = `${label}.records[${recordIndex}]`;
      const rawRecord = readExactObject(rawRecords[recordIndex], RECORD_KEYS, recordLabel);
      const { value: evidence } = snapshotDocument(
        {
          result: rawRecord.result as RecordedEvaluationOutput['result'],
          publication: rawRecord.publication as RecordedEvaluationOutput['publication'],
        },
        recordLabel,
      );
      if (typeof rawRecord.caseId !== 'string' || typeof rawRecord.elapsedMs !== 'number') {
        throw new RecordedMatrixPreflightError('invalid_input', recordLabel);
      }
      if (
        typeof rawRecord.caseDigest !== 'string' ||
        typeof rawRecord.headDigest !== 'string' ||
        typeof rawRecord.corpusDigest !== 'string' ||
        typeof rawRecord.configurationDigest !== 'string'
      ) {
        throw new RecordedMatrixPreflightError('invalid_input', recordLabel);
      }
      if (!isPlainObject(evidence.result) || evidence.result.tenantId !== tenantId) {
        throw new RecordedMatrixPreflightError(
          'tenant_mismatch',
          `${runId} case ${rawRecord.caseId}`,
        );
      }
      records.push({
        caseId: rawRecord.caseId,
        caseDigest: rawRecord.caseDigest,
        headDigest: rawRecord.headDigest,
        corpusDigest: rawRecord.corpusDigest,
        configurationDigest: rawRecord.configurationDigest,
        result: evidence.result,
        publication: evidence.publication,
        elapsedMs: rawRecord.elapsedMs,
      });
    }

    try {
      replayRecordedEvaluation(requestCorpus.corpus, configuration.value, records);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'replay error';
      throw new RecordedMatrixPreflightError('replay_failed', `${runId}: ${message}`);
    }

    validatedByRunId.set(runId, {
      tenantId,
      runId,
      corpus: requestCorpus.corpus,
      configuration: configuration.value,
      runtimeProvenance: runtimeProvenance.value,
      records,
    });
  }

  for (const runId of expectedOrder) {
    if (!validatedByRunId.has(runId)) {
      throw new RecordedMatrixPreflightError('missing_run', runId);
    }
  }

  return expectedOrder.map((runId) => validatedByRunId.get(runId)!);
}
