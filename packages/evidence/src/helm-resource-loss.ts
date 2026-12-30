import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const identityKey = (resource: Resource) =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.name, resource.namespace ?? null]);

/** Compares complete offline render projections; it does not describe deployed state. */
export function compareHelmResourceLoss(input: {
  readonly before: HelmRenderInventory;
  readonly after: HelmRenderInventory;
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
    input.before.resources.length > 10000 ||
    input.after.resources.length > 10000
  )
    throw new Error('invalid normalized input');

  if (input.renderContext.before !== input.renderContext.after) {
    return {
      losses: [],
      diagnostics: [
        { code: 'incomparable-render-context' as const, evidenceLevel: 'static_tool' as const },
      ],
      evidenceCeiling: 'static_tool' as const,
    };
  }
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return {
      losses: [],
      diagnostics: [{ code: 'render-unavailable' as const, evidenceLevel: 'static_tool' as const }],
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const beforeIdentities = new Set<string>();
  const afterIdentities = new Set<string>();
  for (const resource of input.before.resources) {
    const key = identityKey(resource);
    if (beforeIdentities.has(key)) throw new Error('invalid normalized input');
    beforeIdentities.add(key);
  }
  for (const resource of input.after.resources) {
    const key = identityKey(resource);
    if (afterIdentities.has(key)) throw new Error('invalid normalized input');
    afterIdentities.add(key);
  }

  const losses = input.before.resources
    .filter((resource) => !afterIdentities.has(identityKey(resource)))
    .map((resource) => ({
      code: 'resource-absent' as const,
      apiVersion: resource.apiVersion,
      kind: resource.kind,
      name: resource.name,
      ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
      source: resource.source,
      evidenceLevel: 'static_tool' as const,
    }));

  return { losses, diagnostics: [], evidenceCeiling: 'static_tool' as const };
}
