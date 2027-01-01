import { describe, expect, it, vi } from 'vitest';
import type { TenantAuditRecord } from '@ctr/db';
import { exportTenantAudit, type AuditPageReader } from '../src/audit-export.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const context = { verified: true as const, tenantAdmin: true as const, tenantId };
const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' };
const filters = {
  ...range,
  actorId: 'alice',
  action: 'model.updated',
  repositoryId: 'org/repo',
};

const record = (id: string, overrides: Record<string, unknown> = {}): TenantAuditRecord =>
  ({
    id,
    tenantId,
    actor: { type: 'user', id: 'alice', login: 'alice' },
    action: 'model.updated',
    scope: 'repository',
    resource: { type: 'repository', id: 'org/repo' },
    headSha: null,
    details: { secret: 'private' },
    requestId: null,
    occurredAt: range.from,
    ...overrides,
  }) as TenantAuditRecord;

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

const malformedCases: readonly [string, Record<string, unknown>][] = [
  ['id is null', { id: null }],
  ['id is undefined', { id: undefined }],
  ['id is number', { id: 123 }],
  ['id is object', { id: {} }],
  ['actor is null', { actor: null }],
  ['actor is undefined', { actor: undefined }],
  ['actor is primitive', { actor: 'alice' }],
  ['actor is array', { actor: [] }],
  ['actor.type is unknown variant', { actor: { type: 'admin', id: 'alice', login: null } }],
  ['actor.type is empty', { actor: { type: '', id: 'alice', login: null } }],
  ['actor.type is null', { actor: { type: null, id: 'alice', login: null } }],
  ['actor.type is undefined', { actor: { type: undefined, id: 'alice', login: null } }],
  ['actor.type is number', { actor: { type: 1, id: 'alice', login: null } }],
  ['actor.id is null', { actor: { type: 'user', id: null, login: null } }],
  ['actor.id is undefined', { actor: { type: 'user', id: undefined, login: null } }],
  ['actor.id is number', { actor: { type: 'user', id: 42, login: null } }],
  ['actor.login is undefined', { actor: { type: 'user', id: 'alice', login: undefined } }],
  ['actor.login is number', { actor: { type: 'user', id: 'alice', login: 7 } }],
  ['actor.login is boolean', { actor: { type: 'user', id: 'alice', login: false } }],
  ['action is null', { action: null }],
  ['action is undefined', { action: undefined }],
  ['action is number', { action: 42 }],
  ['scope is null', { scope: null }],
  ['scope is undefined', { scope: undefined }],
  ['scope is number', { scope: 42 }],
  ['resource is null', { resource: null }],
  ['resource is undefined', { resource: undefined }],
  ['resource is primitive', { resource: 'org/repo' }],
  ['resource is array', { resource: [] }],
  ['resource.type is undefined', { resource: { type: undefined, id: 'org/repo' } }],
  ['resource.type is number', { resource: { type: 1, id: 'org/repo' } }],
  ['resource.id is undefined', { resource: { type: 'repository', id: undefined } }],
  ['resource.id is number', { resource: { type: 'repository', id: 1 } }],
  ['headSha is undefined', { headSha: undefined }],
  ['headSha is number', { headSha: 123 }],
  ['headSha is boolean', { headSha: true }],
  ['requestId is undefined', { requestId: undefined }],
  ['requestId is number', { requestId: 123 }],
  ['requestId is object', { requestId: {} }],
];

