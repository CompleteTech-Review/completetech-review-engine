import { AgentManifestV1Schema, type AgentManifestV1 } from '@ctr/core';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { canonicalManifest } from './agent-manifest-canonical.js';

export class AgentManifestRegistryError extends Error {
  constructor(
    readonly reason: 'invalid_input' | 'conflict' | 'unverified' | 'unavailable',
    readonly cleanupFailed = false,
  ) {
    super(`Agent manifest registry ${reason}`);
    this.name = 'AgentManifestRegistryError';
  }
}
export interface ValidatedAgentManifestRecord {
  readonly id: string;
  readonly key: string;
  readonly version: string;
  readonly name: string;
  readonly checksum: string;
  readonly document: Readonly<AgentManifestV1>;
}
interface Row extends QueryResultRow {
  id: string;
  key: string;
  version: string;
  name: string;
  checksum: string;
  document: unknown;
}
const keyPattern = /^[a-z0-9][a-z0-9-]{1,63}(?![\s\S])/;
const versionPattern = /^\d+\.\d+\.\d+(?![\s\S])/;
function validReference(key: unknown, version: unknown): key is string {
  return (
    typeof key === 'string' &&
    keyPattern.test(key) &&
    typeof version === 'string' &&
    version.length <= 64 &&
    versionPattern.test(version)
  );
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) freeze(v);
    Object.freeze(value);
  }
  return value;
}
function validate(input: unknown, reason: 'invalid_input' | 'unverified') {
  try {
    const source = canonicalManifest(input);
    const parsed = AgentManifestV1Schema.parse(source.snapshot);
    if (canonicalManifest(parsed).canonical !== source.canonical) throw new Error('changed');
    return { ...source, document: freeze(JSON.parse(source.canonical) as AgentManifestV1) };
  } catch {
    throw new AgentManifestRegistryError(reason);
  }
}
function checkedRow(row: Row, key: string, version: string): ValidatedAgentManifestRecord {
  const v = validate(row.document, 'unverified');
  if (
    typeof row.id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\s\S])/.test(row.id) ||
    row.key !== key ||
    row.version !== version ||
    row.key !== v.document.key ||
    row.version !== v.document.version ||
    row.name !== v.document.name ||
    row.checksum !== v.checksum
  )
    throw new AgentManifestRegistryError('unverified');
  return Object.freeze({
    id: row.id,
    key: row.key,
    version: row.version,
    name: row.name,
    checksum: row.checksum,
    document: v.document,
  });
}
/** Trusted internal global catalog capability; provisioning and pool lifetime are external. */
export function createAgentManifestRegistry(
  pool: Pool,
  options: { readonly schema: string; readonly registrar: string },
) {
  let schema: unknown;
  let registrar: unknown;
  try {
    schema = options?.schema;
    registrar = options?.registrar;
  } catch {
    throw new AgentManifestRegistryError('invalid_input');
  }
  if (
    !pool ||
    typeof pool.connect !== 'function' ||
    typeof schema !== 'string' ||
    !/^[a-z_][a-z0-9_]{0,62}(?![\s\S])/.test(schema) ||
    typeof registrar !== 'string' ||
    !registrar.trim() ||
    registrar.length > 200 ||
    Array.from(registrar).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127;
    })
  )
    throw new AgentManifestRegistryError('invalid_input');
  const table = `"${schema}".agent_manifests`;
  async function owned<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    let client: PoolClient;
    try {
      client = await pool.connect();
    } catch {
      throw new AgentManifestRegistryError('unavailable');
    }
    let result: T | undefined;
    let failure: AgentManifestRegistryError | undefined;
    let uncertain = false;
    try {
      result = await work(client);
    } catch (error) {
      failure =
        error instanceof AgentManifestRegistryError
          ? error
          : new AgentManifestRegistryError('unavailable');
      try {
        await client.query('ROLLBACK');
      } catch {
        uncertain = true;
      }
    }
    try {
      client.release(uncertain || failure?.reason === 'unavailable');
    } catch {
      uncertain = true;
    }
    if (uncertain) throw new AgentManifestRegistryError(failure?.reason ?? 'unavailable', true);
    if (failure) throw failure;
    return result as T;
  }
  return Object.freeze({
    async register(input: unknown): Promise<ValidatedAgentManifestRecord> {
      const v = validate(input, 'invalid_input');
      return owned(async (client) => {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        await client.query(
          `INSERT INTO ${table} (key,version,name,document,checksum,created_by) VALUES ($1,$2,$3,$4::jsonb,$5,$6) ON CONFLICT (key,version) DO NOTHING`,
          [v.document.key, v.document.version, v.document.name, v.canonical, v.checksum, registrar],
        );
        const rows = await client.query<Row>(
          `SELECT id,key,version,name,document,checksum FROM ${table} WHERE key=$1 AND version=$2 FOR SHARE`,
          [v.document.key, v.document.version],
        );
        if (rows.rows.length !== 1) throw new AgentManifestRegistryError('unverified');
        const row = checkedRow(rows.rows[0]!, v.document.key, v.document.version);
        if (canonicalManifest(row.document).canonical !== v.canonical)
          throw new AgentManifestRegistryError('conflict');
        await client.query('COMMIT');
        return row;
      });
    },
    async load(ref: {
      readonly key: string;
      readonly version: string;
    }): Promise<ValidatedAgentManifestRecord | undefined> {
      let key: string;
      let version: string;
      try {
        const d = canonicalManifest(ref).snapshot as { key: unknown; version: unknown };
        if (!d || Object.keys(d).length !== 2 || !validReference(d.key, d.version))
          throw new Error('invalid');
        key = d.key;
        version = d.version as string;
      } catch {
        throw new AgentManifestRegistryError('invalid_input');
      }
      return owned(async (client) => {
        const rows = await client.query<Row>(
          `SELECT id,key,version,name,document,checksum FROM ${table} WHERE key=$1 AND version=$2`,
          [key, version],
        );
        if (!rows.rows.length) return undefined;
        if (rows.rows.length !== 1) throw new AgentManifestRegistryError('unverified');
        return checkedRow(rows.rows[0]!, key, version);
      });
    },
  });
}
