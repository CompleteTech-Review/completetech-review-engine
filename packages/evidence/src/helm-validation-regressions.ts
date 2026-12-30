import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const identityKey = (resource: Resource) =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.name, resource.namespace ?? null]);

/** Compares validation coverage in complete, comparable offline Helm render projections. */
export function compareHelmValidationRegressions(input: {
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
      invalidations: [],
      coverageLosses: [],
      diagnostics: [
        { code: 'incomparable-render-context' as const, evidenceLevel: 'static_tool' as const },
      ],
      evidenceCeiling: 'static_tool' as const,
    };
  }
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return {
      invalidations: [],
      coverageLosses: [],
      diagnostics: [{ code: 'render-unavailable' as const, evidenceLevel: 'static_tool' as const }],
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const beforeByIdentity = new Map<string, Resource>();
  const afterByIdentity = new Map<string, Resource>();
  for (const [resources, index] of [
    [input.before.resources, beforeByIdentity],
    [input.after.resources, afterByIdentity],
  ] as const) {
    for (const resource of resources) {
      const key = identityKey(resource);
      if (index.has(key)) {
        return {
          invalidations: [],
          coverageLosses: [],
          diagnostics: [
            {
              code: 'ambiguous-resource-identity' as const,
              apiVersion: resource.apiVersion,
              kind: resource.kind,
              name: resource.name,
              ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
              evidenceLevel: 'static_tool' as const,
            },
          ],
          evidenceCeiling: 'static_tool' as const,
        };
      }
      index.set(key, resource);
    }
  }

  const invalidations = [];
  const coverageLosses = [];
  const diagnostics = [];
  for (const [key, before] of beforeByIdentity) {
    const after = afterByIdentity.get(key);
    if (!after) continue;
    if (before.status === 'conflict' || after.status === 'conflict') {
      diagnostics.push({
        code: 'ambiguous-validation-result' as const,
        apiVersion: before.apiVersion,
        kind: before.kind,
        name: before.name,
        ...(before.namespace === undefined ? {} : { namespace: before.namespace }),
        beforeSource: before.source,
        afterSource: after.source,
        evidenceLevel: 'static_tool' as const,
      });
      continue;
    }
    if (before.status !== 'valid') continue;
    if (after.status === 'invalid') {
      invalidations.push({
        code: 'valid-resource-became-invalid' as const,
        apiVersion: before.apiVersion,
        kind: before.kind,
        name: before.name,
        ...(before.namespace === undefined ? {} : { namespace: before.namespace }),
        beforeSource: before.source,
        afterSource: after.source,
        beforeSchemaVersion: before.schemaVersion,
        afterSchemaVersion: after.schemaVersion,
        beforeStatus: before.status,
        afterStatus: after.status,
        evidenceLevel: 'static_tool' as const,
      });
    } else if (
      after.status === 'unknown' ||
      after.status === 'skipped' ||
      after.status === 'unsupported-schema'
    ) {
      coverageLosses.push({
        code: 'valid-resource-lost-validation-coverage' as const,
        apiVersion: before.apiVersion,
        kind: before.kind,
        name: before.name,
        ...(before.namespace === undefined ? {} : { namespace: before.namespace }),
        beforeSource: before.source,
        afterSource: after.source,
        beforeSchemaVersion: before.schemaVersion,
        afterSchemaVersion: after.schemaVersion,
        beforeStatus: before.status,
        afterStatus: after.status,
        evidenceLevel: 'static_tool' as const,
      });
    }
  }

  return { invalidations, coverageLosses, diagnostics, evidenceCeiling: 'static_tool' as const };
}
