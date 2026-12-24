import { PassiveRoutingRecordSchema, type PassiveRoutingRecord } from '@ctr/core';
import type { TenantDatabase, TenantQueries } from './tenant-database.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const MAX_DECISION_BYTES = 32768;
const MAX_INT = 2147483647;

export interface RoutingDecisionKey {
  readonly tenantId: string;
  readonly runId: string;
  readonly snapshotId: string;
  readonly headSha: string;
  readonly inputDigest: string;
}
export interface RoutingDecisionRecord {
  readonly floorDepth: number;
  readonly modelId: string;
  readonly modelVersion: number;
  readonly decision: PassiveRoutingRecord;
}
export interface RoutingDecisionStore {
  read(key: RoutingDecisionKey, signal?: AbortSignal): Promise<RoutingDecisionRecord | null>;
  record(
    key: RoutingDecisionKey,
    value: RoutingDecisionRecord,
    signal?: AbortSignal,
  ): Promise<RoutingDecisionRecord>;
}
export class RoutingDecisionStoreError extends Error {
  constructor(readonly reason: 'invalid_input' | 'conflict') {
    super(`Routing decision ${reason}`);
    this.name = 'RoutingDecisionStoreError';
  }
}

function validateKey(key: RoutingDecisionKey): RoutingDecisionKey {
  if (
    !key ||
    typeof key.tenantId !== 'string' ||
    typeof key.runId !== 'string' ||
    typeof key.snapshotId !== 'string' ||
    typeof key.headSha !== 'string' ||
    typeof key.inputDigest !== 'string' ||
    !UUID.test(key.tenantId) ||
    !UUID.test(key.runId) ||
    !UUID.test(key.snapshotId) ||
    !SHA.test(key.headSha) ||
    !DIGEST.test(key.inputDigest)
  )
    throw new RoutingDecisionStoreError('invalid_input');
  return {
    tenantId: key.tenantId,
    runId: key.runId,
    snapshotId: key.snapshotId,
    headSha: key.headSha,
    inputDigest: key.inputDigest,
  };
}

// Sort object keys recursively so JSONB's key ordering does not affect replay.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .filter((key) => object[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
function parseRecord(
  value: RoutingDecisionRecord,
  reason: 'invalid_input' | 'conflict',
): RoutingDecisionRecord {
  const fail = () => {
    throw new RoutingDecisionStoreError(reason);
  };
  if (
    !value ||
    !Number.isInteger(value.floorDepth) ||
    value.floorDepth < 0 ||
    value.floorDepth > MAX_INT ||
    typeof value.modelId !== 'string' ||
    !UUID.test(value.modelId) ||
    !Number.isInteger(value.modelVersion) ||
    value.modelVersion < 1 ||
    value.modelVersion > MAX_INT
  )
    return fail();
  const parsed = PassiveRoutingRecordSchema.safeParse(value.decision);
  if (
    !parsed.success ||
    parsed.data.justification === null ||
    Buffer.byteLength(parsed.data.justification) > 4096 ||
    parsed.data.depth < value.floorDepth ||
    Buffer.byteLength(canonical(parsed.data)) > MAX_DECISION_BYTES
  )
    return fail();
  return {
    floorDepth: value.floorDepth,
    modelId: value.modelId,
    modelVersion: value.modelVersion,
    decision: parsed.data,
  };
}
interface Row {
  snapshot_id: string;
  head_sha: string;
  input_digest: string;
  floor_depth: number;
  model_id: string;
  model_version: number;
  decision: unknown;
}
async function readRow(
  queries: TenantQueries,
  key: RoutingDecisionKey,
): Promise<RoutingDecisionRecord | null> {
  const result = await queries.query<Row>(
    `SELECT snapshot_id, head_sha, input_digest, floor_depth, model_id, model_version, decision
     FROM review_run_routing WHERE tenant_id=$1 AND review_run_id=$2`,
    [key.tenantId, key.runId],
  );
  const row = result.rows[0];
  if (!row) return null;
  if (
    row.snapshot_id !== key.snapshotId ||
    row.head_sha !== key.headSha ||
    row.input_digest !== key.inputDigest
  )
    throw new RoutingDecisionStoreError('conflict');
  return parseRecord(
    {
      floorDepth: row.floor_depth,
      modelId: row.model_id,
      modelVersion: row.model_version,
      decision: row.decision as PassiveRoutingRecord,
    },
    'conflict',
  );
}
async function transact<T>(
  database: TenantDatabase,
  key: RoutingDecisionKey,
  signal: AbortSignal | undefined,
  operation: (queries: TenantQueries) => Promise<T>,
): Promise<T> {
  let business: RoutingDecisionStoreError | undefined;
  try {
    return await database.transaction(
      key.tenantId,
      async (queries) => {
        try {
          return await operation(queries);
        } catch (error) {
          if (error instanceof RoutingDecisionStoreError) business = error;
          throw error;
        }
      },
      signal,
    );
  } catch (error) {
    throw business ?? error;
  }
}
export function openRoutingDecisionStore(database: TenantDatabase): RoutingDecisionStore {
  return {
    async read(input, signal) {
      const key = validateKey(input);
      return transact(database, key, signal, (queries) => readRow(queries, key));
    },
    async record(input, value, signal) {
      const key = validateKey(input);
      const record = parseRecord(value, 'invalid_input');
      const encoded = canonical(record.decision);
      return transact(database, key, signal, async (queries) => {
        await queries.query(
          `INSERT INTO review_run_routing
          (tenant_id, review_run_id, snapshot_id, head_sha, input_digest, floor_depth, model_id, model_version, decision)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
          ON CONFLICT (tenant_id, review_run_id) DO NOTHING`,
          [
            key.tenantId,
            key.runId,
            key.snapshotId,
            key.headSha,
            key.inputDigest,
            record.floorDepth,
            record.modelId,
            record.modelVersion,
            encoded,
          ],
        );
        const stored = await readRow(queries, key);
        if (!stored || canonical(stored) !== canonical(record))
          throw new RoutingDecisionStoreError('conflict');
        return stored;
      });
    },
  };
}
