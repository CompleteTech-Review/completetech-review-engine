import { DEVELOPER_FIXTURE_TENANT_ID, fixtureId } from './fixtures/billing-scenarios.js';
import { createHash } from 'node:crypto';
import { transitionReviewRun, type ReviewRunLifecycle } from '@ctr/core';
import type { TenantDatabase, TenantQueries } from './tenant-database.js';
import { lockSnapshotPullRequest } from './snapshot-lock.js';
import {
  persistNormalizedFindings,
  verifyNormalizedFindings,
  type NormalizedFindingObservation,
  type NormalizedFindingReceipt,
} from './normalized-findings.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;

export interface MockExecutionConfiguration {
  readonly mode: 'mock';
  readonly model: 'ctr-mock/heuristic-v1';
  readonly timeoutMs: number;
  readonly configurationVersion: 'mock-v1' | 'mock-observed-v1';
  /** Bound by the trusted worker after loading the admitted base policy. */
  readonly repositoryConfig?: { readonly configId: string; readonly digest: string };
}

export interface ReviewExecutionRequest {
  /** A verified server tenant binding, never a request-body tenant claim. */
  readonly tenantId: string;
  readonly runId: string;
  readonly expectedHeadSha: string;
  readonly expectedRepository: string;
  readonly expectedPullRequestNumber: number;
  readonly configuration: MockExecutionConfiguration;
  readonly signal?: AbortSignal;
}

export interface ReviewExecutionSnapshot {
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly headSha: string;
  readonly files: readonly { readonly path: string; readonly content: string }[];
  /** Original persisted file descriptors, retained separately from scanner projection. */
  readonly sourceFiles: readonly unknown[];
}

export interface ReviewExecutionOutcome {
  readonly status: 'completed' | 'failed' | 'cancelled' | 'timed_out' | 'incomplete';
  readonly decision: 'blocking' | 'non_blocking' | 'incomplete';
  /** Actual complete pipeline result; null when execution did not complete. */
  readonly result: unknown;
  /** Sanitized composer dry-run payload, never evidence that GitHub was written. */
  readonly publication: unknown;
  readonly reason?: string;
  /** Present only on the explicitly versioned observed path. */
  readonly observations?: readonly NormalizedFindingObservation[];
  readonly runAgentId?: string;
}

export interface ReviewExecutionReceipt {
  readonly runId: string;
  readonly headSha: string;
  readonly inputDigest: string;
  readonly configurationDigest: string;
  readonly evidenceDigest: string;
  readonly outcome: ReviewExecutionOutcome;
  readonly replayed: boolean;
  readonly normalizedFindings?: readonly NormalizedFindingReceipt[];
}

export class ReviewExecutionStoreError extends Error {
  constructor(readonly reason: 'invalid_input' | 'missing_run' | 'conflict' | 'invalid_outcome') {
    super(`Review execution ${reason}`);
    this.name = 'ReviewExecutionStoreError';
  }
}

/** Snapshot plain JSON without invoking getters, toJSON hooks or arbitrary code. */
function json(value: unknown, limit: number): string {
  let nodes = 0;
  function copy(input: unknown, depth: number): unknown {
    if (++nodes > 100_000 || depth > 32) throw new ReviewExecutionStoreError('invalid_input');
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return input;
    if (typeof input === 'number' && Number.isFinite(input)) return input;
    if (typeof input !== 'object' || input === null)
      throw new ReviewExecutionStoreError('invalid_input');
    const prototype: unknown = Object.getPrototypeOf(input);
    if (Array.isArray(input) && Object.keys(input).length !== input.length)
      throw new ReviewExecutionStoreError('invalid_input');
    if (!Array.isArray(input) && prototype !== Object.prototype && prototype !== null)
      throw new ReviewExecutionStoreError('invalid_input');
    const output: Record<string, unknown> | unknown[] = Array.isArray(input)
      ? []
      : (Object.create(null) as Record<string, unknown>);
    for (const key of Object.keys(input).sort()) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !('value' in descriptor))
        throw new ReviewExecutionStoreError('invalid_input');
      if (Array.isArray(output)) {
        if (!/^(0|[1-9][0-9]*)$/.test(key)) throw new ReviewExecutionStoreError('invalid_input');
        output[Number(key)] = copy(descriptor.value, depth + 1);
      } else if (descriptor.value !== undefined) output[key] = copy(descriptor.value, depth + 1);
    }
    return output;
  }
  const encoded = JSON.stringify(copy(value, 0));
  if (Buffer.byteLength(encoded) > limit) throw new ReviewExecutionStoreError('invalid_input');
  return encoded;
}

