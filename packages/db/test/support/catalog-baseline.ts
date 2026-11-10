import { createHash } from 'node:crypto';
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
  if (actual === expected) return;
  // Report only a bounded location and a one-way key digest, never SQL or names.
  let location = 'baseline formatting or metadata';
  try {
    const a = JSON.parse(actual) as {
      migrations?: unknown[];
      catalog?: { kind?: unknown; name?: unknown }[];
    };
    const b = JSON.parse(expected) as typeof a;
    for (const section of ['migrations', 'catalog'] as const) {
      const left = a[section] ?? [];
      const right = b[section] ?? [];
      const index = Array.from({ length: Math.max(left.length, right.length) }, (_, i) => i).find(
        (i) => JSON.stringify(left[i]) !== JSON.stringify(right[i]),
      );
      if (index !== undefined) {
        location = `${section} entry ${index + 1}`;
        if (section === 'catalog') {
          const entry = (a.catalog?.[index] ?? b.catalog?.[index]) as
            { kind?: unknown; name?: unknown } | undefined;
          const key = JSON.stringify([entry?.kind, entry?.name]);
          location += ` (key sha256:${createHash('sha256').update(key).digest('hex').slice(0, 12)})`;
        }
        break;
      }
    }
  } catch {
    location = 'unparseable baseline or catalog';
  }
  throw new Error(`migration catalog differs: ${location}`);
}

export function checkMigrationInventory(directory: string, filename: string): void {
  const contents = readFileSync(filename, 'utf8');
  let expected: { migrations?: unknown };
  try {
    expected = JSON.parse(contents) as { migrations?: unknown };
  } catch {
    throw new Error('migration catalog baseline is not valid JSON');
  }
  const actual = discoverMigrations(directory).map(({ version, name, checksum }) => ({
    version,
    name,
    checksum,
  }));
  if (JSON.stringify(actual) !== JSON.stringify(expected.migrations)) {
    const prior = Array.isArray(expected.migrations) ? expected.migrations : [];
    const index = Array.from({ length: Math.max(actual.length, prior.length) }, (_, i) => i).find(
      (i) => JSON.stringify(actual[i]) !== JSON.stringify(prior[i]),
    );
    const version = index === undefined ? undefined : actual[index]?.version;
    const detail =
      index === undefined
        ? ''
        : ` entry ${index + 1}${version && /^\d{4}$/.test(version) ? ` (version ${version})` : ''}`;
    throw new Error(`migration catalog differs: migration inventory${detail}`);
  }
}

export async function captureBaseline(pool: Pool, directory = source): Promise<string> {
  const migrations = discoverMigrations(directory).map(({ version, name, checksum }) => ({
    version,
    name,
    checksum,
  }));
  return withMigrationFixture(pool, directory, async (fixture) => {
    const version = await fixture.pool.query<{ server_version_num: string }>(
      'SHOW server_version_num',
    );
    const major = Math.floor(Number(version.rows[0]?.server_version_num) / 10000);
    if (major !== 16) throw new Error(`catalog baseline requires PostgreSQL 16; got ${major}`);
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
  if (mode === '--inventory') {
    checkMigrationInventory(
      process.argv[3] ? resolve(process.argv[3]) : source,
      process.argv[4] ? resolve(process.argv[4]) : baseline,
    );
    process.stdout.write('Migration inventory matches committed baseline.\n');
    return;
  }
  if (mode !== '--print' && mode !== '--check')
    throw new Error('expected --print, --check or --inventory');
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const pool = new Pool({ connectionString });
  try {
    const directory = mode === '--check' && process.argv[3] ? resolve(process.argv[3]) : source;
    const expected = mode === '--check' && process.argv[4] ? resolve(process.argv[4]) : baseline;
    if (mode === '--check') checkMigrationInventory(directory, expected);
    const actual = await captureBaseline(pool, directory);
    if (mode === '--print') process.stdout.write(actual);
    else {
      checkBaseline(actual, expected);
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
