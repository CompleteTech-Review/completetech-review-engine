import { describe, expect, it, vi } from 'vitest';
import type { TenantAuditPage, TenantAuditRecord } from '@ctr/db';
import { exportTenantAudit } from '../src/audit-export.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const context = { verified: true as const, tenantAdmin: true as const, tenantId };
const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' };
const record = (id: string, overrides: Partial<TenantAuditRecord> = {}): TenantAuditRecord => ({
  id,
  tenantId,
  actor: { type: 'user', id: 'alice', login: 'alice' },
  action: 'model.updated',
  scope: 'tenant',
  resource: { type: 'repository', id: 'org/repo' },
  headSha: null,
  details: { secret: 'private' },
  requestId: null,
  occurredAt: range.from,
  ...overrides,
});

describe('audit export row consistency', () => {
  it('captures changing accessors once for authorization, filters and projection', async () => {
    let tenantReads = 0;
    let occurredReads = 0;
    let actorReads = 0;
    let actorIdReads = 0;
    const actor = Object.defineProperties(
      {},
      {
        type: { get: () => 'user' },
        id: { get: () => (++actorIdReads === 1 ? 'alice' : 'mallory') },
        login: { get: () => 'alice' },
      },
    );
    const event = Object.defineProperties(record('stable'), {
      tenantId: { get: () => (++tenantReads === 1 ? tenantId : 'foreign') },
      occurredAt: { get: () => (++occurredReads === 1 ? range.from : 'invalid') },
      actor: {
        get: () => {
          actorReads++;
          return actor;
        },
      },
    }) as TenantAuditRecord;
    const read = vi.fn().mockResolvedValue({ events: [event], nextCursor: null });

    const result = await exportTenantAudit(context, { ...range, actorId: 'alice' }, read);

    expect(result).toMatchObject({
      status: 'complete',
      events: [{ id: 'stable', actor: { id: 'alice' } }],
    });
    expect([tenantReads, occurredReads, actorReads, actorIdReads]).toEqual([1, 1, 1, 1]);
  });

  it('keeps captured rows when the reader reuses and mutates a page buffer', async () => {
    const rows = [record('first')];
    const firstPage = { events: rows, nextCursor: 'next' } satisfies TenantAuditPage;
    const read = vi
      .fn()
      .mockResolvedValueOnce(firstPage)
      .mockImplementationOnce(async () => {
        rows[0] = record('second');
        return { events: rows, nextCursor: null };
      });

    const result = await exportTenantAudit(context, range, read);

    expect(result).toMatchObject({
      status: 'complete',
      events: [{ id: 'first' }, { id: 'second' }],
    });
  });

  it('preserves reader order for tied timestamps', async () => {
    const read = vi.fn().mockResolvedValue({
      events: [record('tie-a'), record('tie-b')],
      nextCursor: null,
    });

    expect(await exportTenantAudit(context, range, read, { outputLimit: 1 })).toMatchObject({
      status: 'truncated',
      events: [{ id: 'tie-a' }],
    });
  });

  it('validates the full page before truncating', async () => {
    const read = vi.fn().mockResolvedValue({
      events: [record('tie-a'), record('tie-b'), record('invalid', { occurredAt: 'bad' })],
      nextCursor: null,
    });

    expect(await exportTenantAudit(context, range, read, { outputLimit: 1 })).toEqual({
      status: 'unavailable',
    });
  });

  it('returns unavailable without partial rows when a later page read fails', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ events: [record('valid')], nextCursor: 'next' })
      .mockRejectedValueOnce(new Error('reader failed'));

    expect(await exportTenantAudit(context, range, read)).toEqual({ status: 'unavailable' });
    expect(read).toHaveBeenCalledTimes(2);
  });
});
