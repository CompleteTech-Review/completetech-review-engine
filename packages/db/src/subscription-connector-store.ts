import {
  openSubscriptionTenantDatabaseInternal,
  type TenantDatabaseOptions,
} from './tenant-database.js';

/** Dedicated login provisioned by a trusted administrator; tenant identity is authenticated upstream. */
export function openSubscriptionConnectorStore(options: TenantDatabaseOptions) {
  const db = openSubscriptionTenantDatabaseInternal(options);
  return {
    async readConnector(tenantId: string, connectorId: string, signal?: AbortSignal) {
      return db.transaction(
        tenantId,
        async (q) => {
          const result = await q.query<{
            tenant_id: string;
            connector_id: string;
            provider: string;
            terms_version: string;
            revision: string;
          }>(
            'SELECT tenant_id::text, connector_id, provider, terms_version, revision::text FROM subscription_connector_configurations WHERE tenant_id=$1 AND connector_id=$2',
            [tenantId, connectorId],
          );
          const row = result.rows[0];
          return row
            ? {
                tenantId: row.tenant_id,
                connectorId: row.connector_id,
                provider: row.provider,
                sourcing: 'subscription' as const,
                termsVersion: row.terms_version,
                revision: row.revision,
              }
            : null;
        },
        signal,
      );
    },
    async readTermsReview(tenantId: string, connectorId: string, signal?: AbortSignal) {
      return db.transaction(
        tenantId,
        async (q) => {
          const result = await q.query<{
            tenant_id: string;
            connector_id: string;
            id: string;
            connector_revision: string;
            provider: string;
            terms_version: string;
            decision: 'approved' | 'rejected' | 'revoked';
            reviewed_by: string;
            reviewed_at: Date;
            expires_at: Date;
            revision: string;
          }>(
            'SELECT tenant_id::text,connector_id,id,connector_revision::text,provider,terms_version,decision,reviewed_by,reviewed_at,expires_at,revision::text FROM subscription_terms_reviews WHERE tenant_id=$1 AND connector_id=$2',
            [tenantId, connectorId],
          );
          const row = result.rows[0];
          return row
            ? {
                tenantId: row.tenant_id,
                connectorId: row.connector_id,
                id: row.id,
                connectorRevision: row.connector_revision,
                provider: row.provider,
                termsVersion: row.terms_version,
                decision: row.decision,
                reviewedBy: row.reviewed_by,
                reviewedAt: row.reviewed_at.toISOString(),
                expiresAt: row.expires_at.toISOString(),
                revision: row.revision,
              }
            : null;
        },
        signal,
      );
    },
    async enable(
      tenantId: string,
      connectorId: string,
      configRevision: string,
      reviewRevision: string,
      idempotencyKey: string,
      signal?: AbortSignal,
    ) {
      return db.transaction(
        tenantId,
        async (q) =>
          (
            await q.query<{ enabled: boolean }>(
              'SELECT subscription_enable_connector($1::uuid,$2::text,$3::bigint,$4::bigint,$5::text) AS enabled',
              [tenantId, connectorId, configRevision, reviewRevision, idempotencyKey],
            )
          ).rows[0]?.enabled === true,
        signal,
      );
    },
    async readEffective(tenantId: string, connectorId: string, signal?: AbortSignal) {
      return db.transaction(
        tenantId,
        async (q) =>
          (
            await q.query<{ effective: boolean }>(
              'SELECT subscription_connector_effective($1::uuid,$2::text) AS effective',
              [tenantId, connectorId],
            )
          ).rows[0]?.effective === true,
        signal,
      );
    },
    close: () => db.close(),
  };
}
export type SubscriptionConnectorStore = ReturnType<typeof openSubscriptionConnectorStore>;
