import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/index.js';

const connectionString = process.env['DATABASE_URL'];
const migrationsDirectory = fileURLToPath(new URL('../migrations', import.meta.url));
const schema = `agent_rotation_${Math.random().toString(36).slice(2, 10)}`;
const hasDatabase = typeof connectionString === 'string' && connectionString.length > 0;
const databaseTestsRequired = Boolean(process.env['DB_TESTS_REQUIRED']);

const runbookPath = fileURLToPath(
  new URL('../../../docs/operations/agent-manifest-rotation.md', import.meta.url),
);
const operationsReadmePath = fileURLToPath(
  new URL('../../../docs/operations/README.md', import.meta.url),
);
const runbook = readFileSync(runbookPath, 'utf8');
const operationsReadme = readFileSync(operationsReadmePath, 'utf8');

const manifestIndexes = [
  { table: 'agent_configurations', index: 'agent_configurations_agent_manifest_idx' },
  { table: 'review_run_agents', index: 'review_run_agents_agent_manifest_idx' },
  { table: 'fusion_group_members', index: 'fusion_group_members_agent_manifest_idx' },
  { table: 'findings', index: 'findings_agent_manifest_idx' },
  { table: 'finding_votes', index: 'finding_votes_agent_manifest_idx' },
  { table: 'model_invocations', index: 'model_invocations_agent_manifest_idx' },
] as const;
const manifestIndexNames = manifestIndexes.map(({ index }) => index);

if (databaseTestsRequired && !hasDatabase) {
  throw new Error(
    'DB_TESTS_REQUIRED is set but DATABASE_URL is missing: manifest rotation tests must not be skipped',
  );
}

describe('agent manifest rotation runbook', () => {
  it('documents the full freeze scope, rotation and stage-value convention', () => {
    expect(runbook).toContain('agent_manifests');
    expect(runbook).toContain('prevent_referenced_agent_manifest_mutation');
    expect(runbook).toContain('ON DELETE RESTRICT');
    expect(runbook).toContain('no unfreeze path');
    expect(runbook).toContain('non-empty `name`');
    expect(runbook).toContain('while any reference exists');
    expect(runbook).toContain('#986');
    expect(runbook).toContain('finding-provenance.md#retention');
    expect(runbook).toContain('review_run_agents.stage');
    expect(runbook).toContain('free-form `text`');
    expect(runbook).toContain('CHECK`/enum');

    for (const { table, index } of manifestIndexes) {
      expect(runbook).toContain(table);
      expect(runbook).toContain(index);
    }
  });

  it('is linked from the operations index', () => {
    expect(operationsReadme).toContain('[agent-manifest-rotation.md](agent-manifest-rotation.md)');
  });
});

describe.skipIf(!hasDatabase)('agent manifest reference indexes', () => {
  let pool: Pool | undefined;

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    await pool.query(`CREATE SCHEMA "${schema}"`);
    await runMigrations(pool, { directory: migrationsDirectory, schema });
  }, 30_000);

  afterAll(async () => {
    if (pool !== undefined) {
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await pool.end();
    }
  });

  it('keeps agent_manifest_id leading every trigger and RESTRICT probe index', async () => {
    if (pool === undefined) {
      throw new Error('database pool not initialized');
    }
    const result = await pool.query<{
      tablename: string;
      indexname: string;
      leading_column: string;
    }>(
      `SELECT table_class.relname AS tablename,
              index_class.relname AS indexname,
              attribute.attname AS leading_column
         FROM pg_index AS idx
         JOIN pg_class AS table_class ON table_class.oid = idx.indrelid
         JOIN pg_class AS index_class ON index_class.oid = idx.indexrelid
         JOIN pg_namespace AS namespace ON namespace.oid = table_class.relnamespace
         JOIN pg_attribute AS attribute
           ON attribute.attrelid = table_class.oid
          AND attribute.attnum = idx.indkey[0]
        WHERE namespace.nspname = $1
          AND index_class.relname = ANY($2::text[])`,
      [schema, manifestIndexNames],
    );

    const actual = result.rows
      .map(
        ({ tablename, indexname, leading_column }) => `${tablename}.${indexname}.${leading_column}`,
      )
      .sort();
    const expected = manifestIndexes
      .map(({ table, index }) => `${table}.${index}.agent_manifest_id`)
      .sort();

    expect(actual).toEqual(expected);
  });
});
