import type { TenantDatabase, TenantQueries } from './tenant-database.js';
import { RegistryStoreError } from './model-registry.js';
import { writeChangeAuditInTransaction, type ChangeAuditEvent } from './change-audit.js';

export interface PoolMember {
  readonly modelId: string;
  readonly modelVersion: number;
}
export interface PoolDefinition {
  readonly id: string;
  readonly version: number;
  readonly members: readonly PoolMember[];
}
export interface TierMapping {
  readonly id: string;
  readonly version: number;
  readonly tierKey: string;
  readonly poolId: string;
  readonly poolVersion: number;
}
export interface TierMappingWithMembers extends TierMapping {
  readonly members: readonly PoolMember[];
}
export interface AuditedTierRegistration {
  readonly eventId: string;
  readonly actor: ChangeAuditEvent['actor'];
  readonly requestId?: string;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validVersion = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 2147483647;
const shape = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  Object.keys(v).length === keys.length &&
  Object.keys(v).every((k) => keys.includes(k));
const validId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
function invalid(): never {
  throw new RegistryStoreError('invalid_input');
}

/** Trusted server metadata only. These methods neither enable nor select a model. */
export function createModelPoolStore(db: TenantDatabase) {
  async function tx<T>(
    tenant: string,
    work: (q: TenantQueries) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!validId(tenant)) invalid();
    let disposition: RegistryStoreError | undefined;
    try {
      return await db.transaction(
        tenant,
        async (q) => {
          try {
            return await work(q);
          } catch (error) {
            if (
              error instanceof RegistryStoreError &&
              ['conflict', 'not_found'].includes(error.reason)
            )
              disposition = new RegistryStoreError(error.reason);
            throw error;
          }
        },
        signal,
      );
    } catch {
      throw disposition ?? new RegistryStoreError('unavailable');
    }
  }
  return Object.freeze({
    async getTierMapping(
      tenant: string,
      reference: { readonly id: string; readonly version: number },
      signal?: AbortSignal,
    ): Promise<TierMappingWithMembers | null> {
      if (
        !shape(reference, ['id', 'version']) ||
        !validId(reference.id) ||
        !validVersion(reference.version)
      )
        invalid();
      const { id, version } = reference;
      return tx(
        tenant,
        async (q) => {
          const result = await q.query<{
            tier_key: string;
            pool_id: string;
            pool_version: number;
            model_id: string;
            model_version: number;
          }>(
            `SELECT t.tier_key, t.pool_id, t.pool_version, m.model_id, m.model_version
             FROM tier_mapping_versions t
             JOIN allowed_model_pool_members m ON m.tenant_id=t.tenant_id
               AND m.pool_id=t.pool_id AND m.pool_version=t.pool_version
            WHERE t.tenant_id=$1 AND t.id=$2 AND t.version=$3 ORDER BY m.ordinal`,
            [tenant, id, version],
          );
          const first = result.rows[0];
          if (!first) return null;
          return {
            id,
            version,
            tierKey: first.tier_key,
            poolId: first.pool_id,
            poolVersion: first.pool_version,
            members: result.rows.map((row) => ({
              modelId: row.model_id,
              modelVersion: row.model_version,
            })),
          };
        },
        signal,
      );
    },
    async registerPool(
      tenant: string,
      value: PoolDefinition,
      signal?: AbortSignal,
    ): Promise<PoolDefinition> {
      if (
        !shape(value, ['id', 'version', 'members']) ||
        !validId(value.id) ||
        !validVersion(value.version) ||
        !Array.isArray(value.members) ||
        value.members.length < 1 ||
        value.members.length > 128
      )
        invalid();
      const members: PoolMember[] = [];
      for (let i = 0; i < value.members.length; i++) {
        if (!Object.hasOwn(value.members, i)) invalid();
        const m = value.members[i];
        if (
          !shape(m, ['modelId', 'modelVersion']) ||
          !validId(m.modelId) ||
          !validVersion(m.modelVersion)
        )
          invalid();
        members.push({ modelId: m.modelId, modelVersion: m.modelVersion });
      }
      if (new Set(members.map((m) => `${m.modelId}:${m.modelVersion}`)).size !== members.length)
        invalid();
      const input = { id: value.id, version: value.version, members };
      return tx(
        tenant,
        async (q) => {
          const inserted = await q.query(
            'INSERT INTO allowed_model_pool_versions (tenant_id,id,version,member_count) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id',
            [tenant, input.id, input.version, members.length],
          );
          if (inserted.rowCount) {
            for (const [ordinal, m] of members.entries()) {
              const exists = await q.query(
                'SELECT 1 FROM model_registry_versions WHERE tenant_id=$1 AND id=$2 AND version=$3',
                [tenant, m.modelId, m.modelVersion],
              );
              if (!exists.rowCount) throw new RegistryStoreError('not_found');
              await q.query(
                'INSERT INTO allowed_model_pool_members (tenant_id,pool_id,pool_version,ordinal,model_id,model_version) VALUES ($1,$2,$3,$4,$5,$6)',
                [tenant, input.id, input.version, ordinal, m.modelId, m.modelVersion],
              );
            }
          }
          const result = await q.query<{ model_id: string; model_version: number }>(
            'SELECT model_id,model_version FROM allowed_model_pool_members WHERE tenant_id=$1 AND pool_id=$2 AND pool_version=$3 ORDER BY ordinal',
            [tenant, input.id, input.version],
          );
          if (
            result.rows.length !== members.length ||
            result.rows.some(
              (r, i) =>
                r.model_id !== members[i]!.modelId || r.model_version !== members[i]!.modelVersion,
            )
          )
            throw new RegistryStoreError('conflict');
          return input;
        },
        signal,
      );
    },
    async registerTierMapping(
      tenant: string,
      value: TierMapping,
      signal?: AbortSignal,
    ): Promise<TierMapping> {
      if (
        !shape(value, ['id', 'version', 'tierKey', 'poolId', 'poolVersion']) ||
        !validId(value.id) ||
        !validVersion(value.version) ||
        typeof value.tierKey !== 'string' ||
        !/^[a-z0-9][a-z0-9._/-]{0,63}$/.test(value.tierKey) ||
        !validId(value.poolId) ||
        !validVersion(value.poolVersion)
      )
        invalid();
      const input = { ...value };
      return tx(
        tenant,
        async (q) => {
          const pool = await q.query(
            'SELECT 1 FROM allowed_model_pool_versions WHERE tenant_id=$1 AND id=$2 AND version=$3',
            [tenant, input.poolId, input.poolVersion],
          );
          if (!pool.rowCount) throw new RegistryStoreError('not_found');
          await q.query(
            'INSERT INTO tier_mapping_versions (tenant_id,id,version,tier_key,pool_id,pool_version) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
            [tenant, input.id, input.version, input.tierKey, input.poolId, input.poolVersion],
          );
          const result = await q.query<{ tier_key: string; pool_id: string; pool_version: number }>(
            'SELECT tier_key,pool_id,pool_version FROM tier_mapping_versions WHERE tenant_id=$1 AND id=$2 AND version=$3',
            [tenant, input.id, input.version],
          );
          const row = result.rows[0];
          if (
            !row ||
            row.tier_key !== input.tierKey ||
            row.pool_id !== input.poolId ||
            row.pool_version !== input.poolVersion
          )
            throw new RegistryStoreError('conflict');
          return input;
        },
        signal,
      );
    },
    async registerTierMappingAudited(
      tenant: string,
      value: TierMapping,
      audit: AuditedTierRegistration,
      signal?: AbortSignal,
    ): Promise<TierMapping> {
      const validAuditShape =
        shape(audit, ['eventId', 'actor']) || shape(audit, ['eventId', 'actor', 'requestId']);
      if (
        !shape(value, ['id', 'version', 'tierKey', 'poolId', 'poolVersion']) ||
        !validId(value.id) ||
        !validVersion(value.version) ||
        typeof value.tierKey !== 'string' ||
        !/^[a-z0-9][a-z0-9._/-]{0,63}$/.test(value.tierKey) ||
        !validId(value.poolId) ||
        !validVersion(value.poolVersion) ||
        !validAuditShape ||
        !validId(audit.eventId)
      )
        invalid();
      const input = { ...value };
      const event: ChangeAuditEvent = {
        id: audit.eventId,
        tenantId: tenant,
        actor: audit.actor,
        category: 'model',
        operation: 'registered',
        scope: 'tenant',
        resource: { type: 'tier_mapping', id: input.id },
        details: {
          tier_key: input.tierKey,
          tier_mapping_version: input.version,
          pool_id: input.poolId,
          pool_version: input.poolVersion,
        },
        ...(audit.requestId === undefined ? {} : { requestId: audit.requestId }),
      };
      if (!validId(tenant)) invalid();
      let disposition: RegistryStoreError | undefined;
      try {
        return await db.transaction(
          tenant,
          async (q) => {
            try {
              const pool = await q.query(
                'SELECT 1 FROM allowed_model_pool_versions WHERE tenant_id=$1 AND id=$2 AND version=$3',
                [tenant, input.poolId, input.poolVersion],
              );
              if (!pool.rowCount) throw new RegistryStoreError('not_found');
              await q.query(
                'INSERT INTO tier_mapping_versions (tenant_id,id,version,tier_key,pool_id,pool_version) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
                [tenant, input.id, input.version, input.tierKey, input.poolId, input.poolVersion],
              );
              const result = await q.query<{
                tier_key: string;
                pool_id: string;
                pool_version: number;
              }>(
                'SELECT tier_key,pool_id,pool_version FROM tier_mapping_versions WHERE tenant_id=$1 AND id=$2 AND version=$3',
                [tenant, input.id, input.version],
              );
              const row = result.rows[0];
              if (
                !row ||
                row.tier_key !== input.tierKey ||
                row.pool_id !== input.poolId ||
                row.pool_version !== input.poolVersion
              )
                throw new RegistryStoreError('conflict');
              await writeChangeAuditInTransaction(q, event);
              return input;
            } catch (error) {
              if (
                error instanceof RegistryStoreError &&
                ['conflict', 'not_found'].includes(error.reason)
              )
                disposition = new RegistryStoreError(error.reason);
              throw error;
            }
          },
          signal,
        );
      } catch {
        throw disposition ?? new RegistryStoreError('unavailable');
      }
    },
  });
}
