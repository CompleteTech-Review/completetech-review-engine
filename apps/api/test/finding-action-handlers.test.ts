import Fastify from 'fastify';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerAuthorization, type AuthorizationOptions } from '../src/authorization.js';
import {
  registerFindingActionHandlers,
  type FindingActionOptions,
  type PublishedFindingState,
} from '../src/finding-action-handlers.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const otherTenant = '22222222-2222-4222-8222-222222222222';
const state: PublishedFindingState = {
  id: 'finding-1',
  tenantId,
  repositoryId: 12,
  pullRequest: 34,
  installationId: 56,
  headSha: 'a'.repeat(40),
  reviewRunId: 'run-1',
};
const evidence = (operation: 'reverify' | 'dismiss', overrides: Record<string, unknown> = {}) => ({
  tenantId,
  actorId: 'user-7',
  repositoryId: 12,
  pullRequest: 34,
  installationId: 56,
  headSha: 'a'.repeat(40),
  operation,
  decision: 'allow' as const,
  ...overrides,
});
const auditStore = () => ({
  writeSecurity: vi.fn(async () => {}),
  writeTenant: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
});
function setup(overrides: Partial<FindingActionOptions> = {}, principalTenant = tenantId) {
  const app = Fastify();
  const audit = auditStore();
  const shared: AuthorizationOptions = {
    audit,
    resolve: vi.fn(async () => ({
      tenantId: principalTenant,
      actor: { type: 'user' as const, id: 'user-7' },
      actions: ['review_read' as const],
    })),
  };
  registerAuthorization(app, shared);
  const ports: FindingActionOptions = {
    resolvePublishedFinding: vi.fn(async () => state),
    lookupPermission: vi.fn(async ({ operation }) => evidence(operation)),
    audit: vi.fn(async () => {}),
    reverifySink: vi.fn(async () => {}),
    feedbackSink: vi.fn(async () => {}),
    now: () => new Date('2026-12-30T17:00:00.000Z'),
    ...overrides,
  };
  registerFindingActionHandlers(app, ports);
  return { app, ports, audit };
}
const headers = { 'x-tenant-id': tenantId, 'idempotency-key': 'event-1' };
afterEach(() => vi.restoreAllMocks());

