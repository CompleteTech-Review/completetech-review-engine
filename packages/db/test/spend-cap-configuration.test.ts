import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { configureSpendCaps } from '../src/index.js';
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
    const update = f.query.mock.calls[1]![0];
    expect(update).toContain('updated_at = GREATEST(');
    expect(update).toContain('clock_timestamp()');
    expect(update).toContain("updated_at + interval '1 microsecond'");
    expect(update).toContain('max(e.occurred_at)');
    expect(f.query.mock.calls[2]![0]).toContain('details, occurred_at');
    expect(f.query.mock.calls[2]![0]).toContain('$5::jsonb, updated_at');
    expect(f.query.mock.calls[2]![0]).toContain('INSERT INTO audit_events');
    expect(f.query.mock.calls[2]![0]).toContain("'ledger_account', id::text, $5::jsonb");
    expect(f.query.mock.calls[2]![0]).toContain('WHERE tenant_id = $2 AND id = $4');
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

  it('uses validated cap values and authorized actor ID from a single read', async () => {
    const f = fixture();
    let dailyReads = 0;
    let monthlyReads = 0;
    let runReads = 0;
    let actorIdReads = 0;
    const changingCaps = {
      get daily() {
        dailyReads += 1;
        return dailyReads === 1 ? 10 : Number.MAX_SAFE_INTEGER + 1;
      },
      get monthly() {
        monthlyReads += 1;
        return monthlyReads === 1 ? 20 : Number.MAX_SAFE_INTEGER + 1;
      },
      get run() {
        runReads += 1;
        return runReads === 1 ? null : Number.MAX_SAFE_INTEGER + 1;
      },
    };
    const changingActor = {
      type: 'user' as const,
      get id() {
        actorIdReads += 1;
        return actorIdReads === 1 ? 'admin' : 'spoofed-actor';
      },
    };
    f.authorize.mockResolvedValue({ tenantId, actor: changingActor });

    await configureSpendCaps(f.database, f.authorize, {
      tenantId,
      accountId,
      caps: changingCaps,
    });

    expect({ dailyReads, monthlyReads, runReads, actorIdReads }).toEqual({
      dailyReads: 1,
      monthlyReads: 1,
      runReads: 1,
      actorIdReads: 1,
    });
    expect(f.query.mock.calls[1]![1]).toEqual([tenantId, accountId, '10', '20', null]);
    expect(f.query.mock.calls[2]![1].slice(1, 4)).toEqual([tenantId, 'admin', accountId]);
    expect(JSON.parse(f.query.mock.calls[2]![1][4])).toEqual({
      old_daily: '5',
      old_monthly: null,
      old_run: '3',
      new_daily: '10',
      new_monthly: '20',
      new_run: null,
    });
  });

  it('reads request identifiers, caps container and authorization fields once', async () => {
    const f = fixture();
    const otherTenantId = randomUUID();
    const otherAccountId = randomUUID();
    const reads = {
      tenantId: 0,
      accountId: 0,
      caps: 0,
      principalTenantId: 0,
      principalActor: 0,
      actorType: 0,
    };
    const request = {
      get tenantId() {
        reads.tenantId += 1;
        return reads.tenantId === 1 ? tenantId : otherTenantId;
      },
      get accountId() {
        reads.accountId += 1;
        return reads.accountId === 1 ? accountId : otherAccountId;
      },
      get caps() {
        reads.caps += 1;
        return reads.caps === 1
          ? caps
          : { daily: Number.MAX_SAFE_INTEGER + 1, monthly: -1, run: -1 };
      },
    };
    const changingActor = {
      get type() {
        reads.actorType += 1;
        return (reads.actorType === 1 ? 'user' : 'service') as 'user';
      },
      id: 'admin',
    };
    f.authorize.mockResolvedValue({
      get tenantId() {
        reads.principalTenantId += 1;
        return reads.principalTenantId === 1 ? tenantId : otherTenantId;
      },
      get actor() {
        reads.principalActor += 1;
        return reads.principalActor === 1
          ? changingActor
          : { type: 'user' as const, id: 'other-actor' };
      },
    });

    await configureSpendCaps(f.database, f.authorize, request);

    expect(reads).toEqual({
      tenantId: 1,
      accountId: 1,
      caps: 1,
      principalTenantId: 1,
      principalActor: 1,
      actorType: 1,
    });
    expect(f.authorize).toHaveBeenCalledWith(tenantId);
    expect(f.transaction).toHaveBeenCalledWith(tenantId, expect.any(Function));
    expect(f.query.mock.calls[0]![1]).toEqual([tenantId, accountId]);
    expect(f.query.mock.calls[1]![1]).toEqual([tenantId, accountId, '10', '20', null]);
    expect(f.query.mock.calls[2]![1].slice(1, 4)).toEqual([tenantId, 'admin', accountId]);
  });
});
