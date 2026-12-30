import { WORKFLOW_NODE_TYPES, WorkflowDocumentSchema } from '@ctr/core';
import type { FastifyInstance } from 'fastify';

const GATE_NODE_TYPES = new Set(['budget', 'consensus', 'human']);

export interface WorkflowTenantPolicySnapshot {
  readonly tenantId: string;
  readonly requiredGateTypes: readonly string[];
  /** Maximum declared cost for a node, keyed by workflow node id, in micro-USD. */
  readonly nodeCostCeilingsMicrousd: Readonly<Record<string, number>>;
}

export interface WorkflowPolicyReader {
  read(tenantId: string): Promise<WorkflowTenantPolicySnapshot>;
}

function isPolicySnapshot(value: unknown, tenantId: string): value is WorkflowTenantPolicySnapshot {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.tenantId !== tenantId ||
    !Array.isArray(candidate.requiredGateTypes) ||
    !candidate.requiredGateTypes.every(
      (type) =>
        typeof type === 'string' &&
        WORKFLOW_NODE_TYPES.includes(type as (typeof WORKFLOW_NODE_TYPES)[number]),
    ) ||
    new Set(candidate.requiredGateTypes).size !== candidate.requiredGateTypes.length ||
    typeof candidate.nodeCostCeilingsMicrousd !== 'object' ||
    candidate.nodeCostCeilingsMicrousd === null ||
    Array.isArray(candidate.nodeCostCeilingsMicrousd)
  )
    return false;
  return Object.entries(candidate.nodeCostCeilingsMicrousd).every(
    ([id, ceiling]) => id.length > 0 && Number.isSafeInteger(ceiling) && (ceiling as number) >= 0,
  );
}

/** This endpoint is a diagnostic, not an admission or activation decision. */
export function registerWorkflowValidation(
  app: FastifyInstance,
  policyReader?: WorkflowPolicyReader,
): void {
  app.post(
    '/workflow-versions/validate',
    {
      bodyLimit: 256 * 1024,
      config: {
        authorization: {
          kind: 'protected',
          action: 'workflow_validate',
          target: (request) => ({
            tenantId:
              typeof request.headers['x-tenant-id'] === 'string'
                ? request.headers['x-tenant-id']
                : '',
            scope: 'tenant',
          }),
        },
      },
    },
    async (request) => {
      const result = WorkflowDocumentSchema.safeParse(request.body);
      const errors = result.success
        ? []
        : result.error.issues.map((issue) => ({
            code: 'invalid_document',
            path: issue.path.map((part) => String(part)),
            message: issue.message,
          }));
      const tenantId =
        typeof request.headers['x-tenant-id'] === 'string' ? request.headers['x-tenant-id'] : '';
      let policy: WorkflowTenantPolicySnapshot | undefined;
      if (result.success && policyReader) {
        try {
          const snapshot: unknown = await policyReader.read(tenantId);
          if (isPolicySnapshot(snapshot, tenantId)) policy = snapshot;
        } catch {
          // Policy data is diagnostic input; reader failures stay unavailable.
        }
      }
      errors.push(
        {
          code: 'tier_mappings_unavailable',
          path: [],
          message:
            'Tenant tier mappings and model availability must be resolved before activation.',
        },
        {
          code: 'independence_unavailable',
          path: [],
          message:
            'Reviewer independence must be verified against resolved assignments before activation.',
        },
        {
          code: 'permissions_unavailable',
          path: [],
          message:
            'Repository, human and publication permissions must be verified before activation.',
        },
        ...(!policy
          ? [
              {
                code: 'mandatory_gates_unavailable',
                path: [],
                message: 'Tenant mandatory gates must be verified before activation.',
              },
            ]
          : []),
        {
          code: 'budget_policy_unavailable',
          path: [],
          message: 'Tenant and run budget policy must be verified before activation.',
        },
      );
      if (policy) {
        const presentTypes = new Set<string>(
          result.success ? result.data.nodes.map((node) => node.type) : [],
        );
        for (const type of policy.requiredGateTypes) {
          if (!presentTypes.has(type))
            errors.push({
              code: 'required_gate_missing',
              path: ['nodes'],
              message: `Required gate type ${type} is missing.`,
            });
        }
        if (result.success) {
          const nodesById = new Map(result.data.nodes.map((node) => [node.id, node]));
          for (const publisher of result.data.nodes) {
            if (publisher.type !== 'publisher') continue;
            const ancestors = new Set<string>();
            const pending = [...publisher.dependsOn];
            while (pending.length > 0) {
              const id = pending.pop()!;
              if (ancestors.has(id)) continue;
              ancestors.add(id);
              pending.push(...nodesById.get(id)!.dependsOn);
            }
            for (const type of policy.requiredGateTypes) {
              const gatesOfType = result.data.nodes.filter((node) => node.type === type);
              if (
                GATE_NODE_TYPES.has(type) &&
                gatesOfType.length > 0 &&
                !gatesOfType.some((node) => ancestors.has(node.id))
              ) {
                errors.push({
                  code: 'required_gate_not_before_publisher',
                  path: ['nodes', String(result.data.nodes.indexOf(publisher)), 'dependsOn'],
                  message: `Required ${type} gate is not an ancestor of publisher ${publisher.id}.`,
                });
              }
            }
          }
          for (const node of result.data.nodes) {
            const ceiling = policy.nodeCostCeilingsMicrousd[node.id];
            const declaredCost =
              'maxCostMicrousd' in node.config ? node.config.maxCostMicrousd : undefined;
            if (ceiling !== undefined && declaredCost !== undefined && declaredCost > ceiling)
              errors.push({
                code: 'node_cost_limit_exceeded',
                path: [
                  'nodes',
                  String(result.data.nodes.indexOf(node)),
                  'config',
                  'maxCostMicrousd',
                ],
                message: `Node ${node.id} exceeds its configured cost ceiling.`,
              });
          }
        }
      }
      return { valid: false, graphValid: result.success, complete: false, errors };
    },
  );
}
