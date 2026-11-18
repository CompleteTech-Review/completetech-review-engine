import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { startDisposablePostgres } from './disposable-postgres.js';
import type { InverseCleanupDiagnostics } from './inverse-cleanup-diagnostics.js';
import {
  discoverMigrations,
  MigrationError,
  MIGRATION_LOCK,
  runMigrations,
} from '../../src/migrations.js';

/**
 * PostgreSQL 16.16 (pgdg 16.16-1) stamps ordinary relation columns with a server-maintained
 * `pg_attver=<n>` entry in `pg_attribute.attoptions`. Its value differs per relation, user
 * `SET (pg_attver=...)` is ignored and 16.15 rejects the name. Compare every other column
 * option, in order, and treat an otherwise empty list as NULL (the pre-16.16 value). Index
 * columns are not stamped today; their check uses the same expression defensively.
 */
function comparableAttoptions(alias: 'a' | 'ia'): string {
  return `NULLIF(ARRAY(SELECT o.option FROM unnest(${alias}.attoptions) WITH ORDINALITY AS o(option, ord) WHERE o.option !~ '^pg_attver=[0-9]+$' ORDER BY o.ord), '{}'::text[])`;
}

// PostgreSQL enforces atomic execution inside DO invoked in a transaction.
// Use distinct collision-checked delimiters: migration bytes are never parsed as wrapper syntax.
function atomicBlock(sql: string): string {
  let tag: string;
  do {
    tag = `$ctr_${randomBytes(16).toString('hex')}$`;
  } while (sql.includes(tag));
  let outer: string;
  do {
    outer = `$ctr_${randomBytes(16).toString('hex')}$`;
  } while (sql.includes(outer) || outer === tag);
  return `DO ${outer} BEGIN EXECUTE ${tag}${sql}${tag}; END ${outer}`;
}