describe('audit export field contract', () => {
  it.each(malformedCases)(
    'returns unavailable on a matching row when %s without returning earlier events',
    async (_label, override) => {
      const read = reader([record('valid-before')], [record('bad', override)]);
      expect(await exportTenantAudit(context, range, read)).toStrictEqual({
        status: 'unavailable',
      });
      expect(read).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    ['primitive event', 'not-an-object'],
    ['number event', 42],
    ['null event', null],
  ] as const)('returns unavailable for a %s', async (_label, badEvent) => {
    const read = vi.fn<AuditPageReader>().mockResolvedValue({
      events: [badEvent as unknown as TenantAuditRecord],
      nextCursor: null,
    });
    expect(await exportTenantAudit(context, range, read)).toStrictEqual({
      status: 'unavailable',
    });
  });

  it.each([
    ['actor.type', { actor: { type: 'bot', id: 'alice', login: null } }],
    ['actor.login', { actor: { type: 'user', id: 'alice', login: undefined } }],
    ['resource', { resource: null }],
    ['resource.id', { resource: { type: 'repository', id: 99 } }],
    ['action', { action: 42 }],
    ['scope', { scope: null }],
    ['requestId', { requestId: undefined }],
    ['headSha', { headSha: false }],
  ] as const)(
    'rejects malformed %s on filtered rows and rows after an excess match',
    async (_label, bad) => {
      const filtered = [
        ['time range', { occurredAt: range.to }],
        ['actor filter', { actor: { type: 'user', id: 'bob', login: null } }],
        ['action filter', { action: 'model.deleted' }],
        ['repository filter', { resource: { type: 'repository', id: 'org/other' } }],
      ] as const;

      for (const [, exclude] of filtered) {
        const read = reader([record('excluded', { ...exclude, ...bad })]);
        expect(await exportTenantAudit(context, filters, read)).toStrictEqual({
          status: 'unavailable',
        });
      }

      const overflowRead = reader(
        [record('first')],
        [record('excess'), record('late-bad', bad)],
        [record('unread')],
      );
      expect(
        await exportTenantAudit(context, range, overflowRead, { outputLimit: 1 }),
      ).toStrictEqual({ status: 'unavailable' });
      expect(overflowRead).toHaveBeenCalledTimes(2);
    },
  );

  it('accepts legitimate nulls, all actor variants, and opaque identifiers without new formats', async () => {
    const events = [
      record('opaque/id:1', {
        actor: { type: 'user', id: 'opaque actor id', login: null },
        action: 'custom-opaque-action',
        scope: 'custom-opaque-scope',
        resource: { type: null, id: null },
        headSha: null,
        requestId: null,
      }),
      record('opaque/id:2', {
        actor: { type: 'github_app', id: 'app/123', login: 'review[bot]' },
        resource: { type: 'opaque_type', id: null },
        headSha: 'not-a-40-hex-sha',
        requestId: 'req:opaque/456',
      }),
      record('opaque/id:3', {
        actor: { type: 'system', id: 'sys:scheduler', login: null },
        resource: { type: null, id: 'orphan-id' },
      }),
    ];
    const read = reader(events);
    const result = await exportTenantAudit(context, range, read);
    expect(result).toStrictEqual({
      status: 'complete',
      events: events.map(({ details: _details, ...projected }) => projected),
    });
  });

  it('reads every projected field once and leaves details unread', async () => {
    const counts = {
      id: 0,
      tenantId: 0,
      actor: 0,
      actorType: 0,
      actorId: 0,
      actorLogin: 0,
      action: 0,
      scope: 0,
      resource: 0,
      resourceType: 0,
      resourceId: 0,
      headSha: 0,
      requestId: 0,
      occurredAt: 0,
      details: 0,
    };
    const actor = Object.defineProperties(
      {},
      {
        type: { get: () => (++counts.actorType === 1 ? 'user' : 'invalid') },
        id: { get: () => (++counts.actorId === 1 ? 'alice' : 123) },
        login: { get: () => (++counts.actorLogin === 1 ? null : undefined) },
      },
    );
    const resource = Object.defineProperties(
      {},
      {
        type: { get: () => (++counts.resourceType === 1 ? 'repository' : 123) },
        id: { get: () => (++counts.resourceId === 1 ? 'org/repo' : undefined) },
      },
    );
    const event = Object.defineProperties(
      {},
      {
        id: { get: () => (++counts.id === 1 ? 'single-read' : 999) },
        tenantId: { get: () => (++counts.tenantId === 1 ? tenantId : 'foreign') },
        actor: { get: () => (++counts.actor === 1 ? actor : null) },
        action: { get: () => (++counts.action === 1 ? 'model.updated' : null) },
        scope: { get: () => (++counts.scope === 1 ? 'repository' : 42) },
        resource: { get: () => (++counts.resource === 1 ? resource : 'bad') },
        headSha: { get: () => (++counts.headSha === 1 ? null : 123) },
        requestId: { get: () => (++counts.requestId === 1 ? 'req-1' : undefined) },
        occurredAt: { get: () => (++counts.occurredAt === 1 ? range.from : 'bad') },
        details: {
          get: () => {
            counts.details++;
            throw new Error('details must not be read');
          },
        },
      },
    ) as TenantAuditRecord;

    const read = reader([event]);
    const result = await exportTenantAudit(context, filters, read);

    expect(result).toStrictEqual({
      status: 'complete',
      events: [
        {
          id: 'single-read',
          tenantId,
          actor: { type: 'user', id: 'alice', login: null },
          action: 'model.updated',
          scope: 'repository',
          resource: { type: 'repository', id: 'org/repo' },
          headSha: null,
          requestId: 'req-1',
          occurredAt: range.from,
        },
      ],
    });
    expect(counts).toEqual({
      id: 1,
      tenantId: 1,
      actor: 1,
      actorType: 1,
      actorId: 1,
      actorLogin: 1,
      action: 1,
      scope: 1,
      resource: 1,
      resourceType: 1,
      resourceId: 1,
      headSha: 1,
      requestId: 1,
      occurredAt: 1,
      details: 0,
    });
  });

  it('preserves scan limits, ordering, and filters for valid records', async () => {
    const read = reader(
      [
        record('skip-action', { action: 'model.deleted' }),
        record('tie-first'),
        record('tie-second'),
      ],
      [record('beyond-scan')],
    );
    const result = await exportTenantAudit(context, filters, read, {
      scanLimit: 3,
      outputLimit: 5,
    });
    expect(result).toStrictEqual({
      status: 'truncated',
      events: [
        {
          id: 'tie-first',
          tenantId,
          actor: { type: 'user', id: 'alice', login: 'alice' },
          action: 'model.updated',
          scope: 'repository',
          resource: { type: 'repository', id: 'org/repo' },
          headSha: null,
          requestId: null,
          occurredAt: range.from,
        },
        {
          id: 'tie-second',
          tenantId,
          actor: { type: 'user', id: 'alice', login: 'alice' },
          action: 'model.updated',
          scope: 'repository',
          resource: { type: 'repository', id: 'org/repo' },
          headSha: null,
          requestId: null,
          occurredAt: range.from,
        },
      ],
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(tenantId, {
      limit: 3,
      actorId: 'alice',
      action: 'model.updated',
    });
  });
});
