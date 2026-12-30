import { WORKFLOW_NODE_TYPES, WorkflowDocumentSchema } from '@ctr/core';
import {
  checkWorkflowPresetIndependence,
  type WorkflowIndependenceSnapshot,
} from './workflow-tier-independence.js';
import type { FastifyInstance } from 'fastify';

const GATE_NODE_TYPES = new Set(['budget', 'consensus', 'human']);

export interface WorkflowTenantPolicySnapshot {
  readonly tenantId: string;
  readonly requiredGateTypes: readonly string[];
  /** Maximum declared cost for a node, keyed by workflow node id, in micro-USD. */
  readonly nodeCostCeilingsMicrousd: Readonly<Record<string, number>>;
  /** A present array, including an empty one, is a complete trusted inventory. */
  readonly availableModelTurns?: readonly WorkflowModelTurnPin[];
  /** Complete trusted pools resolved for exact workflow versions and presets. */
  readonly workflowIndependence?: WorkflowIndependenceSnapshot;
}

export interface WorkflowModelTurnPin {
  readonly provider: string;
  readonly model: string;
  readonly modelRevision: string;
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
  const validCeilings = Object.entries(candidate.nodeCostCeilingsMicrousd).every(
    ([id, ceiling]) => id.length > 0 && Number.isSafeInteger(ceiling) && (ceiling as number) >= 0,
  );
  if (!validCeilings) return false;
  if (Object.hasOwn(candidate, 'availableModelTurns')) {
    if (!Array.isArray(candidate.availableModelTurns)) return false;
    const pins = candidate.availableModelTurns;
    const keys = new Set<string>();
    for (const pin of pins) {
      if (typeof pin !== 'object' || pin === null || Array.isArray(pin)) return false;
      const entry = pin as Record<string, unknown>;
      if (
        Object.keys(entry).length !== 3 ||
        typeof entry.provider !== 'string' ||
        typeof entry.model !== 'string' ||
        typeof entry.modelRevision !== 'string' ||
        !entry.provider ||
        !entry.model ||
        !entry.modelRevision
      )
        return false;
      const key = JSON.stringify([entry.provider, entry.model, entry.modelRevision]);
      if (keys.has(key)) return false;
      keys.add(key);
    }
  }
  return true;
}

function hasCompleteModelInventory(
  policy: WorkflowTenantPolicySnapshot,
): policy is WorkflowTenantPolicySnapshot & {
  readonly availableModelTurns: readonly WorkflowModelTurnPin[];
} {
  return Array.isArray(policy.availableModelTurns);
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
        ...(!policy || !result.success || !policy.workflowIndependence
          ? [
              {
                code: 'independence_unavailable',
                path: [],
                message:
                  'Reviewer independence must be verified against resolved assignments before activation.',
              },
            ]
          : []),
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
          let sawRoutingNode = false;
          let independenceUnavailable = false;
          for (const [index, node] of result.data.nodes.entries()) {
            if (node.type !== 'routing') continue;
            sawRoutingNode = true;
            if (!policy.workflowIndependence) {
              independenceUnavailable = true;
              continue;
            }
            const independence = checkWorkflowPresetIndependence(
              policy.workflowIndependence,
              tenantId,
              result.data.key,
              result.data.version,
              node.config.preset,
            );
            if (independence.status === 'unavailable') independenceUnavailable = true;
            if (independence.status === 'conflict')
              errors.push({
                code: 'independence_conflict',
                path: ['nodes', String(index), 'config', 'preset'],
                message: `Routing node ${node.id} resolves to reviewer pools that do not satisfy the preset independence requirement.`,
              });
          }
          if (!sawRoutingNode || independenceUnavailable)
            errors.push({
              code: 'independence_unavailable',
              path: [],
              message:
                'Reviewer independence must be verified against resolved assignments before activation.',
            });
          if (hasCompleteModelInventory(policy)) {
            const availablePins = new Set(
              policy.availableModelTurns.map((pin) =>
                JSON.stringify([pin.provider, pin.model, pin.modelRevision]),
              ),
            );
            result.data.nodes.forEach((node, index) => {
              if (
                node.type === 'model_turn' &&
                !availablePins.has(
                  JSON.stringify([
                    node.config.provider,
                    node.config.model,
                    node.config.modelRevision,
                  ]),
                )
              )
                errors.push({
                  code: 'model_turn_unavailable',
                  path: ['nodes', String(index), 'config'],
                  message: `Model turn ${node.id} (${node.config.provider}/${node.config.model}@${node.config.modelRevision}) is not in the tenant's available pinned model inventory.`,
                });
            });
          }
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
