import type { TenantDatabase, TenantQueries } from './tenant-database.js';

/**
 * Sensitive change categories recorded in the append-only `audit_events` table.
 * The stored action is `<category>.<operation>`, for example `model.updated`.
 */
export const CHANGE_AUDIT_CATEGORIES = [
  'configuration',
  'model',
  'connection',
  'override',
  'plan_write',
  'billing',
] as const;
export type ChangeAuditCategory = (typeof CHANGE_AUDIT_CATEGORIES)[number];

export const CHANGE_AUDIT_SCOPES = ['tenant', 'installation', 'repository'] as const;
export type ChangeAuditScope = (typeof CHANGE_AUDIT_SCOPES)[number];

/** Scalar, non-secret context only. Callers must never place credentials or tokens here. */
export type ChangeAuditDetails = Readonly<Record<string, string | number | boolean | null>>;

export interface ChangeAuditEvent {
  /** Caller-generated UUID; an equal retry converges, a conflicting retry is rejected. */
  readonly id: string;
  /** Must come from verified server authorization, never from a request claim. */
  readonly tenantId: string;
  readonly actor: {
    readonly type: 'user' | 'github_app' | 'system';
    readonly id: string;
    readonly login?: string;
  };
  readonly category: ChangeAuditCategory;
  /** Lower snake case verb such as `created`, `updated`, `deleted`, `rotated`. */
  readonly operation: string;
  readonly scope: ChangeAuditScope;
  readonly resource?: { readonly type: string; readonly id: string };
  /** Commit or content SHA the change applies to (40 lowercase hex). */
  readonly headSha?: string;
  readonly details?: ChangeAuditDetails;
  readonly requestId?: string;
}

export interface TenantAuditQuery {
  readonly category?: ChangeAuditCategory;
  /** Exact stored action, for example `authorization.review.deny` or `model.updated`. */
  readonly action?: string;
  readonly actorId?: string;
  readonly headSha?: string;
  /** Opaque cursor from a previous page's `nextCursor`. */
  readonly cursor?: string;
  /** 1 to 200; defaults to 50. */
  readonly limit?: number;
}

export interface TenantAuditRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actor: {
    readonly type: 'user' | 'github_app' | 'system';
    readonly id: string;
    readonly login: string | null;
  };
  readonly action: string;
  readonly scope: string;
  readonly resource: { readonly type: string | null; readonly id: string | null };
  readonly headSha: string | null;
  readonly details: Record<string, unknown>;
  readonly requestId: string | null;
  readonly occurredAt: string;
}

export interface TenantAuditPage {
  /** Newest first, ordered by (occurred_at, id) descending. */
  readonly events: readonly TenantAuditRecord[];
  readonly nextCursor: string | null;
}

export class ChangeAuditError extends Error {
  constructor(readonly reason: 'invalid_event' | 'invalid_query' | 'unavailable') {
    super(`Change audit ${reason}`);
    this.name = 'ChangeAuditError';
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = /^[0-9a-f]{40}$/;
const actorId = /^[A-Za-z0-9_.:@-]{1,128}$/;
const login = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/;
const operation = /^[a-z][a-z0-9_]{0,47}$/;
const token = /^[A-Za-z0-9_.:@/-]{1,200}$/;
const detailKey = /^[a-z][a-z0-9_]{0,63}$/;
const actionPattern = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){1,3}$/;
const cursorPattern = /^(\d{1,19})\.([0-9a-f-]{36})$/;
const MAX_DETAIL_KEYS = 32;
const MAX_DETAIL_STRING = 512;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const has = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (values as readonly string[]).includes(value);

function validDetails(details: unknown): details is ChangeAuditDetails {
  if (details === undefined) return true;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return false;
  if (Object.getPrototypeOf(details) !== Object.prototype) return false;
  const entries = Object.entries(details);
  if (entries.length > MAX_DETAIL_KEYS) return false;
  return entries.every(
    ([key, value]) =>
      detailKey.test(key) &&
      (value === null ||
        typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)) ||
        (typeof value === 'string' && value.length <= MAX_DETAIL_STRING)),
  );
}

