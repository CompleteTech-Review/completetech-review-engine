import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';

const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;
export const MIGRATION_LOCK = 8_675_309;

export interface Migration {
  readonly version: string;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

export interface RunMigrationsOptions {
  readonly directory: string;
  /** Schema to migrate. Generated test schemas use a random name; production uses public. */
  readonly schema?: string;
}

export interface RunMigrationsResult {
  readonly applied: readonly string[];
}

export class MigrationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'MigrationError';
  }
}

export function discoverMigrations(directory: string): Migration[] {
  const files = readdirSync(directory)
    .filter((file) => FILE_PATTERN.test(file))
    .sort();
  if (files.length === 0) {
    throw new MigrationError(`no migration files found in ${directory}`);
  }

  const versions = new Set<string>();
  return files.map((file) => {
    const match = FILE_PATTERN.exec(file);
    if (match === null) {
      throw new MigrationError(`invalid migration filename ${file}`);
    }
    const version = match[1] ?? '';
    if (versions.has(version)) {
      throw new MigrationError(`duplicate migration version ${version}`);
    }
    versions.add(version);
    const sql = readFileSync(join(directory, file), 'utf8');
    return {
      version,
      name: file,
      sql,
      checksum: createHash('sha256').update(sql).digest('hex'),
    };
  });
}

/**
 * Apply pending SQL migrations in version order.
 *
 * A session advisory lock serializes concurrent runners, each migration runs in its
 * own transaction, and an already-applied migration whose checksum changed is a hard
 * error. The `schema_migrations` table lives inside the target schema.
 */
export async function runMigrations(
  pool: Pool,
  options: RunMigrationsOptions,
): Promise<RunMigrationsResult> {
  const schema = options.schema ?? 'public';
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) {
    throw new MigrationError(`invalid schema name ${schema}`);
  }

  const migrations = discoverMigrations(options.directory);
  const client = await pool.connect();
  let locked = false;
  let originalSearchPath: string | undefined;
  try {
    const setting = await client.query<{ search_path: string }>('SHOW search_path');
    originalSearchPath = setting.rows[0]?.search_path;
    const schemaRow = await client.query<{ exists: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $1) AS exists',
      [schema],
    );
    if (schemaRow.rows[0]?.exists !== true) {
      throw new MigrationError(`schema ${schema} does not exist`);
    }
    await client.query(`SET search_path TO "${schema}", public`);
    await client.query('SELECT pg_advisory_lock($1::bigint)', [MIGRATION_LOCK]);
    locked = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        name text NOT NULL,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const appliedRows = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM schema_migrations',
    );
    const applied = new Map(appliedRows.rows.map((row) => [row.version, row.checksum]));
    const newlyApplied: string[] = [];

    for (const migration of migrations) {
      const priorChecksum = applied.get(migration.version);
      if (priorChecksum !== undefined) {
        if (priorChecksum !== migration.checksum) {
          throw new MigrationError(
            `migration ${migration.version} (${migration.name}) changed after it was applied`,
          );
        }
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query(
          'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
          [migration.version, migration.name, migration.checksum],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw new MigrationError(
          `migration ${migration.version} (${migration.name}) failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { cause: error },
        );
      }
      newlyApplied.push(migration.version);
    }

    return { applied: newlyApplied };
  } finally {
    if (locked) {
      await client.query('SELECT pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK]).catch(() => {
        // The connection may already be gone; the lock is released with the session.
      });
    }
    try {
      if (originalSearchPath !== undefined) {
        await client.query("SELECT set_config('search_path', $1, false)", [originalSearchPath]);
      }
      client.release();
    } catch {
      client.release(true);
    }
  }
}
