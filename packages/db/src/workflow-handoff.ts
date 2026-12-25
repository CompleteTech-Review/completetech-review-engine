import { createHash } from 'node:crypto';
import {
  workflowHandoffInput,
  workflowHandoffDigest,
  type WorkflowAdmissionReceipt,
  type WorkflowTopology,
  type WorkflowHandoff,
} from '@ctr/queue';
import type { TenantDatabase, TenantQueries } from './tenant-database.js';
import type { ConsumerRouting } from './workflow-consumer-routing.js';
import { resolveSnapshotBinding, type SnapshotAdmissionBinding } from './commit-snapshot-store.js';
import { lockSnapshotPullRequest } from './snapshot-lock.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;

export interface QueuedReviewDelivery {
  readonly referenceId: string;
  readonly tenantId: string;
  readonly app: 'review';
  readonly repositoryId: string;
  readonly pullNumber: number;
  readonly headSha: string;
}
export type DeliveryResolution =
  | Readonly<{ kind: 'ready'; delivery: QueuedReviewDelivery }>
  | Readonly<{ kind: 'draft'; delivery: QueuedReviewDelivery }>
  | Readonly<{ kind: 'converted_to_draft'; delivery: QueuedReviewDelivery }>
  | Readonly<{
      kind: 'unavailable';
      reason:
        | 'missing'
        | 'not_queued'
        | 'unsupported_tenant'
        | 'unsupported_app'
        | 'unsupported_event'
        | 'invalid_delivery';
    }>;

export class WorkflowHandoffError extends Error {
  constructor(readonly reason: 'input' | 'unavailable' | 'conflict' | 'not_ready') {
    super(`Workflow handoff ${reason}`);
    this.name = 'WorkflowHandoffError';
  }
}

const unavailable = (reason: Extract<DeliveryResolution, { kind: 'unavailable' }>['reason']) =>
  Object.freeze({ kind: 'unavailable' as const, reason });
function fail(reason: WorkflowHandoffError['reason']): never {
  throw new WorkflowHandoffError(reason);
}
function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function positive(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}
function githubId(value: unknown): string | undefined {
  if (positive(value)) return String(value);
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value)) return;
  return BigInt(value) <= 9_223_372_036_854_775_807n ? value : undefined;
}

type DeliveryRow = {
  state: string;
  app: string;
  event: string;
  action: string | null;
  retainedHeaders: unknown;
  rawBody: Buffer | null;
  rawHash: string | null;
  signatureValid: boolean;
  githubInstallationId: string;
  installationId: string;
  githubAppId: string;
};

const HANDOFF_COLUMNS = `h.run_id AS "runId",h.tenant_id AS "tenantId",h.snapshot_id AS "snapshotId",
  h.head_sha AS "headSha",h.content_hash AS "contentHash",h.repository,h.pull_number AS "pullNumber",
  h.workflow_id AS "workflowId",h.namespace,h.orchestrator_queue AS "orchestratorQueue",h.agent_queue AS "agentQueue",
  h.input_digest AS "inputDigest",h.state,h.attempted_at AS "attemptedAt",h.temporal_run_id AS "temporalRunId",h.cancelled_at AS "cancelledAt"`;
const HANDOFF_SELECT = `SELECT ${HANDOFF_COLUMNS} FROM review_workflow_handoffs h`;
type HandoffRow = Omit<
  WorkflowHandoff,
  'referenceId' | 'attemptedAt' | 'temporalRunId' | 'cancelledAt'
> & {
  attemptedAt: Date | string | null;
  temporalRunId: string | null;
  cancelledAt: Date | string | null;
};

