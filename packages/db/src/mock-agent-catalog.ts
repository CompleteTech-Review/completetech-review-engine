import { AgentManifestV1Schema } from '@ctr/core';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { canonicalManifest } from './agent-manifest-canonical.js';
import type { ValidatedAgentManifestRecord } from './agent-manifest-registry.js';

export interface MockAgentCatalogOptions {
  readonly tenantConnectionString: string;
  readonly schema: string;
  readonly observer: { readonly user: string; readonly password: string };
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}
export class MockAgentCatalogError extends Error {
  constructor(readonly reason: 'invalid_options' | 'unsafe_role' | 'unverified' | 'unavailable') {
    super(`Mock agent catalog ${reason}`);
    this.name = 'MockAgentCatalogError';
  }
}
interface CatalogRow extends QueryResultRow {
  id: string;
  key: string;
  version: string;
  name: string;
  checksum: string;
  document: unknown;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONNECTION_KEYS = new Set(['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'host', 'port']);

/** A separate, read-only trusted catalog capability, scoped to the tenant endpoint. */
export function openMockAgentCatalog(options: MockAgentCatalogOptions) {
  let url: URL;
  let schema: string;
  let timeout: number;
  try {
    url = new URL(options.tenantConnectionString);
    schema = options.schema;
    timeout = options.timeoutMs ?? 5_000;
    const host = url.searchParams.get('host');
    const port = url.searchParams.get('port');
    const socket = host !== null || port !== null;
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname ||
      !url.pathname ||
      url.pathname === '/' ||
      url.pathname.slice(1).includes('/') ||
      url.hash ||
      !/^[a-z_][a-z0-9_]{0,62}$/.test(schema) ||
      typeof options.observer.user !== 'string' ||
      !options.observer.user ||
      typeof options.observer.password !== 'string' ||
      !options.observer.password ||
      !Number.isInteger(timeout) ||
      timeout < 100 ||
      timeout > 60_000 ||
      [...url.searchParams.keys()].some((key) => !CONNECTION_KEYS.has(key)) ||
      (socket &&
        (url.hostname !== 'localhost' ||
          !!url.port ||
          !host ||
          !host.startsWith('/') ||
          Array.from(host).some(
            (character) =>
              character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 || character === ',',
          ) ||
          host.split('/').includes('..') ||
          !port ||
          !/^[0-9]{1,5}$/.test(port) ||
          Number(port) < 1 ||
          Number(port) > 65535)) ||
      [...url.searchParams.keys()].some((key, i, keys) => keys.indexOf(key) !== i)
    )
      throw new Error('invalid');
    url.username = options.observer.user;
    url.password = options.observer.password;
  } catch {
    throw new MockAgentCatalogError('invalid_options');
  }
  const pool = new Pool({
    connectionString: url.toString(),
    max: 2,
    connectionTimeoutMillis: Math.min(timeout, 5_000),
    statement_timeout: timeout,
    query_timeout: timeout,
  });
  pool.on('error', () => {});
  let closed = false;
  const stops = new Set<() => void>();
  const table = `"${schema}".agent_manifests`;
  const stopAll = () => {
    for (const stop of stops) stop();
  };
  options.signal?.addEventListener('abort', stopAll);
  async function load(
    ref: { readonly key: string; readonly version: string },
    signal?: AbortSignal,
  ): Promise<ValidatedAgentManifestRecord | undefined> {
    if (!ref || ref.key !== 'mock-reviewer' || ref.version !== '1.0.0')
      throw new MockAgentCatalogError('invalid_options');
    if (closed || options.signal?.aborted || signal?.aborted)
      throw new MockAgentCatalogError('unavailable');
    let client: PoolClient | undefined;
    let released = false;
    let stopped = false;
    const release = (destroy: boolean) => {
      if (client && !released) {
        released = true;
        client.release(destroy);
      }
    };
    let rejectStop: ((error: MockAgentCatalogError) => void) | undefined;
    const stop = () => {
      stopped = true;
      release(true);
      rejectStop?.(new MockAgentCatalogError('unavailable'));
    };
    stops.add(stop);
    signal?.addEventListener('abort', stop);
    const timer = setTimeout(stop, timeout);
    const stoppedPromise = new Promise<never>((_, reject) => {
      rejectStop = reject;
    });
    const work = async () => {
      client = await pool.connect();
      client.on('error', () => {});
      if (stopped) {
        release(true);
        throw new MockAgentCatalogError('unavailable');
      }
      await client.query('DISCARD ALL');
      const role = await client.query<{ safe: boolean }>(
        `SELECT current_user=session_user AND r.rolcanlogin
        AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid)
        AND NOT pg_catalog.has_database_privilege(current_user, current_database(), 'CREATE,TEMPORARY')
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database d WHERE d.datname=current_database() AND pg_catalog.pg_has_role(current_user,d.datdba,'USAGE'))
        AND EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname=$1 AND pg_catalog.has_schema_privilege(current_user,n.oid,'USAGE') AND NOT pg_catalog.has_schema_privilege(current_user,n.oid,'CREATE'))
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)' AND (pg_catalog.pg_has_role(current_user,n.nspowner,'USAGE') OR (n.nspname<>$1 AND pg_catalog.has_schema_privilege(current_user,n.oid,'USAGE,CREATE'))))
        AND EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname='agent_manifests' AND c.relkind IN ('r','p') AND pg_catalog.has_table_privilege(current_user,c.oid,'SELECT'))
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)' AND c.relkind IN ('r','p','v','m','f') AND (c.relowner=r.oid OR (CASE WHEN n.nspname=$1 AND c.relname='agent_manifests' AND c.relkind IN ('r','p') THEN pg_catalog.has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR pg_catalog.has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES') ELSE pg_catalog.has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR pg_catalog.has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') END)))
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)' AND c.relkind='S' AND (c.relowner=r.oid OR pg_catalog.has_sequence_privilege(current_user,c.oid,'USAGE,SELECT,UPDATE')))
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)' AND (n.nspname=$1 OR pg_catalog.has_schema_privilege(current_user,n.oid,'USAGE')) AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE')) AS safe
        FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`,
        [schema],
      );
      if (!role.rows[0]?.safe) throw new MockAgentCatalogError('unsafe_role');
      if (stopped) throw new MockAgentCatalogError('unavailable');
      const result = await client.query<CatalogRow>(
        `SELECT id,key,version,name,document,checksum FROM ${table} WHERE key=$1 AND version=$2`,
        [ref.key, ref.version],
      );
      if (!result.rows.length) return undefined;
      if (result.rows.length !== 1) throw new MockAgentCatalogError('unverified');
      const row = result.rows[0]!;
      try {
        const encoded = canonicalManifest(row.document);
        const parsed = AgentManifestV1Schema.parse(encoded.snapshot);
        if (
          !UUID.test(row.id) ||
          row.key !== ref.key ||
          row.version !== ref.version ||
          row.key !== parsed.key ||
          row.version !== parsed.version ||
          row.name !== parsed.name ||
          row.checksum !== encoded.checksum ||
          canonicalManifest(parsed).canonical !== encoded.canonical
        )
          throw new Error('invalid');
        const freeze = (value: unknown): void => {
          if (value && typeof value === 'object') {
            for (const child of Object.values(value)) freeze(child);
            Object.freeze(value);
          }
        };
        freeze(parsed);
        return Object.freeze({
          id: row.id,
          key: row.key,
          version: row.version,
          name: row.name,
          checksum: row.checksum,
          document: parsed,
        });
      } catch {
        throw new MockAgentCatalogError('unverified');
      }
    };
    try {
      return await Promise.race([work(), stoppedPromise]);
    } catch (error) {
      if (error instanceof MockAgentCatalogError) throw error;
      throw new MockAgentCatalogError('unavailable');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      stops.delete(stop);
      release(stopped);
    }
  }
  return Object.freeze({
    load,
    async close() {
      if (closed) return;
      closed = true;
      options.signal?.removeEventListener('abort', stopAll);
      stopAll();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          pool.end(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new MockAgentCatalogError('unavailable')), timeout);
          }),
        ]);
      } catch {
        throw new MockAgentCatalogError('unavailable');
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  });
}
