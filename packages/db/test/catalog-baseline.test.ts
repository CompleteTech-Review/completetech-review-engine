import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { checkBaseline } from './support/catalog-baseline.js';
import { withMigrationFixture } from './support/migration-fixture.js';

const connectionString = process.env['DATABASE_URL'];
const command = fileURLToPath(new URL('./support/catalog-baseline.ts', import.meta.url));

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
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe.skipIf(!connectionString)('catalog baseline command', () => {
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