function row(value: HandoffRow | undefined, referenceId: string): WorkflowHandoff {
  if (
    !value ||
    !UUID.test(value.runId) ||
    !UUID.test(value.tenantId) ||
    !UUID.test(value.snapshotId) ||
    !SHA.test(value.headSha) ||
    !DIGEST.test(value.contentHash) ||
    !REPOSITORY.test(value.repository) ||
    !positive(value.pullNumber) ||
    !LABEL.test(value.namespace) ||
    !LABEL.test(value.orchestratorQueue) ||
    !LABEL.test(value.agentQueue) ||
    value.agentQueue === value.orchestratorQueue ||
    value.workflowId !== `ctr-queued-review-v1-${value.runId}` ||
    !DIGEST.test(value.inputDigest) ||
    !['prepared', 'starting', 'started', 'cancelled'].includes(value.state) ||
    (value.temporalRunId !== null && !UUID.test(value.temporalRunId))
  )
    return fail('unavailable');
  let attemptedAt: string | undefined;
  if (value.attemptedAt !== null) {
    const date = new Date(value.attemptedAt);
    if (!Number.isFinite(date.getTime())) return fail('unavailable');
    attemptedAt = date.toISOString();
  }
  let cancelledAt: string | undefined;
  if (value.cancelledAt !== null) {
    const date = new Date(value.cancelledAt);
    if (!Number.isFinite(date.getTime())) return fail('unavailable');
    cancelledAt = date.toISOString();
  }
  if (
    ['prepared', 'cancelled'].includes(value.state) !== (attemptedAt === undefined) ||
    (value.state === 'started') !== (value.temporalRunId !== null) ||
    (value.state === 'cancelled') !== (cancelledAt !== undefined) ||
    workflowHandoffDigest(workflowHandoffInput(value)) !== value.inputDigest
  )
    return fail('unavailable');
  return Object.freeze({
    referenceId,
    tenantId: value.tenantId,
    runId: value.runId,
    snapshotId: value.snapshotId,
    headSha: value.headSha,
    contentHash: value.contentHash,
    repository: value.repository,
    pullNumber: value.pullNumber,
    workflowId: value.workflowId,
    namespace: value.namespace,
    orchestratorQueue: value.orchestratorQueue,
    agentQueue: value.agentQueue,
    inputDigest: value.inputDigest,
    state: value.state,
    ...(attemptedAt ? { attemptedAt } : {}),
    ...(value.temporalRunId ? { temporalRunId: value.temporalRunId } : {}),
    ...(cancelledAt ? { cancelledAt } : {}),
  });
}

/** Atomic with the caller's checked billing transaction; never cancels an attempted start. */
export async function cancelWorkflowHandoffBeforeStart(
  queries: TenantQueries,
  input: { readonly tenantId: string; readonly runId: string; readonly inputDigest: string },
): Promise<boolean> {
  const request = Object.freeze({ ...input });
  if (
    !UUID.test(request.tenantId) ||
    !UUID.test(request.runId) ||
    !DIGEST.test(request.inputDigest)
  )
    return fail('input');
  const current = await queries.query<{ state: string; attempted_at: Date | null }>(
    'SELECT state,attempted_at FROM review_workflow_handoffs WHERE tenant_id=$1 AND run_id=$2 AND input_digest=$3 FOR UPDATE',
    [request.tenantId, request.runId, request.inputDigest],
  );
  if (current.rows.length !== 1) return false;
  if (current.rows[0]!.state === 'cancelled') return true;
  if (current.rows[0]!.state !== 'prepared' || current.rows[0]!.attempted_at !== null) return false;
  const result = await queries.query(
    "UPDATE review_workflow_handoffs SET state='cancelled' WHERE tenant_id=$1 AND run_id=$2 AND input_digest=$3 AND state='prepared' AND attempted_at IS NULL RETURNING run_id",
    [request.tenantId, request.runId, request.inputDigest],
  );
  return result.rowCount === 1;
}

