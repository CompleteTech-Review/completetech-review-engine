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
  'agent_configurations_agent_manifest_idx',
  'review_run_agents_agent_manifest_idx',
  'fusion_group_members_agent_manifest_idx',
] as const;

if (databaseTestsRequired && !hasDatabase) {
  throw new Error(
    'DB_TESTS_REQUIRED is set but DATABASE_URL is missing: manifest rotation tests must not be skipped',
  );
}

describe('agent manifest rotation runbook', () => {
  it('documents the freeze, rotation and stage-value convention', () => {
    expect(runbook).toContain('agent_manifests');
    expect(runbook).toContain('prevent_referenced_agent_manifest_mutation');
    expect(runbook).toContain('ON DELETE RESTRICT');
    expect(runbook).toContain('no unfreeze path');
    expect(runbook).toContain('new `key`/`version`');
    expect(runbook).toContain('review_run_agents.stage');
    expect(runbook).toContain('free-form `text`');
    expect(runbook).toContain('CHECK`/enum');

    for (const index of manifestIndexes) {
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

  it('keeps agent_manifest_id leading the trigger and RESTRICT probe indexes', async () => {
    if (pool === undefined) {
      throw new Error('database pool not initialized');
    }
    const result = await pool.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = $1 AND indexname = ANY($2::text[])`,
      [schema, manifestIndexes],
    );

    expect(result.rows.map((row) => row.indexname).sort()).toEqual([...manifestIndexes].sort());
    for (const row of result.rows) {
      expect(row.indexdef).toContain('(agent_manifest_id)');
    }
  });
});
