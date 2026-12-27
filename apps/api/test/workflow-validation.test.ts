import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import type { AuthorizationAuditStore } from '@ctr/db';
import { buildApp } from '../src/app.js';
import type { VerifiedPrincipal } from '../src/authorization.js';

const tenantId = randomUUID();
const principal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'user-1' },
  actions: ['workflow_validate'],
};
const document = {
  schemaVersion: 1,
  key: 'example',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'end', type: 'finish', dependsOn: ['start'], config: {} },
  ],
};
function setup(user: VerifiedPrincipal | null = principal, failAudit = false) {
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>(),
  };
  if (failAudit) audit.writeTenant.mockRejectedValue(new Error('private detail'));
  else audit.writeTenant.mockResolvedValue();
  audit.writeSecurity.mockResolvedValue();
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: { audit, resolve: async () => user },
  });
  const send = (payload: Record<string, unknown>, tenant = tenantId) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenant },
      payload,
    });
  return { app, audit, send };
}

describe('workflow validation endpoint', () => {
  it('does not certify a typed model when tenant availability is unknown', async () => {
    const { app, send } = setup();
    try {
      const response = await send({
        ...document,
        nodes: [
          document.nodes[0],
          {
            id: 'model',
            type: 'model_turn',
            dependsOn: ['start'],
            config: {
              provider: 'example',
              model: 'example-model',
              modelRevision: '1',
              context: 'fresh',
              maxOutputTokens: 100,
              timeoutMs: 1000,
              maxCostMicrousd: 1000,
            },
          },
          { ...document.nodes[1], dependsOn: ['model'] },
        ],
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({
          code: 'tier_mappings_unavailable',
          message: expect.stringContaining('model availability'),
        }),
      );
    } finally {
      await app.close();
    }
  });
  it('reports incomplete checks even when graph validation succeeds', async () => {
    const { app, audit, send } = setup();
    try {
      const response = await send(document);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(response.json().errors.map((issue: { code: string }) => issue.code)).toEqual([
        'tier_mappings_unavailable',
        'independence_unavailable',
        'permissions_unavailable',
        'mandatory_gates_unavailable',
        'budget_policy_unavailable',
      ]);
      expect(audit.writeTenant).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'allow', action: 'workflow_validate' }),
        expect.any(AbortSignal),
      );
    } finally {
      await app.close();
    }
  });
  it('returns actionable graph and shape errors and never certifies an invalid document', async () => {
    const { app, send } = setup();
    try {
      const response = await send({
        ...document,
        nodes: [document.nodes[0], { ...document.nodes[1], dependsOn: ['missing'] }],
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ valid: false, graphValid: false, complete: false });
      expect(response.json().errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'invalid_document',
            path: ['nodes'],
            message: expect.stringContaining('dependency'),
          }),
        ]),
      );
      const shape = await send({ ...document, version: 0 });
      expect(shape.json().errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'invalid_document', path: ['version'] }),
        ]),
      );
    } finally {
      await app.close();
    }
  });
  it.each([
    ['missing identity', null, tenantId, 403],
    ['missing permission', { ...principal, actions: [] }, tenantId, 403],
    ['different tenant', principal, randomUUID(), 403],
  ] as const)('denies %s before validation', async (_label, user, tenant, status) => {
    const { app, send } = setup(user);
    try {
      const response = await send(document, tenant);
      expect(response.statusCode).toBe(status);
      expect(response.body).not.toContain('graphValid');
    } finally {
      await app.close();
    }
  });
  it('fails closed if the audit is unavailable', async () => {
    const { app, send } = setup(principal, true);
    try {
      const response = await send(document);
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain('private detail');
      expect(response.body).not.toContain('graphValid');
    } finally {
      await app.close();
    }
  });
});
