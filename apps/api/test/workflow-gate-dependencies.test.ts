import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import type { AuthorizationAuditStore } from '@ctr/db';
import { buildApp } from '../src/app.js';
import type { VerifiedPrincipal } from '../src/authorization.js';
import type { WorkflowPolicyReader } from '../src/workflow-validation.js';

const tenantId = randomUUID();
const principal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'user-1' },
  actions: ['workflow_validate'],
};
const policy = {
  tenantId,
  requiredGateTypes: ['budget'],
  nodeCostCeilingsMicrousd: {},
};
type Node = Record<string, unknown> & { id: string; type: string; dependsOn: string[] };
const trigger: Node = {
  id: 'start',
  type: 'trigger',
  dependsOn: [],
  config: { event: 'pull_request' },
};
const gate: Node = {
  id: 'budget-check',
  type: 'budget',
  dependsOn: ['start'],
  config: { maxCostMicrousd: 1000, exhaustion: 'stop_run' },
};
const publisher = (id: string, dependsOn: string[]): Node => ({
  id,
  type: 'publisher',
  dependsOn,
  config: { channel: 'github', mode: 'dry_run', timeoutMs: 1000 },
});
const finish = (dependsOn: string[]): Node => ({
  id: 'end',
  type: 'finish',
  dependsOn,
  config: {},
});
function setup(reader?: WorkflowPolicyReader) {
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>().mockResolvedValue(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
  };
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: { audit, resolve: async () => principal },
    ...(reader ? { workflowPolicyReader: reader } : {}),
  });
  const send = (nodes: Node[]) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenantId },
      payload: { schemaVersion: 1, key: 'example', version: 1, nodes },
    });
  return { app, send };
}
const readPolicy: WorkflowPolicyReader = { read: async () => policy };

describe('workflow required gate publisher dependencies', () => {
  it('accepts a required gate reached through transitive dependencies', async () => {
    const { app, send } = setup(readPolicy);
    try {
      const response = await send([
        trigger,
        gate,
        { id: 'work', type: 'routing', dependsOn: ['budget-check'], config: { preset: 'default' } },
        publisher('publish', ['work']),
        finish(['publish']),
      ]);
      expect(response.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(response.json().errors).not.toContainEqual(
        expect.objectContaining({ code: 'required_gate_not_before_publisher' }),
      );
    } finally {
      await app.close();
    }
  });

  it('reports only the publisher that is not covered when publishers differ', async () => {
    const { app, send } = setup(readPolicy);
    try {
      const response = await send([
        trigger,
        gate,
        publisher('covered-publish', ['budget-check']),
        publisher('uncovered-publish', ['start']),
        finish(['covered-publish', 'uncovered-publish']),
      ]);
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({
          code: 'required_gate_not_before_publisher',
          message: 'Required budget gate is not an ancestor of publisher uncovered-publish.',
        }),
      );
      expect(
        response
          .json()
          .errors.filter(
            (issue: { code: string }) => issue.code === 'required_gate_not_before_publisher',
          ),
      ).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('reports an existing sibling gate that joins only at finish', async () => {
    const { app, send } = setup(readPolicy);
    try {
      const response = await send([
        trigger,
        gate,
        publisher('publish', ['start']),
        finish(['budget-check', 'publish']),
      ]);
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({
          code: 'required_gate_not_before_publisher',
          message: expect.stringContaining('publisher publish'),
        }),
      );
    } finally {
      await app.close();
    }
  });

  it('keeps the missing type diagnostic when no required gate exists', async () => {
    const { app, send } = setup(readPolicy);
    try {
      const response = await send([trigger, publisher('publish', ['start']), finish(['publish'])]);
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({
          code: 'required_gate_missing',
          message: expect.stringContaining('budget'),
        }),
      );
      expect(response.json().errors).not.toContainEqual(
        expect.objectContaining({ code: 'required_gate_not_before_publisher' }),
      );
    } finally {
      await app.close();
    }
  });

  it('keeps policy unavailable when the trusted snapshot cannot be read', async () => {
    const reader: WorkflowPolicyReader = {
      read: async () => {
        throw new Error('offline');
      },
    };
    const { app, send } = setup(reader);
    try {
      const response = await send([
        trigger,
        gate,
        publisher('publish', ['start']),
        finish(['budget-check', 'publish']),
      ]);
      expect(response.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({ code: 'mandatory_gates_unavailable' }),
      );
      expect(response.json().errors).not.toContainEqual(
        expect.objectContaining({ code: 'required_gate_not_before_publisher' }),
      );
    } finally {
      await app.close();
    }
  });
});
