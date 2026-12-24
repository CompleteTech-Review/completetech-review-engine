import { createHash } from 'node:crypto';
import { isProxy } from 'node:util/types';
import type { TenantDatabase } from './tenant-database.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
export type EvaluationStatus = 'completed' | 'failed' | 'cancelled' | 'timed_out' | 'incomplete';
export interface MockEvaluationConfiguration {
  readonly mode: 'mock-default-v1';
  readonly agent: 'mock-reviewer';
  readonly agentVersion: '1.0.0';
  readonly model: 'ctr-mock/heuristic-v1';
  readonly preset: 'default';
  readonly perCaseTimeoutMs: number;
  readonly totalTimeoutMs: number;
}
/** References describe recorded configurations; this store does not execute them. */
export interface RecordedEvaluationConfiguration {
  readonly mode: 'recorded-reference-v1';
  readonly agent: string;
  readonly agentVersion: string;
  readonly preset: string;
  readonly presetVersion: string;
  readonly model: string;
  readonly modelVersion: string;
  readonly perCaseTimeoutMs: number;
  readonly totalTimeoutMs: number;
}
export type EvaluationConfiguration = MockEvaluationConfiguration | RecordedEvaluationConfiguration;
export interface EvaluationCaseProvenance {
  readonly id: string;
  readonly caseDigest: string;
  readonly baseDigest: string;
  readonly headDigest: string;
  readonly diffDigest: string;
  readonly expectedFindings: number;
}
export interface EvaluationCorpusProvenance {
  readonly id: string;
  readonly revision: string;
  readonly format: 'companion-v1+exact-matchers/v1';
  readonly manifestDigest: string;
  readonly cases: readonly EvaluationCaseProvenance[];
}
export interface EvaluationRuntimeProvenance {
  readonly runnerVersion: 'ctr-eval/mock-default-v1' | 'ctr-eval/recorded-reference-v1';
  readonly nodeVersion: string;
  readonly executableDigest: string;
}
export interface EvaluationCaseResult {
  readonly caseId: string;
  readonly caseDigest: string;
  readonly headDigest: string;
  readonly resultDigest: string | null;
  readonly status: EvaluationStatus | 'not_run';
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly blockingTruePositives: number;
  readonly blockingFalsePositives: number;
  readonly expectedFindings: number;
  readonly actualFindings: number;
  readonly clean: boolean;
  readonly falseBlock: boolean;
  readonly inlineComments: number;
  readonly elapsedMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}
export interface EvaluationMetrics {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precision: number | null;
  readonly recall: number | null;
  readonly blockingTruePositives: number;
  readonly blockingFalsePositives: number;
  readonly blockingPrecision: number | null;
  readonly cleanCases: number;
  readonly falseBlocks: number;
  readonly falseBlockRate: number | null;
  readonly inlineCommentsPerPr: number;
  readonly meanLatencyMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cost: null;
  readonly costStatus: 'not_measured';
}
export interface EvaluationOutcome {
  readonly status: EvaluationStatus;
  readonly metrics: EvaluationMetrics | null;
}
export interface EvaluationBeginRequest {
  readonly tenantId: string;
  readonly runId: string;
  readonly corpusDigest: string;
  readonly configurationDigest: string;
  readonly corpusProvenance: EvaluationCorpusProvenance;
  readonly configuration: EvaluationConfiguration;
  readonly runtimeProvenance: EvaluationRuntimeProvenance;
  readonly leaseMs: number;
  readonly baselineRunId?: string;
}
export interface EvaluationFinishRequest {
  readonly tenantId: string;
  readonly runId: string;
  readonly epoch: string;
  readonly outcome: EvaluationOutcome;
  readonly results: readonly EvaluationCaseResult[];
}
export interface EvaluationReceipt {
  readonly runId: string;
  readonly corpusDigest: string;
  readonly configurationDigest: string;
  readonly configuration: EvaluationConfiguration;
  readonly runtimeProvenance: EvaluationRuntimeProvenance;
  readonly baselineRunId: string | null;
  readonly epoch: string;
  readonly outcome: EvaluationOutcome;
  readonly results: readonly EvaluationCaseResult[];
  readonly evidenceDigest: string;
  readonly replayed: boolean;
}
export class EvaluationStoreError extends Error {
  constructor(
    readonly reason:
      'invalid_input' | 'conflict' | 'stale_lease' | 'invalid_outcome' | 'invalid_baseline',
  ) {
    super(`Evaluation store ${reason}`);
    this.name = 'EvaluationStoreError';
  }
}

