import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';
import type { VerifiedPrincipal } from '../src/authorization.js';
import type {
  WorkflowPolicyReader,
  WorkflowTenantPolicySnapshot,
} from '../src/workflow-validation.js';

const tenantId = randomUUID();
const principal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'user-1' },
  actions: ['workflow_validate'],
};
const baseSnapshot: WorkflowTenantPolicySnapshot = {
  tenantId,
  requiredGateTypes: [],
  nodeCostCeilingsMicrousd: {},
};
const modelConfig = {
  provider: 'provider-a',
  model: 'shared-name',
  modelRevision: 'rev-1',
  context: 'fresh',
  maxOutputTokens: 100,
  timeoutMs: 1000,
  maxCostMicrousd: 1000,
};
const document = (nodes: unknown[]) => ({ schemaVersion: 1, key: 'example', version: 1, nodes });
const modelNode = (id: string, dependsOn: string[], config = modelConfig) => ({
  id,
  type: 'model_turn',
  dependsOn,
  config,
});

function setup(read: WorkflowPolicyReader['read']) {
  const reader = { read: vi.fn(read) };
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: {
      audit: { writeTenant: vi.fn().mockResolvedValue(undefined), writeSecurity: vi.fn() },
      resolve: async () => principal,
    },
    workflowPolicyReader: reader,
  });
  const send = (payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenantId },
      payload,
    });
  return { app, reader, send };
}

describe('workflow model availability diagnostics', () => {
  it('matches provider, model and revision together and reports a node config path', async () => {
    const h = setup(async () => ({
      ...baseSnapshot,
      availableModelTurns: [
        { provider: 'provider-b', model: 'shared-name', modelRevision: 'rev-1' },
      ],
    }));
    try {
      const response = await h.send(
        document([
          { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
          modelNode('model', ['start']),
          { id: 'end', type: 'finish', dependsOn: ['model'], config: {} },
        ]),
      );
      expect(response.json().graphValid).toBe(true);
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({
          code: 'model_turn_unavailable',
          path: ['nodes', '1', 'config'],
          message: expect.stringContaining('provider-a/shared-name@rev-1'),
        }),
      );
      expect(response.json().errors.map((issue: { code: string }) => issue.code)).toContain(
        'tier_mappings_unavailable',
      );
    } finally {
      await h.app.close();
    }
  });

  it('reports a mismatched revision and accepts a valid continued pair with exact pins', async () => {
    const h = setup(async () => ({
      ...baseSnapshot,
      availableModelTurns: [
        { provider: 'provider-a', model: 'shared-name', modelRevision: 'rev-2' },
      ],
    }));
    try {
      const mismatch = await h.send(
        document([
          { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
          modelNode('model', ['start']),
          { id: 'end', type: 'finish', dependsOn: ['model'], config: {} },
        ]),
      );
      expect(mismatch.json().errors).toContainEqual(
        expect.objectContaining({ code: 'model_turn_unavailable', path: ['nodes', '1', 'config'] }),
      );

      const continued = await h.send(
        document([
          { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
          modelNode('first', ['start'], { ...modelConfig, modelRevision: 'rev-2' }),
          modelNode('second', ['first'], {
            ...modelConfig,
            modelRevision: 'rev-2',
            context: 'continued',
          }),
          { id: 'end', type: 'finish', dependsOn: ['second'], config: {} },
        ]),
      );
      expect(continued.json().graphValid).toBe(true);
      expect(continued.json().errors).not.toContainEqual(
        expect.objectContaining({ code: 'model_turn_unavailable' }),
      );
    } finally {
      await h.app.close();
    }
  });

  it('distinguishes a confirmed empty inventory from unavailable inventory evidence', async () => {
    for (const [snapshot, hasAvailabilityDiagnostic] of [
      [{ ...baseSnapshot, availableModelTurns: [] }, true],
      [baseSnapshot, false],
      [
        {
          ...baseSnapshot,
          availableModelTurns: [
            { provider: 'provider-a', model: 'shared-name', modelRevision: 'rev-1' },
            { provider: 'provider-a', model: 'shared-name', modelRevision: 'rev-1' },
          ],
        },
        false,
      ],
      [
        {
          ...baseSnapshot,
          availableModelTurns: [{ provider: 'provider-a', model: 'shared-name', modelRevision: 1 }],
        },
        false,
      ],
      [{ ...baseSnapshot, tenantId: randomUUID(), availableModelTurns: [] }, false],
    ] as const) {
      const h = setup(async () => snapshot as WorkflowTenantPolicySnapshot);
      try {
        const response = await h.send(
          document([
            { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
            modelNode('model', ['start']),
            { id: 'end', type: 'finish', dependsOn: ['model'], config: {} },
          ]),
        );
        const codes = response.json().errors.map((issue: { code: string }) => issue.code);
        expect(codes.includes('model_turn_unavailable')).toBe(hasAvailabilityDiagnostic);
      } finally {
        await h.app.close();
      }
    }
  });

  it('does not call the reader for an invalid graph', async () => {
    const h = setup(async () => ({ ...baseSnapshot, availableModelTurns: [] }));
    try {
      const response = await h.send(
        document([
          { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
          modelNode('model', ['missing']),
          { id: 'end', type: 'finish', dependsOn: ['model'], config: {} },
        ]),
      );
      expect(response.json().graphValid).toBe(false);
      expect(h.reader.read).not.toHaveBeenCalled();
    } finally {
      await h.app.close();
    }
  });
});
