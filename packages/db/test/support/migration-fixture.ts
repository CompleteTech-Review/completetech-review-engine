import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool, PoolClient } from 'pg';
import {
  discoverMigrations,
  MigrationError,
  MIGRATION_LOCK,
  runMigrations,
} from '../../src/migrations.js';

// This helper belongs to tests, not the production migration API. Its target is
// created here and never supplied by the caller. SQL files are trusted test input.
export async function withMigrationFixture<T>(
  pool: Pool,
  directory: string,
  use: (fixture: {
    schema: string;
    up: () => Promise<void>;
    down: (steps?: number) => Promise<void>;
    catalog: () => Promise<string>;
  }) => Promise<T>,
): Promise<T> {
  const schema = `ctr_fixture_${randomBytes(16).toString('hex')}`;
  await pool.query(`CREATE SCHEMA "${schema}"`);
  const locked = async <R>(
    fn: (client: PoolClient, invalidate: () => void) => Promise<R>,
  ): Promise<R> => {
    const client = await pool.connect();
    let acquired = false;
    let originalSearchPath: string | undefined;
    let discard = false;
    try {
      originalSearchPath = (await client.query<{ search_path: string }>('SHOW search_path')).rows[0]
        ?.search_path;
      await client.query('SELECT pg_advisory_lock($1::bigint)', [MIGRATION_LOCK]);
      acquired = true;
      await client.query(`SET search_path TO "${schema}", public`);
      return await fn(client, () => {
        discard = true;
      });
    } finally {
      try {
        if (originalSearchPath !== undefined)
          await client.query("SELECT set_config('search_path', $1, false)", [originalSearchPath]);
        if (acquired) await client.query('SELECT pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK]);
        client.release(discard);
      } catch {
        // Discard a connection whose session could not be reset or unlocked.
        client.release(true);
      }
    }
  };
  let callbackError: unknown;
  let callbackFailed = false;
  try {
    return await use({
      schema,
      up: async () =>
        locked(async (client, invalidate) => {
          // Extensions are database-wide and must already exist outside the fixture.
          for (const migration of discoverMigrations(directory)) {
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
          const borrowed = new Proxy(client, {
            get(target, property) {
              if (property === 'release')
                return (destroy?: boolean) => {
                  if (destroy) invalidate();
                };
              const value: unknown = Reflect.get(target, property, target);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          const adapter = { connect: async () => borrowed } as unknown as Pool;
          await runMigrations(adapter, { directory, schema });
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
          const tables = await client.query<{ name: string }>(
            `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND c.relname <> 'schema_migrations'`,
            [schema],
          );
          await client.query('BEGIN');
          try {
            await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
            await client.query('SET LOCAL row_security = off');
            for (const table of tables.rows) {
              const name = `"${table.name.replaceAll('"', '""')}"`;
              await client.query(`LOCK TABLE "${schema}".${name} IN ACCESS EXCLUSIVE MODE`);
              const result = await client.query(`SELECT 1 FROM "${schema}".${name} LIMIT 1`);
              if (result.rowCount !== 0)
                throw new MigrationError(`fixture table ${table.name} contains data`);
            }
            for (const { migration, sql } of downs.reverse().slice(0, steps ?? downs.length)) {
              await client.query(sql);
              await client.query(`DELETE FROM "${schema}".schema_migrations WHERE version = $1`, [
                migration.version,
              ]);
            }
            await client.query('COMMIT');
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          }
        }),
      catalog: async () =>
        locked(async (client) => {
          const extensions = await client.query(
            'SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE n.nspname = $1',
            [schema],
          );
          if (extensions.rowCount) throw new MigrationError('fixture owns an extension');
          const result = await client.query<{ kind: string; name: string; definition: string }>(
            `
          SELECT 'relation' AS kind, c.relname AS name,
            c.relkind::text || ':' || COALESCE(pg_get_viewdef(c.oid, true), '') AS definition
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relkind IN ('r','p','v','m','S') AND c.relname <> 'schema_migrations'
          UNION ALL
          SELECT 'column', c.relname || '.' || a.attname,
            json_build_array(row_number() OVER (PARTITION BY c.oid ORDER BY a.attnum), format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid), a.attidentity, a.attgenerated, CASE WHEN a.attcollation = 0 THEN NULL ELSE a.attcollation::regcollation::text END)::text
          FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
          WHERE n.nspname = $1 AND c.relkind NOT IN ('i','I') AND c.relname <> 'schema_migrations' AND a.attnum > 0 AND NOT a.attisdropped
          UNION ALL
          SELECT 'constraint', c.relname || '.' || x.conname, json_build_array(pg_get_constraintdef(x.oid, true), x.condeferrable, x.condeferred, x.convalidated)::text
          FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relname <> 'schema_migrations'
          UNION ALL
          SELECT 'index', c.relname, pg_get_indexdef(c.oid)
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          JOIN pg_index i ON i.indexrelid = c.oid JOIN pg_class t ON t.oid = i.indrelid
          WHERE n.nspname = $1 AND t.relname <> 'schema_migrations'
          UNION ALL
          SELECT 'function', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_functiondef(p.oid)
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.prokind <> 'a'
            AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
          UNION ALL
          SELECT 'trigger', c.relname || '.' || t.tgname, json_build_array(pg_get_triggerdef(t.oid, true), t.tgenabled)::text
          FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND NOT t.tgisinternal
          ORDER BY 1, 2, 3`,
            [schema],
          );
          return JSON.stringify(result.rows).replaceAll(schema, '<fixture_schema>');
        }),
    });
  } catch (error) {
    callbackFailed = true;
    callbackError = error;
    throw error;
  } finally {
    await cleanupFixture(pool, schema).catch((error: unknown) => {
      if (callbackFailed)
        throw new AggregateError([callbackError, error], 'fixture callback and cleanup failed');
      throw error;
    });
  }
}

async function cleanupFixture(pool: Pool, schema: string): Promise<void> {
  const owned = await pool.query<{ name: string }>(
    'SELECT extname AS name FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE n.nspname = $1',
    [schema],
  );
  const extension = owned.rows[0]?.name;
  if (extension !== undefined) {
    throw new MigrationError(`fixture owns extension ${extension}; refusing cleanup`);
  }
  await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
}