function validEvent(event: ChangeAuditEvent): boolean {
  if (!event || typeof event !== 'object') return false;
  const { actor, resource } = event;
  return (
    typeof event.id === 'string' &&
    uuid.test(event.id) &&
    typeof event.tenantId === 'string' &&
    uuid.test(event.tenantId) &&
    !!actor &&
    typeof actor === 'object' &&
    has(['user', 'github_app', 'system'] as const, actor.type) &&
    typeof actor.id === 'string' &&
    actorId.test(actor.id) &&
    (actor.login === undefined || (typeof actor.login === 'string' && login.test(actor.login))) &&
    has(CHANGE_AUDIT_CATEGORIES, event.category) &&
    typeof event.operation === 'string' &&
    operation.test(event.operation) &&
    has(CHANGE_AUDIT_SCOPES, event.scope) &&
    (resource === undefined ||
      (!!resource &&
        typeof resource === 'object' &&
        typeof resource.type === 'string' &&
        operation.test(resource.type) &&
        typeof resource.id === 'string' &&
        token.test(resource.id))) &&
    (event.headSha === undefined ||
      (typeof event.headSha === 'string' && sha.test(event.headSha))) &&
    (event.requestId === undefined ||
      (typeof event.requestId === 'string' && token.test(event.requestId))) &&
    validDetails(event.details)
  );
}

/**
 * Append one configuration, model, connection, override, plan-write or billing change.
 * The row is inserted under the verified tenant's RLS context; the table's trigger
 * rejects every UPDATE, DELETE and TRUNCATE, so the record cannot be rewritten later.
 */
export async function writeChangeAudit(
  database: TenantDatabase,
  event: ChangeAuditEvent,
  signal?: AbortSignal,
): Promise<void> {
  if (!validEvent(event)) throw new ChangeAuditError('invalid_event');
  // Snapshot every value before waiting for a pooled connection.
  const tenantId = event.tenantId;
  const snapshot: ChangeAuditEvent = {
    ...event,
    actor: { ...event.actor },
    ...(event.resource ? { resource: { ...event.resource } } : {}),
    details: { ...(event.details ?? {}) },
  };
  try {
    await database.transaction(
      tenantId,
      (queries) => writeChangeAuditInTransaction(queries, snapshot),
      signal,
    );
  } catch {
    throw new ChangeAuditError('unavailable');
  }
}

/** Insert and validate an audit event inside a caller-owned tenant transaction. */
export async function writeChangeAuditInTransaction(
  queries: TenantQueries,
  event: ChangeAuditEvent,
): Promise<void> {
  if (!validEvent(event)) throw new ChangeAuditError('invalid_event');
  const tenantId = event.tenantId;
  const details: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(event.details ?? {})) details[key] = value;
  const values = [
    event.id,
    tenantId,
    event.actor.type,
    event.actor.id,
    event.actor.login ?? null,
    `${event.category}.${event.operation}`,
    event.scope,
    event.resource?.type ?? null,
    event.resource?.id ?? null,
    event.headSha ?? null,
    JSON.stringify(details),
    event.requestId ?? null,
  ];
  await queries.query("SET LOCAL lock_timeout = '1500ms'");
  await queries.query(
    `INSERT INTO audit_events (id, tenant_id, actor_type, actor_id, actor_login, action, scope,
             resource_type, resource_id, head_sha, details, request_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12) ON CONFLICT DO NOTHING`,
    values,
  );
  // A retry with the same id must carry the identical payload; anything else fails closed.
  const result = await queries.query<{ matches: boolean }>(
    `SELECT tenant_id = $2 AND actor_type = $3 AND actor_id = $4
             AND actor_login IS NOT DISTINCT FROM $5 AND action = $6 AND scope = $7
             AND resource_type IS NOT DISTINCT FROM $8 AND resource_id IS NOT DISTINCT FROM $9
             AND head_sha IS NOT DISTINCT FROM $10 AND details = $11::jsonb
             AND request_id IS NOT DISTINCT FROM $12 AS matches
             FROM audit_events WHERE id = $1`,
    values,
  );
  if (!result.rows[0]?.matches) throw new ChangeAuditError('unavailable');
}

