import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Offline source checks for CTR-E14-F01-T01 (#462). They need no PostgreSQL, so the
// append-only and posting contract is guarded in every environment. The behaviour itself
// (rejected UPDATE, DELETE and TRUNCATE on populated tables) is proven by
// ledger-schema.pg.test.ts and the worker's mock-ledger.test.mjs on a real database.

const directory = fileURLToPath(new URL('../migrations', import.meta.url));
const migrations = readdirSync(directory)
  .filter((name) => /^\d{4}_.+\.sql$/.test(name) && !name.endsWith('.down.sql'))
  .sort()
  .map((name) => ({
    name,
    sql: readFileSync(join(directory, name), 'utf8').replaceAll('\r\n', '\n'),
  }));
const allSql = migrations.map((m) => m.sql).join('\n');
const sqlOf = (prefix: string): string => {
  const found = migrations.find((m) => m.name.startsWith(`${prefix}_`));
  if (!found) throw new Error(`migration ${prefix} is missing`);
  return found.sql;
};

describe('ledger entries are append-only (source contract)', () => {
  it('guards usage events and settlements against update, delete and truncate', () => {
    const sql = sqlOf('0010');
    for (const table of ['usage_events', 'usage_settlements']) {
      expect(sql).toContain(
        `CREATE TRIGGER ${table}_append_only\n  BEFORE UPDATE OR DELETE ON ${table}\n  FOR EACH ROW`,
      );
      expect(sql).toContain(
        `CREATE TRIGGER ${table}_prevent_truncate\n  BEFORE TRUNCATE ON ${table}\n  FOR EACH STATEMENT`,
      );
      expect(sql).toContain(`RAISE EXCEPTION '${table} are append-only'`);
    }
  });

  it('guards review unit quotes and credit ledger entries the same way', () => {
    const sql = sqlOf('0052');
    expect(sql).toContain("ARRAY['review_unit_quotes', 'credit_ledger_entries']");
    expect(sql).toMatch(/billing_history_append_only BEFORE UPDATE OR DELETE ON %I FOR EACH ROW/);
    expect(sql).toMatch(/billing_history_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT/);
    expect(sql).toContain("RAISE EXCEPTION '% is append-only'");
  });

  it('never drops, disables or renames a guard in a later migration', () => {
    const guards = [
      'usage_events_append_only',
      'usage_events_prevent_truncate',
      'usage_settlements_append_only',
      'usage_settlements_prevent_truncate',
      'billing_history_append_only',
      'billing_history_no_truncate',
      'prevent_usage_event_mutation',
      'prevent_usage_settlement_mutation',
      'prevent_billing_history_mutation',
    ];
    for (const guard of guards) {
      expect(allSql).not.toMatch(new RegExp(`DROP\\s+(TRIGGER|FUNCTION)[^;]*\\b${guard}\\b`, 'i'));
      expect(allSql).not.toMatch(new RegExp(`ALTER\\s+TRIGGER\\s+${guard}\\b`, 'i'));
    }
    for (const table of [
      'usage_events',
      'usage_settlements',
      'review_unit_quotes',
      'credit_ledger_entries',
    ]) {
      expect(allSql).not.toMatch(
        new RegExp(
          `ALTER\\s+TABLE\\s+${table}\\s+(DISABLE|ENABLE\\s+(REPLICA|ALWAYS))\\s+TRIGGER`,
          'i',
        ),
      );
    }
  });
});

describe('mock run posting is limited to the reserved developer fixture (source contract)', () => {
  const sql = sqlOf('0062');

  it('posts only from a committed receipt, never from a general entry point', () => {
    expect(sql).toContain('AFTER INSERT ON review_execution_evidence');
    expect(sql).toContain('SECURITY DEFINER SET search_path = pg_catalog');
    expect(sql).toContain('REVOKE ALL ON FUNCTION post_developer_mock_usage() FROM PUBLIC');
    expect(sql).not.toMatch(/GRANT\s+(INSERT|UPDATE|DELETE)/i);
  });

  it('leaves other tenants untouched and checks the tenant context for the fixture', () => {
    expect(sql).toMatch(/IF NEW\.tenant_id <> '[0-9a-f-]{36}'::uuid THEN\s+RETURN NEW;/);
    expect(sql).toContain('context_tenant IS DISTINCT FROM NEW.tenant_id');
    expect(sql).toContain("'developer mock ledger binding rejected'");
  });

  it('requires an open reservation for the same run and records one idempotent event', () => {
    expect(sql).toContain("status=''reserved''");
    expect(sql).toContain("'developer mock reservation unavailable'");
    expect(sql).toContain("'developer-mock-usage:' || NEW.review_run_id::text");
    expect(sql).toContain("''review'',1,0");
  });
});
