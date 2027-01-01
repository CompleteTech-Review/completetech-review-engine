import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];

export interface HelmDeploymentObservation {
  readonly apiVersion: 'apps/v1';
  readonly kind: 'Deployment';
  readonly name: string;
  readonly namespace?: string;
  readonly selector: {
    readonly matchLabels: Readonly<Record<string, string>>;
    readonly matchExpressions?: readonly {
      readonly key: string;
      readonly operator: 'In' | 'NotIn' | 'Exists' | 'DoesNotExist';
      readonly values?: readonly string[];
    }[];
  };
}

export interface HelmDeploymentSelectorImmutabilityFinding {
  readonly code: 'immutable-deployment-selector-changed';
  readonly apiVersion: 'apps/v1';
  readonly kind: 'Deployment';
  readonly name: string;
  readonly namespace?: string;
  readonly beforeSource: Resource['source'];
  readonly afterSource: Resource['source'];
  readonly evidenceLevel: 'static_tool';
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const deploymentIdentity = (value: { name: string; namespace?: string }) =>
  JSON.stringify([value.namespace ?? null, value.name]);

function normalizeSelector(selector: HelmDeploymentObservation['selector']): string {
  if (!selector || typeof selector !== 'object') throw new Error('invalid normalized input');
  const labels = selector.matchLabels;
  if (!labels || typeof labels !== 'object' || Array.isArray(labels))
    throw new Error('invalid normalized input');
  const labelEntries = Object.entries(labels);
  if (labelEntries.length > LIMIT) throw new Error('invalid normalized input');
  for (const [key, value] of labelEntries) {
    if (!identifier(key) || typeof value !== 'string' || value.length > 256)
      throw new Error('invalid normalized input');
  }
  const expressions = selector.matchExpressions ?? [];
  if (!Array.isArray(expressions) || expressions.length > LIMIT)
    throw new Error('invalid normalized input');
  const normalizedExpressions = expressions.map((expression) => {
    if (!expression || !identifier(expression.key)) throw new Error('invalid normalized input');
    const { operator, values } = expression;
    if (!['In', 'NotIn', 'Exists', 'DoesNotExist'].includes(operator))
      throw new Error('invalid normalized input');
    const valuesProvided = values !== undefined;
    if (
      (valuesProvided && (!Array.isArray(values) || values.length > LIMIT)) ||
      ((operator === 'In' || operator === 'NotIn') && (!values || values.length === 0)) ||
      ((operator === 'Exists' || operator === 'DoesNotExist') &&
        valuesProvided &&
        values!.length > 0)
    )
      throw new Error('invalid normalized input');
    const canonicalValues = [...(values ?? [])];
    if (canonicalValues.some((value) => typeof value !== 'string' || value.length > 256))
      throw new Error('invalid normalized input');
    canonicalValues.sort(compare);
    return [expression.key, operator, canonicalValues] as const;
  });
  normalizedExpressions.sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)));
  labelEntries.sort(([a], [b]) => compare(a, b));
  return JSON.stringify([labelEntries, normalizedExpressions]);
}

function collect(
  inventory: HelmRenderInventory,
  observations: readonly HelmDeploymentObservation[],
): Map<string, { resource: Resource; selector: string }> {
  if (!Array.isArray(observations) || observations.length > LIMIT)
    throw new Error('invalid normalized input');
  const resources = new Map<string, Resource>();
  for (const resource of inventory.resources) {
    if (resource.apiVersion !== 'apps/v1' || resource.kind !== 'Deployment') continue;
    const key = deploymentIdentity(resource);
    if (resources.has(key)) throw new Error('invalid normalized input');
    resources.set(key, resource);
  }
  const result = new Map<string, { resource: Resource; selector: string }>();
  for (const observation of observations) {
    if (
      !observation ||
      observation.apiVersion !== 'apps/v1' ||
      observation.kind !== 'Deployment' ||
      !identifier(observation.name) ||
      (observation.namespace !== undefined && !identifier(observation.namespace))
    )
      throw new Error('invalid normalized input');
    const key = deploymentIdentity(observation);
    const resource = resources.get(key);
    if (!resource || result.has(key)) throw new Error('invalid normalized input');
    result.set(key, { resource, selector: normalizeSelector(observation.selector) });
  }
  return result;
}

/** Compares caller-decoded selectors for retained rendered apps/v1 Deployments. */
export function compareHelmDeploymentSelectorImmutability(input: {
  readonly before: HelmRenderInventory;
  readonly after: HelmRenderInventory;
  readonly beforeObservations: readonly HelmDeploymentObservation[];
  readonly afterObservations: readonly HelmDeploymentObservation[];
  readonly renderContext: { readonly before: string; readonly after: string };
}) {
  if (
    !input ||
    !input.before ||
    !input.after ||
    !input.renderContext ||
    !identifier(input.renderContext.before) ||
    !identifier(input.renderContext.after) ||
    input.before.chart?.name !== input.after.chart?.name ||
    !Array.isArray(input.before.resources) ||
    !Array.isArray(input.after.resources) ||
    input.before.resources.length > LIMIT ||
    input.after.resources.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const empty = (code: 'incomparable-render-context' | 'render-unavailable') => ({
    findings: [] as HelmDeploymentSelectorImmutabilityFinding[],
    diagnostics: [{ code, evidenceLevel: 'static_tool' as const }],
    evidenceCeiling: 'static_tool' as const,
  });
  if (input.renderContext.before !== input.renderContext.after)
    return empty('incomparable-render-context');
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete')
    return empty('render-unavailable');

  const before = collect(input.before, input.beforeObservations);
  const after = collect(input.after, input.afterObservations);
  const findings: HelmDeploymentSelectorImmutabilityFinding[] = [];
  for (const [key, current] of after) {
    const prior = before.get(key);
    if (!prior || prior.selector === current.selector) continue;
    findings.push({
      code: 'immutable-deployment-selector-changed',
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      name: current.resource.name,
      ...(current.resource.namespace === undefined
        ? {}
        : { namespace: current.resource.namespace }),
      beforeSource: prior.resource.source,
      afterSource: current.resource.source,
      evidenceLevel: 'static_tool',
    });
  }
  return { findings, diagnostics: [], evidenceCeiling: 'static_tool' as const };
}
