import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { checkBaseline } from './support/catalog-baseline.js';
import { withMigrationFixture } from './support/migration-fixture.js';

const connectionString = process.env['DATABASE_URL'];
const command = fileURLToPath(new URL('./support/catalog-baseline.ts', import.meta.url));
const source = fileURLToPath(new URL('../migrations/', import.meta.url));
const committed = fileURLToPath(new URL('./fixtures/migration-catalog-pg16.json', import.meta.url));

it('requires a database URL for the actual CI check', () => {
  const env = { ...process.env };
  delete env['DATABASE_URL'];
  const result = spawnSync(process.execPath, ['--import', 'tsx', command, '--check'], {
    env,
    encoding: 'utf8',
  });
  expect(result.status).not.toBe(0);
  expect(result.error).toBeUndefined();
  expect(result.stderr).toContain('DATABASE_URL is required');
});

it('rejects missing, altered and stale baseline files', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ctr-baseline-check-'));
  const file = join(directory, 'expected.json');
  const original = '{"migrations":[{"checksum":"original"}],"catalog":[]}\n';
  try {
    expect(() => checkBaseline(original, file)).toThrow();
    writeFileSync(file, original);
    expect(() => checkBaseline(original, file)).not.toThrow();
    expect(() => checkBaseline(original.replace('original', 'changed'), file)).toThrow('differs');
    expect(() => checkBaseline(original + ' ', file)).toThrow('differs');
    writeFileSync(file, original.replace('original', 'stale'));
    expect(() => checkBaseline(original, file)).toThrow('differs');
    const secret = 'sensitive_sql_and_object_name';
    const expected = JSON.stringify({
      catalog: [{ kind: 'function', name: secret, definition: 'before' }],
    });
    const actual = JSON.stringify({
      catalog: [{ kind: 'function', name: secret, definition: 'after' }],
    });
    writeFileSync(file, expected);
    try {
      checkBaseline(actual, file);
      throw new Error('expected mismatch');
    } catch (error) {
      expect(String(error)).toMatch(/catalog entry 1 .*key sha256:/);
      expect(String(error)).not.toContain(secret);
      expect(String(error)).not.toContain('before');
      expect(String(error)).not.toContain('after');
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe.skipIf(!connectionString)('catalog baseline command', () => {
  it('runs the actual CI check, or rejects the wrong PostgreSQL major', async () => {
    const pool = new Pool({ connectionString });
    try {
      const version = await pool.query<{ server_version_num: string }>('SHOW server_version_num');
      const result = spawnSync(process.execPath, ['--import', 'tsx', command, '--check'], {
        encoding: 'utf8',
      });
      if (
        Number(version.rows[0]?.server_version_num) >= 160000 &&
        Number(version.rows[0]?.server_version_num) < 170000
      ) {
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('Migration catalog matches committed baseline');
      } else {
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('catalog baseline requires PostgreSQL 16');
      }
    } finally {
      await pool.end();
    }
  });

  it('rejects an altered committed artifact through the actual CI command', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-baseline-altered-'));
    const altered = join(directory, 'altered.json');
    try {
      writeFileSync(altered, `${readFileSync(committed, 'utf8')} `);
      const version = await pool.query<{ server_version_num: string }>('SHOW server_version_num');
      const result = spawnSync(
        process.execPath,
        ['--import', 'tsx', command, '--check', source, altered],
        { encoding: 'utf8' },
      );
      expect(result.status).not.toBe(0);
      if (
        Number(version.rows[0]?.server_version_num) >= 160000 &&
        Number(version.rows[0]?.server_version_num) < 170000
      )
        expect(result.stderr).toContain('migration catalog differs');
      else expect(result.stderr).toContain('catalog baseline requires PostgreSQL 16');
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('rejects missing and stale files before applying changed migration SQL', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-baseline-cli-'));
    const copy = join(directory, 'migrations');
    const baseline = join(directory, 'baseline.json');
    const escaped = `ctr_preflight_${randomBytes(12).toString('hex')}`;
    const invoke = () =>
      spawnSync(process.execPath, ['--import', 'tsx', command, '--check', copy, baseline], {
        encoding: 'utf8',
      });
    try {
      cpSync(source, copy, { recursive: true });
      const missing = invoke();
      expect(missing.status).not.toBe(0);
      expect(missing.stderr).toContain('ENOENT');
      copyFileSync(committed, baseline);
      const migration = join(copy, '0020_role_model.sql');
      writeFileSync(migration, `${readFileSync(migration, 'utf8')}\nCREATE SCHEMA "${escaped}";\n`);
      const preflight = spawnSync(
        process.execPath,
        ['--import', 'tsx', command, '--inventory', copy, baseline],
        { encoding: 'utf8' },
      );
      expect(preflight.status).not.toBe(0);
      expect(preflight.stderr).toContain('migration inventory');
      const stale = invoke();
      expect(stale.status).not.toBe(0);
      expect(stale.stderr).toContain('migration inventory');
      const found = await pool.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [escaped]);
      expect(found.rowCount).toBe(0);
    } finally {
      await pool.query(`DROP SCHEMA IF EXISTS "${escaped}"`);
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('rejects unsupported objects through the actual CI command', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-baseline-unsupported-'));
    const copy = join(directory, 'migrations');
    const baseline = join(directory, 'baseline.json');
    try {
      const version = await pool.query<{ server_version_num: string }>('SHOW server_version_num');
      cpSync(source, copy, { recursive: true });
      const migration = join(copy, '0020_role_model.sql');
      const sql = `${readFileSync(migration, 'utf8')}\nCREATE DOMAIN unsupported_review_probe AS integer;\n`;
      writeFileSync(migration, sql);
      const expected = JSON.parse(readFileSync(committed, 'utf8')) as {
        migrations: { name: string; checksum: string }[];
      };
      const entry = expected.migrations.find((item) => item.name === '0020_role_model.sql');
      if (!entry) throw new Error('expected migration missing');
      entry.checksum = createHash('sha256').update(sql).digest('hex');
      writeFileSync(baseline, JSON.stringify(expected));
      const result = spawnSync(
        process.execPath,
        ['--import', 'tsx', command, '--check', copy, baseline],
        { encoding: 'utf8' },
      );
      expect(result.status).not.toBe(0);
      if (
        Number(version.rows[0]?.server_version_num) >= 160000 &&
        Number(version.rows[0]?.server_version_num) < 170000
      )
        expect(result.stderr).toContain('unsupported fixture catalog objects');
      else expect(result.stderr).toContain('catalog baseline requires PostgreSQL 16');
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });

  it('succeeds on clean state and exits nonzero for actual database drift', async () => {
    const pool = new Pool({ connectionString });
    const directory = mkdtempSync(join(tmpdir(), 'ctr-baseline-drift-'));
    const expected = join(directory, 'expected.json');
    const actual = join(directory, 'actual.json');
    writeFileSync(join(directory, '0001_item.sql'), 'CREATE TABLE item (id integer);');
    writeFileSync(join(directory, '0001_item.down.sql'), 'DROP TABLE item;');
    const compare = () =>
      execFileSync(process.execPath, ['--import', 'tsx', command, '--compare', actual, expected], {
        stdio: 'pipe',
      });
    try {
      await withMigrationFixture(pool, directory, async (fixture) => {
        const pool = fixture.pool;
        await fixture.up();
        const clean = await fixture.catalog();
        writeFileSync(expected, clean);
        writeFileSync(actual, clean);
        expect(() => compare()).not.toThrow();
        await pool.query(`CREATE INDEX item_drift ON "${fixture.schema}".item (id)`);
        writeFileSync(actual, await fixture.catalog());
        expect(() => compare()).toThrow();
        await pool.query(`DROP INDEX "${fixture.schema}".item_drift`);
        writeFileSync(actual, await fixture.catalog());
        expect(() => compare()).not.toThrow();
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await pool.end();
    }
  });
});
