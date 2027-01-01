import { WORKFLOW_NODE_TYPES, WorkflowDocumentSchema } from '@ctr/core';
import type { FastifyInstance } from 'fastify';

const GATE_NODE_TYPES = new Set(['budget', 'consensus', 'human']);

export interface WorkflowTenantPolicySnapshot {
  readonly tenantId: string;
  readonly requiredGateTypes: readonly string[];
  /** Maximum declared cost for a node, keyed by workflow node id, in micro-USD. */
  readonly nodeCostCeilingsMicrousd: Readonly<Record<string, number>>;
  /** A present array, including an empty one, is a complete trusted inventory. */
  readonly availableModelTurns?: readonly WorkflowModelTurnPin[];
}

export interface WorkflowModelTurnPin {
  readonly provider: string;
  readonly model: string;
  readonly modelRevision: string;
}

export interface WorkflowPolicyReader {
  read(tenantId: string): Promise<WorkflowTenantPolicySnapshot>;
}

function capturePolicySnapshot(
  value: unknown,
  tenantId: string,
): WorkflowTenantPolicySnapshot | undefined {
  try {
    if (typeof value !== 'object' || value === null) return undefined;
    const candidate = value as Record<string, unknown>;
    const capturedTenantId = candidate.tenantId;
    const rawGateTypes = candidate.requiredGateTypes;
    const rawCeilings = candidate.nodeCostCeilingsMicrousd;
    if (
      capturedTenantId !== tenantId ||
      !Array.isArray(rawGateTypes) ||
      typeof rawCeilings !== 'object' ||
      rawCeilings === null ||
      Array.isArray(rawCeilings)
    )
      return undefined;

    const requiredGateTypes: string[] = [];
    const gateCount = rawGateTypes.length;
    for (let index = 0; index < gateCount; index++) {
      if (!Object.hasOwn(rawGateTypes, index)) return undefined;
      const type: unknown = rawGateTypes[index];
      if (
        typeof type !== 'string' ||
        !WORKFLOW_NODE_TYPES.includes(type as (typeof WORKFLOW_NODE_TYPES)[number])
      )
        return undefined;
      requiredGateTypes.push(type);
    }
    if (new Set(requiredGateTypes).size !== requiredGateTypes.length) return undefined;

    const nodeCostCeilingsMicrousd: Record<string, number> = Object.create(null) as Record<
      string,
      number
    >;
    for (const id of Object.keys(rawCeilings)) {
      const ceiling: unknown = (rawCeilings as Record<string, unknown>)[id];
      if (id.length === 0 || !Number.isSafeInteger(ceiling) || (ceiling as number) < 0)
        return undefined;
      nodeCostCeilingsMicrousd[id] = ceiling as number;
    }

    const hasInventory = Object.hasOwn(candidate, 'availableModelTurns');
    let availableModelTurns: WorkflowModelTurnPin[] | undefined;
    if (hasInventory) {
      const rawPins = candidate.availableModelTurns;
      if (!Array.isArray(rawPins)) return undefined;
      availableModelTurns = [];
      const pinCount = rawPins.length;
      const keys = new Set<string>();
      for (let index = 0; index < pinCount; index++) {
        if (!Object.hasOwn(rawPins, index)) return undefined;
        const pin: unknown = rawPins[index];
        if (typeof pin !== 'object' || pin === null || Array.isArray(pin)) return undefined;
        const entry = pin as Record<string, unknown>;
        const entryKeys = Object.keys(entry);
        const requiredPinKeys = ['provider', 'model', 'modelRevision'];
        if (
          entryKeys.length !== requiredPinKeys.length ||
          requiredPinKeys.some((key) => !Object.hasOwn(entry, key) || !entryKeys.includes(key))
        )
          return undefined;
        const provider: unknown = entry.provider;
        const model: unknown = entry.model;
        const modelRevision: unknown = entry.modelRevision;
        if (
          typeof provider !== 'string' ||
          typeof model !== 'string' ||
          typeof modelRevision !== 'string' ||
          !provider ||
          !model ||
          !modelRevision
        )
          return undefined;
        const key = JSON.stringify([provider, model, modelRevision]);
        if (keys.has(key)) return undefined;
        keys.add(key);
        availableModelTurns.push({ provider, model, modelRevision });
      }
    }

    return {
      tenantId: capturedTenantId,
      requiredGateTypes,
      nodeCostCeilingsMicrousd,
      ...(hasInventory ? { availableModelTurns: availableModelTurns! } : {}),
    };
  } catch {
    return undefined;
  }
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
          policy = capturePolicySnapshot(snapshot, tenantId);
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
