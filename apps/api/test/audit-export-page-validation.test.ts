import { describe, expect, it, vi } from 'vitest';
import type { TenantAuditPage, TenantAuditRecord } from '@ctr/db';
import { exportTenantAudit } from '../src/audit-export.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const context = { verified: true as const, tenantId, tenantAdmin: true as const };
const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' };
const record = (id: string, overrides: Partial<TenantAuditRecord> = {}): TenantAuditRecord => ({
  id,
  tenantId,
  actor: { type: 'user', id: 'user', login: null },
  action: 'model.updated',
  scope: 'tenant',
  resource: { type: null, id: null },
  headSha: null,
  details: {},
  requestId: null,
  occurredAt: range.from,
  ...overrides,
});

describe('audit export page validation', () => {
  it.each([
    ['foreign tenant', { tenantId: '22222222-2222-2222-2222-222222222222' }],
    ['invalid timestamp', { occurredAt: 'not-a-timestamp' }],
  ])(
    'returns unavailable when a later row on an overflowing page has a %s',
    async (_label, invalid) => {
      const read = vi
        .fn()
        .mockResolvedValueOnce({
          events: [record('first')],
          nextCursor: 'next',
        } satisfies TenantAuditPage)
        .mockResolvedValueOnce({
          events: [record('overflow'), record('invalid', invalid)],
          nextCursor: null,
        } satisfies TenantAuditPage);

      expect(await exportTenantAudit(context, range, read, { outputLimit: 1 })).toEqual({
        status: 'unavailable',
      });
      expect(read).toHaveBeenCalledTimes(2);
    },
  );

  it('returns the bounded prefix after validating an overflowing page without another read', async () => {
    const read = vi.fn().mockResolvedValue({
      events: [record('first'), record('overflow')],
      nextCursor: 'next',
    } satisfies TenantAuditPage);

    expect(await exportTenantAudit(context, range, read, { outputLimit: 1 })).toMatchObject({
      status: 'truncated',
      events: [{ id: 'first' }],
    });
    expect(read).toHaveBeenCalledTimes(1);
  });
});
