import { createHash } from 'node:crypto';
import { DEVELOPER_FIXTURE_TENANT_ID, fixtureId } from './fixtures/billing-scenarios.js';
import type { TenantDatabase, TenantQueries } from './tenant-database.js';
import { lockSnapshotPullRequest } from './snapshot-lock.js';
import { snapshotFor } from './review-execution-store.js';
import { reviewRunProcessingKey } from './processing-keys.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
type App = 'review' | 'planner';

export interface SnapshotAdmissionRequest {
  /** Trusted server authorization, never a webhook/dashboard tenant claim. */
  readonly tenantId: string;
  readonly repositoryId: string;
  readonly app: App;
  readonly pullNumber: number;
  readonly expectedHeadSha: string;
  readonly signal?: AbortSignal;
}

export interface SnapshotAdmissionBinding {
  readonly app: App;
  readonly installationId: number;
  readonly repositoryId: number;
  readonly githubAppId: number;
  readonly owner: string;
  readonly repo: string;
}

export interface CapturedPullRequest {
  readonly snapshot: unknown;
  /** Actual acquired GitHub metadata; synthetic defaults are not permitted. */
  readonly pullRequest: {
    readonly title: string;
    readonly authorLogin: string;
    readonly baseRef: string;
    readonly headRef: string;
    readonly state: 'open';
  };
}

export interface SnapshotAdmissionReceipt {
  readonly tenantId: string;
  readonly runId: string;
  readonly snapshotId: string;
  readonly headSha: string;
  readonly contentHash: string;
  readonly repository: string;
  readonly pullNumber: number;
  readonly replayed: boolean;
}

export class SnapshotAdmissionError extends Error {
  constructor(readonly reason: 'invalid_input' | 'missing_binding' | 'conflict' | 'unavailable') {
    super(`Snapshot admission ${reason}`);
    this.name = 'SnapshotAdmissionError';
  }
}

const fail = (reason: SnapshotAdmissionError['reason']): never => {
  throw new SnapshotAdmissionError(reason);
};
const safeInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const positive = (value: unknown): value is number => safeInteger(value) && value > 0;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function string(value: unknown, limit: number): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    /[\p{Cc}]/u.test(value) ||
    /[\uD800-\uDFFF]/u.test(value) ||
    Buffer.byteLength(value) > limit
  )
    return fail('invalid_input');
  return value;
}

/** PR ref fields are Git branch labels; Unicode whitespace is significant data. */
function branchRef(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.length ||
    Buffer.byteLength(value) > 1024 ||
    /[\uD800-\uDFFF]/u.test(value) ||
    Array.from(value).some((character) => character.charCodeAt(0) <= 32 || character === '\x7f') ||
    ['~', '^', ':', '?', '*', '[', '\\'].some((character) => value.includes(character)) ||
    value.startsWith('-') ||
    value === 'HEAD' ||
    value.includes('..') ||
    value.includes('@{') ||
    value.endsWith('.') ||
    value
      .split('/')
      .some((segment) => !segment || segment.startsWith('.') || segment.endsWith('.lock'))
  )
    return fail('invalid_input');
  return value;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('invalid_input');
  return value as Record<string, unknown>;
}

/** Copy plain JSON data without invoking getters, prototypes or toJSON hooks. */
function snapshotJson(input: unknown): unknown {
  let nodes = 0;
  function copy(value: unknown, depth: number): unknown {
    if (++nodes > 100_000 || depth > 16) return fail('invalid_input');
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (!value || typeof value !== 'object') return fail('invalid_input');
    const prototype: unknown = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && prototype !== null && prototype !== Object.prototype)
      return fail('invalid_input');
    const keys = Object.keys(value);
    if (Array.isArray(value) && keys.length !== value.length) return fail('invalid_input');
    const result: unknown[] | Record<string, unknown> = Array.isArray(value)
      ? []
      : (Object.create(null) as Record<string, unknown>);
    for (const key of keys) {
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (!property || !('value' in property)) return fail('invalid_input');
      if (Array.isArray(result)) {
        if (!/^(0|[1-9][0-9]*)$/.test(key)) return fail('invalid_input');
        result[Number(key)] = copy(property.value, depth + 1);
      } else result[key] = copy(property.value, depth + 1);
    }
    return result;
  }
  const copied = copy(input, 0);
  if (Buffer.byteLength(JSON.stringify(copied)) > 10 * 1024 * 1024) return fail('invalid_input');
  return copied;
}

