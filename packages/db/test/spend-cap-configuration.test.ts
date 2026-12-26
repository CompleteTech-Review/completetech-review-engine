import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { configureSpendCaps } from '../src/spend-cap-configuration.js';
import type { TenantDatabase } from '../src/tenant-database.js';

const tenantId = randomUUID();
const accountId = randomUUID();
const actor = { type: 'user' as const, id: 'admin' };
const caps = { daily: 10, monthly: 20, run: null };
const old = { daily_cost_cap_micros: '5', monthly_cost_cap_micros: null, run_max_cost_micros: '3' };

function fixture() {
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rows: [old] })
    .mockResolvedValue({ rows: [] });
  const transaction = vi.fn(async (_tenant: string, fn: (q: unknown) => Promise<unknown>) =>
    fn({ query }),
  );
  const database = { transaction, close: vi.fn() } as unknown as TenantDatabase;
  const authorize = vi.fn().mockResolvedValue({ tenantId, actor });
  return { database, transaction, query, authorize };
}

describe('spend cap configuration', () => {
  it('locks the tenant account and records old and new caps in the same transaction', async () => {
    const f = fixture();
    await configureSpendCaps(f.database, f.authorize, { tenantId, accountId, caps });
    expect(f.authorize).toHaveBeenCalledWith(tenantId);
    expect(f.transaction).toHaveBeenCalledOnce();
    expect(f.query).toHaveBeenCalledTimes(3);
    expect(f.query.mock.calls[0]![0]).toContain('FOR UPDATE');
    expect(f.query.mock.calls[1]![0]).toContain('UPDATE usage_ledger_accounts');
    expect(f.query.mock.calls[2]![0]).toContain('INSERT INTO audit_events');
    expect(f.query.mock.calls[2]![1]).toEqual(
      expect.arrayContaining([tenantId, accountId, 'admin']),
    );
    expect(JSON.parse(f.query.mock.calls[2]![1][4])).toEqual({
      old_daily: '5',
      old_monthly: null,
      old_run: '3',
      new_daily: '10',
      new_monthly: '20',
      new_run: null,
    });
  });

  it('denies absent or foreign authorization without starting a transaction', async () => {
    for (const principal of [null, { tenantId: randomUUID(), actor }]) {
      const f = fixture();
      f.authorize.mockResolvedValue(principal);
      await expect(
        configureSpendCaps(f.database, f.authorize, { tenantId, accountId, caps }),
      ).rejects.toThrow();
      expect(f.transaction).not.toHaveBeenCalled();
    }
  });

  it('rejects malformed input before authorization and database effects', async () => {
    for (const value of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, undefined]) {
      const f = fixture();
      await expect(
        configureSpendCaps(f.database, f.authorize, {
          tenantId,
          accountId,
          caps: { ...caps, daily: value },
        } as never),
      ).rejects.toThrow();
      expect(f.authorize).not.toHaveBeenCalled();
      expect(f.transaction).not.toHaveBeenCalled();
    }
  });

  it('refuses a missing account and propagates audit failure', async () => {
    const missing = fixture();
    missing.query.mockReset().mockResolvedValue({ rows: [] });
    await expect(
      configureSpendCaps(missing.database, missing.authorize, { tenantId, accountId, caps }),
    ).rejects.toThrow();
    expect(missing.query).toHaveBeenCalledTimes(1);
    const failed = fixture();
    failed.query
      .mockReset()
      .mockResolvedValueOnce({ rows: [old] })
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error('audit unavailable'));
    await expect(
      configureSpendCaps(failed.database, failed.authorize, { tenantId, accountId, caps }),
    ).rejects.toThrow();
  });

  it('does not write when values are unchanged', async () => {
    const f = fixture();
    await configureSpendCaps(f.database, f.authorize, {
      tenantId,
      accountId,
      caps: { daily: 5, monthly: null, run: 3 },
    });
    expect(f.query).toHaveBeenCalledTimes(1);
  });
});
