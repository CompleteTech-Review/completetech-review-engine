import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type Inventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Inventory['resources'][number];
type BudgetValue = number | string;

interface NormalizedDeployment {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly replicas: number;
  readonly strategy: {
    readonly type: string;
    readonly rollingUpdate?: {
      readonly maxSurge?: BudgetValue;
      readonly maxUnavailable?: BudgetValue;
    };
  };
}

const LIMIT = 10000;
const MAX_REPLICAS = 1_000_000;
const key = (path: string, resource: NormalizedDeployment | Resource) =>
  JSON.stringify([
    path,
    resource.documentIndex,
    resource.apiVersion,
    resource.kind,
    resource.name,
    resource.namespace ?? null,
  ]);
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

function parseBudget(
  value: BudgetValue,
): { unit: 'count' | 'percent'; amount: number } | undefined {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_REPLICAS) return undefined;
    return { unit: 'count', amount: value };
  }
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,2})%$/.test(value)) return undefined;
  const amount = Number(value.slice(0, -1));
  if (amount > 100) return undefined;
  return { unit: 'percent', amount };
}

function effective(
  value: { unit: 'count' | 'percent'; amount: number },
  replicas: number,
  surge: boolean,
) {
  if (value.unit === 'count') return value.amount;
  const product = replicas * value.amount;
  return surge ? Math.floor((product + 99) / 100) : Math.floor(product / 100);
}

/** Checks explicitly supplied normalized Deployment rolling update budgets only. */
export function assessHelmRolloutBudget(input: {
  readonly inventory: Inventory;
  readonly deployments: readonly NormalizedDeployment[];
}) {
  if (
    !input?.inventory ||
    !Array.isArray(input.deployments) ||
    input.deployments.length > LIMIT ||
    !Array.isArray(input.inventory.resources)
  )
    throw new Error('invalid normalized input');

  const sources = new Map<string, Resource>();
  for (const resource of input.inventory.resources) {
    const resourceKey = key(resource.source.templatePath, resource);
    if (sources.has(resourceKey)) throw new Error('invalid normalized input');
    sources.set(resourceKey, resource);
  }

  const seen = new Set<string>();
  const findings: Array<Record<string, unknown>> = [];
  const diagnostics: Array<Record<string, unknown>> = [];
  const observations: Array<Record<string, unknown>> = [];
  for (const deployment of input.deployments) {
    if (
      !deployment ||
      typeof deployment.templatePath !== 'string' ||
      deployment.templatePath.length > 512 ||
      !/^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(deployment.templatePath) ||
      !Number.isSafeInteger(deployment.documentIndex) ||
      deployment.documentIndex < 0 ||
      !identifier(deployment.apiVersion) ||
      !identifier(deployment.kind) ||
      !identifier(deployment.name) ||
      (deployment.namespace !== undefined && !identifier(deployment.namespace)) ||
      deployment.kind !== 'Deployment' ||
      deployment.apiVersion !== 'apps/v1' ||
      !Number.isSafeInteger(deployment.replicas) ||
      deployment.replicas < 0 ||
      deployment.replicas > MAX_REPLICAS ||
      !deployment.strategy ||
      typeof deployment.strategy.type !== 'string' ||
      deployment.strategy.type.length > 64
    )
      throw new Error('invalid normalized input');

    const resourceKey = key(deployment.templatePath, deployment);
    const resource = sources.get(resourceKey);
    if (!resource) throw new Error('unbound normalized deployment');
    if (seen.has(resourceKey)) throw new Error('invalid normalized input');
    seen.add(resourceKey);
    const base = {
      chart: input.inventory.chart,
      renderRevision: input.inventory.renderRevision,
      apiVersion: resource.apiVersion,
      kind: resource.kind,
      name: resource.name,
      ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
      source: resource.source,
      evidenceLevel: 'static_tool' as const,
    };

    if (input.inventory.completeness !== 'complete') {
      diagnostics.push({ code: 'render-unavailable', ...base });
      continue;
    }
    if (deployment.strategy.type !== 'RollingUpdate') {
      diagnostics.push({ code: 'unsupported-strategy', ...base });
      continue;
    }
    const rollingUpdate = deployment.strategy.rollingUpdate;
    if (
      !rollingUpdate ||
      rollingUpdate.maxSurge === undefined ||
      rollingUpdate.maxUnavailable === undefined
    )
      continue;
    const surge = parseBudget(rollingUpdate.maxSurge);
    const unavailable = parseBudget(rollingUpdate.maxUnavailable);
    if (!surge || !unavailable) {
      diagnostics.push({ code: 'invalid-budget-value', ...base });
      continue;
    }
    if (surge.unit !== unavailable.unit) {
      diagnostics.push({ code: 'mixed-budget-units', ...base });
      continue;
    }
    if (surge.unit === 'count' && surge.amount === 0 && unavailable.amount === 0) {
      findings.push({ code: 'explicit-zero-rollout-budget', ...base });
      continue;
    }
    observations.push({
      ...base,
      replicas: deployment.replicas,
      maxSurge: effective(surge, deployment.replicas, true),
      maxUnavailable: effective(unavailable, deployment.replicas, false),
      unit: surge.unit,
    });
  }
  return { findings, diagnostics, observations, evidenceCeiling: 'static_tool' as const };
}
