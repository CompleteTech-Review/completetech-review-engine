import { canonicalManifest } from './agent-manifest-canonical.js';
import type { ValidatedAgentManifestRecord } from './agent-manifest-registry.js';
import type { TenantQueries } from './tenant-database.js';

export class AgentManifestBindingError extends Error {
  constructor(readonly reason: 'invalid_input' | 'not_found' | 'binding_mismatch') {
    super(`Agent manifest binding ${reason}`);
    this.name = 'AgentManifestBindingError';
  }
}

/** Trusted registry capability, not an authorization mechanism. */
export interface AgentManifestLoader {
  load(ref: {
    readonly key: string;
    readonly version: string;
  }): Promise<ValidatedAgentManifestRecord | undefined>;
}

/**
 * Bind inside the caller's checked tenant transaction. Tenant, run and stage must
 * come from server authorization. The caller must abort the transaction on *any*
 * error, and commit before executing work. Never expose this function as an API
 * accepting untrusted tenant or run identifiers.
 */
export async function bindAgentManifestToRun(
  queries: TenantQueries,
  registry: AgentManifestLoader,
  input: {
    readonly tenantId: string;
    readonly runId: string;
    readonly stage: string;
    readonly key: string;
    readonly version: string;
  },
): Promise<{ readonly runAgentId: string; readonly manifest: ValidatedAgentManifestRecord }> {
  let value: typeof input;
  try {
    value = canonicalManifest(input).snapshot as typeof input;
    if (
      Object.keys(value).sort().join(',') !== 'key,runId,stage,tenantId,version' ||
      ![value.tenantId, value.runId].every(
        (id) =>
          typeof id === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id),
      ) ||
      typeof value.stage !== 'string' ||
      !/^[a-z][a-z0-9_-]{0,63}$/.test(value.stage) ||
      typeof value.key !== 'string' ||
      typeof value.version !== 'string'
    )
      throw new Error('invalid');
  } catch {
    throw new AgentManifestBindingError('invalid_input');
  }
  const ref = { key: value.key, version: value.version };
  const before = await registry.load(ref);
  if (!before) throw new AgentManifestBindingError('not_found');
  // Direct inserts acquire this same transaction lock in migration 0055.
  await queries.query(
    `SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'ctr-run-agent-v1:' || n.nspname || ':' || $1::text || ':' || $2::text, 0))
     FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
     WHERE c.oid='review_run_agents'::regclass`,
    [value.tenantId, value.runId],
  );
  // Lock the authorized run without conflicting with foreign-key KEY SHARE locks.
  const run = await queries.query<{ id: string }>(
    `SELECT id FROM review_runs WHERE tenant_id=$1 AND id=$2 FOR NO KEY UPDATE`,
    [value.tenantId, value.runId],
  );
  if (run.rows.length !== 1) throw new AgentManifestBindingError('binding_mismatch');
  const find = () =>
    queries.query<{ id: string }>(
      `SELECT id FROM review_run_agents WHERE tenant_id=$1 AND review_run_id=$2
     AND agent_manifest_id=$3 AND stage=$4 AND configuration_id IS NULL AND fusion_group_id IS NULL
     FOR UPDATE`,
      [value.tenantId, value.runId, before.id, value.stage],
    );
  let rows = await find();
  if (rows.rows.length > 1) throw new AgentManifestBindingError('binding_mismatch');
  if (!rows.rows.length) {
    await queries.query(
      `INSERT INTO review_run_agents (tenant_id,review_run_id,agent_manifest_id,stage,status)
       VALUES ($1,$2,$3,$4,'pending') ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
      [value.tenantId, value.runId, before.id, value.stage],
    );
    rows = await find();
  }
  if (rows.rows.length !== 1) throw new AgentManifestBindingError('binding_mismatch');
  // The insert trigger retains newly created rows; preexisting rows were retained
  // by migration backfill. The second read catches changes before retention.
  const after = await registry.load(ref);
  if (!after || before.id !== after.id || before.checksum !== after.checksum)
    throw new AgentManifestBindingError('binding_mismatch');
  return Object.freeze({ runAgentId: rows.rows[0]!.id, manifest: after });
}
