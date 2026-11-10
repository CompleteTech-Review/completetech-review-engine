import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/index.js';

// Process-level tests: each case runs the real CLI entry point and inspects the exit code and
// both output streams. Nothing here is mocked, and the connection-string secret must never
// appear in either stream.
const connectionString = process.env['DATABASE_URL'];
const hasDatabase = typeof connectionString === 'string' && connectionString.length > 0;
const databaseTestsRequired = Boolean(process.env['DB_TESTS_REQUIRED']);
const packageDirectory = fileURLToPath(new URL('..', import.meta.url));
const migrationsDirectory = fileURLToPath(new URL('../migrations', import.meta.url));
const cli = join(packageDirectory, 'src', 'load-billing-fixtures.ts');
const SECRET = 'cli-secret-marker-do-not-print';

if (databaseTestsRequired && !hasDatabase) {
  throw new Error(
    'DB_TESTS_REQUIRED is set but DATABASE_URL is missing: billing fixture CLI tests must not be skipped',
  );
}

function runCli(args: readonly string[], env: Record<string, string>): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, ['--import', 'tsx', cli, ...args], {
    cwd: packageDirectory,
    // Pass only what the case names. An inherited DATABASE_URL or NODE_ENV would change the case.
    env: { PATH: process.env['PATH'] ?? '', ...env },
    encoding: 'utf8',
    timeout: 180_000,
  });
}

function output(result: SpawnSyncReturns<string>): string {
  return `${result.stdout}\n${result.stderr}`;
}

describe('billing fixture CLI refusals (no database needed)', () => {
  it('exits 1 without --target and says which option is missing', () => {
    const result = runCli([], { DATABASE_URL: `postgres://ctr:${SECRET}@localhost:5432/ctr` });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--target is required/);
    expect(output(result)).not.toContain(SECRET);
  });

  it('exits 1 for an unknown target without echoing the value', () => {
    const result = runCli(['--target', 'production'], {
      DATABASE_URL: `postgres://ctr:${SECRET}@localhost:5432/ctr`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/expected one of: development, ci/);
    expect(result.stderr).not.toContain('production');
  });

  it('exits 1 for a remote database and prints neither its host nor its password', () => {
    const result = runCli(['--target', 'ci'], {
      DATABASE_URL: `postgres://ctr:${SECRET}@db.example.com:5432/ctr`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/loopback PostgreSQL database; refusing this target/);
    expect(output(result)).not.toContain(SECRET);
    expect(output(result)).not.toContain('db.example.com');
  });

  it('exits 1 under NODE_ENV=production even for a local database', () => {
    const result = runCli(['--target', 'ci'], {
      DATABASE_URL: `postgres://ctr:${SECRET}@localhost:5432/ctr`,
      NODE_ENV: 'production',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/NODE_ENV is production/);
    expect(output(result)).not.toContain(SECRET);
  });

  it('exits 1 for a URL the driver would rewrite, before any connection is attempted', () => {
    // Without the refusal, the driver would connect to db.example.com although the hostname is
    // local-looking. The refusal names the cause and never prints the URL.
    const result = runCli(['--target', 'ci'], {
      DATABASE_URL: `postgres://ctr:${SECRET}@db.example.com/ctr?h%6Fst=localhost&application_name=a b`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/refused as ambiguous/);
    expect(output(result)).not.toContain(SECRET);
    expect(output(result)).not.toContain('db.example.com');
  });

  it('exits 1 for a malformed URL without echoing it', () => {
    const result = runCli(['--target', 'ci'], { DATABASE_URL: `not-a-url-${SECRET}` });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/not a valid PostgreSQL connection URL/);
    expect(output(result)).not.toContain(SECRET);
  });

  it('exits 1 when the database refuses the connection, without printing the password', async () => {
    // Reserve a loopback port and release it: nothing listens there when the CLI connects.
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        const bound = typeof address === 'object' && address !== null ? address.port : 0;
        server.close(() => resolve(bound));
      });
    });
    const result = runCli(['--target', 'ci'], {
      DATABASE_URL: `postgres://ctr:${SECRET}@127.0.0.1:${port}/ctr`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    expect(output(result)).not.toContain(SECRET);
  });
});

describe.skipIf(!hasDatabase)('billing fixture CLI against PostgreSQL', () => {
  let pool: Pool;
  const schemas: string[] = [];

  beforeAll(() => {
    pool = new Pool({ connectionString, max: 1 });
  });

  afterAll(async () => {
    for (const schema of schemas) {
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    }
    await pool.end();
  });

  async function migratedSchema(): Promise<string> {
    const schema = `cli_${randomBytes(8).toString('hex')}`;
    schemas.push(schema);
    await pool.query(`CREATE SCHEMA "${schema}"`);
    await runMigrations(pool, { directory: migrationsDirectory, schema });
    return schema;
  }

  it('proves insertion on the first load and idempotence on the second', async () => {
    const schema = await migratedSchema();
    const env = { DATABASE_URL: connectionString ?? '' };

    const first = runCli(['--target', 'ci', '--schema', schema], env);
    expect(first.status, output(first)).toBe(0);
    expect(first.stdout).toMatch(
      new RegExp(
        `billing fixtures loaded in schema ${schema} \\(ci target\\): [1-9]\\d* row\\(s\\) inserted`,
      ),
    );
    expect(output(first)).not.toContain(connectionString ?? '');

    const second = runCli(['--target', 'ci', '--schema', schema], env);
    expect(second.status, output(second)).toBe(0);
    expect(second.stdout).toMatch(
      new RegExp(
        `billing fixtures already present in schema ${schema} \\(ci target\\): 0 row\\(s\\) inserted`,
      ),
    );
  });

  it('exits 1 for an unmigrated schema and names the missing tables', async () => {
    const schema = `cli_empty_${randomBytes(4).toString('hex')}`;
    schemas.push(schema);
    await pool.query(`CREATE SCHEMA "${schema}"`);
    const result = runCli(['--target', 'development', '--schema', schema], {
      DATABASE_URL: connectionString ?? '',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/is not migrated: missing/);
  });
});
