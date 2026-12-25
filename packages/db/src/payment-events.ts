import { Pool } from 'pg';
import { isDeepStrictEqual } from 'node:util';

/**
 * Payment-provider event and reconciliation persistence (migrations 0006 and 0048).
 *
 * Writes are insert-only. Migration 0048 also enforces retention in the database:
 * DELETE and TRUNCATE (including cascades from parent rows) are refused for both tables,
 * reconciliation records reject every UPDATE, and a provider event's identity is
 * immutable with only forward status transitions until it is terminal. A provider event
 * is recorded once per `(provider, provider_event_id)`; a replay returns `duplicate` with
 * the retained row and changes nothing. A reconciliation outcome is recorded once per
 * `(provider, reconciliation_key)`, so a retried reconciliation run cannot write a second
 * outcome. This module exposes no update or delete path for either table.
 *
 * Errors never carry SQL, parameters, payloads or connection details.
 */

export const PAYMENT_PROVIDERS = ['stripe', 'github_marketplace', 'invoice'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

/**
 * Explicit mapping between `billing_channels.channel` (0004) and the provider value of
 * 0006. The Marketplace channel is `marketplace` while its provider is
 * `github_marketplace`; `disabled` has no provider.
 */
export const PAYMENT_PROVIDER_BY_CHANNEL = Object.freeze({
  disabled: undefined,
  marketplace: 'github_marketplace',
  stripe: 'stripe',
  invoice: 'invoice',
} as const);
export type BillingChannel = keyof typeof PAYMENT_PROVIDER_BY_CHANNEL;

export function paymentProviderForChannel(channel: BillingChannel): PaymentProvider | undefined {
  return PAYMENT_PROVIDER_BY_CHANNEL[channel];
}

export function billingChannelForProvider(
  provider: PaymentProvider,
): Exclude<BillingChannel, 'disabled'> {
  return provider === 'github_marketplace' ? 'marketplace' : provider;
}

export const RECONCILIATION_OBJECT_TYPES = [
  'account',
  'subscription',
  'invoice',
  'payment',
  'entitlement',
] as const;
export const RECONCILIATION_OUTCOMES = [
  'matched',
  'mismatched',
  'missing',
  'duplicate',
  'repaired',
] as const;

export interface PaymentProviderEventInput {
  readonly provider: PaymentProvider;
  readonly providerEventId: string;
  readonly eventType: string;
  /** Minimized, verified projection of the event. Never the raw provider body. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** Absent for an event that is not yet attributed to a tenant. */
  readonly tenantId?: string;
  readonly billingAccountId?: string;
}

export interface ReconciliationRecordInput {
  readonly provider: PaymentProvider;
  readonly reconciliationKey: string;
  readonly objectType: (typeof RECONCILIATION_OBJECT_TYPES)[number];
  readonly objectId: string;
  readonly outcome: (typeof RECONCILIATION_OUTCOMES)[number];
  readonly details: Readonly<Record<string, unknown>>;
  readonly tenantId?: string;
  readonly billingAccountId?: string;
}

export interface PaymentWriteResult {
  readonly outcome: 'recorded' | 'duplicate';
  readonly id: string;
}

export type PaymentEventWriteResult =
  | { readonly outcome: 'recorded'; readonly id: string }
  | {
      readonly outcome: 'duplicate';
      readonly id: string;
      readonly status: 'received' | 'processing' | 'processed' | 'ignored' | 'failed';
    };

export interface PaymentEventStore {
  recordEvent(input: PaymentProviderEventInput): Promise<PaymentEventWriteResult>;
  recordReconciliation(input: ReconciliationRecordInput): Promise<PaymentWriteResult>;
  close(): Promise<void>;
}

export type PaymentEventStoreErrorReason = 'invalid' | 'conflict' | 'unsafe_role' | 'unavailable';

export class PaymentEventStoreError extends Error {
  constructor(readonly reason: PaymentEventStoreErrorReason) {
    super(`Payment event store ${reason}`);
    this.name = 'PaymentEventStoreError';
  }
}

/** The subset of `pg.Pool` this store needs, so tests can supply a fake. */
export interface PaymentQueryable {
  query(
    sql: string,
    values: readonly unknown[],
  ): Promise<{ rows: readonly Record<string, unknown>[] }>;
}

const SCHEMA = /^[a-z_][a-z0-9_]{0,62}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_TEXT = 255;

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;
}

function attribution(input: { tenantId?: string; billingAccountId?: string }): void {
  if (input.tenantId !== undefined && !UUID.test(input.tenantId))
    throw new PaymentEventStoreError('invalid');
  if (input.billingAccountId !== undefined) {
    // Mirrors CHECK (billing_account_id IS NULL OR tenant_id IS NOT NULL).
    if (input.tenantId === undefined || !UUID.test(input.billingAccountId))
      throw new PaymentEventStoreError('invalid');
  }
}

function plainObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Snapshot only JSON values; serialization errors must not echo provider data. */
function jsonSnapshot(value: Readonly<Record<string, unknown>>): Record<string, unknown> {
  try {
    const serialized = JSON.stringify(value, (_key, item: unknown) => {
      if (
        item === undefined ||
        typeof item === 'function' ||
        typeof item === 'symbol' ||
        (typeof item === 'number' && !Number.isFinite(item))
      )
        throw new Error();
      return item;
    });
    if (Buffer.byteLength(serialized) > 256 * 1024) throw new Error();
    const result: unknown = JSON.parse(serialized);
    if (!plainObject(result)) throw new Error();
    return result as Record<string, unknown>;
  } catch {
    throw new PaymentEventStoreError('invalid');
  }
}

export function createPaymentEventStore(
  db: PaymentQueryable,
  options: { schema?: string; close?: () => Promise<void> } = {},
): PaymentEventStore {
  const schema = options.schema ?? 'public';
  if (!SCHEMA.test(schema)) throw new PaymentEventStoreError('invalid');
  const events = `"${schema}".payment_provider_events`;
  const records = `"${schema}".reconciliation_records`;

  async function run(sql: string, values: readonly unknown[]) {
    try {
      return (await db.query(sql, values)).rows;
    } catch (error) {
      // Our own errors carry only a fixed reason (for example a refused credential's
      // `unsafe_role`), so they pass through. Driver errors can echo parameters, so they
      // become the fixed `unavailable` reason.
      if (error instanceof PaymentEventStoreError) throw error;
      throw new PaymentEventStoreError('unavailable');
    }
  }

  return {
    async recordEvent(input) {
      if (
        !PAYMENT_PROVIDERS.includes(input.provider) ||
        !text(input.providerEventId) ||
        !text(input.eventType) ||
        !plainObject(input.payload)
      )
        throw new PaymentEventStoreError('invalid');
      attribution(input);
      input = { ...input, payload: jsonSnapshot(input.payload) };
      const inserted = await run(
        `INSERT INTO ${events} (tenant_id, billing_account_id, provider, provider_event_id, event_type, payload)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         ON CONFLICT (provider, provider_event_id) DO NOTHING
         RETURNING id::text AS id`,
        [
          input.tenantId ?? null,
          input.billingAccountId ?? null,
          input.provider,
          input.providerEventId,
          input.eventType,
          JSON.stringify(input.payload),
        ],
      );
      const id = inserted[0]?.['id'];
      if (typeof id === 'string') return { outcome: 'recorded', id };
      const existing = await run(
        `SELECT id::text AS id, event_type, tenant_id::text, billing_account_id::text, payload, status FROM ${events} WHERE provider = $1 AND provider_event_id = $2`,
        [input.provider, input.providerEventId],
      );
      const row = existing[0];
      if (typeof row?.['id'] !== 'string') throw new PaymentEventStoreError('unavailable');
      if (
        row['event_type'] !== input.eventType ||
        row['tenant_id'] !== (input.tenantId ?? null) ||
        row['billing_account_id'] !== (input.billingAccountId ?? null) ||
        !isDeepStrictEqual(row['payload'], input.payload)
      )
        throw new PaymentEventStoreError('conflict');
      const status = row['status'];
      if (
        status !== 'received' &&
        status !== 'processing' &&
        status !== 'processed' &&
        status !== 'ignored' &&
        status !== 'failed'
      )
        throw new PaymentEventStoreError('unavailable');
      return { outcome: 'duplicate', id: row['id'], status };
    },

    async recordReconciliation(input) {
      if (
        !PAYMENT_PROVIDERS.includes(input.provider) ||
        !text(input.reconciliationKey) ||
        !text(input.objectId) ||
        !RECONCILIATION_OBJECT_TYPES.includes(input.objectType) ||
        !RECONCILIATION_OUTCOMES.includes(input.outcome) ||
        !plainObject(input.details)
      )
        throw new PaymentEventStoreError('invalid');
      attribution(input);
      input = { ...input, details: jsonSnapshot(input.details) };
      const inserted = await run(
        `INSERT INTO ${records} (tenant_id, billing_account_id, provider, reconciliation_key, object_type, object_id, outcome, details)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (provider, reconciliation_key) DO NOTHING
         RETURNING id::text AS id`,
        [
          input.tenantId ?? null,
          input.billingAccountId ?? null,
          input.provider,
          input.reconciliationKey,
          input.objectType,
          input.objectId,
          input.outcome,
          JSON.stringify(input.details),
        ],
      );
      const id = inserted[0]?.['id'];
      if (typeof id === 'string') return { outcome: 'recorded', id };
      const existing = await run(
        `SELECT id::text AS id, object_type, object_id, outcome, details, tenant_id::text, billing_account_id::text FROM ${records} WHERE provider = $1 AND reconciliation_key = $2`,
        [input.provider, input.reconciliationKey],
      );
      const row = existing[0];
      if (typeof row?.['id'] !== 'string') throw new PaymentEventStoreError('unavailable');
      if (
        row['outcome'] !== input.outcome ||
        !isDeepStrictEqual(row['details'], input.details) ||
        row['object_type'] !== input.objectType ||
        row['object_id'] !== input.objectId ||
        row['tenant_id'] !== (input.tenantId ?? null) ||
        row['billing_account_id'] !== (input.billingAccountId ?? null)
      )
        throw new PaymentEventStoreError('conflict');
      return { outcome: 'duplicate', id: row['id'] };
    },

    async close() {
      await options.close?.();
    },
  };
}