interface AuditRow {
  id: string;
  tenant_id: string;
  actor_type: 'user' | 'github_app' | 'system';
  actor_id: string;
  actor_login: string | null;
  action: string;
  scope: string;
  resource_type: string | null;
  resource_id: string | null;
  head_sha: string | null;
  details: Record<string, unknown>;
  request_id: string | null;
  occurred_at: Date;
  cursor_us: string;
}

function parseQuery(query: TenantAuditQuery) {
  if (!query || typeof query !== 'object') throw new ChangeAuditError('invalid_query');
  const limit = query.limit ?? DEFAULT_LIMIT;
  let cursor: { us: string; id: string } | undefined;
  if (query.cursor !== undefined) {
    const match = typeof query.cursor === 'string' ? cursorPattern.exec(query.cursor) : null;
    if (!match || !uuid.test(match[2]!)) throw new ChangeAuditError('invalid_query');
    cursor = { us: match[1]!, id: match[2]! };
  }
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT ||
    (query.category !== undefined && !has(CHANGE_AUDIT_CATEGORIES, query.category)) ||
    (query.action !== undefined &&
      (typeof query.action !== 'string' || !actionPattern.test(query.action))) ||
    (query.actorId !== undefined &&
      (typeof query.actorId !== 'string' || !actorId.test(query.actorId))) ||
    (query.headSha !== undefined && (typeof query.headSha !== 'string' || !sha.test(query.headSha)))
  )
    throw new ChangeAuditError('invalid_query');
  return { limit, cursor };
}

/**
 * Read one tenant's audit trail, newest first, with keyset pagination.
 * Row security binds the read to `tenantId`; the explicit predicate is defence in depth.
 */
export async function listTenantAuditEvents(
  database: TenantDatabase,
  tenantId: string,
  query: TenantAuditQuery = {},
  signal?: AbortSignal,
): Promise<TenantAuditPage> {
  if (typeof tenantId !== 'string' || !uuid.test(tenantId))
    throw new ChangeAuditError('invalid_query');
  const { limit, cursor } = parseQuery(query);
  const values: unknown[] = [tenantId];
  const where = ['tenant_id = $1'];
  const add = (sql: (n: number) => string, ...params: unknown[]) => {
    const start = values.length + 1;
    values.push(...params);
    where.push(sql(start));
  };
  // A literal prefix test, so '_' in plan_write is never a LIKE wildcard.
  if (query.category) add((n) => `starts_with(action, $${n})`, `${query.category}.`);
  if (query.action) add((n) => `action = $${n}`, query.action);
  if (query.actorId) add((n) => `actor_id = $${n}`, query.actorId);
  if (query.headSha) add((n) => `head_sha = $${n}`, query.headSha);
  if (cursor)
    add(
      (n) =>
        `(occurred_at, id) < (timestamptz 'epoch' + $${n}::bigint * interval '1 microsecond', $${n + 1}::uuid)`,
      cursor.us,
      cursor.id,
    );
  values.push(limit + 1);
  let rows: AuditRow[];
  try {
    rows = await database.transaction(
      tenantId,
      async (queries) =>
        (
          await queries.query<AuditRow>(
            `SELECT id, tenant_id, actor_type, actor_id, actor_login, action, scope, resource_type,
               resource_id, head_sha, details, request_id, occurred_at,
               (((extract(epoch FROM occurred_at)::numeric) * 1000000)::bigint)::text AS cursor_us
             FROM audit_events WHERE ${where.join(' AND ')}
             ORDER BY occurred_at DESC, id DESC LIMIT $${values.length}`,
            values,
          )
        ).rows,
      signal,
    );
  } catch {
    throw new ChangeAuditError('unavailable');
  }
  // Fail closed if row security or the predicate ever returned a foreign row.
  if (rows.some((row) => row.tenant_id !== tenantId)) throw new ChangeAuditError('unavailable');
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    events: page.map((row) => ({
      id: row.id,
      tenantId: row.tenant_id,
      actor: { type: row.actor_type, id: row.actor_id, login: row.actor_login },
      action: row.action,
      scope: row.scope,
      resource: { type: row.resource_type, id: row.resource_id },
      headSha: row.head_sha,
      details: row.details,
      requestId: row.request_id,
      occurredAt: row.occurred_at.toISOString(),
    })),
    nextCursor: rows.length > limit && last ? `${last.cursor_us}.${last.id}` : null,
  };
}