describe('opt-in finding action handlers', () => {
  it.each([
    ['reverify', { headers, url: '/findings/finding-1/reverify' }],
    [
      'dismiss',
      { headers, url: '/findings/finding-1/dismiss', payload: { reason: 'false positive' } },
    ],
  ] as const)('refuses cross-tenant %s before mutation', async (operation, request) => {
    const { app, ports } = setup({}, otherTenant);
    const response = await app.inject({ method: 'POST', ...request });
    expect(response.statusCode).toBe(403);
    expect(ports.resolvePublishedFinding).not.toHaveBeenCalled();
    expect(ports.reverifySink).not.toHaveBeenCalled();
    expect(ports.feedbackSink).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([
    ['reverify', '/findings/finding-1/reverify', undefined],
    ['dismiss', '/findings/finding-1/dismiss', { reason: 'why' }],
  ] as const)('fails closed on revoked read access for %s', async (_operation, url, payload) => {
    const isolated = Fastify();
    const audit = auditStore();
    const ports: FindingActionOptions = {
      resolvePublishedFinding: vi.fn(async () => state),
      lookupPermission: vi.fn(async ({ operation }) => evidence(operation)),
      audit: vi.fn(async () => {}),
      reverifySink: vi.fn(async () => {}),
      feedbackSink: vi.fn(async () => {}),
    };
    registerAuthorization(isolated, { audit, resolve: vi.fn(async () => null) });
    registerFindingActionHandlers(isolated, ports);
    const response = await isolated.inject({
      method: 'POST',
      url,
      headers,
      ...(payload ? { payload } : {}),
    });
    expect(response.statusCode).toBe(403);
    expect(ports.lookupPermission).not.toHaveBeenCalled();
    expect(ports.feedbackSink).not.toHaveBeenCalled();
    await isolated.close();
  });

  it.each([
    ['reverify', '/findings/finding-1/reverify', undefined],
    ['dismiss', '/findings/finding-1/dismiss', { reason: 'why' }],
  ] as const)('denies a swapped finding for %s', async (operation, url, payload) => {
    const { app, ports } = setup({
      resolvePublishedFinding: vi.fn(async () => ({ ...state, id: 'finding-2' })),
    });
    const response = await app.inject({
      method: 'POST',
      url,
      headers,
      ...(payload ? { payload } : {}),
    });
    expect(response.statusCode).toBe(404);
    expect(ports.lookupPermission).not.toHaveBeenCalled();
    expect(ports.reverifySink).not.toHaveBeenCalled();
    expect(ports.feedbackSink).not.toHaveBeenCalled();
    expect(ports.audit).toHaveBeenCalledWith(expect.anything(), { operation, outcome: 'denied' });
    await app.close();
  });

  it.each([
    ['reverify', '/findings/finding-1/reverify', undefined],
    ['dismiss', '/findings/finding-1/dismiss', { reason: 'why' }],
  ] as const)('requires the exact operation grant for %s', async (operation, url, payload) => {
    const { app, ports } = setup({
      lookupPermission: vi.fn(async () =>
        evidence(operation === 'dismiss' ? 'reverify' : 'dismiss'),
      ),
    });
    const response = await app.inject({
      method: 'POST',
      url,
      headers,
      ...(payload ? { payload } : {}),
    });
    expect(response.statusCode).toBe(403);
    expect(ports.audit).toHaveBeenCalledWith(expect.anything(), { operation, outcome: 'denied' });
    expect(ports.reverifySink).not.toHaveBeenCalled();
    expect(ports.feedbackSink).not.toHaveBeenCalled();
    await app.close();
  });

  it('routes an authorized reverify to the injected request sink with stable identity', async () => {
    const { app, ports } = setup();
    const response = await app.inject({
      method: 'POST',
      url: '/findings/finding-1/reverify',
      headers,
    });
    expect(response.statusCode).toBe(202);
    expect(ports.reverifySink).toHaveBeenCalledWith({
      findingId: 'finding-1',
      reviewRunId: 'run-1',
      installationId: 56,
      headSha: 'a'.repeat(40),
      requestId: `api:reverify:${createHash('sha256')
        .update(JSON.stringify(['reverify', 'user-7', 'finding-1', 'run-1']))
        .digest('hex')}:event-1`,
    });
    await app.close();
  });

  it('replays reverify with the same trusted request identity', async () => {
    const { app, ports } = setup();
    const req = { method: 'POST' as const, url: '/findings/finding-1/reverify', headers };
    expect((await app.inject(req)).statusCode).toBe(202);
    expect((await app.inject(req)).statusCode).toBe(202);
    expect(ports.reverifySink).toHaveBeenCalledTimes(2);
    expect(vi.mocked(ports.reverifySink).mock.calls[0]?.[0]).toEqual(
      vi.mocked(ports.reverifySink).mock.calls[1]?.[0],
    );
    await app.close();
  });

  it('records schema-validated API dismissal feedback and replays with stable identity', async () => {
    const { app, ports } = setup();
    const req = {
      method: 'POST' as const,
      url: '/findings/finding-1/dismiss',
      headers,
      payload: { reason: 'false positive' },
    };
    expect((await app.inject(req)).statusCode).toBe(202);
    expect((await app.inject(req)).statusCode).toBe(202);
    expect(ports.feedbackSink).toHaveBeenCalledTimes(2);
    expect(ports.feedbackSink).toHaveBeenLastCalledWith({
      findingId: 'finding-1',
      reviewRunId: 'run-1',
      kind: 'dismiss',
      source: 'api',
      actorType: 'user',
      actorId: 'user-7',
      reason: 'false positive',
      occurredAt: '2026-12-30T17:00:00.000Z',
      idempotencyKey: `api:dismiss:${createHash('sha256')
        .update(JSON.stringify(['dismiss', 'user-7', 'finding-1', 'run-1']))
        .digest('hex')}:event-1`,
    });
    await app.close();
  });

  it.each(['reverify', 'dismiss'] as const)(
    'does not act when %s audit cannot be committed',
    async (operation) => {
      const { app, ports } = setup({
        audit: vi.fn(async () => {
          throw new Error('audit offline');
        }),
      });
      const response = await app.inject({
        method: 'POST',
        url: `/findings/finding-1/${operation}`,
        headers,
        ...(operation === 'dismiss' ? { payload: { reason: 'why' } } : {}),
      });
      expect(response.statusCode).toBe(503);
      expect(ports.reverifySink).not.toHaveBeenCalled();
      expect(ports.feedbackSink).not.toHaveBeenCalled();
      await app.close();
    },
  );

  it.each(['reverify', 'dismiss'] as const)(
    'fails closed on %s recording failure',
    async (operation) => {
      const { app, ports } = setup({
        ...(operation === 'reverify'
          ? {
              reverifySink: vi.fn(async () => {
                throw new Error('offline');
              }),
            }
          : {
              feedbackSink: vi.fn(async () => {
                throw new Error('offline');
              }),
            }),
      });
      const response = await app.inject({
        method: 'POST',
        url: `/findings/finding-1/${operation}`,
        headers,
        ...(operation === 'dismiss' ? { payload: { reason: 'why' } } : {}),
      });
      expect(response.statusCode).toBe(503);
      expect(ports.audit).toHaveBeenCalledWith(expect.anything(), {
        operation,
        outcome: 'allowed',
      });
      await app.close();
    },
  );
});
