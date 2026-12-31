import { describe, expect, it, vi } from 'vitest';
import type { TenantAuditRecord } from '@ctr/db';
import { exportTenantAudit, type AuditPageReader } from '../src/audit-export.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const context = { verified: true, tenantAdmin: true, tenantId } as const;
const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' };
const record = (id: string, overrides: Partial<TenantAuditRecord> = {}): TenantAuditRecord => ({
  id,
  tenantId,
  actor: { type: 'user', id: 'alice', login: null },
  action: 'model.updated',
  scope: 'repository',
  resource: { type: 'repository', id: 'org/repo' },
  headSha: null,
  details: {},
  requestId: null,
  occurredAt: range.from,
  ...overrides,
});

function reader(...pages: TenantAuditRecord[][]) {
  const read = vi.fn<AuditPageReader>();
  pages.forEach((events, index) => {
    read.mockResolvedValueOnce({
      events,
      nextCursor: index + 1 < pages.length ? `page-${index + 1}` : null,
    });
  });
  return read;
}

describe('audit export event identity', () => {
  it('rejects identical copies within a page without reading further', async () => {
    const read = reader([record('a'), record('a')], [record('b')]);
    expect(await exportTenantAudit(context, range, read)).toStrictEqual({ status: 'unavailable' });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('rejects conflicting facts for an ID seen several cursors earlier', async () => {
    const read = reader(
      [record('a')],
      [record('b')],
      [record('c')],
      [record('a', { action: 'model.deleted' })],
    );
    expect(await exportTenantAudit(context, range, read)).toStrictEqual({ status: 'unavailable' });
    expect(read).toHaveBeenNthCalledWith(4, tenantId, { limit: 200, cursor: 'page-3' });
  });

  it.each([
    ['time range', { occurredAt: range.to }],
    ['actor', { actor: { type: 'user', id: 'bob', login: null } }],
    ['action', { action: 'model.deleted' }],
    ['repository', { resource: { type: 'repository', id: 'org/other' } }],
  ] as const)('checks both occurrences even when the %s excludes a row', async (_, overrides) => {
    const filters = {
      ...range,
      actorId: 'alice',
      action: 'model.updated',
      repositoryId: 'org/repo',
    };
    const excluded = record('a', overrides);
    for (const read of [
      reader([excluded], [record('a')]),
      reader([record('a')], [excluded]),
      reader([excluded], [excluded]),
    ]) {
      expect(await exportTenantAudit(context, filters, read)).toStrictEqual({
        status: 'unavailable',
      });
      expect(read).toHaveBeenCalledTimes(2);
    }
  });

  it('checks the rest of the fetched page after the first excess match', async () => {
    const read = reader([record('a')], [record('overflow'), record('a')], [record('unread')]);
    expect(await exportTenantAudit(context, range, read, { outputLimit: 1 })).toStrictEqual({
      status: 'unavailable',
    });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('uses the captured ID once and leaves details unread', async () => {
    const getId = vi.fn().mockReturnValueOnce('a').mockReturnValue('b');
    const getDetails = vi.fn();
    const event = Object.defineProperties(record('a'), {
      id: { get: getId },
      details: { get: getDetails },
    });
    const read = reader([event], [record('b')]);
    const result = await exportTenantAudit(context, range, read);
    expect(result).toMatchObject({ status: 'complete', events: [{ id: 'a' }, { id: 'b' }] });
    expect(getId).toHaveBeenCalledTimes(1);
    expect(getDetails).not.toHaveBeenCalled();
  });

  it('keeps tied events in reader order across page partitions and output limits', async () => {
    const end = record('end', { occurredAt: range.to });
    const z = record('z');
    const a = record('a');
    const m = record('m');
    for (const pages of [
      [[end, z, a, m]],
      [
        [end, z],
        [a, m],
      ],
      [[end], [z], [a], [m]],
    ]) {
      expect(
        await exportTenantAudit(context, range, reader(...pages), { outputLimit: 3 }),
      ).toMatchObject({ status: 'complete', events: [{ id: 'z' }, { id: 'a' }, { id: 'm' }] });
      expect(
        await exportTenantAudit(context, range, reader(...pages), { outputLimit: 2 }),
      ).toMatchObject({ status: 'truncated', events: [{ id: 'z' }, { id: 'a' }] });
    }
  });

  it('does not look for overlaps beyond the scan or output bound', async () => {
    for (const limits of [{ scanLimit: 2 }, { outputLimit: 1 }]) {
      const read = reader([record('a'), record('b')], [record('a')]);
      const result = await exportTenantAudit(context, range, read, limits);
      expect(result.status).toBe('truncated');
      expect(read).toHaveBeenCalledTimes(1);
    }
  });
});
