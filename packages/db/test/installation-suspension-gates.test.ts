import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Source inventory for "suspended tenants run no reviews" (#281). It needs no
 * database, so it runs everywhere. It does not replace the PostgreSQL tests that
 * suspend an installation and watch each path refuse; it makes sure no new path
 * reads installation authority without a conscious decision about suspension.
 * Behaviour is proven by the suites named next to each file below.
 */
const sourceDirectory = fileURLToPath(new URL('../src', import.meta.url));
const migrationDirectory = fileURLToPath(new URL('../migrations', import.meta.url));
const read = (directory: string, name: string) => readFileSync(`${directory}/${name}`, 'utf8');
const suspendedGate = /suspended_at\s+IS\s+NULL/g;
const installationRead = /\b(?:FROM|JOIN)\s+(?:"\$\{schema\}"\.)?installations\b/;

/** Every runtime path that reads installation authority, and what proves its gate. */
const gatedReaders: Record<string, { gates: number; proof: string }> = {
  'admitted-capture-reader.ts': { gates: 1, proof: 'admitted-capture-reader.pg.test.ts' },
  'commit-snapshot-store.ts': { gates: 1, proof: 'commit-snapshot-store.test.ts' },
  'identity-session-store.ts': { gates: 3, proof: 'identity-session-store.test.ts' },
  'planner-store.ts': { gates: 1, proof: 'planner-store.test.ts' },
  'review-config-store.ts': { gates: 1, proof: 'review-config-store.pg.test.ts' },
  'review-execution-store.ts': { gates: 1, proof: 'workflow-handoff.integration.test.ts' },
  'shared-context-artifact-store.ts': { gates: 1, proof: 'admitted-capture-reader.pg.test.ts' },
  'webhook-inbox.ts': { gates: 1, proof: 'webhook-inbox.test.ts' },
  'workflow-handoff.ts': { gates: 1, proof: 'workflow-handoff.integration.test.ts' },
};

/** SQL functions that admit review or upload work in the schema itself. */
const gatedMigrations: Record<string, number> = {
  '0028_immutable_commit_snapshots.sql': 1,
  '0063_evidence_upload_admission.sql': 1,
};

describe('suspended installation gates', () => {
  const sources = readdirSync(sourceDirectory).filter((name) => name.endsWith('.ts'));

  it('names every runtime source file that reads installations', () => {
    const readers = sources
      .filter((name) => name !== 'installation-lifecycle.ts')
      .filter((name) => installationRead.test(read(sourceDirectory, name)))
      .sort();
    // A new reader must be added above with its suspension gate and proof, or
    // be reviewed as a deliberate exception here.
    expect(readers).toEqual(Object.keys(gatedReaders).sort());
  });

  it.each(Object.entries(gatedReaders))('%s refuses suspended installations', (name, expected) => {
    const text = read(sourceDirectory, name);
    expect(text.match(suspendedGate)?.length ?? 0).toBeGreaterThanOrEqual(expected.gates);
    expect(
      readdirSync(fileURLToPath(new URL('.', import.meta.url))),
      `${name} needs its behavioural proof`,
    ).toContain(expected.proof);
  });

  it('keeps the lock-only installation reads behind a gated statement', () => {
    // These statements only take the installation lock first. The same
    // transaction then rechecks suspension through a gated statement.
    for (const name of ['commit-snapshot-store.ts', 'review-execution-store.ts']) {
      const text = read(sourceDirectory, name);
      expect(text).toContain('SELECT id FROM installations WHERE tenant_id=$1 AND id=$2 FOR SHARE');
      expect(text.match(suspendedGate)?.length ?? 0).toBeGreaterThanOrEqual(1);
    }
    const handoff = read(sourceDirectory, 'workflow-handoff.ts');
    expect(handoff).toContain('i.suspended_at IS NULL');
  });

  it.each(Object.entries(gatedMigrations))('%s gates in SQL', (name, gates) => {
    const text = read(migrationDirectory, name);
    expect(text.match(suspendedGate)?.length ?? 0).toBeGreaterThanOrEqual(gates);
  });

  it('leaves installation writes to the checked lifecycle apply function', () => {
    // Suspension is written only by the checked lifecycle apply function.
    const writers = sources
      .filter((name) => name !== 'installation-lifecycle.ts')
      .filter((name) =>
        /UPDATE\s+(?:"\$\{schema\}"\.)?installations\b/.test(read(sourceDirectory, name)),
      );
    expect(writers).toEqual([]);
  });
});
