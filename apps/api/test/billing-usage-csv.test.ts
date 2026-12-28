import { describe, expect, it, vi } from 'vitest';
import { exportBillingUsageCsv } from '../src/billing-usage-csv.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const context = { verified: true as const, billingAdmin: true as const, tenantId };
const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' };
const event = (id: string, repository = 'repo', preset = 'standard', units = '1') => ({
  id,
  tenantId,
  repository,
  preset,
  units,
  settledAt: range.from,
});
const decode = (result: Awaited<ReturnType<typeof exportBillingUsageCsv>>) => {
  if (result.status !== 'complete') throw new Error('Expected complete export');
  return new TextDecoder().decode(result.csv);
};

describe('billing usage CSV', () => {
  it('denies untrusted contexts and invalid ranges before reading', async () => {
    const read = vi.fn();
    for (const ctx of [
      null,
      { ...context, verified: false },
      { ...context, billingAdmin: false },
      { ...context, tenantId: 'bad' },
    ]) {
      await expect(exportBillingUsageCsv(ctx as never, range, read)).rejects.toThrow(
        'unauthorized',
      );
    }
    for (const invalid of [
      { ...range, to: range.from },
      { ...range, from: 'bad' },
    ]) {
      await expect(exportBillingUsageCsv(context, invalid, read)).rejects.toThrow('Invalid');
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('groups exact totals deterministically with Unicode, quotes, formulas and half-open dates', async () => {
    const rows = [
      event('1', '雪,"x"', '=SUM(1)', '9007199254740993'),
      event('2', '雪,"x"', '=SUM(1)', '9'),
      event('3', 'alpha', ' \t+cmd', '3'),
      { ...event('4'), settledAt: range.to },
      { ...event('5'), settledAt: '2025-12-31T00:00:00.000Z' },
    ];
    const read = vi
      .fn()
      .mockResolvedValueOnce({ events: rows.slice(0, 2), nextCursor: 'next' })
      .mockResolvedValueOnce({ events: rows.slice(2), nextCursor: null });
    const csv = decode(await exportBillingUsageCsv(context, range, read));
    expect(csv).toBe(
      'repository,preset,settled_units\r\n"alpha","\' \t+cmd",3\r\n"雪,""x""","\'=SUM(1)",9007199254741002\r\n',
    );
    const reverse = vi.fn().mockResolvedValue({ events: rows.reverse(), nextCursor: null });
    expect(decode(await exportBillingUsageCsv(context, range, reverse))).toBe(csv);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps apostrophe-prefixed and formula-like labels distinct in both columns', async () => {
    const rows = [
      event('1', '=repo', '=X', '1'),
      event('2', '=repo', "'=X", '2'),
      event('3', "'=repo", '=X', '3'),
      event('4', "'=repo", "'=X", '4'),
    ];
    const read = vi.fn().mockResolvedValue({ events: rows, nextCursor: null });
    expect(decode(await exportBillingUsageCsv(context, range, read))).toBe(
      'repository,preset,settled_units\r\n"\'\'=repo","\'\'=X",4\r\n"\'\'=repo","\'=X",3\r\n"\'=repo","\'\'=X",2\r\n"\'=repo","\'=X",1\r\n',
    );
  });

  it('fails closed on duplicates, mixed tenants, bad rows, cursor replay and reader errors', async () => {
    const badPages = [
      [{ events: [event('1'), event('1')], nextCursor: null }],
      [{ events: [{ ...event('1'), tenantId: 'foreign' }], nextCursor: null }],
      [{ events: [{ ...event('1'), units: '1.5' }], nextCursor: null }],
      [
        { events: [event('1')], nextCursor: 'same' },
        { events: [event('2')], nextCursor: 'same' },
      ],
      [{ events: [event('1')], nextCursor: 'next' }, new Error('private')],
    ];
    for (const pages of badPages) {
      const read = vi.fn();
      for (const page of pages)
        if (page instanceof Error) read.mockRejectedValueOnce(page);
        else read.mockResolvedValueOnce(page);
      expect(await exportBillingUsageCsv(context, range, read)).toEqual({ status: 'unavailable' });
    }
  });

  it('returns no bytes when a scan limit or page contract prevents a complete read', async () => {
    const read = vi.fn().mockResolvedValue({ events: [event('1')], nextCursor: 'next' });
    expect(await exportBillingUsageCsv(context, range, read, { scanLimit: 1 })).toEqual({
      status: 'unavailable',
    });
    expect(
      await exportBillingUsageCsv(
        context,
        range,
        vi.fn().mockResolvedValue({ events: [], nextCursor: 'next' }),
      ),
    ).toEqual({ status: 'unavailable' });
    expect(
      decode(
        await exportBillingUsageCsv(
          context,
          range,
          vi.fn().mockResolvedValue({ events: [], nextCursor: null }),
        ),
      ),
    ).toBe('repository,preset,settled_units\r\n');
  });
});