/**
 * Capability check for the separate payment credential, on every checkout.
 * This does not grant access to quarantined NULL-tenant rows: ADR0010's forced
 * tenant policies still apply. A future ingestion policy needs explicit review.
 */
export async function assertPaymentIngestionRole(
  db: PaymentQueryable,
  schema: string,
): Promise<void> {
  const result = await db.query(
    `
    WITH targets AS (
      SELECT c.* FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 AND c.relname IN ('payment_provider_events','reconciliation_records')
        AND c.relkind='r'
    )
    SELECT current_user=session_user
      AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid)
      AND NOT pg_catalog.has_database_privilege(current_user,current_database(),'CREATE')
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database d
        WHERE d.datname=current_database() AND pg_catalog.pg_has_role(current_user,d.datdba,'USAGE'))
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)'
          AND (pg_catalog.pg_has_role(current_user,n.nspowner,'USAGE')
            OR pg_catalog.has_schema_privilege(current_user,n.oid,'CREATE')))
      AND (SELECT count(*)=2 FROM targets)
      AND NOT EXISTS (SELECT 1 FROM targets c WHERE c.relowner=r.oid
        OR NOT c.relrowsecurity OR NOT c.relforcerowsecurity
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid=c.oid
          AND p.polname='ctr_tenant_guard' AND NOT p.polpermissive
          AND p.polcmd='*' AND p.polroles=ARRAY[0]::oid[])
        OR NOT pg_catalog.has_table_privilege(current_user,c.oid,'SELECT')
        OR NOT pg_catalog.has_table_privilege(current_user,c.oid,'INSERT')
        OR pg_catalog.has_table_privilege(current_user,c.oid,'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR pg_catalog.has_any_column_privilege(current_user,c.oid,'UPDATE,REFERENCES'))
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)'
          AND c.relkind IN ('r','p','v','m','f') AND c.oid NOT IN (SELECT oid FROM targets)
          AND (c.relowner=r.oid OR pg_catalog.has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR pg_catalog.has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)'
          AND p.prosecdef AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE')) AS safe
    FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`,
    [schema],
  );
  if (result.rows[0]?.['safe'] !== true) throw new PaymentEventStoreError('unsafe_role');
}

/**
 * Open a pooled store; no unchecked owner/bypass credential can write events.
 *
 * Current limitation: every checkout runs `DISCARD ALL` and no tenant context
 * (`app.tenant_id`) is ever set, so forced tenant RLS refuses every statement and this
 * store cannot persist ANY row, attributed or unattributed. Each write fails with
 * `unavailable` and writes nothing. A tenant-scoped transaction path needs separate review;
 * do not add a privileged path here.
 */
export function openPaymentEventStore(options: {
  connectionString: string;
  schema?: string;
}): PaymentEventStore {
  const schema = options.schema ?? 'public';
  if (!options.connectionString || !SCHEMA.test(schema))
    throw new PaymentEventStoreError('invalid');
  const pool = new Pool({
    connectionString: options.connectionString,
    max: 2,
    connectionTimeoutMillis: 1000,
    statement_timeout: 4000,
    query_timeout: 5000,
  });
  pool.on('error', () => {});
  const db: PaymentQueryable = {
    async query(sql, values) {
      const client = await pool.connect();
      let healthy = false;
      const onError = () => {};
      client.on('error', onError);
      try {
        await client.query('DISCARD ALL');
        await assertPaymentIngestionRole(client, schema);
        await client.query('SET search_path=pg_catalog,pg_temp');
        const result = await client.query(sql, [...values]);
        await client.query('DISCARD ALL');
        healthy = true;
        return result;
      } finally {
        client.removeListener('error', onError);
        client.release(!healthy);
      }
    },
  };
  return createPaymentEventStore(db, { schema, close: () => pool.end() });
}
