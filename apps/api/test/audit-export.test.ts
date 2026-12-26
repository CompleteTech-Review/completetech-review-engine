import { describe, expect, it, vi } from 'vitest';
import type { TenantAuditPage, TenantAuditRecord } from '@ctr/db';
import { exportTenantAudit } from '../src/audit-export.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const context = { verified: true as const, tenantId, tenantAdmin: true as const };
const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' };
const record = (id: string, occurredAt: string): TenantAuditRecord => ({
  id,
  tenantId,
  actor: { type: 'user', id: 'user', login: null },
  action: 'model.updated',
  scope: 'tenant',
  resource: { type: null, id: null },
  headSha: null,
  details: { secret: 'never export' },
  requestId: null,
  occurredAt,
});

describe('tenant audit export', () => {
  it('pages and filters retained timestamps, exporting only selected fields', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        events: [record('1', range.to), record('2', '2026-01-31T00:00:00.000Z')],
        nextCursor: 'next',
      } satisfies TenantAuditPage)
      .mockResolvedValueOnce({
        events: [record('3', range.from), record('4', '2025-12-31T00:00:00.000Z')],
        nextCursor: null,
      } satisfies TenantAuditPage);
    const result = await exportTenantAudit(context, range, read);
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') throw new Error('unexpected');
    expect(result.events.map((event) => event.id)).toEqual(['2', '3']);
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(read).toHaveBeenNthCalledWith(1, tenantId, { limit: 200 });
    expect(read).toHaveBeenNthCalledWith(2, tenantId, { limit: 200, cursor: 'next' });
  });
  it('rejects unauthorized and invalid input before reading', async () => {
    const read = vi.fn();
    for (const ctx of [
      null,
      { ...context, verified: false },
      { ...context, tenantAdmin: false },
      { ...context, tenantId: 'bad' },
    ]) {
      await expect(exportTenantAudit(ctx as never, range, read)).rejects.toThrow();
    }
    await expect(exportTenantAudit(context, { ...range, to: range.from }, read)).rejects.toThrow();
    await expect(exportTenantAudit(context, { ...range, from: 'invalid' }, read)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
  it('distinguishes an empty result from truncation at scan and output limits', async () => {
    const empty = vi.fn().mockResolvedValue({ events: [], nextCursor: null });
    expect(await exportTenantAudit(context, range, empty)).toEqual({
      status: 'complete',
      events: [],
    });
    const read = vi.fn().mockResolvedValue({
      events: [record('1', range.from), record('2', range.from)],
      nextCursor: null,
    });
    expect((await exportTenantAudit(context, range, read, { outputLimit: 1 })).status).toBe(
      'truncated',
    );
    const more = vi
      .fn()
      .mockResolvedValue({ events: [record('1', range.from)], nextCursor: 'more' });
    expect((await exportTenantAudit(context, range, more, { scanLimit: 1 })).status).toBe(
      'truncated',
    );
  });
  it('fails closed on cursor replay, a foreign row, or a later reader failure', async () => {
    const page = { events: [record('1', range.from)], nextCursor: 'repeat' };
    const replay = vi.fn().mockResolvedValue(page);
    expect(await exportTenantAudit(context, range, replay)).toEqual({ status: 'unavailable' });
    expect(replay).toHaveBeenCalledTimes(2);
    const fail = vi.fn().mockResolvedValueOnce(page).mockRejectedValueOnce(new Error('private'));
    expect(await exportTenantAudit(context, range, fail)).toEqual({ status: 'unavailable' });
    const foreign = vi.fn().mockResolvedValue({
      events: [{ ...record('2', range.from), tenantId: 'foreign' }],
      nextCursor: null,
    });
    expect(await exportTenantAudit(context, range, foreign)).toEqual({ status: 'unavailable' });
  });
});