function path(value: unknown): string {
  const checked = string(value, 4096);
  if (
    checked.includes('\\') ||
    checked.split('/').some((part) => !part || part === '.' || part === '..')
  )
    return fail('invalid_input');
  return checked;
}

/** Internal shared canonical snapshot validator; not an authentication boundary. */
export function verifyCanonicalSnapshot(
  snapshot: Record<string, unknown>,
  binding: SnapshotAdmissionBinding,
  request: Pick<SnapshotAdmissionRequest, 'tenantId' | 'pullNumber' | 'expectedHeadSha'>,
) {
  if (
    snapshot.schemaVersion !== 1 ||
    snapshot.app !== binding.app ||
    snapshot.installationId !== binding.installationId ||
    snapshot.repositoryId !== binding.repositoryId ||
    snapshot.owner !== binding.owner ||
    snapshot.repo !== binding.repo ||
    snapshot.pullNumber !== request.pullNumber ||
    snapshot.headSha !== request.expectedHeadSha ||
    typeof snapshot.baseSha !== 'string' ||
    !SHA.test(snapshot.baseSha) ||
    typeof snapshot.mergeBaseSha !== 'string' ||
    !SHA.test(snapshot.mergeBaseSha) ||
    !Array.isArray(snapshot.files) ||
    snapshot.files.length > 100 ||
    typeof snapshot.diff !== 'string' ||
    Buffer.byteLength(snapshot.diff) > 2 * 1024 * 1024 ||
    snapshot.diff.includes('\0') ||
    /[\uD800-\uDFFF]/u.test(snapshot.diff) ||
    typeof snapshot.contentHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(snapshot.contentHash) ||
    Object.keys(snapshot).length !== 13
  )
    return fail('invalid_input');
  let total = 0;
  let previous = '';
  const files = snapshot.files.map((providedFile: unknown) => {
    const file = record(providedFile);
    const filename = path(file.filename);
    if (
      (previous && filename <= previous) ||
      typeof file.status !== 'string' ||
      !['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'].includes(
        file.status,
      ) ||
      typeof file.sha !== 'string' ||
      !SHA.test(file.sha) ||
      !safeInteger(file.additions) ||
      !safeInteger(file.deletions) ||
      !safeInteger(file.changes) ||
      file.changes !== file.additions + file.deletions ||
      (file.status === 'renamed' && file.previousFilename === undefined)
    )
      return fail('invalid_input');
    previous = filename;
    if (Object.keys(file).length !== (file.previousFilename === undefined ? 7 : 8))
      return fail('invalid_input');
    if (file.status === 'removed') {
      if (file.content !== null) return fail('invalid_input');
    } else {
      if (
        typeof file.content !== 'string' ||
        /[\uD800-\uDFFF]/u.test(file.content) ||
        file.content.includes('\0')
      )
        return fail('invalid_input');
      const bytes = Buffer.from(file.content, 'utf8');
      total += bytes.length;
      if (
        bytes.length > 512 * 1024 ||
        total > 4 * 1024 * 1024 ||
        createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== file.sha
      )
        return fail('invalid_input');
    }
    return {
      filename,
      status: file.status,
      sha: file.sha,
      ...(file.previousFilename !== undefined
        ? { previousFilename: path(file.previousFilename) }
        : {}),
      additions: file.additions,
      deletions: file.deletions,
      changes: file.changes,
      content: file.content,
    };
  });
  // Enforce the exact duplicated, JSON-escaped worker input budget before
  // creating a PR, snapshot or run. The executor uses the same projection.
  try {
    snapshotFor(
      {
        files,
        repository: `${binding.owner}/${binding.repo}`,
        pull_request_number: request.pullNumber,
        head_sha: request.expectedHeadSha,
      },
      request.tenantId,
    );
  } catch {
    return fail('invalid_input');
  }
  const content = {
    schemaVersion: 1,
    app: binding.app,
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    owner: binding.owner,
    repo: binding.repo,
    pullNumber: request.pullNumber,
    headSha: request.expectedHeadSha,
    baseSha: snapshot.baseSha,
    mergeBaseSha: snapshot.mergeBaseSha,
    files,
    diff: snapshot.diff,
  };
  const document = JSON.stringify(content);
  if (digest(document) !== snapshot.contentHash) return fail('invalid_input');
  return {
    ...content,
    document,
    contentHash: snapshot.contentHash,
  };
}

