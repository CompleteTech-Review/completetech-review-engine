import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WRITE_PATH_AUDIT } from '../src/idempotency-audit.js';

const migrationsDirectory = fileURLToPath(new URL('../migrations', import.meta.url));

function migratedTables(): Map<string, string> {
  const tables = new Map<string, string>();
  for (const file of readdirSync(migrationsDirectory)
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort()) {
    const sql = readFileSync(join(migrationsDirectory, file), 'utf8');
    for (const match of sql.matchAll(/CREATE TABLE\s+([a-z_]+)\s*\(([\s\S]*?)\n\);/g)) {
      const table = match[1];
      const body = match[2];
      if (table !== undefined && body !== undefined) {
        tables.set(table, body.replace(/\s+/g, ' '));
      }
    }
  }
  return tables;
}

function uniqueKeySets(ddl: string): string[][] {
  const sets: string[][] = [];
  for (const match of ddl.matchAll(
    /(?:UNIQUE(?:\s+NULLS\s+NOT\s+DISTINCT)?|PRIMARY KEY)\s*\(([^)]*)\)/gi,
  )) {
    const columns = match[1];
    if (columns !== undefined) {
      sets.push(
        columns
          .split(',')
          .map((column) => column.trim())
          .filter((column) => column.length > 0),
      );
    }
  }
  return sets;
}

function keyIsUnique(
  ddl: string,
  keyColumns: readonly string[],
  uniqueSets: readonly (readonly string[])[],
): boolean {
  const key = keyColumns.join('\u0000');
  if (uniqueSets.some((set) => set.join('\u0000') === key)) {
    return true;
  }
  return (
    keyColumns.length === 1 && new RegExp(`\\b${keyColumns[0]}\\b[^,]*\\bUNIQUE\\b`, 'i').test(ddl)
  );
}

describe('idempotency audit', () => {
  it('classifies every migrated table exactly once', () => {
    const tables = migratedTables();
    const auditTables = WRITE_PATH_AUDIT.map((entry) => entry.table);

    expect(new Set(auditTables).size).toBe(auditTables.length);
    expect([...auditTables].sort()).toEqual([...tables.keys()].sort());
  });

  it('keeps keyed paths aligned with the migrated columns', () => {
    const tables = migratedTables();

    for (const entry of WRITE_PATH_AUDIT) {
      const ddl = tables.get(entry.table) ?? '';
      expect(ddl, `${entry.table} must exist in a migration`).not.toBe('');

      for (const column of entry.keyColumns) {
        expect(ddl, `${entry.table} must expose key column ${column}`).toMatch(
          new RegExp(`\\b${column}\\b`),
        );
      }

      if (entry.mechanism === 'idempotency_key' || entry.mechanism === 'natural_key') {
        const uniqueSets = uniqueKeySets(ddl);
        expect(
          keyIsUnique(ddl, entry.keyColumns, uniqueSets),
          `${entry.table} must have a unique constraint matching ${entry.keyColumns.join(', ')}`,
        ).toBe(true);
      }
    }
  });
});
