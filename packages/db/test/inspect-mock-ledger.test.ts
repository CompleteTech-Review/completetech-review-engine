import { describe, expect, it, vi } from 'vitest';
import { inspectMockLedger, parseRunId } from '../src/inspect-mock-ledger.js';
import { fixtureId } from '../src/fixtures/billing-scenarios.js';
import { assertLocalFixtureDatabase } from '../src/fixtures/load-args.js';

const run = '12345678-1234-4234-8234-123456789abc';

describe('developer ledger inspection', () => {
  it('accepts exactly one run UUID and rejects malformed input before querying', () => {
    expect(parseRunId([run])).toBe(run);
    for (const args of [[], ['bad'], [run, run], ['--help'], ["' OR true --"]]) {
      expect(() => parseRunId(args)).toThrow();
    }
  });

  it('refuses remote and production targets before a client is opened', () => {
    expect(() => assertLocalFixtureDatabase('postgres://localhost/test', {})).not.toThrow();
    expect(() => assertLocalFixtureDatabase('postgres://example.com/test', {})).toThrow();
    expect(() =>
      assertLocalFixtureDatabase('postgres://localhost/test?host=example.com', {}),
    ).toThrow();
    expect(() =>
      assertLocalFixtureDatabase('postgres://localhost/test', { NODE_ENV: 'production' }),
    ).toThrow();
    expect(() => assertLocalFixtureDatabase('', {})).toThrow();
  });

  it('does not query for an invalid run', async () => {
    const query = vi.fn();
    await expect(inspectMockLedger({ query }, 'invalid')).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });

  it('reads only the fixed fixture tenant and requested run in a read-only snapshot', async () => {
    const rows = [{ id: 'one' }, { id: 'two' }];
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows })
      .mockResolvedValueOnce({ rows: [] });
    await expect(inspectMockLedger({ query }, run)).resolves.toEqual(rows);
    expect(query.mock.calls[0]?.[0]).toBe('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(query.mock.calls[1]?.[1]).toEqual([fixtureId('tenant:developer')]);
    expect(query.mock.calls[2]?.[1]).toEqual([fixtureId('tenant:developer'), run]);
    expect(query.mock.calls[2]?.[0]).toMatch(/tenant_id\s*=\s*\$1/i);
    expect(query.mock.calls[2]?.[0]).toMatch(/review_run_id\s*=\s*\$2/i);
    expect(query.mock.calls[3]?.[0]).toBe('COMMIT');
  });

  it('rolls back failures and never returns partial results', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error('database failed'))
      .mockResolvedValueOnce({ rows: [] });
    await expect(inspectMockLedger({ query }, run)).rejects.toThrow('database failed');
    expect(query.mock.calls[3]?.[0]).toBe('ROLLBACK');
  });
});