function checkCapture(
  provided: CapturedPullRequest,
  binding: SnapshotAdmissionBinding,
  request: SnapshotAdmissionRequest,
) {
  const captured = record(snapshotJson(provided));
  const snapshot = record(captured.snapshot);
  const metadata = record(captured.pullRequest);
  if (metadata.state !== 'open') return fail('invalid_input');
  const checked = verifyCanonicalSnapshot(snapshot, binding, request);
  return {
    ...checked,
    title: string(metadata.title, 4096),
    authorLogin: string(metadata.authorLogin, 256),
    baseRef: branchRef(metadata.baseRef),
    headRef: branchRef(metadata.headRef),
  };
}

interface BindingRow {
  installation_id: string;
  github_installation_id: string;
  github_repo_id: string;
  github_app_id: string;
  full_name: string;
  [key: string]: unknown;
}

/** Shared with delivery processing. Call inside the tenant transaction. */
export async function resolveSnapshotBinding(
  queries: TenantQueries,
  request: Pick<SnapshotAdmissionRequest, 'tenantId' | 'repositoryId' | 'app'>,
) {
  const select = `SELECT i.id AS installation_id,i.github_installation_id::text,r.github_repo_id::text,
      i.github_app_id::text,r.full_name
     FROM repositories r JOIN repository_installation_bindings b
       ON b.repository_id=r.id AND b.tenant_id=r.tenant_id AND b.organization_id=r.organization_id
     JOIN installations i ON i.id=b.installation_id AND i.tenant_id=b.tenant_id
       AND i.organization_id=b.organization_id AND i.app_namespace=b.app_namespace
       AND i.github_app_id=b.github_app_id
     WHERE r.tenant_id=$1 AND r.id=$2 AND b.app_namespace=$3
       AND NOT r.archived AND i.suspended_at IS NULL
     `;
  const parameters = [request.tenantId, request.repositoryId, request.app];
  // The unlocked lookup is only a lock target hint, never authority.
  const hint = await queries.query<BindingRow>(select, parameters);
  const installationId = hint.rows[0]?.installation_id;
  if (!installationId || hint.rows.length !== 1) return fail('missing_binding');
  const installation = await queries.query<{ id: string }>(
    'SELECT id FROM installations WHERE tenant_id=$1 AND id=$2 FOR SHARE',
    [request.tenantId, installationId],
  );
  if (installation.rows.length !== 1) return fail('missing_binding');
  const repository = await queries.query<{ id: string }>(
    'SELECT id FROM repositories WHERE tenant_id=$1 AND id=$2 FOR SHARE',
    [request.tenantId, request.repositoryId],
  );
  if (repository.rows.length !== 1) return fail('missing_binding');
  const selected = await queries.query<BindingRow>(`${select} FOR SHARE OF b`, parameters);
  const row = selected.rows[0];
  if (!row || selected.rows.length !== 1 || row.installation_id !== installationId)
    return fail('missing_binding');
  const names = row.full_name.split('/');
  const githubInstallationId = Number(row.github_installation_id);
  const repositoryId = Number(row.github_repo_id);
  const githubAppId = Number(row.github_app_id);
  if (
    !UUID.test(row.installation_id) ||
    !positive(githubInstallationId) ||
    !positive(repositoryId) ||
    !positive(githubAppId) ||
    names.length !== 2 ||
    names.some((name) => !/^[A-Za-z0-9_.-]{1,100}$/.test(name) || name === '.' || name === '..')
  )
    return fail('missing_binding');
  return {
    internalInstallationId: row.installation_id,
    binding: Object.freeze({
      app: request.app,
      installationId: githubInstallationId,
      repositoryId,
      githubAppId,
      owner: names[0]!,
      repo: names[1]!,
    }),
  };
}

/**
 * Owns admission, not review execution. The server-owned acquisition callback must
 * only read GitHub with scoped credentials. Its 30-second lifetime is abortable.
 * Success leaves this function only after the checked factory confirms COMMIT.
 */
