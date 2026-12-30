import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '@ctr/config';
import type { AuthorizationAuditStore } from '@ctr/db';
import { buildApp } from '../src/app.js';
import type { VerifiedPrincipal } from '../src/authorization.js';
import type { WorkflowTenantPolicySnapshot } from '../src/workflow-validation.js';
import type { WorkflowIndependenceSnapshot } from '../src/workflow-tier-independence.js';

const tenantId = randomUUID();
const principal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'user-1' },
  actions: ['workflow_validate'],
};
const document = {
  schemaVersion: 1,
  key: 'independent-review',
  version: 3,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'route', type: 'routing', dependsOn: ['start'], config: { preset: 'deep-review' } },
    { id: 'end', type: 'finish', dependsOn: ['route'], config: {} },
  ],
};
const fingerprint = (letter: string) => `sha256:${letter.repeat(64)}`;
const members = (identity: string, provider: string) => [
  { modelIdentity: identity, providerFingerprint: fingerprint(provider) },
];
function snapshot(
  pools: WorkflowIndependenceSnapshot['resolvedPresets'][number]['pools'],
  overrides: Partial<WorkflowIndependenceSnapshot['resolvedPresets'][number]> = {},
  trustedTenant = tenantId,
): WorkflowIndependenceSnapshot {
  return {
    tenantId: trustedTenant,
    resolvedPresets: [
      {
        workflowKey: document.key,
        workflowVersion: document.version,
        preset: 'deep-review',
        mappingVersion: 4,
        pools,
        vendorPairs: [{ first: 'deep', second: 'verifier' }],
        ...overrides,
      },
    ],
  };
}
function setup(independence?: WorkflowIndependenceSnapshot) {
  const audit = {
    writeTenant: async () => undefined,
    writeSecurity: async () => undefined,
  } satisfies Pick<AuthorizationAuditStore, 'writeTenant' | 'writeSecurity'>;
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: { audit, resolve: async () => principal },
    workflowPolicyReader: {
      read: async (): Promise<WorkflowTenantPolicySnapshot> => ({
        tenantId,
        requiredGateTypes: [],
        nodeCostCeilingsMicrousd: {},
        ...(independence ? { workflowIndependence: independence } : {}),
      }),
    },
  });
  return {
    app,
    send: (payload = document) =>
      app.inject({
        method: 'POST',
        url: '/workflow-versions/validate',
        headers: { 'x-tenant-id': tenantId },
        payload,
      }),
  };
}

describe('workflow tier independence diagnostics', () => {
  it.each([
    [
      'aliases of one model',
      [
        { tier: 'deep', members: members('canonical-model', 'a') },
        { tier: 'verifier', members: members('canonical-model', 'b') },
      ],
    ],
    [
      'overlapping fallback pools',
      [
        {
          tier: 'deep',
          members: [...members('deep-a', 'a'), ...members('deep-b', 'b')],
        },
        { tier: 'verifier', members: members('verifier-a', 'b') },
      ],
    ],
    [
      'same vendor for deep and verifier',
      [
        { tier: 'deep', members: members('deep-model', 'a') },
        { tier: 'verifier', members: members('verify-model', 'a') },
      ],
    ],
  ] as const)(
    'locates %s at routing node without exposing pool inventory',
    async (_name, pools) => {
      const { app, send } = setup(snapshot(pools));
      try {
        const response = await send();
        const error = response
          .json()
          .errors.find((entry: { code: string }) => entry.code === 'independence_conflict');
        expect(error).toMatchObject({
          path: ['nodes', '1', 'config', 'preset'],
          message: expect.stringContaining('route'),
        });
        expect(response.body).not.toContain('canonical-model');
        expect(response.body).not.toContain('deep-model');
        expect(response.json().errors.map((entry: { code: string }) => entry.code)).not.toContain(
          'independence_unavailable',
        );
      } finally {
        await app.close();
      }
    },
  );

  it('accepts complete independent assignments while keeping the diagnostic incomplete', async () => {
    const { app, send } = setup(
      snapshot([
        { tier: 'deep', members: members('deep-model', 'a') },
        { tier: 'verifier', members: members('verify-model', 'b') },
      ]),
    );
    try {
      const response = await send();
      expect(response.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(response.json().errors.map((entry: { code: string }) => entry.code)).not.toContain(
        'independence_unavailable',
      );
      expect(response.json().errors.map((entry: { code: string }) => entry.code)).not.toContain(
        'independence_conflict',
      );
    } finally {
      await app.close();
    }
  });

  it.each([
    [
      'stale workflow version',
      snapshot(
        [
          { tier: 'deep', members: members('m1', 'a') },
          { tier: 'verifier', members: members('m2', 'b') },
        ],
        { workflowVersion: 2 },
      ),
    ],
    [
      'unestablished mapping version',
      snapshot(
        [
          { tier: 'deep', members: members('m1', 'a') },
          { tier: 'verifier', members: members('m2', 'b') },
        ],
        { mappingVersion: 0 },
      ),
    ],
    [
      'different tenant',
      snapshot(
        [
          { tier: 'deep', members: members('m1', 'a') },
          { tier: 'verifier', members: members('m2', 'b') },
        ],
        {},
        randomUUID(),
      ),
    ],
    ['missing required pool', snapshot([{ tier: 'deep', members: members('m1', 'a') }])],
  ])('keeps %s unavailable', async (_name, readback) => {
    const { app, send } = setup(readback);
    try {
      const response = await send();
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({ code: 'independence_unavailable', path: [] }),
      );
      expect(response.json().errors.map((entry: { code: string }) => entry.code)).not.toContain(
        'independence_conflict',
      );
    } finally {
      await app.close();
    }
  });

  it('keeps independence unavailable without a trusted resolved readback', async () => {
    const { app, send } = setup();
    try {
      expect((await send()).json().errors).toContainEqual(
        expect.objectContaining({ code: 'independence_unavailable' }),
      );
    } finally {
      await app.close();
    }
  });
});
