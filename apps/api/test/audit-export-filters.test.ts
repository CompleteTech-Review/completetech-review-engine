import { describe, expect, it, vi } from 'vitest';
import type { TenantAuditRecord } from '@ctr/db';
import { exportTenantAudit } from '../src/audit-export.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const context = { verified: true as const, tenantAdmin: true as const, tenantId };
const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' };
const filters = { ...range, actorId: 'alice', action: 'model.updated', repositoryId: 'org/repo' };
const record = (id: string, overrides: Partial<TenantAuditRecord> = {}): TenantAuditRecord => ({
  id,
  tenantId,
  actor: { type: 'user', id: 'alice', login: null },
  action: 'model.updated',
  scope: 'repository',
  resource: { type: 'repository', id: 'org/repo' },
  headSha: null,
  details: { secret: 'private', repository: 'org/repo' },
  requestId: null,
  occurredAt: range.from,
  ...overrides,
});

describe('audit export filters', () => {
  it('checks combined filters across sparse pages before applying the output limit', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        events: [record('a', { action: 'model.deleted' }), record('b', { occurredAt: range.to })],
        nextCursor: 'next',
      })
      .mockResolvedValueOnce({
        events: [record('c'), record('d', { actor: { type: 'user', id: 'bob', login: 'alice' } })],
        nextCursor: 'last',
      })
      .mockResolvedValueOnce({
        events: [record('e', { occurredAt: '2026-01-31T23:59:59.999Z' })],
        nextCursor: null,
      });
    const result = await exportTenantAudit(context, filters, read, { outputLimit: 2 });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') throw new Error('unexpected');
    expect(result.events.map((e) => e.id)).toEqual(['c', 'e']);
    expect(JSON.stringify(result)).not.toContain('private');
    expect(read).toHaveBeenNthCalledWith(1, tenantId, {
      limit: 200,
      actorId: 'alice',
      action: 'model.updated',
    });
    expect(read).toHaveBeenNthCalledWith(3, tenantId, {
      limit: 200,
      cursor: 'last',
      actorId: 'alice',
      action: 'model.updated',
    });
  });
  it('matches only explicitly identified repository resources', async () => {
    const read = vi.fn().mockResolvedValue({
      events: [
        record('scope', { resource: { type: null, id: null } }),
        record('other', { resource: { type: 'run', id: 'org/repo' } }),
        record('wrong', { resource: { type: 'repository', id: 'elsewhere' } }),
        record('yes'),
      ],
      nextCursor: null,
    });
    const result = await exportTenantAudit(context, { ...range, repositoryId: 'org/repo' }, read);
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') throw new Error('unexpected');
    expect(result.events.map((e) => e.id)).toEqual(['yes']);
  });
  it('preserves scan and output truncation after filtering', async () => {
    const read = vi.fn().mockResolvedValue({
      events: [record('no', { action: 'model.deleted' }), record('yes')],
      nextCursor: 'more',
    });
    expect(await exportTenantAudit(context, filters, read, { scanLimit: 2 })).toMatchObject({
      status: 'truncated',
      events: [{ id: 'yes' }],
    });
    const many = vi
      .fn()
      .mockResolvedValue({ events: [record('one'), record('two')], nextCursor: null });
    expect(await exportTenantAudit(context, filters, many, { outputLimit: 1 })).toMatchObject({
      status: 'truncated',
      events: [{ id: 'one' }],
    });
  });
  it('rejects malformed filters and unauthorized contexts without reading', async () => {
    const read = vi.fn();
    for (const bad of [
      { actorId: '' },
      { actorId: 'bad space' },
      { action: 'bad' },
      { action: 4 },
      { repositoryId: '' },
      { repositoryId: 'bad space' },
      { repositoryId: null },
    ]) {
      await expect(
        exportTenantAudit(context, { ...range, ...bad } as never, read),
      ).rejects.toThrow();
    }
    await expect(
      exportTenantAudit({ ...context, tenantAdmin: false } as never, filters, read),
    ).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
  it('fails closed for a foreign row even when it does not match, and on reader failure', async () => {
    const foreign = vi.fn().mockResolvedValue({
      events: [record('foreign', { tenantId: 'foreign', action: 'other.action' })],
      nextCursor: null,
    });
    expect(await exportTenantAudit(context, filters, foreign)).toEqual({ status: 'unavailable' });
    const fail = vi
      .fn()
      .mockResolvedValueOnce({ events: [record('first')], nextCursor: 'next' })
      .mockRejectedValueOnce(new Error('failure'));
    expect(await exportTenantAudit(context, filters, fail)).toEqual({ status: 'unavailable' });
  });
  it('leaves calls without filters unchanged', async () => {
    const read = vi.fn().mockResolvedValue({ events: [record('one')], nextCursor: null });
    expect(await exportTenantAudit(context, range, read)).toMatchObject({
      status: 'complete',
      events: [{ id: 'one' }],
    });
    expect(read).toHaveBeenCalledWith(tenantId, { limit: 200 });
  });
});