export function openCommitSnapshotStore(
  database: TenantDatabase,
  options: { readonly developerMock?: boolean } = {},
) {
  const requestedDeveloperMock = options.developerMock === true;
  const developerTenantId = DEVELOPER_FIXTURE_TENANT_ID;
  return Object.freeze({
    async admit(
      provided: SnapshotAdmissionRequest,
      capture: (
        binding: SnapshotAdmissionBinding,
        signal: AbortSignal,
      ) => Promise<CapturedPullRequest>,
    ): Promise<SnapshotAdmissionReceipt> {
      const request = Object.freeze({ ...provided });
      if (
        !UUID.test(request.tenantId) ||
        !UUID.test(request.repositoryId) ||
        !['review', 'planner'].includes(request.app) ||
        !positive(request.pullNumber) ||
        request.pullNumber > 2147483647 ||
        typeof request.expectedHeadSha !== 'string' ||
        !SHA.test(request.expectedHeadSha) ||
        typeof capture !== 'function'
      )
        return fail('invalid_input');
      // The reserved fixture tenant can never bypass its grant by using a
      // different admission entrypoint or omitting the reference-mode flag.
      const developerMock =
        requestedDeveloperMock ||
        request.tenantId === developerTenantId ||
        request.tenantId === fixtureId('tenant:developer');
      if (developerMock && fixtureId('tenant:developer') !== developerTenantId)
        return fail('unavailable');
      if (developerMock && (request.app !== 'review' || request.tenantId !== developerTenantId))
        return fail('unavailable');
      if (request.signal?.aborted) return fail('unavailable');
      const controller = new AbortController();
      const abort = () => controller.abort();
      request.signal?.addEventListener('abort', abort, { once: true });
      let businessError: SnapshotAdmissionError | undefined;
      let rejectStopped: (() => void) | undefined;
      const stop = () => {
        abort();
        rejectStopped?.();
      };
      controller.signal.addEventListener('abort', () => rejectStopped?.(), { once: true });
      const timer = setTimeout(stop, 30_000);
      try {
        return await database.transaction(
          request.tenantId,
          async (queries) => {
            try {
              await lockSnapshotPullRequest(
                queries,
                request.tenantId,
                request.repositoryId,
                request.pullNumber,
              );
              const { internalInstallationId, binding } = await resolveSnapshotBinding(
                queries,
                request,
              );
              const requireDeveloperGrant = async () => {
                if (!developerMock) return;
                // A reference credential may hold only the ledger capabilities needed
                // to reserve, never the ability to mint balance or release the hold.
                const permissions = await queries.query<{
                  safe: boolean;
                }>(`WITH RECURSIVE ancestors(oid, path, depth, cascades) AS (
                  SELECT 'usage_reservations'::regclass::oid, ARRAY['usage_reservations'::regclass::oid], 0, true
                  UNION ALL
                  SELECT c.confrelid, a.path || c.confrelid, a.depth + 1,
                    a.cascades AND c.confdeltype = 'c'
                  FROM ancestors a JOIN pg_catalog.pg_constraint c ON c.conrelid = a.oid AND c.contype = 'f'
                  WHERE a.depth < 16 AND NOT c.confrelid = ANY(a.path)
                )
                SELECT
                  -- DELETE follows only cascading FKs. TRUNCATE ... CASCADE follows
                  -- references regardless of ON DELETE. Include indirect parents.
                  NOT EXISTS (SELECT 1 FROM ancestors a WHERE
                    (a.cascades AND pg_catalog.has_table_privilege(current_user, a.oid, 'DELETE'))
                    OR pg_catalog.has_table_privilege(current_user, a.oid, 'TRUNCATE'))
                  -- Never silently accept an unexpectedly deeper dependency graph.
                  AND NOT EXISTS (SELECT 1 FROM ancestors a JOIN pg_catalog.pg_constraint c
                    ON c.conrelid=a.oid AND c.contype='f'
                    WHERE a.depth=16 AND NOT c.confrelid=ANY(a.path))
                  AND NOT pg_catalog.has_table_privilege(current_user, 'usage_ledger_accounts', 'INSERT,UPDATE,DELETE')
                  AND NOT pg_catalog.has_any_column_privilege(current_user, 'usage_ledger_accounts', 'INSERT')
                  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute col
                    WHERE col.attrelid='usage_ledger_accounts'::regclass AND col.attnum>0 AND NOT col.attisdropped
                      AND col.attname<>'updated_at'
                      AND pg_catalog.has_column_privilege(current_user, col.attrelid, col.attnum, 'UPDATE'))
                  AND NOT pg_catalog.has_table_privilege(current_user, 'usage_reservations', 'UPDATE,DELETE')
                  AND NOT pg_catalog.has_any_column_privilege(current_user, 'usage_reservations', 'UPDATE')
                  AND NOT pg_catalog.has_table_privilege(current_user, 'usage_settlements', 'INSERT')
                  AND NOT pg_catalog.has_any_column_privilege(current_user, 'usage_settlements', 'INSERT') AS safe`);
                if (!permissions.rows[0]?.safe) return fail('unavailable');
                // Trusted local reference scope only. Authority rows are operator-owned and
                // locked for the transaction, so revocation serializes with admission.
                const grant = await queries.query<{ ledger_id: string }>(
                  `SELECT l.id AS ledger_id FROM developer_review_credentials d
                   JOIN pg_catalog.pg_roles role ON role.oid=d.role_oid AND role.rolname=d.role_name
                   JOIN entitlements e ON e.id=d.entitlement_id AND e.tenant_id=d.tenant_id
                   JOIN billing_accounts a ON a.id=e.billing_account_id AND a.tenant_id=e.tenant_id
                   JOIN billing_channels c ON c.billing_account_id=a.id AND c.tenant_id=a.tenant_id
                   JOIN subscriptions s ON s.id=e.subscription_id AND s.tenant_id=e.tenant_id AND s.billing_account_id=a.id
                   JOIN usage_ledger_accounts l ON l.tenant_id=a.tenant_id AND l.billing_account_id=a.id
                   WHERE d.tenant_id=$1 AND role.rolname=session_user AND d.enabled
                     AND d.valid_from<=clock_timestamp() AND d.valid_to>clock_timestamp()
                     AND e.id=$2 AND e.key='ctr_developer_mock_review' AND e.source='override'
                     AND e.value='{"limit":100}'::jsonb AND e.effective_from<=clock_timestamp()
                     AND e.effective_to>clock_timestamp() AND a.status='active'
                     AND c.channel='disabled' AND c.authoritative AND c.external_ref IS NULL
                     AND c.effective_from<=clock_timestamp() AND c.effective_to IS NULL
                     AND s.status='active' AND s.effective_from<=clock_timestamp()
                     AND s.effective_to>clock_timestamp() AND s.current_period_start<=clock_timestamp()
                     AND s.current_period_end>clock_timestamp()
                     AND l.id=$3
                   FOR SHARE OF d,e,a,c,s`,
                  [
                    request.tenantId,
                    fixtureId('entitlement:developer:current:ctr_developer_mock_review'),
                    fixtureId('ledger:developer'),
                  ],
                );
                if (grant.rows.length !== 1) return fail('unavailable');
              };
              await requireDeveloperGrant();
              const raw = await Promise.race([
                capture(binding, controller.signal),
                new Promise<never>((_, reject) => {
                  rejectStopped = () => reject(new SnapshotAdmissionError('unavailable'));
                  if (controller.signal.aborted) rejectStopped();
                }),
              ]);
              if (controller.signal.aborted) return fail('unavailable');
              const checked = checkCapture(raw, binding, request);
              await requireDeveloperGrant();
              const pr = await queries.query<{ id: string }>(
                `INSERT INTO pull_requests(tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,'open')
                 ON CONFLICT(tenant_id,repository_id,github_pr_number) DO UPDATE
                 SET title=EXCLUDED.title,author_login=EXCLUDED.author_login,base_ref=EXCLUDED.base_ref,
                   head_ref=EXCLUDED.head_ref,state='open',updated_at=now()
                 RETURNING id`,
                [
                  request.tenantId,
                  request.repositoryId,
                  request.pullNumber,
                  checked.title,
                  checked.authorLogin,
                  checked.baseRef,
                  checked.headRef,
                ],
              );
              const pullRequestId = pr.rows[0]?.id;
              if (!pullRequestId || !UUID.test(pullRequestId)) return fail('unavailable');
              const inserted = await queries.query<{ id: string }>(
                `INSERT INTO commit_snapshots(tenant_id,repository_id,pull_request_id,head_sha,base_sha,diff,files,
                   capture_document,capture_content_hash,capture_app_namespace,capture_installation_id,
                   capture_github_app_id,merge_base_sha,capture_base_ref)
                 VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14)
                 ON CONFLICT(tenant_id,repository_id,pull_request_id,head_sha) DO NOTHING RETURNING id`,
                [
                  request.tenantId,
                  request.repositoryId,
                  pullRequestId,
                  checked.headSha,
                  checked.baseSha,
                  checked.diff,
                  JSON.stringify(checked.files),
                  checked.document,
                  checked.contentHash,
                  binding.app,
                  internalInstallationId,
                  binding.githubAppId,
                  checked.mergeBaseSha,
                  checked.baseRef,
                ],
              );
              const snapshot = await queries.query<{
                id: string;
                capture_base_ref: string | null;
                capture_document: string | null;
                capture_content_hash: string | null;
                capture_installation_id: string | null;
                capture_github_app_id: string | null;
              }>(
                `SELECT id,capture_base_ref,capture_document,capture_content_hash,capture_installation_id,capture_github_app_id::text
                 FROM commit_snapshots WHERE tenant_id=$1 AND repository_id=$2 AND pull_request_id=$3 AND head_sha=$4
                 FOR SHARE`,
                [request.tenantId, request.repositoryId, pullRequestId, checked.headSha],
              );
              const row = snapshot.rows[0];
              if (
                !row ||
                !UUID.test(row.id) ||
                row.capture_base_ref !== checked.baseRef ||
                row.capture_document !== checked.document ||
                row.capture_content_hash !== checked.contentHash ||
                row.capture_installation_id !== internalInstallationId ||
                row.capture_github_app_id !== String(binding.githubAppId)
              )
                return fail('conflict');
              const run = await queries.query<{ id: string }>(
                `INSERT INTO review_runs(tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha)
                 VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,idempotency_key) DO NOTHING RETURNING id`,
                [request.tenantId, request.repositoryId, pullRequestId, row.id, checked.headSha],
              );
              const existing = await queries.query<{ id: string }>(
                `SELECT id FROM review_runs WHERE tenant_id=$1 AND repository_id=$2
                 AND pull_request_id=$3 AND commit_snapshot_id=$4 AND head_sha=$5
                 AND idempotency_key=$6 FOR SHARE`,
                [
                  request.tenantId,
                  request.repositoryId,
                  pullRequestId,
                  row.id,
                  checked.headSha,
                  reviewRunProcessingKey({
                    tenantId: request.tenantId,
                    pullRequestId,
                    commitSnapshotId: row.id,
                    headSha: checked.headSha,
                  }),
                ],
              );
              const runId = existing.rows[0]?.id;
              if (!runId || !UUID.test(runId) || existing.rows.length !== 1)
                return fail('conflict');
              if (developerMock) {
                const accountId = fixtureId('ledger:developer');
                const key = `developer-mock-review:${runId}`;
                // This lock also serializes the ledger trigger. Count retained
                // reservations, not the mutable balance or current safety reserve.
                const locked = await queries.query(
                  `SELECT id FROM usage_ledger_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
                  [request.tenantId, accountId],
                );
                if (locked.rows.length !== 1) return fail('unavailable');
                const prior = await queries.query(
                  `SELECT id FROM usage_reservations WHERE tenant_id=$1 AND idempotency_key=$2`,
                  [request.tenantId, key],
                );
                if (prior.rows.length === 0) {
                  const total = await queries.query<{ allowed: boolean }>(
                    `SELECT COALESCE(SUM(requested_units),0)+1 <= 100 AS allowed
                     FROM usage_reservations WHERE tenant_id=$1 AND account_id=$2`,
                    [request.tenantId, accountId],
                  );
                  if (!total.rows[0]?.allowed) return fail('unavailable');
                  await queries.query(
                    `INSERT INTO usage_reservations(tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros)
                   VALUES($1,$2,$3,$4,1,0)`,
                    [request.tenantId, accountId, runId, key],
                  );
                }
                const held = await queries.query(
                  `SELECT id FROM usage_reservations WHERE tenant_id=$1 AND account_id=$2 AND review_run_id=$3
                   AND idempotency_key=$4 AND requested_units=1 AND requested_cost_micros=0 AND status='reserved'`,
                  [request.tenantId, accountId, runId, key],
                );
                if (held.rows.length !== 1) return fail('conflict');
              }
              if (controller.signal.aborted) return fail('unavailable');
              return Object.freeze({
                tenantId: request.tenantId,
                runId,
                snapshotId: row.id,
                headSha: checked.headSha,
                contentHash: checked.contentHash,
                repository: `${binding.owner}/${binding.repo}`,
                pullNumber: request.pullNumber,
                replayed: inserted.rows.length === 0 && run.rows.length === 0,
              });
            } catch (error) {
              if (error instanceof SnapshotAdmissionError) businessError = error;
              throw error;
            }
          },
          controller.signal,
        );
      } catch {
        if (businessError) throw businessError;
        return fail('unavailable');
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener('abort', abort);
        controller.abort();
      }
    },
  });
}