/** Canonical bounded plain JSON only: no getters, hooks, sparse arrays or hidden keys. */
function document(value: unknown, limit = 131072): string {
  let nodes = 0;
  let bytes = 0;
  const take = (count: number): void => {
    bytes += count;
    if (bytes > limit) throw new EvaluationStoreError('invalid_input');
  };
  const stringBytes = (value: string): void => {
    if (
      value.length > limit ||
      [...value].some((c) => {
        const point = c.codePointAt(0) ?? 0;
        return point >= 0xd800 && point <= 0xdfff;
      })
    )
      throw new EvaluationStoreError('invalid_input');
    take(Buffer.byteLength(JSON.stringify(value)));
  };
  function copy(input: unknown, depth: number): unknown {
    if (++nodes > 20000 || depth > 16) throw new EvaluationStoreError('invalid_input');
    if (typeof input === 'string') {
      stringBytes(input);
      return input;
    }
    if (
      input === null ||
      typeof input === 'boolean' ||
      (typeof input === 'number' && Number.isFinite(input))
    ) {
      take(JSON.stringify(input).length);
      return input;
    }
    if (!input || typeof input !== 'object') throw new EvaluationStoreError('invalid_input');
    if (isProxy(input)) throw new EvaluationStoreError('invalid_input');
    take(2);
    const proto = Object.getPrototypeOf(input) as unknown;
    if (!Array.isArray(input) && proto !== Object.prototype && proto !== null)
      throw new EvaluationStoreError('invalid_input');
    if (Reflect.ownKeys(input).some((k) => typeof k !== 'string'))
      throw new EvaluationStoreError('invalid_input');
    if (Array.isArray(input)) {
      if (Object.getOwnPropertyNames(input).length !== input.length + 1)
        throw new EvaluationStoreError('invalid_input');
      const keys = Object.keys(input);
      if (keys.length !== input.length || keys.some((k, i) => k !== String(i)))
        throw new EvaluationStoreError('invalid_input');
      return keys.map((k, index) => {
        if (index) take(1);
        const d = Object.getOwnPropertyDescriptor(input, k);
        if (!d || !('value' in d)) throw new EvaluationStoreError('invalid_input');
        return copy(d.value, depth + 1);
      });
    }
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    let entries = 0;
    for (const k of Object.keys(input).sort()) {
      if (entries++) take(1);
      stringBytes(k);
      take(1);
      const d = Object.getOwnPropertyDescriptor(input, k);
      if (!d || !('value' in d) || !d.enumerable) throw new EvaluationStoreError('invalid_input');
      out[k] = copy(d.value, depth + 1);
    }
    if (Object.getOwnPropertyNames(input).length !== Object.keys(input).length)
      throw new EvaluationStoreError('invalid_input');
    return out;
  }
  const encoded = JSON.stringify(copy(value, 0));
  if (Buffer.byteLength(encoded) > limit) throw new EvaluationStoreError('invalid_input');
  return encoded;
}
export function evaluationDocumentDigest(value: unknown): string {
  return createHash('sha256').update(document(value)).digest('hex');
}
function object(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === [...keys].sort().join(','),
  );
}
function integer(v: unknown, max = 1_000_000_000): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
}
function text(v: unknown, max: number): v is string {
  return (
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= max &&
    ![...v].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9_.\x2f-]{0,127}$/;
function validConfiguration(v: unknown): v is EvaluationConfiguration {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const config = v as Record<string, unknown>;
  const shared = [
    'mode',
    'agent',
    'agentVersion',
    'model',
    'preset',
    'perCaseTimeoutMs',
    'totalTimeoutMs',
  ];
  if (
    !integer(config['perCaseTimeoutMs'], 10000) ||
    config['perCaseTimeoutMs'] < 1 ||
    !integer(config['totalTimeoutMs'], 60000) ||
    config['totalTimeoutMs'] < 1
  )
    return false;
  if (config['mode'] === 'mock-default-v1')
    return (
      object(v, shared) &&
      config['agent'] === 'mock-reviewer' &&
      config['agentVersion'] === '1.0.0' &&
      config['model'] === 'ctr-mock/heuristic-v1' &&
      config['preset'] === 'default'
    );
  return (
    config['mode'] === 'recorded-reference-v1' &&
    object(v, [...shared, 'presetVersion', 'modelVersion']) &&
    ['agent', 'agentVersion', 'preset', 'presetVersion', 'model', 'modelVersion'].every(
      (key) => typeof config[key] === 'string' && REFERENCE.test(config[key]),
    )
  );
}
function validProvenance(v: unknown): v is EvaluationCorpusProvenance {
  if (
    !object(v, ['id', 'revision', 'format', 'manifestDigest', 'cases']) ||
    typeof v['id'] !== 'string' ||
    !ID.test(v['id']) ||
    !text(v['revision'], 256) ||
    v['format'] !== 'companion-v1+exact-matchers/v1' ||
    typeof v['manifestDigest'] !== 'string' ||
    !HASH.test(v['manifestDigest']) ||
    !Array.isArray(v['cases']) ||
    v['cases'].length < 1 ||
    v['cases'].length > 32
  )
    return false;
  const ids = new Set<string>();
  for (const c of v['cases']) {
    if (
      !object(c, [
        'id',
        'caseDigest',
        'baseDigest',
        'headDigest',
        'diffDigest',
        'expectedFindings',
      ]) ||
      typeof c['id'] !== 'string' ||
      !ID.test(c['id']) ||
      ids.has(c['id']) ||
      !integer(c['expectedFindings'], 10000) ||
      !['caseDigest', 'baseDigest', 'headDigest', 'diffDigest'].every(
        (k) => typeof c[k] === 'string' && HASH.test(c[k]),
      )
    )
      return false;
    ids.add(c['id']);
  }
  return true;
}
function validRuntime(v: unknown): v is EvaluationRuntimeProvenance {
  return (
    object(v, ['runnerVersion', 'nodeVersion', 'executableDigest']) &&
    (v['runnerVersion'] === 'ctr-eval/mock-default-v1' ||
      v['runnerVersion'] === 'ctr-eval/recorded-reference-v1') &&
    text(v['nodeVersion'], 128) &&
    typeof v['executableDigest'] === 'string' &&
    HASH.test(v['executableDigest'])
  );
}
function status(v: unknown): v is EvaluationStatus {
  return (
    typeof v === 'string' &&
    ['completed', 'failed', 'cancelled', 'timed_out', 'incomplete'].includes(v)
  );
}
const resultKeys = [
  'caseId',
  'caseDigest',
  'headDigest',
  'resultDigest',
  'status',
  'truePositives',
  'falsePositives',
  'falseNegatives',
  'blockingTruePositives',
  'blockingFalsePositives',
  'expectedFindings',
  'actualFindings',
  'clean',
  'falseBlock',
  'inlineComments',
  'elapsedMs',
  'inputTokens',
  'outputTokens',
];
function validResult(v: unknown): v is EvaluationCaseResult {
  if (
    !object(v, resultKeys) ||
    typeof v['caseId'] !== 'string' ||
    !ID.test(v['caseId']) ||
    !['caseDigest', 'headDigest'].every((k) => typeof v[k] === 'string' && HASH.test(v[k])) ||
    (v['status'] === 'not_run'
      ? v['resultDigest'] !== null
      : typeof v['resultDigest'] !== 'string' || !HASH.test(v['resultDigest'])) ||
    (!status(v['status']) && v['status'] !== 'not_run') ||
    ![
      'truePositives',
      'falsePositives',
      'falseNegatives',
      'blockingTruePositives',
      'blockingFalsePositives',
      'expectedFindings',
      'actualFindings',
      'inlineComments',
      'inputTokens',
      'outputTokens',
    ].every((k) => integer(v[k])) ||
    typeof v['elapsedMs'] !== 'number' ||
    !Number.isFinite(v['elapsedMs']) ||
    v['elapsedMs'] < 0 ||
    v['elapsedMs'] > 120000 ||
    typeof v['clean'] !== 'boolean' ||
    typeof v['falseBlock'] !== 'boolean'
  )
    return false;
  const r = v as unknown as EvaluationCaseResult;
  if (
    r.clean !== (r.expectedFindings === 0) ||
    (r.falseBlock && (!r.clean || r.status !== 'completed')) ||
    r.blockingTruePositives > r.truePositives ||
    r.blockingFalsePositives > r.falsePositives ||
    r.inlineComments > r.actualFindings
  )
    return false;
  return r.status === 'completed'
    ? r.truePositives + r.falseNegatives === r.expectedFindings &&
        r.truePositives + r.falsePositives === r.actualFindings
    : r.truePositives === 0 &&
        r.falsePositives === 0 &&
        r.falseNegatives === 0 &&
        r.blockingTruePositives === 0 &&
        r.blockingFalsePositives === 0 &&
        r.actualFindings === 0 &&
        r.inlineComments === 0 &&
        !r.falseBlock &&
        (r.status !== 'not_run' ||
          (r.elapsedMs === 0 && r.inputTokens === 0 && r.outputTokens === 0));
}
function metrics(results: readonly EvaluationCaseResult[]): EvaluationMetrics {
  const sum = (key: keyof EvaluationCaseResult): number =>
    results.reduce((n, r) => n + Number(r[key]), 0);
  const tp = sum('truePositives'),
    fp = sum('falsePositives'),
    fn = sum('falseNegatives'),
    btp = sum('blockingTruePositives'),
    bfp = sum('blockingFalsePositives'),
    clean = results.filter((r) => r.clean).length,
    falseBlocks = results.filter((r) => r.falseBlock).length;
  return {
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    precision: tp + fp ? tp / (tp + fp) : null,
    recall: tp + fn ? tp / (tp + fn) : null,
    blockingTruePositives: btp,
    blockingFalsePositives: bfp,
    blockingPrecision: btp + bfp ? btp / (btp + bfp) : null,
    cleanCases: clean,
    falseBlocks,
    falseBlockRate: clean ? falseBlocks / clean : null,
    inlineCommentsPerPr: sum('inlineComments') / results.length,
    meanLatencyMs: sum('elapsedMs') / results.length,
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    cost: null,
    costStatus: 'not_measured',
  };
}
interface RunRow {
  run_id: string;
  corpus_digest: string;
  configuration_digest: string;
  configuration: EvaluationConfiguration;
  runtime_provenance: EvaluationRuntimeProvenance;
  baseline_run_id: string | null;
  lease_epoch: string;
  status: string;
  outcome: EvaluationOutcome | null;
  evidence_digest: string | null;
  [key: string]: unknown;
}
function receipt(
  row: RunRow,
  results: readonly EvaluationCaseResult[],
  replayed: boolean,
): EvaluationReceipt {
  if (!row.outcome || !row.evidence_digest || row.status === 'running')
    throw new EvaluationStoreError('invalid_outcome');
  return {
    runId: row.run_id,
    corpusDigest: row.corpus_digest,
    configurationDigest: row.configuration_digest,
    configuration: row.configuration,
    runtimeProvenance: row.runtime_provenance,
    baselineRunId: row.baseline_run_id,
    epoch: row.lease_epoch,
    outcome: row.outcome,
    results,
    evidenceDigest: row.evidence_digest,
    replayed,
  };
}

/** Caller owns database lifetime and supplies an already verified server tenant. */
export function openEvaluationStore(database: TenantDatabase) {
  return {
    async begin(
      request: EvaluationBeginRequest,
      signal?: AbortSignal,
    ): Promise<
      | { kind: 'claimed'; epoch: string }
      | { kind: 'replayed'; receipt: EvaluationReceipt }
      | { kind: 'busy' }
    > {
      const r = JSON.parse(document(request)) as EvaluationBeginRequest;
      if (
        !object(r, [
          ...[
            'tenantId',
            'runId',
            'corpusDigest',
            'configurationDigest',
            'corpusProvenance',
            'configuration',
            'runtimeProvenance',
            'leaseMs',
          ],
          ...(r.baselineRunId === undefined ? [] : ['baselineRunId']),
        ]) ||
        !UUID.test(r.tenantId) ||
        !UUID.test(r.runId) ||
        !HASH.test(r.corpusDigest) ||
        !HASH.test(r.configurationDigest) ||
        !validProvenance(r.corpusProvenance) ||
        !validConfiguration(r.configuration) ||
        !validRuntime(r.runtimeProvenance) ||
        (r.configuration.mode === 'mock-default-v1'
          ? r.runtimeProvenance.runnerVersion !== 'ctr-eval/mock-default-v1'
          : r.runtimeProvenance.runnerVersion !== 'ctr-eval/recorded-reference-v1') ||
        !integer(r.leaseMs, 65000) ||
        r.leaseMs < 1 ||
        (r.baselineRunId !== undefined &&
          (!UUID.test(r.baselineRunId) || r.baselineRunId === r.runId)) ||
        evaluationDocumentDigest(r.corpusProvenance) !== r.corpusDigest ||
        evaluationDocumentDigest(r.configuration) !== r.configurationDigest
      )
        throw new EvaluationStoreError('invalid_input');
      const result = await database.transaction(
        r.tenantId,
        async (q) => {
          await q.query(
            'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1,0))',
            [`eval:${r.tenantId}:${r.runId}`],
          );
          const existing = await q.query<RunRow>(
            'SELECT * FROM eval_runs WHERE tenant_id=$1 AND run_id=$2 FOR UPDATE',
            [r.tenantId, r.runId],
          );
          const row = existing.rows[0];
          if (row) {
            if (
              row.corpus_digest !== r.corpusDigest ||
              row.configuration_digest !== r.configurationDigest ||
              document(row.configuration) !== document(r.configuration) ||
              row.baseline_run_id !== (r.baselineRunId ?? null)
            )
              return { error: 'conflict' as const };
            if (row.status !== 'running') {
              const cases = await q.query<{ result: EvaluationCaseResult }>(
                'SELECT result FROM eval_results WHERE tenant_id=$1 AND run_id=$2 ORDER BY case_id COLLATE "C"',
                [r.tenantId, r.runId],
              );
              return {
                kind: 'replayed' as const,
                receipt: receipt(
                  row,
                  cases.rows.map((c) => c.result),
                  true,
                ),
              };
            }
            if (document(row.runtime_provenance) !== document(r.runtimeProvenance))
              return { error: 'conflict' as const };
            const claimed = await q.query<{ lease_epoch: string }>(
              "UPDATE eval_runs SET lease_epoch=lease_epoch+1,lease_until=clock_timestamp()+($3::integer*interval '1 millisecond') WHERE tenant_id=$1 AND run_id=$2 AND lease_until<=clock_timestamp() AND lease_epoch<9223372036854775807 RETURNING lease_epoch::text",
              [r.tenantId, r.runId, r.leaseMs],
            );
            return claimed.rows[0]
              ? { kind: 'claimed' as const, epoch: claimed.rows[0].lease_epoch }
              : { kind: 'busy' as const };
          }
          if (r.baselineRunId) {
            const baseline = await q.query(
              "SELECT 1 FROM eval_runs WHERE tenant_id=$1 AND run_id=$2 AND corpus_digest=$3 AND configuration_digest=$4 AND configuration=$5::jsonb AND status='completed' FOR SHARE",
              [
                r.tenantId,
                r.baselineRunId,
                r.corpusDigest,
                r.configurationDigest,
                document(r.configuration),
              ],
            );
            if (!baseline.rowCount) return { error: 'invalid_baseline' as const };
          }
          await q.query(
            'INSERT INTO eval_corpora(tenant_id,corpus_digest,provenance) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING',
            [r.tenantId, r.corpusDigest, document(r.corpusProvenance)],
          );
          const corpus = await q.query<{ provenance: EvaluationCorpusProvenance }>(
            // Corpora are immutable and deletion is refused by the trigger. A row lock
            // would require UPDATE privileges on this read/insert-only metadata table.
            'SELECT provenance FROM eval_corpora WHERE tenant_id=$1 AND corpus_digest=$2',
            [r.tenantId, r.corpusDigest],
          );
          if (document(corpus.rows[0]?.provenance) !== document(r.corpusProvenance))
            return { error: 'conflict' as const };
          await q.query(
            "INSERT INTO eval_runs(tenant_id,run_id,corpus_digest,configuration_digest,configuration,runtime_provenance,baseline_run_id,lease_until) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,clock_timestamp()+($8::integer*interval '1 millisecond'))",
            [
              r.tenantId,
              r.runId,
              r.corpusDigest,
              r.configurationDigest,
              document(r.configuration),
              document(r.runtimeProvenance),
              r.baselineRunId ?? null,
              r.leaseMs,
            ],
          );
          return { kind: 'claimed' as const, epoch: '1' };
        },
        signal,
      );
      if ('error' in result) throw new EvaluationStoreError(result.error);
      return result;
    },
    async finish(
      request: EvaluationFinishRequest,
      signal?: AbortSignal,
    ): Promise<EvaluationReceipt> {
      const r = JSON.parse(document(request)) as EvaluationFinishRequest;
      if (
        !object(r, ['tenantId', 'runId', 'epoch', 'outcome', 'results']) ||
        !UUID.test(r.tenantId) ||
        !UUID.test(r.runId) ||
        !/^[1-9][0-9]{0,18}$/.test(r.epoch) ||
        BigInt(r.epoch) > 9223372036854775807n ||
        !object(r.outcome, ['status', 'metrics']) ||
        !status(r.outcome.status) ||
        !Array.isArray(r.results) ||
        r.results.length > 32 ||
        !r.results.every(validResult) ||
        new Set(r.results.map((c) => c.caseId)).size !== r.results.length
      )
        throw new EvaluationStoreError('invalid_input');
      const ordered = [...r.results].sort((a, b) =>
        a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
      );
      if (
        r.outcome.status === 'completed'
          ? !ordered.length ||
            ordered.some((c) => c.status !== 'completed') ||
            document(r.outcome.metrics) !== document(metrics(ordered))
          : r.outcome.metrics !== null
      )
        throw new EvaluationStoreError('invalid_outcome');
      const digest = evaluationDocumentDigest({ outcome: r.outcome, results: ordered });
      const answer = await database.transaction(
        r.tenantId,
        async (q) => {
          const found = await q.query<RunRow>(
            'SELECT * FROM eval_runs WHERE tenant_id=$1 AND run_id=$2 FOR UPDATE',
            [r.tenantId, r.runId],
          );
          const row = found.rows[0];
          if (!row || row.lease_epoch !== r.epoch) return { error: 'stale_lease' as const };
          if (row.status !== 'running') {
            if (row.evidence_digest !== digest) return { error: 'conflict' as const };
            return { receipt: receipt(row, ordered, true) };
          }
          const valid = await q.query(
            'SELECT 1 FROM eval_runs WHERE tenant_id=$1 AND run_id=$2 AND lease_until>clock_timestamp()',
            [r.tenantId, r.runId],
          );
          if (!valid.rowCount) return { error: 'stale_lease' as const };
          const corpus = await q.query<{ provenance: EvaluationCorpusProvenance }>(
            'SELECT provenance FROM eval_corpora WHERE tenant_id=$1 AND corpus_digest=$2',
            [r.tenantId, row.corpus_digest],
          );
          const cases = corpus.rows[0]?.provenance.cases;
          if (
            !cases ||
            ordered.length !== cases.length ||
            ordered.some(
              (c) =>
                !cases.some(
                  (p) =>
                    p.id === c.caseId &&
                    p.caseDigest === c.caseDigest &&
                    p.headDigest === c.headDigest &&
                    p.expectedFindings === c.expectedFindings,
                ),
            )
          )
            return { error: 'invalid_outcome' as const };
          for (const c of ordered)
            await q.query(
              'INSERT INTO eval_results(tenant_id,run_id,case_id,result) VALUES($1,$2,$3,$4::jsonb)',
              [r.tenantId, r.runId, c.caseId, document(c)],
            );
          const updated = await q.query<RunRow>(
            'UPDATE eval_runs SET status=$4,outcome=$5::jsonb,evidence_digest=$6,completed_at=clock_timestamp() WHERE tenant_id=$1 AND run_id=$2 AND lease_epoch=$3::bigint AND lease_until>clock_timestamp() RETURNING *',
            [r.tenantId, r.runId, r.epoch, r.outcome.status, document(r.outcome), digest],
          );
          // A failure after INSERT must abort, never commit orphan results.
          if (!updated.rows[0]) throw new Error('evaluation finalization unavailable');
          return { receipt: receipt(updated.rows[0], ordered, false) };
        },
        signal,
      );
      if ('error' in answer) throw new EvaluationStoreError(answer.error);
      return answer.receipt;
    },
    async read(
      request: { readonly tenantId: string; readonly runId: string },
      signal?: AbortSignal,
    ): Promise<EvaluationReceipt | undefined> {
      const r = JSON.parse(document(request)) as { tenantId: string; runId: string };
      if (!object(r, ['tenantId', 'runId']) || !UUID.test(r.tenantId) || !UUID.test(r.runId))
        throw new EvaluationStoreError('invalid_input');
      return database.transaction(
        r.tenantId,
        async (q) => {
          const found = await q.query<RunRow>(
            'SELECT * FROM eval_runs WHERE tenant_id=$1 AND run_id=$2',
            [r.tenantId, r.runId],
          );
          const row = found.rows[0];
          if (!row || row.status === 'running') return undefined;
          const results = await q.query<{ result: EvaluationCaseResult }>(
            'SELECT result FROM eval_results WHERE tenant_id=$1 AND run_id=$2 ORDER BY case_id COLLATE "C"',
            [r.tenantId, r.runId],
          );
          return receipt(
            row,
            results.rows.map((c) => c.result),
            true,
          );
        },
        signal,
      );
    },
    async baseline(
      tenantId: string,
      runId: string,
      corpusDigest: string,
      configurationDigest: string,
      signal?: AbortSignal,
    ): Promise<EvaluationReceipt> {
      if (
        !UUID.test(tenantId) ||
        !UUID.test(runId) ||
        !HASH.test(corpusDigest) ||
        !HASH.test(configurationDigest)
      )
        throw new EvaluationStoreError('invalid_input');
      const answer = await database.transaction(
        tenantId,
        async (q) => {
          const found = await q.query<RunRow>(
            "SELECT * FROM eval_runs WHERE tenant_id=$1 AND run_id=$2 AND corpus_digest=$3 AND configuration_digest=$4 AND status='completed'",
            [tenantId, runId, corpusDigest, configurationDigest],
          );
          const row = found.rows[0];
          if (!row) return null;
          // A direct SQL writer can supply a digest unrelated to the stored JSON.
          // Verify the same canonical identity used at begin before returning a baseline.
          try {
            if (evaluationDocumentDigest(row.configuration) !== configurationDigest) return null;
          } catch (error) {
            if (error instanceof EvaluationStoreError && error.reason === 'invalid_input')
              return null;
            throw error;
          }
          const results = await q.query<{ result: EvaluationCaseResult }>(
            'SELECT result FROM eval_results WHERE tenant_id=$1 AND run_id=$2 ORDER BY case_id COLLATE "C"',
            [tenantId, runId],
          );
          return receipt(
            row,
            results.rows.map((c) => c.result),
            true,
          );
        },
        signal,
      );
      if (!answer) throw new EvaluationStoreError('invalid_baseline');
      return answer;
    },
  };
}