// This helper belongs to tests, not the production migration API. Its target is
// created here and never supplied by the caller. SQL files are trusted test input.
export async function withMigrationFixture<T>(
  directory: string,
  use: (fixture: {
    schema: string;
    pool: Pool;
    admin: Pool;
    worker: Pool;
    operations: Pool;
    up: () => Promise<void>;
    down: (steps?: number) => Promise<void>;
    catalog: () => Promise<string>;
  }) => Promise<T>,
  diagnostics?: InverseCleanupDiagnostics,
): Promise<T> {
  // Each fixture owns a separate cluster, supervised independently of its client.
  const cluster = await startDisposablePostgres();
  const startup = async () => {
    const { schema, admin, worker, operations } = cluster;
    diagnostics?.observe(cluster.cleanupPhases);
    await admin.query(
      'CREATE SCHEMA ctr_catalog_helpers; GRANT USAGE ON SCHEMA ctr_catalog_helpers TO ctr',
    );
    for (const [name, args] of [
      ['pg_get_expr', 'pg_catalog.pg_node_tree, pg_catalog.oid'],
      ['pg_get_constraintdef', 'pg_catalog.oid, pg_catalog.bool'],
      ['pg_get_triggerdef', 'pg_catalog.oid, pg_catalog.bool'],
      ['pg_get_viewdef', 'pg_catalog.oid, pg_catalog.bool'],
      ['format_type', 'pg_catalog.oid, pg_catalog.int4'],
    ]) {
      await admin.query(`CREATE FUNCTION ctr_catalog_helpers.${name}(${args}) RETURNS pg_catalog.text
        LANGUAGE sql STABLE SET search_path TO "${schema}", public, pg_temp
        AS 'SELECT pg_catalog.${name}($1, $2)'`);
    }
    const roleState = async () => {
      const result = await admin.query(`SELECT row_to_json(r)::text AS role,
      shobj_description(r.oid, 'pg_authid') AS role_comment,
      (SELECT count(*) FROM pg_catalog.pg_largeobject_metadata) AS large_objects,
      (SELECT json_agg(s ORDER BY s.setdatabase) FROM pg_catalog.pg_db_role_setting s WHERE s.setrole = r.oid)::text AS settings,
      (SELECT json_agg(d ORDER BY d.defaclnamespace, d.defaclobjtype) FROM pg_catalog.pg_default_acl d WHERE d.defaclrole = r.oid)::text AS defaults,
      (SELECT json_agg(m ORDER BY m.roleid, m.member) FROM pg_catalog.pg_auth_members m WHERE m.roleid = r.oid OR m.member = r.oid)::text AS memberships
      FROM pg_catalog.pg_authid r WHERE r.rolname = 'ctr'`);
      return JSON.stringify(result.rows);
    };
    const initialRoleState = await roleState();
    return { schema, admin, worker, operations, roleState, initialRoleState };
  };
  let started: Awaited<ReturnType<typeof startup>>;
  try {
    started = await startup();
  } catch (error) {
    try {
      await cluster.close();
    } catch (closeError) {
      throw new AggregateError([error, closeError], 'fixture startup and cleanup failed', {
        cause: closeError,
      });
    }
    throw error;
  }
  const { schema, admin, worker, operations, roleState, initialRoleState } = started;
  const rejectLargeObjects = async (client: PoolClient) => {
    const result = await client.query<{ present: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_largeobject_metadata) AS present',
    );
    if (result.rows[0]?.present)
      throw new MigrationError('fixture created unsupported large objects');
  };
  const locked = async <R>(fn: (client: PoolClient) => Promise<R>): Promise<R> => {
    if ((await roleState()) !== initialRoleState)
      throw new MigrationError('disposable migration role failed isolation preflight');
    const client = await operations.connect();
    let acquired = false;
    let originalSearchPath: string | undefined;
    try {
      // A callback may have returned a contaminated pooled connection.
      // DISCARD also removes temp relations that could shadow pg_catalog.
      await client.query('DISCARD ALL');
      const identity = await client.query<{ safe: boolean }>(
        `SELECT
        session_user = 'ctr' AND current_user = session_user
        AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
        AND NOT has_database_privilege(current_user, current_database(), 'CREATE')
        AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
        AND NOT EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname <> $1
          AND n.oid <> pg_my_temp_schema() AND NOT pg_is_other_temp_schema(n.oid)
          AND has_schema_privilege(current_user, n.oid, 'CREATE'))
        AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid)
        AND EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname = $1 AND n.nspowner = r.oid)
        AND NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE p.prosecdef AND p.proowner <> r.oid AND has_schema_privilege(current_user, n.oid, 'USAGE')
            AND has_function_privilege(current_user, p.oid, 'EXECUTE')) AS safe
        FROM pg_roles r WHERE r.rolname = current_user`,
        [schema],
      );
      if (!identity.rows[0]?.safe || (await roleState()) !== initialRoleState)
        throw new MigrationError('disposable migration role failed isolation preflight');
      originalSearchPath = (await client.query<{ search_path: string }>('SHOW search_path')).rows[0]
        ?.search_path;
      await client.query('SELECT pg_advisory_lock($1::bigint)', [MIGRATION_LOCK]);
      acquired = true;
      await client.query('SET search_path TO pg_catalog, pg_temp');
      let result!: R;
      let actionError: unknown;
      let actionFailed = false;
      try {
        result = await fn(client);
      } catch (error) {
        actionFailed = true;
        actionError = error;
      }
      try {
        if ((await roleState()) !== initialRoleState)
          throw new MigrationError('disposable migration role state changed');
      } catch (error) {
        if (actionFailed)
          throw new AggregateError([actionError, error], 'migration and isolation checks failed', {
            cause: error,
          });
        throw error;
      }
      if (actionFailed) throw actionError;
      return result;
    } finally {
      try {
        if (originalSearchPath !== undefined)
          await client.query("SELECT set_config('search_path', $1, false)", [originalSearchPath]);
        if (acquired) await client.query('SELECT pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK]);
        client.release(true);
      } catch {
        // Discard a connection whose session could not be reset or unlocked.
        client.release(true);
      }
    }
  };
  let historyInitialized = false;
  let callbackError: unknown;
  let callbackFailed = false;
  try {
    return await use({
      schema,
      pool: worker,
      admin,
      worker,
      operations,
      up: async () =>
        locked(async (client) => {
          // Extensions are database-wide and must already exist outside the fixture.
          const migrations = discoverMigrations(directory);
          for (const migration of migrations) {
            for (const match of migration.sql.matchAll(
              /\bCREATE\s+EXTENSION\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z0-9_]+)"?/gi,
            )) {
              const extension = await client.query<{ safe: boolean }>(
                `SELECT EXISTS (SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = $1 AND n.nspname IN ('public', 'pg_catalog')) AS safe`,
                [match[1]],
              );
              if (!extension.rows[0]?.safe)
                throw new MigrationError(
                  `extension ${match[1]} must already exist in public or pg_catalog`,
                );
            }
          }
          // The runner re-enters the session lock on this same client. Do not let
          // its release return the client before this outer lock is released.
          let awaitingFile = false;
          const borrowed = new Proxy(client, {
            get(target, property) {
              if (property === 'release') return () => {};
              if (property === 'query')
                return (...args: unknown[]) => {
                  const text = args[0];
                  const execute = () =>
                    Reflect.apply(target.query, target, args) as Promise<unknown>;
                  if (awaitingFile) {
                    awaitingFile = false;
                    if (
                      typeof text !== 'string' ||
                      !migrations.some((migration) => migration.sql === text)
                    )
                      throw new MigrationError('unexpected migration runner query');
                    return (async () => {
                      await target.query(`SET LOCAL search_path TO "${schema}", public`);
                      await target.query('SET LOCAL client_encoding = UTF8');
                      await target.query(atomicBlock(text));
                      await target.query('SET LOCAL search_path TO pg_catalog, pg_temp');
                      await rejectLargeObjects(target);
                    })();
                  }
                  if (text === 'BEGIN') awaitingFile = true;
                  if (text === 'COMMIT')
                    return (async () => {
                      await target.query('SET client_encoding TO UTF8');
                      await target.query('SET search_path TO pg_catalog, pg_temp');
                      return execute();
                    })();
                  if (typeof text === 'string') {
                    if (text === `SET search_path TO "${schema}", public`)
                      args[0] = 'SET search_path TO pg_catalog, pg_temp';
                    else if (text.includes('CREATE TABLE IF NOT EXISTS schema_migrations'))
                      args[0] = text.replace(
                        'CREATE TABLE IF NOT EXISTS schema_migrations',
                        `CREATE TABLE IF NOT EXISTS "${schema}".schema_migrations`,
                      );
                    else if (text === 'SELECT version, checksum FROM schema_migrations')
                      args[0] = `SELECT version, checksum FROM "${schema}".schema_migrations`;
                    else if (text.startsWith('INSERT INTO schema_migrations '))
                      args[0] = text.replace(
                        'INSERT INTO schema_migrations',
                        `INSERT INTO "${schema}".schema_migrations`,
                      );
                  }
                  return execute();
                };
              const value: unknown = Reflect.get(target, property, target);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          const adapter = { connect: async () => borrowed } as unknown as Pool;
          await runMigrations(adapter, { directory, schema });
          historyInitialized = true;
        }),
      down: async (steps) =>
        locked(async (client) => {
          const migrations = discoverMigrations(directory);
          const rows = await client.query<{ version: string; name: string; checksum: string }>(
            `SELECT version, name, checksum FROM "${schema}".schema_migrations ORDER BY version`,
          );
          if (
            rows.rows.length !== migrations.length ||
            rows.rows.some((row, i) => {
              const migration = migrations[i];
              return (
                migration === undefined ||
                row.version !== migration.version ||
                row.name !== migration.name ||
                row.checksum !== migration.checksum
              );
            })
          )
            throw new MigrationError('fixture migration history has pending migrations or drift');
          if (
            steps !== undefined &&
            (!Number.isInteger(steps) || steps < 1 || steps > migrations.length)
          )
            throw new MigrationError('invalid fixture rollback step count');
          const downs = migrations.map((migration) => ({
            migration,
            sql: readFileSync(
              join(directory, migration.name.replace(/\.sql$/, '.down.sql')),
              'utf8',
            ),
          }));
          // Refuse all data-bearing fixtures. Do not rely on estimated row counts.
          const tables = await client.query<{ name: string; forced: boolean }>(
            `SELECT c.relname AS name, c.relforcerowsecurity AS forced FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND c.relname <> 'schema_migrations'`,
            [schema],
          );
          await client.query('BEGIN');
          try {
            await client.query('SET LOCAL search_path TO pg_catalog, pg_temp');
            await client.query('SET LOCAL row_security = off');
            for (const table of tables.rows) {
              const name = `"${table.name.replaceAll('"', '""')}"`;
              await client.query(`LOCK TABLE "${schema}".${name} IN ACCESS EXCLUSIVE MODE`);
              // This is the fixture's migration owner, never an application role.
              // Inspect every row even with FORCE enabled. The change is inside
              // this locked transaction and restored before any down migration;
              // a failure rolls the flag back as well as the migration work.
              if (table.forced)
                await client.query(`ALTER TABLE "${schema}".${name} NO FORCE ROW LEVEL SECURITY`);
              const result = await client.query(`SELECT 1 FROM "${schema}".${name} LIMIT 1`);
              if (table.forced)
                await client.query(`ALTER TABLE "${schema}".${name} FORCE ROW LEVEL SECURITY`);
              if (result.rowCount !== 0)
                throw new MigrationError(`fixture table ${table.name} contains data`);
            }
            for (const { migration, sql } of downs.reverse().slice(0, steps ?? downs.length)) {
              await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
              await client.query('SET LOCAL client_encoding = UTF8');
              await client.query(atomicBlock(sql));
              await client.query('SET LOCAL search_path TO pg_catalog, pg_temp');
              await rejectLargeObjects(client);
              const deleted = await client.query(
                `DELETE FROM "${schema}".schema_migrations WHERE version = $1`,
                [migration.version],
              );
              if (deleted.rowCount !== 1)
                throw new MigrationError('fixture history bookkeeping failed');
            }
            await client.query('SET client_encoding TO UTF8');
            await client.query('SET search_path TO pg_catalog, pg_temp');
            await client.query('COMMIT');
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          }
        }),
      catalog: async () =>
        locked(async (client) => {
          await client.query('SET search_path TO pg_catalog, pg_temp');
          const extensions = await client.query(
            'SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE n.nspname = $1',
            [schema],
          );
          if (extensions.rowCount) throw new MigrationError('fixture owns an extension');
          const history = await client.query<{ present: boolean; valid: boolean }>(
            `WITH target AS (
               SELECT c.*, n.nspowner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = $1 AND c.relname = 'schema_migrations'
             )
             SELECT EXISTS (SELECT 1 FROM target) AS present,
               COALESCE((SELECT
                 c.relkind = 'r' AND c.relowner = c.nspowner AND c.relacl IS NULL AND c.reloptions IS NULL
                 AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity AND c.relpersistence = 'p'
                 AND c.relreplident = 'd' AND c.reloftype = 0 AND c.reltablespace = 0
                 AND c.relam = (SELECT oid FROM pg_am WHERE amname = 'heap')
                 AND obj_description(c.oid, 'pg_class') IS NULL
                 AND (SELECT t.typowner = c.relowner AND t.typacl IS NULL AND obj_description(t.oid, 'pg_type') IS NULL
                   AND arr.typowner = c.relowner AND arr.typacl IS NULL AND obj_description(arr.oid, 'pg_type') IS NULL
                   FROM pg_type t JOIN pg_type arr ON arr.oid = t.typarray WHERE t.typrelid = c.oid)
                 AND (SELECT reloptions IS NULL FROM pg_class WHERE oid = c.reltoastrelid)
                 AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND a.attisdropped)
                 AND (SELECT jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
                     pg_get_expr(d.adbin, d.adrelid), a.attidentity, a.attgenerated, CASE WHEN a.atttypid = 'text'::regtype THEN a.attcollation = 'pg_catalog.default'::regcollation ELSE a.attcollation = 0 END, a.attacl, a.attndims,
                     a.attstattarget, a.attstorage, a.attcompression, ${comparableAttoptions('a')}, a.attislocal, a.atthasmissing,
                     a.attmissingval::text, col_description(c.oid, a.attnum)) ORDER BY a.attnum)
                   FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                   WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) =
                   '[ ["version","text",true,null,"","",true,null,0,-1,"x","",null,true,false,null,null],
                      ["name","text",true,null,"","",true,null,0,-1,"x","",null,true,false,null,null],
                      ["checksum","text",true,null,"","",true,null,0,-1,"x","",null,true,false,null,null],
                      ["applied_at","timestamp with time zone",true,"now()","","",true,null,0,-1,"p","",null,true,false,null,null] ]'::jsonb
                 AND (SELECT count(*) = 1 AND bool_and(x.conname = 'schema_migrations_pkey'
                   AND pg_get_constraintdef(x.oid, true) = 'PRIMARY KEY (version)' AND NOT x.condeferrable
                   AND NOT x.condeferred AND x.convalidated AND obj_description(x.oid, 'pg_constraint') IS NULL)
                   FROM pg_constraint x WHERE x.conrelid = c.oid)
                 AND (SELECT count(*) = 1 AND bool_and(idx.relname = 'schema_migrations_pkey' AND i.indisprimary
                   AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive AND NOT i.indisclustered
                   AND NOT i.indisreplident AND idx.reloptions IS NULL AND idx.reltablespace = 0 AND idx.relowner = c.relowner
                   AND pg_get_indexdef(idx.oid) = format('CREATE UNIQUE INDEX schema_migrations_pkey ON %I.schema_migrations USING btree (version)', $1)
                   AND obj_description(idx.oid, 'pg_class') IS NULL AND i.indkey::text = '1'
                   AND NOT EXISTS (SELECT 1 FROM pg_attribute ia WHERE ia.attrelid = idx.oid AND ia.attnum > 0
                     AND (ia.attstattarget <> -1 OR ${comparableAttoptions('ia')} IS NOT NULL OR col_description(idx.oid, ia.attnum) IS NOT NULL)))
                   FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid WHERE i.indrelid = c.oid)
                 AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal)
                 AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
               FROM target c), false) AS valid`,
            [schema],
          );
          if (
            (historyInitialized && !history.rows[0]?.present) ||
            (history.rows[0]?.present && !history.rows[0]?.valid)
          )
            throw new MigrationError(
              'fixture migration history metadata differs from the runner definition',
            );
          const unsupported = await client.query<{ kind: string; name: string }>(
            `SELECT 'type' AS kind, t.typname AS name FROM pg_type t
             JOIN pg_namespace n ON n.oid = t.typnamespace
             WHERE n.nspname = $1 AND (t.typtype NOT IN ('c', 'b') OR (t.typtype = 'b' AND NOT EXISTS (SELECT 1 FROM pg_type elem WHERE elem.oid = t.typelem AND elem.typtype = 'c' AND elem.typarray = t.oid AND elem.typnamespace = n.oid)))
             UNION ALL
             SELECT 'aggregate', p.proname FROM pg_proc p
             JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = $1 AND p.prokind = 'a'
             UNION ALL
             SELECT 'relation', c.relname FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = $1 AND c.relkind NOT IN ('r','v','S','c','i')
             UNION ALL SELECT 'schema object', pg_describe_object(d.classid, d.objid, d.objsubid)
             FROM pg_depend d JOIN pg_namespace n ON n.oid = d.refobjid
             WHERE d.refclassid = 'pg_namespace'::regclass AND n.nspname = $1
               AND d.classid NOT IN ('pg_class'::regclass, 'pg_proc'::regclass, 'pg_type'::regclass)
             UNION ALL SELECT 'operator', x.oprname FROM pg_operator x JOIN pg_namespace n ON n.oid = x.oprnamespace WHERE n.nspname = $1
             UNION ALL SELECT 'collation', x.collname FROM pg_collation x JOIN pg_namespace n ON n.oid = x.collnamespace WHERE n.nspname = $1
             UNION ALL SELECT 'conversion', x.conname FROM pg_conversion x JOIN pg_namespace n ON n.oid = x.connamespace WHERE n.nspname = $1
             UNION ALL SELECT 'operator class', x.opcname FROM pg_opclass x JOIN pg_namespace n ON n.oid = x.opcnamespace WHERE n.nspname = $1
             UNION ALL SELECT 'operator family', x.opfname FROM pg_opfamily x JOIN pg_namespace n ON n.oid = x.opfnamespace WHERE n.nspname = $1
             UNION ALL SELECT 'text search config', x.cfgname FROM pg_ts_config x JOIN pg_namespace n ON n.oid = x.cfgnamespace WHERE n.nspname = $1
             UNION ALL SELECT 'text search dictionary', x.dictname FROM pg_ts_dict x JOIN pg_namespace n ON n.oid = x.dictnamespace WHERE n.nspname = $1
             UNION ALL SELECT 'text search parser', x.prsname FROM pg_ts_parser x JOIN pg_namespace n ON n.oid = x.prsnamespace WHERE n.nspname = $1
             UNION ALL SELECT 'text search template', x.tmplname FROM pg_ts_template x JOIN pg_namespace n ON n.oid = x.tmplnamespace WHERE n.nspname = $1
             UNION ALL SELECT 'window function', p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.prokind = 'w'
             UNION ALL SELECT 'SQL-standard routine body', p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.prosqlbody IS NOT NULL
             UNION ALL SELECT 'typed table', c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.reloftype <> 0
             UNION ALL SELECT 'extension dependency', pg_describe_object(d.classid, d.objid, d.objsubid) FROM pg_depend d WHERE d.deptype = 'x' AND ((d.classid = 'pg_proc'::regclass AND d.objid IN (SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1)) OR (d.classid = 'pg_class'::regclass AND d.objid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1)) OR (d.classid = 'pg_type'::regclass AND d.objid IN (SELECT t.oid FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = $1)) OR (d.classid = 'pg_trigger'::regclass AND d.objid IN (SELECT t.oid FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1)))
             UNION ALL SELECT 'inheritance', c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1
             UNION ALL SELECT 'rule', r.rulename FROM pg_rewrite r JOIN pg_class c ON c.oid = r.ev_class JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND NOT (c.relkind = 'v' AND r.rulename = '_RETURN')
             UNION ALL SELECT 'security label', l.objoid::text FROM pg_seclabel l WHERE
               (l.classoid = 'pg_namespace'::regclass AND l.objoid = (SELECT oid FROM pg_namespace WHERE nspname = $1)) OR
               (l.classoid = 'pg_class'::regclass AND l.objoid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1)) OR
               (l.classoid = 'pg_proc'::regclass AND l.objoid IN (SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1)) OR
               (l.classoid = 'pg_type'::regclass AND l.objoid IN (SELECT t.oid FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = $1))
             UNION ALL SELECT 'ambiguous relation name', c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND strpos(c.relname, '.') > 0
             UNION ALL SELECT 'ambiguous column name', a.attname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND a.attnum > 0 AND NOT a.attisdropped AND strpos(a.attname, '.') > 0
             UNION ALL SELECT 'ambiguous constraint name', x.conname FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND strpos(x.conname, '.') > 0
             UNION ALL SELECT 'ambiguous trigger name', t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND strpos(t.tgname, '.') > 0
             UNION ALL SELECT 'ambiguous policy name', p.polname FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND strpos(p.polname, '.') > 0
             UNION ALL SELECT 'ambiguous routine name', p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND (strpos(p.proname, '(') > 0 OR strpos(p.proname, ')') > 0)
             UNION ALL SELECT 'schema default privileges', n.nspname FROM pg_default_acl a JOIN pg_namespace n ON n.oid = a.defaclnamespace WHERE n.nspname = $1
             UNION ALL SELECT 'cast', format('%s -> %s', ca.castsource::regtype, ca.casttarget::regtype) FROM pg_cast ca JOIN pg_type src ON src.oid = ca.castsource JOIN pg_type dst ON dst.oid = ca.casttarget WHERE src.typnamespace = (SELECT oid FROM pg_namespace WHERE nspname = $1) OR dst.typnamespace = (SELECT oid FROM pg_namespace WHERE nspname = $1)
             UNION ALL SELECT 'type transform', t.typname FROM pg_transform tr JOIN pg_type t ON t.oid = tr.trftype JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = $1
             UNION ALL SELECT 'publication membership', c.relname FROM pg_publication_rel pr JOIN pg_class c ON c.oid = pr.prrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1
             UNION ALL SELECT 'publication schema membership', n.nspname FROM pg_publication_namespace pn JOIN pg_namespace n ON n.oid = pn.pnnspid WHERE n.nspname = $1
             ORDER BY 1, 2`,
            [schema],
          );
          if (unsupported.rows.length)
            throw new MigrationError(
              `unsupported fixture catalog objects: ${JSON.stringify(unsupported.rows)}`,
            );
          // Normalization below substitutes the random schema identifier. Reject cases
          // where that token occurs in user-authored SQL or comments: replacing it there
          // could erase meaningful changes rather than just schema qualification.
          const ambiguous = await client.query(
            `SELECT 1 FROM pg_roles WHERE strpos(rolname, $1) > 0
             UNION ALL SELECT 1 FROM pg_namespace n WHERE n.nspname <> $1 AND strpos(n.nspname, $1) > 0
             UNION ALL SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname <> $1 AND strpos(t.typname, $1) > 0
             UNION ALL SELECT 1 FROM pg_collation c WHERE strpos(c.collname, $1) > 0
             UNION ALL SELECT 1 FROM pg_tablespace t WHERE strpos(t.spcname, $1) > 0
             UNION ALL SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND (strpos(c.relname, $1) > 0 OR strpos(COALESCE(array_to_string(c.reloptions, ','), ''), $1) > 0)
             UNION ALL SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND (strpos(a.attname, $1) > 0 OR strpos(COALESCE(array_to_string(a.attoptions, ','), ''), $1) > 0 OR strpos(COALESCE(a.attmissingval::text, ''), $1) > 0)
             UNION ALL SELECT 1 FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND strpos(x.conname, $1) > 0
             UNION ALL SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND NOT t.tgisinternal AND strpos(t.tgname, $1) > 0
             UNION ALL SELECT 1 FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND strpos(p.polname, $1) > 0
             UNION ALL SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = $1 AND strpos(t.typname, $1) > 0
             UNION ALL SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = $1 AND (strpos(p.proname, $1) > 0 OR strpos(p.prosrc, $1) > 0 OR strpos(CASE WHEN n.nspname = $1 THEN COALESCE(ctr_catalog_helpers.pg_get_expr(p.proargdefaults, 0), '') ELSE '' END, $1) > 0 OR EXISTS (
               SELECT 1 FROM unnest(COALESCE(p.proconfig, ARRAY[]::text[])) AS setting
               WHERE strpos(setting, $1) > 0 AND setting NOT IN ('search_path=' || $1, 'search_path=' || $1 || ', public')))
             UNION ALL
             SELECT 1 FROM pg_attrdef d JOIN pg_class c ON c.oid = d.adrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = $1 AND strpos(CASE WHEN n.nspname = $1 THEN ctr_catalog_helpers.pg_get_expr(d.adbin, d.adrelid) ELSE '' END, $1) > 0
             UNION ALL
             SELECT 1 FROM pg_description d
             WHERE strpos(d.description, $1) > 0 AND (
               (d.classoid = 'pg_namespace'::regclass AND d.objoid = (SELECT oid FROM pg_namespace WHERE nspname = $1)) OR
               (d.classoid = 'pg_class'::regclass AND d.objoid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1)) OR
               (d.classoid = 'pg_proc'::regclass AND d.objoid IN (SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1)) OR
               (d.classoid = 'pg_type'::regclass AND d.objoid IN (SELECT t.oid FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = $1)) OR
               (d.classoid = 'pg_constraint'::regclass AND d.objoid IN (SELECT x.oid FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1)) OR
               (d.classoid = 'pg_trigger'::regclass AND d.objoid IN (SELECT t.oid FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1)) OR
               (d.classoid = 'pg_policy'::regclass AND d.objoid IN (SELECT p.oid FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1)) OR
               (d.classoid = 'pg_rewrite'::regclass AND d.objoid IN (SELECT r.oid FROM pg_rewrite r JOIN pg_class c ON c.oid = r.ev_class JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1)))
             UNION ALL
             SELECT 1 FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = $1 AND strpos(CASE WHEN n.nspname = $1 THEN ctr_catalog_helpers.pg_get_constraintdef(x.oid, true) ELSE '' END, $1) > 0
             UNION ALL
             SELECT 1 FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = $1 AND (strpos(CASE WHEN n.nspname = $1 THEN COALESCE(ctr_catalog_helpers.pg_get_expr(p.polqual, p.polrelid), '') ELSE '' END, $1) > 0 OR strpos(CASE WHEN n.nspname = $1 THEN COALESCE(ctr_catalog_helpers.pg_get_expr(p.polwithcheck, p.polrelid), '') ELSE '' END, $1) > 0)
             UNION ALL
             SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = $1 AND (strpos(encode(t.tgargs, 'escape'), $1) > 0 OR strpos(CASE WHEN n.nspname = $1 AND NOT t.tgisinternal THEN ctr_catalog_helpers.pg_get_triggerdef(t.oid, true) ELSE '' END, $1) > 0)
             UNION ALL
             SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = $1 AND (strpos(CASE WHEN n.nspname = $1 THEN COALESCE(ctr_catalog_helpers.pg_get_expr(i.indexprs, i.indrelid), '') ELSE '' END, $1) > 0 OR strpos(CASE WHEN n.nspname = $1 THEN COALESCE(ctr_catalog_helpers.pg_get_expr(i.indpred, i.indrelid), '') ELSE '' END, $1) > 0)
             UNION ALL
             SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind = 'v' AND strpos(CASE WHEN n.nspname = $1 AND c.relkind = 'v' THEN ctr_catalog_helpers.pg_get_viewdef(c.oid, true) ELSE '' END, $1) > 0
             LIMIT 1`,
            [schema],
          );
          if (ambiguous.rowCount)
            throw new MigrationError(
              'fixture schema identifier occurs in user-authored catalog text',
            );
          const result = await client.query<{ kind: string; name: string; definition: string }>(
            `
          SELECT 'relation' AS kind, c.relname::text AS name,
            json_build_array(c.relkind, pg_get_viewdef(c.oid, true), pg_get_userbyid(c.relowner), c.relacl, c.reloptions, c.relrowsecurity, c.relforcerowsecurity, c.relpersistence, c.relreplident, (SELECT spcname FROM pg_tablespace WHERE oid = c.reltablespace), (SELECT amname FROM pg_am WHERE oid = c.relam), (SELECT reloptions FROM pg_class WHERE oid = c.reltoastrelid), (SELECT obj_description(r.oid, 'pg_rewrite') FROM pg_rewrite r WHERE r.ev_class = c.oid AND r.rulename = '_RETURN'), obj_description(c.oid, 'pg_class'))::text AS definition
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relkind IN ('r','p','v','m','S') AND c.relname <> 'schema_migrations'
          UNION ALL
          SELECT 'column', c.relname || '.' || a.attname,
            json_build_array(row_number() OVER (PARTITION BY c.oid ORDER BY a.attnum), ctr_catalog_helpers.format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid), a.attidentity, a.attgenerated, CASE WHEN a.attcollation = 0 THEN NULL ELSE a.attcollation::regcollation::text END, a.attacl, a.attndims, a.attstattarget, a.attstorage, a.attcompression, ${comparableAttoptions('a')}, a.attislocal, a.atthasmissing, a.attmissingval::text, col_description(c.oid, a.attnum))::text
          FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
          WHERE n.nspname = $1 AND c.relkind NOT IN ('i','I') AND c.relname <> 'schema_migrations' AND a.attnum > 0 AND NOT a.attisdropped
          UNION ALL
          SELECT 'constraint', c.relname || '.' || x.conname, json_build_array(ctr_catalog_helpers.pg_get_constraintdef(x.oid, true), x.condeferrable, x.condeferred, x.convalidated, obj_description(x.oid, 'pg_constraint'))::text
          FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relname <> 'schema_migrations'
          UNION ALL
          SELECT 'index', c.relname, json_build_array(pg_get_indexdef(c.oid), i.indisvalid, i.indisready, i.indislive, i.indisreplident, i.indisclustered, c.reloptions, (SELECT spcname FROM pg_tablespace WHERE oid = c.reltablespace), obj_description(c.oid, 'pg_class'))::text
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          JOIN pg_index i ON i.indexrelid = c.oid JOIN pg_class t ON t.oid = i.indrelid
          WHERE n.nspname = $1 AND t.relname <> 'schema_migrations'
          UNION ALL
          SELECT 'index_column', c.relname || '.' || a.attnum::text,
            json_build_array(a.attname, ctr_catalog_helpers.format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attidentity, a.attgenerated, CASE WHEN a.attcollation = 0 THEN NULL ELSE a.attcollation::regcollation::text END, a.attacl, a.attndims, a.attstattarget, a.attstorage, a.attcompression, ${comparableAttoptions('a')}, a.attislocal, a.atthasmissing, a.attmissingval::text, a.atthasdef, col_description(c.oid, a.attnum))::text
          FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
          JOIN pg_index i ON i.indexrelid = c.oid JOIN pg_class t ON t.oid = i.indrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND t.relname <> 'schema_migrations' AND a.attnum > 0 AND NOT a.attisdropped
          UNION ALL
          SELECT 'function', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', json_build_array(pg_get_functiondef(p.oid), pg_get_userbyid(p.proowner), p.proacl, obj_description(p.oid, 'pg_proc'))::text
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.prokind <> 'a'
            AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
          UNION ALL
          SELECT 'trigger', c.relname || '.' || t.tgname, json_build_array(ctr_catalog_helpers.pg_get_triggerdef(t.oid, true), t.tgenabled, obj_description(t.oid, 'pg_trigger'))::text
          FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND NOT t.tgisinternal
          UNION ALL
          SELECT 'internal_trigger', json_build_array(c.relname, con.conname, t.tgtype, t.tgfoid::regprocedure::text)::text,
            json_build_array(t.tgenabled, t.tgdeferrable, t.tginitdeferred, t.tgfoid::regprocedure::text, encode(t.tgargs, 'escape'), obj_description(t.oid, 'pg_trigger'))::text
          FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          LEFT JOIN pg_constraint con ON con.oid = t.tgconstraint
          WHERE n.nspname = $1 AND t.tgisinternal
          UNION ALL
          SELECT 'schema', n.nspname, json_build_array(pg_get_userbyid(n.nspowner), n.nspacl, obj_description(n.oid, 'pg_namespace'))::text
          FROM pg_namespace n WHERE n.nspname = $1
          UNION ALL
          SELECT 'sequence', c.relname, json_build_array(s.seqtypid::regtype::text, s.seqstart, s.seqincrement, s.seqmax, s.seqmin, s.seqcache, s.seqcycle,
            (SELECT format('%I.%I.%I', owner_nsp.nspname, owner.relname, a.attname) FROM pg_depend d
              JOIN pg_class owner ON owner.oid = d.refobjid JOIN pg_namespace owner_nsp ON owner_nsp.oid = owner.relnamespace JOIN pg_attribute a ON a.attrelid = owner.oid AND a.attnum = d.refobjsubid
              WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i') LIMIT 1))::text
          FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1
          UNION ALL
          SELECT 'policy', c.relname || '.' || pol.polname,
            json_build_array(pol.polcmd, pol.polpermissive, ARRAY(SELECT CASE WHEN role_oid = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(role_oid) END FROM unnest(pol.polroles) AS role_oid ORDER BY 1),
              pg_get_expr(pol.polqual, pol.polrelid), pg_get_expr(pol.polwithcheck, pol.polrelid), obj_description(pol.oid, 'pg_policy'))::text
          FROM pg_policy pol JOIN pg_class c ON c.oid = pol.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1
          UNION ALL
          SELECT 'composite_type', t.typname, json_build_array(pg_get_userbyid(t.typowner), t.typacl, obj_description(t.oid, 'pg_type'))::text
          FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace JOIN pg_class c ON c.oid = t.typrelid
          WHERE n.nspname = $1 AND c.relkind IN ('r','v','c') AND c.relname <> 'schema_migrations'
          UNION ALL
          SELECT 'array_type', t.typname, json_build_array(elem.typname, pg_get_userbyid(t.typowner), t.typacl, obj_description(t.oid, 'pg_type'))::text
          FROM pg_type t JOIN pg_type elem ON elem.oid = t.typelem JOIN pg_namespace n ON n.oid = t.typnamespace
          LEFT JOIN pg_class c ON c.oid = elem.typrelid
          WHERE n.nspname = $1 AND t.typtype = 'b' AND elem.typtype = 'c' AND COALESCE(c.relname, '') <> 'schema_migrations'
          ORDER BY 1, 2, 3`,
            [schema],
          );
          const raw = JSON.stringify(result.rows);
          if (raw.includes('<fixture_schema>'))
            throw new MigrationError('reserved fixture schema placeholder occurs in catalog text');
          return raw.replaceAll(schema, '<fixture_schema>');
        }),
    });
  } catch (error) {
    callbackFailed = true;
    callbackError = error;
    throw error;
  } finally {
    diagnostics?.mark('callback-complete');
    diagnostics?.mark('cleanup-start');
    try {
      await finishFixture(
        callbackFailed,
        callbackError,
        () => cleanupFixture(admin, schema),
        () => (diagnostics ? diagnostics.close(() => cluster.close()) : cluster.close()),
      );
    } finally {
      diagnostics?.mark('cleanup-settled');
    }
  }
}

export async function finishFixture(
  callbackFailed: boolean,
  callbackError: unknown,
  cleanup: () => Promise<void>,
  close: () => Promise<void>,
): Promise<void> {
  const failures: unknown[] = [];
  try {
    await cleanup();
  } catch (error) {
    failures.push(error);
  }
  try {
    await close();
  } catch (error) {
    failures.push(error);
  }
  if (failures.length && callbackFailed) failures.unshift(callbackError);
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, 'fixture callback and cleanup failed');
}

async function cleanupFixture(pool: Pool, schema: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("SET lock_timeout = '1s'");
    const owned = await client.query<{ name: string }>(
      'SELECT extname AS name FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace WHERE n.nspname = $1',
      [schema],
    );
    const extension = owned.rows[0]?.name;
    if (extension !== undefined) {
      throw new MigrationError(`fixture owns extension ${extension}; refusing cleanup`);
    }
    await client.query(`DROP SCHEMA "${schema}" CASCADE`);
  } finally {
    client.release(true);
  }
}
