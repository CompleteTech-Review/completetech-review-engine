import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];

const INVENTORY_LIMIT = 10;
const EXPECTED_LIMIT = 10000;
const OUTPUT_LIMIT = 100000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const resourceKey = (apiVersion: string, kind: string) => JSON.stringify([apiVersion, kind]);

export interface HelmExpectedSchemaVersion {
  readonly apiVersion: string;
  readonly kind: string;
  readonly schemaVersion: string;
}

export interface HelmSchemaInventory {
  readonly id: string;
  readonly expected: readonly HelmExpectedSchemaVersion[];
}

/** Projects per-resource observed schema revisions against caller-supplied inventories. */
export function projectHelmSchemaVersionCoverage(input: {
  readonly render: HelmRenderInventory;
  readonly schemaInventories: readonly HelmSchemaInventory[];
}) {
  if (
    !input ||
    !input.render ||
    !input.render.chart ||
    !identifier(input.render.chart.name) ||
    !identifier(input.render.chart.version) ||
    !identifier(input.render.renderRevision) ||
    !Array.isArray(input.render.resources) ||
    input.render.resources.length > EXPECTED_LIMIT ||
    !Array.isArray(input.render.diagnostics) ||
    !Array.isArray(input.schemaInventories) ||
    input.schemaInventories.length === 0 ||
    input.schemaInventories.length > INVENTORY_LIMIT
  )
    throw new Error('invalid normalized input');

  const inventoryIds = new Set<string>();
  const normalized: { id: string; expected: Map<string, string> }[] = [];
  for (const inventory of input.schemaInventories) {
    if (
      !inventory ||
      !identifier(inventory.id) ||
      inventoryIds.has(inventory.id) ||
      !Array.isArray(inventory.expected) ||
      inventory.expected.length > EXPECTED_LIMIT
    )
      throw new Error('invalid normalized input');
    inventoryIds.add(inventory.id);
    const expected = new Map<string, string>();
    for (const entry of inventory.expected) {
      if (
        !entry ||
        !identifier(entry.apiVersion) ||
        !identifier(entry.kind) ||
        !identifier(entry.schemaVersion)
      )
        throw new Error('invalid normalized input');
      const key = resourceKey(entry.apiVersion, entry.kind);
      if (expected.has(key)) throw new Error('invalid normalized input');
      expected.set(key, entry.schemaVersion);
    }
    normalized.push({ id: inventory.id, expected });
  }

  const outputCount = input.render.resources.length * normalized.length;
  if (outputCount > OUTPUT_LIMIT) throw new Error('invalid normalized input');

  const completeness = input.render.completeness;
  if (!['complete', 'incomplete', 'failed'].includes(completeness))
    throw new Error('invalid normalized input');
  const base = {
    chart: { name: input.render.chart.name, version: input.render.chart.version },
    renderRevision: input.render.renderRevision,
    completeness,
    validationDiagnostics: input.render.diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
  if (completeness !== 'complete') {
    return {
      ...base,
      status: 'inconclusive' as const,
      resources: [],
      diagnostics: [{ code: 'render-unavailable' as const, evidenceLevel: 'static_tool' as const }],
    };
  }

  const resources = normalized
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .flatMap(({ id, expected }) =>
      input.render.resources.map((resource: Resource) => {
        const expectedSchemaVersion = expected.get(resourceKey(resource.apiVersion, resource.kind));
        const observedSchemaVersion = resource.schemaVersion;
        let versionStatus:
          | 'match'
          | 'mismatch'
          | 'missing-expectation'
          | 'missing-observation'
          | 'conflicting-result';
        if (resource.status === 'conflict') versionStatus = 'conflicting-result';
        else if (expectedSchemaVersion === undefined) versionStatus = 'missing-expectation';
        else if (observedSchemaVersion === undefined) versionStatus = 'missing-observation';
        else versionStatus = expectedSchemaVersion === observedSchemaVersion ? 'match' : 'mismatch';
        return {
          schemaInventoryId: id,
          chart: base.chart,
          renderRevision: base.renderRevision,
          templatePath: resource.source.templatePath,
          documentIndex: resource.source.documentIndex,
          apiVersion: resource.apiVersion,
          kind: resource.kind,
          name: resource.name,
          ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
          validationStatus: resource.status,
          ...(resource.status === 'conflict'
            ? { validationAlternatives: resource.alternatives }
            : {}),
          ...(expectedSchemaVersion === undefined ? {} : { expectedSchemaVersion }),
          ...(observedSchemaVersion === undefined ? {} : { observedSchemaVersion }),
          versionStatus,
          evidenceLevel: 'static_tool' as const,
        };
      }),
    );
  return {
    ...base,
    status: 'complete' as const,
    resources,
    diagnostics: [] as const,
  };
}
