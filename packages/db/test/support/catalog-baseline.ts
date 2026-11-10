import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { format } from 'prettier';
import { discoverMigrations } from '../../src/migrations.js';
import { withMigrationFixture } from './migration-fixture.js';

const source = fileURLToPath(new URL('../../migrations/', import.meta.url));
const baseline = fileURLToPath(new URL('../fixtures/migration-catalog-pg16.json', import.meta.url));

export function checkBaseline(actual: string, filename: string): void {
  const expected = readFileSync(filename, 'utf8');
  if (actual !== expected) throw new Error(`migration catalog differs from ${filename}`);
}

export async function captureBaseline(pool: Pool, directory = source): Promise<string> {
  const version = await pool.query<{ server_version_num: string }>('SHOW server_version_num');
  const major = Math.floor(Number(version.rows[0]?.server_version_num) / 10000);
  if (major !== 16) throw new Error(`catalog baseline requires PostgreSQL 16; got ${major}`);
  const migrations = discoverMigrations(directory).map(({ version, name, checksum }) => ({
    version,
    name,
    checksum,
  }));
  return withMigrationFixture(pool, directory, async (fixture) => {
    await fixture.up();
    const records = JSON.parse(await fixture.catalog()) as {
      kind: string;
      name: string;
      definition: string;
    }[];
    const catalog = records.map(({ definition, ...record }) => ({
      ...record,
      definition: JSON.parse(definition) as unknown,
    }));
    return format(JSON.stringify({ postgresMajor: major, migrations, catalog }, null, 2), {
      parser: 'json',
      printWidth: 100,
    });
  });
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode === '--compare') {
    const actualFile = process.argv[3];
    const expectedFile = process.argv[4];
    if (!actualFile || !expectedFile)
      throw new Error('--compare requires actual and expected files');
    checkBaseline(readFileSync(actualFile, 'utf8'), expectedFile);
    return;
  }
  if (mode !== '--print' && mode !== '--check') throw new Error('expected --print or --check');
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const pool = new Pool({ connectionString });
  try {
    const actual = await captureBaseline(pool);
    if (mode === '--print') process.stdout.write(actual);
    else {
      checkBaseline(actual, baseline);
      process.stdout.write('Migration catalog matches committed baseline.\n');
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 1;
  });
}