function digest(encoded: string): string {
  return createHash('sha256').update(encoded).digest('hex');
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function record(
  value: unknown,
  reason: 'invalid_input' | 'invalid_outcome' = 'invalid_outcome',
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new ReviewExecutionStoreError(reason);
  return value as Record<string, unknown>;
}

function checkOutcome(value: unknown, snapshot: ReviewExecutionSnapshot): ReviewExecutionOutcome {
  const outcome = record(value);
  if (
    typeof outcome['status'] !== 'string' ||
    !['completed', 'failed', 'cancelled', 'timed_out', 'incomplete'].includes(outcome['status']) ||
    typeof outcome['decision'] !== 'string' ||
    !['blocking', 'non_blocking', 'incomplete'].includes(outcome['decision'])
  )
    throw new ReviewExecutionStoreError('invalid_outcome');
  if (outcome['status'] !== 'completed') {
    if (
      outcome['decision'] !== 'incomplete' ||
      outcome['result'] !== null ||
      outcome['publication'] !== null ||
      outcome['reason'] !==
        (
          {
            failed: 'execution_failed',
            cancelled: 'execution_cancelled',
            timed_out: 'execution_timed_out',
            incomplete: 'execution_incomplete',
          } as Record<string, string>
        )[String(outcome['status'])]
    )
      throw new ReviewExecutionStoreError('invalid_outcome');
  } else {
    const result = record(outcome['result']);
    const publication = record(outcome['publication']);
    const summary = record(publication['summary']);
    const execution = record(result['execution']);
    const decision = record(result['decision']);
    const agent = record(execution['agent']);
    const runId = createHash('sha256')
      .update(
        [
          snapshot.tenantId,
          snapshot.repository.toLowerCase(),
          snapshot.pullRequestNumber,
          snapshot.headSha,
        ].join(':'),
      )
      .digest('hex')
      .slice(0, 32);
    if (
      result['tenantId'] !== snapshot.tenantId ||
      result['repository'] !== snapshot.repository ||
      result['pullRequestNumber'] !== snapshot.pullRequestNumber ||
      result['headSha'] !== snapshot.headSha ||
      execution['status'] !== 'completed' ||
      agent['key'] !== 'mock-reviewer' ||
      agent['version'] !== '1.0.0' ||
      result['runId'] !== runId ||
      publication['runId'] !== runId ||
      publication['repository'] !== snapshot.repository ||
      publication['pullRequestNumber'] !== snapshot.pullRequestNumber ||
      decision['outcome'] !== outcome['decision'] ||
      publication['headSha'] !== snapshot.headSha ||
      publication['dryRun'] !== true ||
      !Array.isArray(publication['writes']) ||
      publication['writes'].length !== 0 ||
      summary['headSha'] !== snapshot.headSha ||
      summary['decisionOutcome'] !== outcome['decision'] ||
      (summary['checkConclusion'] === 'success' && outcome['decision'] !== 'non_blocking')
    )
      throw new ReviewExecutionStoreError('invalid_outcome');
  }
  return value as ReviewExecutionOutcome;
}

const running = { status: 'running', decision: null, reason: null } as const;

// The receipt keeps the exact execution reason. The run row alone cannot
// distinguish a timeout from another failure.
function terminalLifecycle(outcome: ReviewExecutionOutcome): ReviewRunLifecycle {
  const status =
    outcome.status === 'timed_out'
      ? 'failed'
      : outcome.status === 'incomplete'
        ? 'blocked'
        : outcome.status;
  try {
    return transitionReviewRun(running, {
      status,
      decision: outcome.decision,
      reason: outcome.reason ?? null,
    });
  } catch {
    throw new ReviewExecutionStoreError('invalid_outcome');
  }
}

interface RunRow {
  id: string;
  repository_config_snapshot_id: string | null;
  status: string;
  decision: string | null;
  head_sha: string;
  files: unknown;
  repository: string;
  pull_request_number: number;
  repository_id: string;
  repository_installation_id: string;
  capture_verified: boolean;
  capture_installation_id: string | null;
  capture_app_namespace: string | null;
  capture_github_app_id: string | null;
  commit_snapshot_id: string;
  [key: string]: unknown;
}

export function snapshotFor(
  row: Pick<RunRow, 'files' | 'repository' | 'pull_request_number' | 'head_sha'>,
  tenantId: string,
): ReviewExecutionSnapshot {
  if (!Array.isArray(row.files) || row.files.length > 100)
    throw new ReviewExecutionStoreError('invalid_input');
  const paths = new Set<string>();
  const files: { path: string; content: string }[] = [];
  let bytes = 0;
  for (const file of row.files) {
    const data = record(file, 'invalid_input');
    const path = data['filename'] ?? data['path'];
    if (
      typeof path !== 'string' ||
      !path ||
      Buffer.byteLength(path) > 4096 ||
      Array.from(path).some(
        (character) => character.codePointAt(0)! < 32 || character === '\x7f',
      ) ||
      /[\ud800-\udfff]/u.test(path) ||
      path.startsWith('/') ||
      path.includes('\\') ||
      path.split('/').some((part) => !part || part === '.' || part === '..') ||
      paths.has(path)
    )
      throw new ReviewExecutionStoreError('invalid_input');
    paths.add(path);
    if (Object.hasOwn(data, 'filename')) {
      if (
        typeof data['status'] !== 'string' ||
        !['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'].includes(
          data['status'],
        ) ||
        typeof data['sha'] !== 'string' ||
        !SHA.test(data['sha'])
      )
        throw new ReviewExecutionStoreError('invalid_input');
    }
    if (data['status'] === 'removed') {
      if (data['content'] !== null) throw new ReviewExecutionStoreError('invalid_input');
      continue;
    }
    if (typeof data['content'] !== 'string' || Buffer.byteLength(data['content']) > 524288)
      throw new ReviewExecutionStoreError('invalid_input');
    if (/[\ud800-\udfff]/u.test(data['content']) || data['content'].includes('\0'))
      throw new ReviewExecutionStoreError('invalid_input');
    if (Object.hasOwn(data, 'filename')) {
      const content = Buffer.from(data['content'], 'utf8');
      const blob = createHash('sha1')
        .update(`blob ${content.length}\0`)
        .update(content)
        .digest('hex');
      if (blob !== data['sha']) throw new ReviewExecutionStoreError('invalid_input');
    }
    bytes += Buffer.byteLength(data['content']);
    if (bytes > 4194304) throw new ReviewExecutionStoreError('invalid_input');
    files.push({ path, content: data['content'] });
  }
  const encoded = json(
    {
      tenantId,
      repository: row.repository,
      pullRequestNumber: row.pull_request_number,
      headSha: row.head_sha,
      files,
      sourceFiles: row.files,
    },
    10_485_760,
  );
  return freeze(JSON.parse(encoded) as ReviewExecutionSnapshot);
}

/**
 * Serialize one bounded offline operation under the run lock. The callback must
 * perform no external effects: retries after a rolled-back COMMIT can execute it
 * again. Success is returned only after the checked tenant factory confirms COMMIT.
 */
export interface ObservedExecutionBinding {
  bind(
    queries: TenantQueries,
    input: { tenantId: string; runId: string },
  ): Promise<{ runAgentId: string; manifestId: string; manifestKey: string }>;
  verify(
    queries: TenantQueries,
    input: {
      tenantId: string;
      runId: string;
      runAgentId: string;
      expectedStatus: 'completed' | 'failed';
    },
  ): Promise<{ runAgentId: string; manifestId: string; manifestKey: string }>;
}

export function openReviewExecutionStore(
  database: TenantDatabase,
  observed?: ObservedExecutionBinding,
): {
  run(
    request: ReviewExecutionRequest,
    operation: (snapshot: ReviewExecutionSnapshot) => Promise<ReviewExecutionOutcome>,
  ): Promise<ReviewExecutionReceipt>;
} {
  return {
    async run(provided, operation) {
      const request = Object.freeze({
        tenantId: provided.tenantId,
        runId: provided.runId,
        expectedHeadSha: provided.expectedHeadSha,
        expectedRepository: provided.expectedRepository,
        expectedPullRequestNumber: provided.expectedPullRequestNumber,
        configuration: provided.configuration,
        ...(provided.signal ? { signal: provided.signal } : {}),
      });
      if (
        !UUID.test(request.runId) ||
        !SHA.test(request.expectedHeadSha) ||
        typeof request.expectedRepository !== 'string' ||
        !request.expectedRepository ||
        !Number.isSafeInteger(request.expectedPullRequestNumber) ||
        request.expectedPullRequestNumber < 1
      )
        throw new ReviewExecutionStoreError('invalid_input');
      const configText = json(request.configuration, 1024);
      const config = record(JSON.parse(configText) as unknown, 'invalid_input');
      const pinned =
        config['repositoryConfig'] === undefined
          ? undefined
          : record(config['repositoryConfig'], 'invalid_input');
      if (
        pinned &&
        (Object.keys(pinned).length !== 2 ||
          typeof pinned['configId'] !== 'string' ||
          !UUID.test(pinned['configId']) ||
          typeof pinned['digest'] !== 'string' ||
          !/^[a-f0-9]{64}$/.test(pinned['digest']))
      )
        throw new ReviewExecutionStoreError('invalid_input');
      if (
        config['mode'] !== 'mock' ||
        (config['configurationVersion'] !== 'mock-v1' &&
          config['configurationVersion'] !== 'mock-observed-v1') ||
        (config['configurationVersion'] === 'mock-observed-v1') !== Boolean(observed) ||
        config['model'] !== 'ctr-mock/heuristic-v1' ||
        !Number.isInteger(config['timeoutMs']) ||
        Number(config['timeoutMs']) < 1 ||
        Number(config['timeoutMs']) > 10_000 ||
        Object.keys(config).length !== (pinned ? 5 : 4)
      )
        throw new ReviewExecutionStoreError('invalid_input');
      const configurationDigest = digest(configText);
      let preflight: BoundAgent | undefined;
      for (;;) {
        const result = await database.transaction(
          request.tenantId,
          async (queries) => {
            // Binding uses this same advisory lock before taking the run lock.
            // Acquire it first here as well, avoiding inversion with direct binders.
            if (observed) {
              await queries.query(
                `SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
                   'ctr-run-agent-v1:' || n.nspname || ':' || $1::text || ':' || $2::text, 0))
                 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
                 WHERE c.oid='review_run_agents'::regclass`,
                [request.tenantId, request.runId],
              );
            }
            const identity = await queries.query<{
              repository_id: string;
              pull_number: number;
              capture_installation_id: string | null;
              repository_installation_id: string;
            }>(
              `SELECT r.repository_id,p.github_pr_number AS pull_number,s.capture_installation_id,
                      repo.installation_id AS repository_installation_id
             FROM review_runs r JOIN pull_requests p ON p.id=r.pull_request_id AND p.tenant_id=r.tenant_id
             JOIN commit_snapshots s ON s.id=r.commit_snapshot_id AND s.tenant_id=r.tenant_id
             JOIN repositories repo ON repo.id=r.repository_id AND repo.tenant_id=r.tenant_id
             WHERE r.id=$1 AND r.tenant_id=$2 AND r.head_sha=$3`,
              [request.runId, request.tenantId, request.expectedHeadSha],
            );
            const coordinate = identity.rows[0];
            if (!coordinate || coordinate.pull_number !== request.expectedPullRequestNumber)
              throw new ReviewExecutionStoreError('missing_run');
            await lockSnapshotPullRequest(
              queries,
              request.tenantId,
              coordinate.repository_id,
              coordinate.pull_number,
            );
            // Lifecycle locks installation before repository and binding. This hint
            // is revalidated against the locked snapshot, repository and active state below.
            const installationHint =
              coordinate.capture_installation_id ?? coordinate.repository_installation_id;
            if (installationHint) {
              const installation = await queries.query<{ id: string }>(
                'SELECT id FROM installations WHERE tenant_id=$1 AND id=$2 FOR SHARE',
                [request.tenantId, installationHint],
              );
              if (installation.rows.length !== 1) throw new ReviewExecutionStoreError('conflict');
            }
            const selected = await queries.query<RunRow>(
              `SELECT r.id,r.status,r.decision,r.head_sha,s.files,p.github_pr_number AS pull_request_number,
                  repo.full_name AS repository,r.repository_id,repo.installation_id AS repository_installation_id,
                  r.commit_snapshot_id,r.repository_config_snapshot_id,
                  (s.capture_document IS NOT NULL) AS capture_verified,
                  s.capture_installation_id,s.capture_app_namespace,s.capture_github_app_id::text
           FROM review_runs r JOIN commit_snapshots s ON s.id=r.commit_snapshot_id AND s.tenant_id=r.tenant_id
           JOIN pull_requests p ON p.id=r.pull_request_id AND p.tenant_id=r.tenant_id
           JOIN repositories repo ON repo.id=r.repository_id AND repo.tenant_id=r.tenant_id
           WHERE r.id=$1 AND r.tenant_id=$2 AND r.head_sha=$3 AND repo.full_name=$4 AND p.github_pr_number=$5
           FOR UPDATE OF r FOR SHARE OF s,p,repo`,
              [
                request.runId,
                request.tenantId,
                request.expectedHeadSha,
                request.expectedRepository,
                request.expectedPullRequestNumber,
              ],
            );
            const row = selected.rows[0];
            if (!row) throw new ReviewExecutionStoreError('missing_run');
            // A default worker cannot claim a run that requires pinned instructions.
            // Check under the same run lock as execution and replay.
            if ((pinned?.['configId'] ?? null) !== row.repository_config_snapshot_id)
              throw new ReviewExecutionStoreError('conflict');
            if (pinned) {
              const verified = await queries.query(
                `SELECT 1 FROM repository_config_snapshots
                 WHERE tenant_id=$1 AND repository_id=$2 AND id=$3 AND canonical_digest=$4`,
                [request.tenantId, row.repository_id, pinned['configId'], pinned['digest']],
              );
              if (verified.rows.length !== 1) throw new ReviewExecutionStoreError('conflict');
            }
            if (
              row.repository_id !== coordinate.repository_id ||
              row.capture_installation_id !== coordinate.capture_installation_id ||
              row.repository_installation_id !== coordinate.repository_installation_id
            )
              throw new ReviewExecutionStoreError('conflict');
            // Admission is a historical event. A queued verified capture must still
            // have the same active, operator-provisioned binding when it executes.
            // Legacy operator-owned mock fixture rows retain their existing contract.
            if (row.capture_verified) {
              const active = await queries.query<{ installation_id: string }>(
                `SELECT i.id AS installation_id FROM repository_installation_bindings b
               JOIN installations i ON i.id=b.installation_id AND i.tenant_id=b.tenant_id
               JOIN repositories repo ON repo.id=b.repository_id AND repo.tenant_id=b.tenant_id
               JOIN commit_snapshots s ON s.id=$6 AND s.tenant_id=b.tenant_id
               WHERE b.tenant_id=$1 AND b.repository_id=$2 AND b.installation_id=$3
                 AND b.app_namespace=$4 AND b.github_app_id=$5
                 AND i.app_namespace=b.app_namespace AND i.github_app_id=b.github_app_id
                 AND i.github_installation_id::text=s.capture_document::jsonb->>'installationId'
                 AND repo.github_repo_id::text=s.capture_document::jsonb->>'repositoryId'
                 AND repo.full_name=(s.capture_document::jsonb->>'owner') || '/' || (s.capture_document::jsonb->>'repo')
                 AND i.suspended_at IS NULL AND NOT repo.archived
               FOR SHARE OF b`,
                [
                  request.tenantId,
                  row.repository_id,
                  row.capture_installation_id,
                  row.capture_app_namespace,
                  row.capture_github_app_id,
                  row.commit_snapshot_id,
                ],
              );
              if (active.rows.length !== 1) throw new ReviewExecutionStoreError('conflict');
            }
            // All entrypoints, including the direct mock command, must consume an
            // admitted developer reservation for the reserved synthetic tenant.
            if (
              request.tenantId === DEVELOPER_FIXTURE_TENANT_ID ||
              request.tenantId === fixtureId('tenant:developer')
            ) {
              if (fixtureId('tenant:developer') !== DEVELOPER_FIXTURE_TENANT_ID)
                throw new ReviewExecutionStoreError('conflict');
              const reserved = await queries.query(
                `SELECT id FROM usage_reservations WHERE tenant_id=$1 AND review_run_id=$2
               AND account_id=$3 AND idempotency_key=$4 AND requested_units=1
               AND requested_cost_micros=0 AND status='reserved'`,
                [
                  request.tenantId,
                  request.runId,
                  fixtureId('ledger:developer'),
                  `developer-mock-review:${request.runId}`,
                ],
              );
              if (reserved.rows.length !== 1) throw new ReviewExecutionStoreError('conflict');
            }
            const snapshot = snapshotFor(row, request.tenantId);
            const inputText = json(snapshot, 10_485_760);
            const inputDigest = digest(inputText);
            const existing = await queries.query<{
              input_digest: string;
              input_document: unknown;
              configuration: unknown;
              configuration_digest: string;
              evidence_digest: string;
              outcome: unknown;
              execution_status: string;
              decision: string;
            }>('SELECT * FROM review_execution_evidence WHERE tenant_id=$1 AND review_run_id=$2', [
              request.tenantId,
              request.runId,
            ]);
            const receipt = existing.rows[0];
            if (receipt) {
              if (
                receipt.input_digest !== inputDigest ||
                receipt.configuration_digest !== configurationDigest ||
                digest(json(receipt.input_document, 10_485_760)) !== inputDigest ||
                digest(json(receipt.configuration, 1024)) !== configurationDigest
              )
                throw new ReviewExecutionStoreError('conflict');
              if (digest(json(receipt.outcome, 8_388_608)) !== receipt.evidence_digest)
                throw new ReviewExecutionStoreError('conflict');
              const storedOutcome = checkOutcome(receipt.outcome, snapshot);
              const terminal = terminalLifecycle(storedOutcome);
              if (
                row.status !== terminal.status ||
                row.decision !== terminal.decision ||
                storedOutcome.status !== receipt.execution_status ||
                storedOutcome.decision !== receipt.decision
              )
                throw new ReviewExecutionStoreError('conflict');
              const normalizedFindings = observed
                ? await verifyObserved(
                    queries,
                    observed,
                    request,
                    row.commit_snapshot_id,
                    storedOutcome,
                  )
                : undefined;
              return freeze({
                runId: request.runId,
                headSha: request.expectedHeadSha,
                inputDigest,
                configurationDigest,
                evidenceDigest: receipt.evidence_digest,
                outcome: storedOutcome,
                ...(normalizedFindings ? { normalizedFindings } : {}),
                replayed: true,
              });
            }
            // A receipt-free run is claimable only before execution. The core
            // transition table also accepts exact replay, which cannot start work.
            if (row.status !== 'admitted' && row.status !== 'queued')
              throw new ReviewExecutionStoreError('conflict');
            const initial = { status: row.status, decision: row.decision, reason: null };
            let startedRun: ReviewRunLifecycle;
            try {
              startedRun = transitionReviewRun(initial, running);
            } catch {
              throw new ReviewExecutionStoreError('conflict');
            }
            // A fresh legacy full-text execution has no verified capture binding,
            // so check the repository's existing installation in the same tenant
            // before claiming the run or invoking the callback. Committed receipts
            // above remain replayable after a later suspension.
            if (!row.capture_verified && row.repository_installation_id) {
              const active = await queries.query<{ id: string }>(
                `SELECT id FROM installations
                 WHERE tenant_id=$1 AND id=$2 AND suspended_at IS NULL
                 FOR SHARE`,
                [request.tenantId, row.repository_installation_id],
              );
              if (active.rows.length !== 1) throw new ReviewExecutionStoreError('conflict');
            }
            if (observed && !preflight) {
              preflight = await observed.bind(queries, {
                tenantId: request.tenantId,
                runId: request.runId,
              });
              return null;
            }
            const claimed = await queries.query(
              `UPDATE review_runs SET status=$1,started_at=clock_timestamp()
               WHERE id=$2 AND tenant_id=$3 AND status=$4 AND decision IS NULL`,
              [startedRun.status, request.runId, request.tenantId, row.status],
            );
            if (claimed.rowCount !== 1) throw new ReviewExecutionStoreError('conflict');
            const binding = preflight;
            if (binding) {
              const started = await queries.query(
                `UPDATE review_run_agents SET status='running', started_at=clock_timestamp()
               WHERE tenant_id=$1 AND review_run_id=$2 AND id=$3 AND agent_manifest_id=$4 AND status='pending'`,
                [request.tenantId, request.runId, binding.runAgentId, binding.manifestId],
              );
              if (started.rowCount !== 1) throw new ReviewExecutionStoreError('conflict');
            }
            const rawOutcome = await operation(snapshot);
            const encoded = json(
              binding ? { ...rawOutcome, runAgentId: binding.runAgentId } : rawOutcome,
              8_388_608,
            );
            const outcome = checkOutcome(JSON.parse(encoded) as unknown, snapshot);
            const evidenceDigest = digest(encoded);
            let normalizedFindings: readonly NormalizedFindingReceipt[] | undefined;
            if (binding) {
              normalizedFindings = await persistObserved(
                queries,
                request,
                row.commit_snapshot_id,
                binding,
                outcome,
              );
              const finished = await queries.query(
                `UPDATE review_run_agents SET status=$1, completed_at=clock_timestamp()
               WHERE tenant_id=$2 AND review_run_id=$3 AND id=$4 AND status='running'`,
                [
                  outcome.status === 'completed' ? 'completed' : 'failed',
                  request.tenantId,
                  request.runId,
                  binding.runAgentId,
                ],
              );
              if (finished.rowCount !== 1) throw new ReviewExecutionStoreError('conflict');
            }
            await persist(
              queries,
              request,
              inputText,
              inputDigest,
              configText,
              configurationDigest,
              encoded,
              evidenceDigest,
              outcome,
            );
            return freeze({
              runId: request.runId,
              headSha: request.expectedHeadSha,
              inputDigest,
              configurationDigest,
              evidenceDigest,
              outcome,
              ...(normalizedFindings ? { normalizedFindings } : {}),
              replayed: false,
            });
          },
          request.signal,
        );
        if (result !== null) return result;
      }
    },
  };
}

async function persist(
  queries: TenantQueries,
  request: ReviewExecutionRequest,
  inputText: string,
  inputDigest: string,
  configText: string,
  configurationDigest: string,
  encoded: string,
  evidenceDigest: string,
  outcome: ReviewExecutionOutcome,
): Promise<void> {
  const terminal = terminalLifecycle(outcome);
  await queries.query(
    `INSERT INTO review_execution_evidence(tenant_id,review_run_id,head_sha,input_digest,configuration_digest,
      evidence_digest,input_document,configuration,outcome,execution_status,decision,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11,clock_timestamp())`,
    [
      request.tenantId,
      request.runId,
      request.expectedHeadSha,
      inputDigest,
      configurationDigest,
      evidenceDigest,
      inputText,
      configText,
      encoded,
      outcome.status,
      outcome.decision,
    ],
  );
  const updated = await queries.query(
    `UPDATE review_runs SET status=$1,decision=$2,completed_at=clock_timestamp()
     WHERE id=$3 AND tenant_id=$4 AND status=$5 AND decision IS NULL`,
    [terminal.status, terminal.decision, request.runId, request.tenantId, running.status],
  );
  if (updated.rowCount !== 1) throw new ReviewExecutionStoreError('conflict');
}

type BoundAgent = { runAgentId: string; manifestId: string; manifestKey: string };
function observedBatch(outcome: ReviewExecutionOutcome): readonly NormalizedFindingObservation[] {
  if (!Array.isArray(outcome.observations)) throw new ReviewExecutionStoreError('invalid_outcome');
  if (outcome.status !== 'completed') {
    if (outcome.observations.length) throw new ReviewExecutionStoreError('invalid_outcome');
  } else {
    const findings = record(outcome.result)['findings'];
    if (
      !Array.isArray(findings) ||
      findings.length !== outcome.observations.length ||
      json(findings, 8_388_608) !==
        json(
          outcome.observations.map((item) => item.finding),
          8_388_608,
        )
    )
      throw new ReviewExecutionStoreError('invalid_outcome');
  }
  return outcome.observations;
}
async function emptyObserved(
  queries: TenantQueries,
  request: ReviewExecutionRequest,
): Promise<void> {
  const rows = await queries.query<{ present: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM findings WHERE tenant_id=$1 AND review_run_id=$2)
       OR EXISTS (SELECT 1 FROM finding_votes WHERE tenant_id=$1 AND review_run_id=$2) AS present`,
    [request.tenantId, request.runId],
  );
  if (rows.rows.length !== 1 || rows.rows[0]?.present !== false)
    throw new ReviewExecutionStoreError('conflict');
}
async function persistObserved(
  queries: TenantQueries,
  request: ReviewExecutionRequest,
  commitSnapshotId: string,
  binding: BoundAgent,
  outcome: ReviewExecutionOutcome,
  verify = false,
): Promise<readonly NormalizedFindingReceipt[]> {
  const observations = observedBatch(outcome);
  if (!observations.length) {
    await emptyObserved(queries, request);
    return [];
  }
  const authority = {
    tenantId: request.tenantId,
    runId: request.runId,
    headSha: request.expectedHeadSha,
    commitSnapshotId,
    runAgentId: binding.runAgentId,
    agentManifestId: binding.manifestId,
    agentKey: binding.manifestKey,
  };
  const receipts = verify
    ? await verifyNormalizedFindings(queries, authority, observations)
    : await persistNormalizedFindings(queries, authority, observations);
  const votes = await queries.query<{ present: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM finding_votes WHERE tenant_id=$1 AND review_run_id=$2) AS present`,
    [request.tenantId, request.runId],
  );
  if (votes.rows.length !== 1 || votes.rows[0]?.present !== false)
    throw new ReviewExecutionStoreError('conflict');
  return receipts;
}
async function verifyObserved(
  queries: TenantQueries,
  capability: ObservedExecutionBinding,
  request: ReviewExecutionRequest,
  commitSnapshotId: string,
  outcome: ReviewExecutionOutcome,
): Promise<readonly NormalizedFindingReceipt[]> {
  if (typeof outcome.runAgentId !== 'string' || !UUID.test(outcome.runAgentId))
    throw new ReviewExecutionStoreError('conflict');
  const binding = await capability.verify(queries, {
    tenantId: request.tenantId,
    runId: request.runId,
    runAgentId: outcome.runAgentId,
    expectedStatus: outcome.status === 'completed' ? 'completed' : 'failed',
  });
  if (binding.runAgentId !== outcome.runAgentId) throw new ReviewExecutionStoreError('conflict');
  return persistObserved(queries, request, commitSnapshotId, binding, outcome, true);
}
