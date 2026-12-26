import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import type { AuthorizationAuditStore } from '@ctr/db';
import { buildApp } from '../src/app.js';
import type { ProtectedAction, VerifiedPrincipal } from '../src/authorization.js';

// Exhaustive for the middleware's action vocabulary, not a role policy.
const actions: Record<ProtectedAction, true> = {
  review: true,
  tech_writer: true,
  review_read: true,
  workflow_validate: true,
  session: true,
};
const actionList = Object.keys(actions) as ProtectedAction[];
const tenantId = randomUUID();
const actor = { type: 'user', id: 'verified:matrix' } as const;
const config = parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });

describe('explicit authorization grants', () => {
  it.each(actionList)(
    'checks every single grant against %s and audits before effects',
    async (action) => {
      let principal: VerifiedPrincipal = { tenantId, actor, actions: [] };
      const audit = {
        writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>().mockResolvedValue(),
        writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
      };
      const effect = vi.fn().mockReturnValue({ ok: true });
      const app = buildApp({ config, authorization: { audit, resolve: async () => principal } });
      app.post(
        '/matrix',
        {
          config: {
            authorization: {
              kind: 'protected',
              action,
              target: () => ({ tenantId, scope: 'repository' }),
            },
          },
        },
        effect,
      );
      try {
        for (const grant of [undefined, ...actionList]) {
          principal = { tenantId, actor, actions: grant ? [grant] : [] };
          audit.writeTenant.mockClear();
          effect.mockClear();
          const permitted = grant === action;
          audit.writeTenant.mockImplementation(async () => {
            expect(effect).not.toHaveBeenCalled();
          });
          const response = await app.inject({ method: 'POST', url: '/matrix' });
          expect(response.statusCode).toBe(permitted ? 200 : 403);
          expect(effect).toHaveBeenCalledTimes(permitted ? 1 : 0);
          expect(audit.writeTenant).toHaveBeenCalledOnce();
          expect(audit.writeTenant).toHaveBeenCalledWith(
            expect.objectContaining({
              tenantId,
              actor,
              action,
              scope: 'repository',
              outcome: permitted ? 'allow' : 'deny',
              reason: permitted ? 'permitted' : 'access_denied',
            }),
            expect.any(AbortSignal),
          );
          expect(audit.writeSecurity).not.toHaveBeenCalled();
        }
        audit.writeTenant.mockRejectedValue(new Error('audit unavailable'));
        principal = { tenantId, actor, actions: [action] };
        effect.mockClear();
        expect((await app.inject({ method: 'POST', url: '/matrix' })).statusCode).toBe(503);
        expect(effect).not.toHaveBeenCalled();
      } finally {
        await app.close();
      }
    },
  );
});
