import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AGENT_CATALOG } from '@ctr/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentManifestRegistry } from '../src/agent-manifest-registry.js';
import { runMigrations } from '../src/migrations.js';
import { registerSpecialists } from '../src/register-specialists.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

describe.skipIf(process.env['CTR_FIXTURE_TESTS'] !== '1')(
  'specialist registration on PostgreSQL',
  () => {
    let fixture: DisposablePostgres;
    let registry: ReturnType<typeof createAgentManifestRegistry>;
    beforeAll(async () => {
      fixture = await startDisposablePostgres();
      await runMigrations(fixture.worker, {
        directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
        schema: fixture.schema,
      });
      registry = createAgentManifestRegistry(fixture.worker, {
        schema: fixture.schema,
        registrar: 'test',
      });
    }, 30000);
    afterAll(async () => {
      await fixture?.close();
    });

    it('stops on conflict, recovers by retry, and loads all 30 without activation', async () => {
      const target = AGENT_CATALOG[2]!;
      const doc = JSON.parse(
        readFileSync(
          new URL(`../../../schemas/specialists/agent-${target.key}.v1.json`, import.meta.url),
          'utf8',
        ),
      ) as Record<string, unknown>;
      await registry.register({ ...doc, scope: 'Different valid scope' });
      await expect(registerSpecialists(registry)).rejects.toMatchObject({ reason: 'conflict' });
      const partial = await fixture.admin.query(
        `SELECT count(*)::int AS n FROM "${fixture.schema}".agent_manifests`,
      );
      expect(partial.rows[0].n).toBe(3);
      await fixture.admin.query(
        `DELETE FROM "${fixture.schema}".agent_manifests WHERE key=$1 AND version=$2`,
        [target.key, '0.2.0'],
      );
      const records = await registerSpecialists(registry);
      const repeated = await registerSpecialists(registry);
      expect(records).toHaveLength(30);
      expect(repeated.map((record) => record.id)).toEqual(records.map((record) => record.id));
      for (const [index, entry] of AGENT_CATALOG.entries()) {
        const loaded = await registry.load({ key: entry.key, version: '0.2.0' });
        expect(loaded).toEqual(records[index]);
        expect(loaded?.name).toBe(entry.name);
      }
      for (const table of ['agent_manifests', 'agent_configurations', 'review_run_agents']) {
        const result = await fixture.admin.query(
          `SELECT count(*)::int AS n FROM "${fixture.schema}"."${table}"`,
        );
        expect(result.rows[0].n).toBe(table === 'agent_manifests' ? 30 : 0);
      }
    }, 30000);
  },
);