/** Server-owned tenant identity; queue fields never choose a transaction tenant. */
export function openWorkflowHandoffStore(
  database: TenantDatabase,
  routing: ConsumerRouting,
  options: {
    readonly tenantId: string;
    readonly deferPendingPlanner?: boolean;
    /** Only the supported consumer supplies a live Review App reader. */
    readonly readReviewReadiness?: (
      binding: SnapshotAdmissionBinding,
      pullNumber: number,
      signal?: AbortSignal,
    ) => Promise<{ draft: boolean; headSha: string }>;
  },
) {
  const tenantId = options?.tenantId;
  const readReviewReadiness = options?.readReviewReadiness;
  const deferPendingPlanner = options?.deferPendingPlanner === true;
  if (typeof tenantId !== 'string' || !UUID.test(tenantId)) return fail('input');
  function reference(value: string): string {
    if (typeof value !== 'string' || !UUID.test(value)) return fail('input');
    return value;
  }
  async function transaction<T>(
    operation: (queries: TenantQueries) => Promise<T>,
    signal?: AbortSignal,
  ) {
    // Only our own fixed business errors cross the factory's intentionally opaque
    // error boundary. Throwing them still rolls back partially prepared writes.
    let businessError: WorkflowHandoffError | undefined;
    try {
      return await database.transaction(
        tenantId,
        async (queries) => {
          try {
            await queries.query("SET LOCAL lock_timeout = '500ms'");
            return await operation(queries);
          } catch (error) {
            if (error instanceof WorkflowHandoffError) businessError = error;
            throw error;
          }
        },
        signal,
      );
    } catch {
      if (businessError) throw businessError;
      return fail('unavailable');
    }
  }
  async function route(
    referenceId: string,
    signal?: AbortSignal,
  ): Promise<DeliveryResolution | undefined> {
    reference(referenceId);
    let selected: Awaited<ReturnType<ConsumerRouting['resolve']>>;
    try {
      selected = await routing.resolve(referenceId, signal);
    } catch {
      return fail('unavailable');
    }
    if (!selected) return unavailable('missing');
    if (selected.tenantId !== tenantId) return unavailable('unsupported_tenant');
    if (selected.app !== 'review') return unavailable('unsupported_app');
    return;
  }

  async function delivery(
    queries: TenantQueries,
    referenceId: string,
  ): Promise<DeliveryResolution> {
    // This lookup is only a lock target hint; authority is checked again below.
    const hint = await queries.query<{ installationId: string }>(
      'SELECT installation_id AS "installationId" FROM webhook_outbox WHERE id=$1 AND tenant_id=$2',
      [referenceId, tenantId],
    );
    if (hint.rows.length !== 1) return unavailable('missing');
    const lockedInstallation = await queries.query<{ id: string }>(
      'SELECT id FROM installations WHERE tenant_id=$1 AND id=$2 FOR SHARE',
      [tenantId, hint.rows[0]!.installationId],
    );
    if (lockedInstallation.rows.length !== 1) return unavailable('missing');
    const saved = await queries.query<DeliveryRow>(
      `SELECT o.state,o.app_namespace AS app,d.event,d.action,d.retained_headers AS "retainedHeaders",d.raw_body AS "rawBody",
        d.raw_sha256 AS "rawHash",d.signature_valid AS "signatureValid",i.id AS "installationId",
        i.github_installation_id::text AS "githubInstallationId",i.github_app_id::text AS "githubAppId"
       FROM webhook_outbox o JOIN webhook_deliveries d ON d.id=o.delivery_id AND d.tenant_id=o.tenant_id
         AND d.installation_id=o.installation_id AND d.app_slug=o.app_namespace
       JOIN installations i ON i.id=o.installation_id AND i.tenant_id=o.tenant_id
         AND i.app_namespace=o.app_namespace AND i.github_app_id=d.github_app_id AND i.suspended_at IS NULL
       WHERE o.id=$1 AND o.tenant_id=$2 AND i.id=$3 FOR SHARE OF o,d`,
      [referenceId, tenantId, lockedInstallation.rows[0]!.id],
    );
    const value = saved.rows[0];
    if (!value || saved.rows.length !== 1) return unavailable('missing');
    if (value.state !== 'queued') return unavailable('not_queued');
    if (value.app !== 'review') return unavailable('unsupported_app');
    if (
      value.event !== 'pull_request' ||
      !['opened', 'reopened', 'synchronize', 'ready_for_review', 'converted_to_draft'].includes(
        value.action ?? '',
      )
    )
      return unavailable('unsupported_event');
    // The retained JSON projection is convenient for queries, but cannot establish
    // which immutable PR/head the verified bytes actually contained. Reparse the
    // exact hashed body under its retained transport type before selecting work.
    if (
      !value.signatureValid ||
      !Buffer.isBuffer(value.rawBody) ||
      value.rawBody.length > 25_000_000 ||
      !value.rawHash ||
      createHash('sha256').update(value.rawBody).digest('hex') !== value.rawHash
    )
      return unavailable('invalid_delivery');
    const headers = object(value.retainedHeaders);
    const contentType = headers?.['content-type'];
    if (
      typeof contentType !== 'string' ||
      contentType.length > 128 ||
      /[^\x20-\x7e]/.test(contentType) ||
      headers?.['x-github-event'] !== value.event
    )
      return unavailable('invalid_delivery');
    let payload: Record<string, unknown> | undefined;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(value.rawBody);
      const type = contentType.split(';', 1)[0]?.trim().toLowerCase();
      if (type === 'application/json') payload = object(JSON.parse(text));
      else if (type === 'application/x-www-form-urlencoded') {
        // Match ingress' one-field form contract without allocating an unbounded
        // number of URLSearchParams entries from many tiny fields.
        if (text.includes('&')) return unavailable('invalid_delivery');
        const fields = [...new URLSearchParams(text).entries()];
        if (fields.length !== 1 || fields[0]?.[0] !== 'payload')
          return unavailable('invalid_delivery');
        payload = object(JSON.parse(fields[0][1]));
      } else return unavailable('invalid_delivery');
    } catch {
      return unavailable('invalid_delivery');
    }
    const installation = object(payload?.['installation']);
    const repository = object(payload?.['repository']);
    const pull = object(payload?.['pull_request']);
    const head = object(pull?.['head']);
    const installationId = githubId(installation?.['id']);
    const repositoryId = githubId(repository?.['id']);
    const pullNumber = payload?.['number'];
    const headSha = head?.['sha'];
    if (
      !installationId ||
      installationId !== value.githubInstallationId ||
      !repositoryId ||
      !positive(pullNumber) ||
      pullNumber > 2_147_483_647 ||
      pull?.['number'] !== pullNumber ||
      pull['state'] !== 'open' ||
      typeof pull['draft'] !== 'boolean' ||
      (value.action === 'ready_for_review' && pull['draft']) ||
      (value.action === 'converted_to_draft' && !pull['draft']) ||
      typeof headSha !== 'string' ||
      !SHA.test(headSha) ||
      payload?.['action'] !== value.action
    )
      return unavailable('invalid_delivery');
    const repositoryHint = await queries.query<{ id: string }>(
      'SELECT id FROM repositories WHERE tenant_id=$1 AND github_repo_id=$2 AND NOT archived',
      [tenantId, repositoryId],
    );
    if (repositoryHint.rows.length !== 1) return unavailable('missing');
    const lockedRepository = await queries.query<{ id: string }>(
      'SELECT id FROM repositories WHERE tenant_id=$1 AND id=$2 FOR SHARE',
      [tenantId, repositoryHint.rows[0]!.id],
    );
    if (lockedRepository.rows.length !== 1) return unavailable('missing');
    const bound = await queries.query<{ id: string }>(
      `SELECT r.id FROM repositories r JOIN repository_installation_bindings b ON b.repository_id=r.id
        AND b.tenant_id=r.tenant_id AND b.organization_id=r.organization_id
       WHERE r.tenant_id=$1 AND r.github_repo_id=$2 AND NOT r.archived AND b.installation_id=$3
         AND b.app_namespace='review' AND b.github_app_id=$4 AND r.id=$5 FOR SHARE OF b`,
      [
        tenantId,
        repositoryId,
        value.installationId,
        value.githubAppId,
        lockedRepository.rows[0]!.id,
      ],
    );
    if (bound.rows.length !== 1 || !UUID.test(bound.rows[0]!.id)) return unavailable('missing');
    return Object.freeze({
      kind:
        value.action === 'converted_to_draft'
          ? 'converted_to_draft'
          : pull['draft']
            ? 'draft'
            : 'ready',
      delivery: Object.freeze({
        referenceId,
        tenantId,
        app: 'review',
        repositoryId: bound.rows[0]!.id,
        pullNumber,
        headSha,
      }),
    });
  }

  async function requireDelivery(queries: TenantQueries, expected: QueuedReviewDelivery) {
    const actual = await delivery(queries, reference(expected.referenceId));
    if (
      actual.kind !== 'ready' ||
      actual.delivery.tenantId !== expected.tenantId ||
      actual.delivery.app !== expected.app ||
      actual.delivery.repositoryId !== expected.repositoryId ||
      actual.delivery.pullNumber !== expected.pullNumber ||
      actual.delivery.headSha !== expected.headSha
    )
      return fail('not_ready');
    return actual.delivery;
  }
  async function read(
    queries: TenantQueries,
    referenceId: string,
    lock = false,
    expected?: QueuedReviewDelivery,
  ) {
    const found = await queries.query<HandoffRow>(
      `${HANDOFF_SELECT} JOIN webhook_workflow_receipts w ON w.run_id=h.run_id AND w.tenant_id=h.tenant_id
       JOIN review_runs r ON r.id=h.run_id AND r.tenant_id=h.tenant_id
       WHERE w.reference_id=$1 AND w.tenant_id=$2
         AND ($3::uuid IS NULL OR (r.repository_id=$3 AND h.head_sha=$4 AND h.pull_number=$5
           AND EXISTS (SELECT 1 FROM repositories repo WHERE repo.id=r.repository_id
             AND repo.tenant_id=r.tenant_id AND repo.full_name=h.repository AND NOT repo.archived)))
         ${lock ? 'FOR UPDATE OF h' : ''}`,
      [
        referenceId,
        tenantId,
        expected?.repositoryId ?? null,
        expected?.headSha ?? null,
        expected?.pullNumber ?? null,
      ],
    );
    if (found.rows.length > 1) return fail('unavailable');
    return found.rows.length ? row(found.rows[0], referenceId) : undefined;
  }

  async function requireStoredHandoff(
    queries: TenantQueries,
    expected: WorkflowHandoff,
    expectedDelivery?: QueuedReviewDelivery,
  ) {
    const actual = await read(queries, reference(expected.referenceId), true, expectedDelivery);
    if (
      !actual ||
      actual.tenantId !== expected.tenantId ||
      actual.runId !== expected.runId ||
      actual.snapshotId !== expected.snapshotId ||
      actual.headSha !== expected.headSha ||
      actual.contentHash !== expected.contentHash ||
      actual.repository !== expected.repository ||
      actual.pullNumber !== expected.pullNumber ||
      actual.workflowId !== expected.workflowId ||
      actual.inputDigest !== expected.inputDigest ||
      actual.namespace !== expected.namespace ||
      actual.orchestratorQueue !== expected.orchestratorQueue ||
      actual.agentQueue !== expected.agentQueue
    )
      return fail('conflict');
    return actual;
  }
  async function observe(
    binding: SnapshotAdmissionBinding,
    request: QueuedReviewDelivery,
    signal?: AbortSignal,
  ) {
    if (!readReviewReadiness || signal?.aborted) return fail('not_ready');
    const current = await readReviewReadiness(binding, request.pullNumber, signal);
    if (
      signal?.aborted ||
      typeof current.draft !== 'boolean' ||
      typeof current.headSha !== 'string' ||
      !SHA.test(current.headSha)
    )
      return fail('not_ready');
    return { draft: current.draft, headSha: current.headSha };
  }

  async function requireHandoff(queries: TenantQueries, expected: WorkflowHandoff) {
    const resolved = await delivery(queries, reference(expected.referenceId));
    if (resolved.kind !== 'ready') return fail('not_ready');
    const actual = await requireStoredHandoff(queries, expected, resolved.delivery);
    if (
      actual.headSha !== resolved.delivery.headSha ||
      actual.pullNumber !== resolved.delivery.pullNumber
    )
      return fail('conflict');
    return { actual, source: resolved.delivery };
  }

  return Object.freeze({
    async resolve(referenceId: string, signal?: AbortSignal): Promise<DeliveryResolution> {
      const rejected = await route(referenceId, signal);
      if (
        deferPendingPlanner &&
        rejected?.kind === 'unavailable' &&
        rejected.reason === 'unsupported_app'
      ) {
        // An accepted planner send may be visible before its confirmation.
        // Only defer a same-tenant planner reference still pending in the outbox.
        return transaction(async (queries) => {
          const pending = await queries.query(
            `SELECT 1 FROM webhook_outbox
             WHERE tenant_id=$1 AND id=$2 AND app_namespace='planner' AND state='pending'`,
            [tenantId, referenceId],
          );
          return pending.rows.length === 1 ? unavailable('not_queued') : rejected;
        }, signal);
      }
      return rejected ?? transaction((queries) => delivery(queries, referenceId), signal);
    },
    async draftCancellationTargets(
      referenceId: string,
      topology: WorkflowTopology,
      signal?: AbortSignal,
    ) {
      const queues = Object.freeze({ ...topology });
      if (await route(referenceId, signal)) return fail('not_ready');
      return transaction(async (queries) => {
        const resolved = await delivery(queries, referenceId);
        if (resolved.kind !== 'converted_to_draft') return fail('not_ready');
        const request = resolved.delivery;
        const { internalInstallationId, binding } = await resolveSnapshotBinding(queries, request);
        // Only lock handoffs. The running activity holds the pull-request mutex
        // and its run row until it stops. Waiting for it would defeat cancellation.
        // Include prepared rows to serialize with the final pre-start check.
        const candidates = await queries.query<HandoffRow & { referenceId: string }>(
          `SELECT ${HANDOFF_COLUMNS},
             (SELECT w.reference_id FROM webhook_workflow_receipts w
                WHERE w.tenant_id=h.tenant_id AND w.run_id=h.run_id ORDER BY w.created_at,w.reference_id LIMIT 1) AS "referenceId"
           FROM review_workflow_handoffs h
           JOIN review_runs r ON r.tenant_id=h.tenant_id AND r.id=h.run_id
           JOIN pull_requests p ON p.tenant_id=r.tenant_id AND p.id=r.pull_request_id AND p.repository_id=r.repository_id
           JOIN commit_snapshots c ON c.tenant_id=r.tenant_id AND c.id=h.snapshot_id
           WHERE h.tenant_id=$1 AND r.repository_id=$2 AND p.github_pr_number=$3 AND h.pull_number=$3
             AND h.repository=$4 AND c.capture_app_namespace='review'
             AND c.capture_installation_id=$5 AND c.capture_github_app_id=$6
             AND h.state IN ('prepared','starting','started') AND r.decision IS NULL
           ORDER BY h.run_id FOR UPDATE OF h`,
          [
            tenantId,
            request.repositoryId,
            request.pullNumber,
            `${binding.owner}/${binding.repo}`,
            internalInstallationId,
            binding.githubAppId,
          ],
        );
        // Freeze the candidates before observing GitHub. A new ready run
        // created after this observation cannot enter the cancellation set.
        // Conversion is PR-wide. A draft push can advance the head while the
        // event is queued, and the prior head still needs cancellation.
        const retained = await queries.query<{ review_run_id: string }>(
          `
          SELECT review_run_id FROM review_draft_cancellations WHERE tenant_id=$1 AND reference_id=$2`,
          [tenantId, referenceId],
        );
        const committed = new Set(retained.rows.map((item) => item.review_run_id));
        const draft = (await observe(binding, request, signal)).draft;
        const targets: WorkflowHandoff[] = [];
        if (!draft && !committed.size) return { kind: 'superseded' as const, targets };
        for (const candidate of candidates.rows) {
          const handoff = row(candidate, reference(candidate.referenceId));
          if (handoff.state !== 'started' && handoff.state !== 'starting') continue;
          if (!draft && !committed.has(handoff.runId)) continue;
          if (
            handoff.namespace !== queues.namespace ||
            handoff.orchestratorQueue !== queues.orchestratorQueue ||
            handoff.agentQueue !== queues.agentQueue
          )
            return fail('conflict');
          if (!committed.has(handoff.runId)) {
            // Commit the intent under the same lock as ready confirmation.
            // A lost cancel response cannot make a later ready receipt
            // report this exact run as an active handoff.
            await queries.query(
              `INSERT INTO review_draft_cancellations
              (tenant_id,review_run_id,temporal_run_id,reference_id)
              VALUES($1,$2,$3,$4) ON CONFLICT (tenant_id,review_run_id) DO NOTHING`,
              [tenantId, handoff.runId, handoff.temporalRunId ?? null, referenceId],
            );
          }
          targets.push(handoff);
        }
        return { kind: 'current' as const, targets };
      }, signal);
    },
    async find(referenceId: string, signal?: AbortSignal): Promise<WorkflowHandoff | undefined> {
      if (await route(referenceId, signal)) return;
      return transaction(async (queries) => {
        const resolved = await delivery(queries, referenceId);
        return resolved.kind === 'ready'
          ? read(queries, referenceId, false, resolved.delivery)
          : undefined;
      }, signal);
    },
    async findForCancellation(
      referenceId: string,
      signal?: AbortSignal,
    ): Promise<WorkflowHandoff | undefined> {
      if (await route(referenceId, signal)) return;
      return transaction((queries) => read(queries, referenceId), signal);
    },
    async prepare(
      requestedDelivery: QueuedReviewDelivery,
      admissionReceipt: WorkflowAdmissionReceipt,
      topology: WorkflowTopology,
      signal?: AbortSignal,
    ): Promise<WorkflowHandoff> {
      const request = Object.freeze({ ...requestedDelivery });
      const receipt = Object.freeze({ ...admissionReceipt });
      const queues = Object.freeze({ ...topology });
      reference(request.referenceId);
      if (
        request.tenantId !== tenantId ||
        receipt.tenantId !== tenantId ||
        !UUID.test(receipt.runId) ||
        !UUID.test(receipt.snapshotId) ||
        receipt.headSha !== request.headSha ||
        !SHA.test(receipt.headSha) ||
        !DIGEST.test(receipt.contentHash) ||
        !REPOSITORY.test(receipt.repository) ||
        receipt.pullNumber !== request.pullNumber ||
        !LABEL.test(queues.namespace) ||
        !LABEL.test(queues.orchestratorQueue) ||
        !LABEL.test(queues.agentQueue) ||
        queues.orchestratorQueue === queues.agentQueue
      )
        return fail('input');
      if (await route(request.referenceId, signal)) return fail('not_ready');
      const inputDigest = workflowHandoffDigest(workflowHandoffInput({ ...receipt, ...queues }));
      return transaction(async (queries) => {
        await lockSnapshotPullRequest(queries, tenantId, request.repositoryId, request.pullNumber);
        await requireDelivery(queries, request);
        const admitted = await queries.query(
          `SELECT r.id FROM review_runs r JOIN commit_snapshots c ON c.id=r.commit_snapshot_id AND c.tenant_id=r.tenant_id
           JOIN pull_requests p ON p.id=r.pull_request_id AND p.repository_id=r.repository_id AND p.tenant_id=r.tenant_id
           JOIN repositories repo ON repo.id=r.repository_id AND repo.tenant_id=r.tenant_id
           JOIN repository_installation_bindings b ON b.repository_id=repo.id AND b.tenant_id=repo.tenant_id
             AND b.app_namespace=c.capture_app_namespace AND b.installation_id=c.capture_installation_id
             AND b.github_app_id=c.capture_github_app_id
           WHERE r.id=$1 AND r.tenant_id=$2 AND r.repository_id=$3 AND r.commit_snapshot_id=$4
             AND r.head_sha=$5 AND c.capture_content_hash=$6 AND c.capture_app_namespace='review'
             AND p.github_pr_number=$7 AND p.state='open' AND repo.full_name=$8 AND NOT repo.archived
           FOR SHARE OF r,c,p,repo,b`,
          [
            receipt.runId,
            tenantId,
            request.repositoryId,
            receipt.snapshotId,
            receipt.headSha,
            receipt.contentHash,
            receipt.pullNumber,
            receipt.repository,
          ],
        );
        if (admitted.rows.length !== 1) return fail('conflict');
        // Equal first preparations collide on run_id, its tenant-bound key and
        // deterministic workflow_id. Cover every unique arbiter, then verify
        // the canonical tenant/input/topology below before linking any receipt.
        await queries.query(
          `INSERT INTO review_workflow_handoffs(run_id,tenant_id,snapshot_id,head_sha,content_hash,repository,pull_number,
            workflow_id,namespace,orchestrator_queue,agent_queue,input_digest)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
          [
            receipt.runId,
            tenantId,
            receipt.snapshotId,
            receipt.headSha,
            receipt.contentHash,
            receipt.repository,
            receipt.pullNumber,
            `ctr-queued-review-v1-${receipt.runId}`,
            queues.namespace,
            queues.orchestratorQueue,
            queues.agentQueue,
            inputDigest,
          ],
        );
        const canonical = await queries.query<HandoffRow>(
          `${HANDOFF_SELECT} WHERE h.run_id=$1 AND h.tenant_id=$2 FOR UPDATE OF h`,
          [receipt.runId, tenantId],
        );
        const handoff = row(canonical.rows[0], request.referenceId);
        if (
          canonical.rows.length !== 1 ||
          handoff.inputDigest !== inputDigest ||
          handoff.namespace !== queues.namespace ||
          handoff.orchestratorQueue !== queues.orchestratorQueue ||
          handoff.agentQueue !== queues.agentQueue
        )
          return fail('conflict');
        await queries.query(
          'INSERT INTO webhook_workflow_receipts(reference_id,tenant_id,run_id) VALUES($1,$2,$3) ON CONFLICT(reference_id) DO NOTHING',
          [request.referenceId, tenantId, receipt.runId],
        );
        const linked = await read(queries, request.referenceId, false, request);
        if (!linked || linked.runId !== receipt.runId || linked.inputDigest !== inputDigest)
          return fail('conflict');
        return linked;
      }, signal);
    },
    async markAttempted(
      expected: WorkflowHandoff,
      signal?: AbortSignal,
    ): Promise<WorkflowHandoff & { readonly confirmOnly?: true }> {
      const request = Object.freeze({ ...expected });
      return transaction(async (queries) => {
        const { actual, source } = await requireHandoff(queries, request);
        if (actual.state === 'cancelled') return fail('conflict');
        if (actual.state === 'started') return actual;
        if (actual.state === 'starting') {
          const held = await queries.query(
            'SELECT 1 FROM review_draft_cancellations WHERE tenant_id=$1 AND review_run_id=$2',
            [tenantId, actual.runId],
          );
          if (held.rows.length) return Object.freeze({ ...actual, confirmOnly: true as const });
        }
        if (readReviewReadiness) {
          const { binding } = await resolveSnapshotBinding(queries, source);
          const current = await observe(binding, source, signal);
          // Recover a lost start response without creating a workflow for a
          // draft or stale head. Never undo the committed attempt marker.
          if (actual.state === 'starting' && (current.draft || current.headSha !== source.headSha))
            return Object.freeze({ ...actual, confirmOnly: true as const });
          if (current.headSha !== source.headSha) return fail('not_ready');
          if (current.draft) return actual;
        }
        if (actual.state === 'starting') return actual;
        await queries.query(
          "UPDATE review_workflow_handoffs SET state='starting' WHERE run_id=$1 AND tenant_id=$2 AND state='prepared' AND input_digest=$3",
          [actual.runId, tenantId, actual.inputDigest],
        );
        return (await read(queries, actual.referenceId)) ?? fail('unavailable');
      }, signal);
    },
    async confirmStarted(
      expected: WorkflowHandoff,
      temporalRunId: string,
      signal?: AbortSignal,
    ): Promise<WorkflowHandoff & { readonly draftCancellation?: 'pending' | 'terminal' }> {
      const request = Object.freeze({ ...expected });
      if (typeof temporalRunId !== 'string' || !UUID.test(temporalRunId)) return fail('input');
      return transaction(async (queries) => {
        const { actual } = await requireHandoff(queries, request);
        let confirmed: WorkflowHandoff | undefined = actual;
        if (actual.state === 'starting') {
          await queries.query(
            "UPDATE review_workflow_handoffs SET state='started',temporal_run_id=$3 WHERE run_id=$1 AND tenant_id=$2 AND state='starting' AND input_digest=$4",
            [actual.runId, tenantId, temporalRunId, actual.inputDigest],
          );
          confirmed = await read(queries, actual.referenceId);
        }
        if (confirmed?.state !== 'started' || confirmed.temporalRunId !== temporalRunId)
          return fail('conflict');
        const intent = await queries.query<{ terminal: boolean }>(
          `
            SELECT o.review_run_id IS NOT NULL AS terminal FROM review_draft_cancellations d
            LEFT JOIN review_transport_outcomes o ON o.tenant_id=d.tenant_id
              AND o.review_run_id=d.review_run_id AND o.temporal_run_id=$3
            WHERE d.tenant_id=$1 AND d.review_run_id=$2 AND (d.temporal_run_id IS NULL OR d.temporal_run_id=$3)`,
          [tenantId, actual.runId, temporalRunId],
        );
        if (intent.rows.length)
          return Object.freeze({
            ...confirmed,
            draftCancellation: intent.rows[0]!.terminal
              ? ('terminal' as const)
              : ('pending' as const),
          });
        return confirmed;
      }, signal);
    },
    async cancelBeforeStart(
      expected: WorkflowHandoff,
      signal?: AbortSignal,
    ): Promise<WorkflowHandoff> {
      const request = Object.freeze({ ...expected });
      return transaction(async (queries) => {
        const actual = await requireStoredHandoff(queries, request);
        if (!(await cancelWorkflowHandoffBeforeStart(queries, actual))) return fail('conflict');
        const cancelled = await read(queries, actual.referenceId);
        if (cancelled?.state !== 'cancelled') return fail('unavailable');
        return cancelled;
      }, signal);
    },
  });
}
export type WorkflowHandoffStore = ReturnType<typeof openWorkflowHandoffStore>;
