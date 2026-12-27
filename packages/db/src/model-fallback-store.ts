import type { TenantDatabase, TenantQueries } from './tenant-database.js';
import { RegistryStoreError } from './model-registry.js';

export interface FallbackMember {
  readonly modelId: string;
  readonly modelVersion: number;
}
export interface FallbackDefinition {
  readonly id: string;
  readonly version: number;
  readonly members: readonly FallbackMember[];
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
export function createModelFallbackStore(db: TenantDatabase) {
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
    async get(
      tenant: string,
      reference: { readonly id: string; readonly version: number },
      signal?: AbortSignal,
    ): Promise<FallbackDefinition | null> {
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
          const header = await q.query(
            'SELECT id FROM model_fallback_list_versions WHERE tenant_id=$1 AND id=$2 AND version=$3',
            [tenant, id, version],
          );
          if (!header.rowCount) return null;
          const rows = await q.query<{ model_id: string; model_version: number }>(
            'SELECT model_id,model_version FROM model_fallback_list_members WHERE tenant_id=$1 AND list_id=$2 AND list_version=$3 ORDER BY ordinal',
            [tenant, id, version],
          );
          return {
            id,
            version,
            members: rows.rows.map((row) => ({
              modelId: row.model_id,
              modelVersion: row.model_version,
            })),
          };
        },
        signal,
      );
    },
    async register(
      tenant: string,
      value: FallbackDefinition,
      signal?: AbortSignal,
    ): Promise<FallbackDefinition> {
      if (
        !shape(value, ['id', 'version', 'members']) ||
        !validId(value.id) ||
        !validVersion(value.version) ||
        !Array.isArray(value.members) ||
        value.members.length < 1 ||
        value.members.length > 128
      )
        invalid();
      const members: FallbackMember[] = [];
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
            'INSERT INTO model_fallback_list_versions (tenant_id,id,version,member_count) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id',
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
                'INSERT INTO model_fallback_list_members (tenant_id,list_id,list_version,ordinal,model_id,model_version) VALUES ($1,$2,$3,$4,$5,$6)',
                [tenant, input.id, input.version, ordinal, m.modelId, m.modelVersion],
              );
            }
          }
          const result = await q.query<{ model_id: string; model_version: number }>(
            'SELECT model_id,model_version FROM model_fallback_list_members WHERE tenant_id=$1 AND list_id=$2 AND list_version=$3 ORDER BY ordinal',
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
  });
}
