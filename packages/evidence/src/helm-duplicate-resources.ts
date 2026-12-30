import { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type ProjectedResource = HelmRenderInventory['resources'][number];

export interface HelmDuplicateResourceLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmDuplicateResource {
  readonly code: 'duplicate-resource';
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly locations: readonly HelmDuplicateResourceLocation[];
  readonly evidenceLevel: 'static_tool';
}

export interface HelmDuplicateResourceDiagnostic {
  readonly code: 'render-unavailable';
  readonly evidenceLevel: 'static_tool';
}

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const identityKey = (resource: ProjectedResource) =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.namespace ?? null, resource.name]);

const locationKey = (location: HelmDuplicateResourceLocation) =>
  JSON.stringify([location.templatePath, location.documentIndex]);

const compareLocations = (
  a: HelmDuplicateResourceLocation,
  b: HelmDuplicateResourceLocation,
): number => compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const compareDuplicates = (a: HelmDuplicateResource, b: HelmDuplicateResource): number =>
  compareStrings(a.apiVersion, b.apiVersion) ||
  compareStrings(a.kind, b.kind) ||
  (a.namespace === undefined ? 0 : 1) - (b.namespace === undefined ? 0 : 1) ||
  compareStrings(a.namespace ?? '', b.namespace ?? '') ||
  compareStrings(a.name, b.name);

/** Groups duplicate Kubernetes resource declarations within a single Helm render projection. */
export function findHelmDuplicateResources(input: HelmRenderInventoryInput) {
  const projection = projectHelmRenderInventory(input);

  if (projection.completeness !== 'complete') {
    return {
      chart: projection.chart,
      renderRevision: projection.renderRevision,
      completeness: projection.completeness,
      status: 'inconclusive' as const,
      duplicates: [] as HelmDuplicateResource[],
      validationDiagnostics: projection.diagnostics,
      diagnostics: [
        { code: 'render-unavailable' as const, evidenceLevel: 'static_tool' as const },
      ] satisfies HelmDuplicateResourceDiagnostic[],
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const groups = new Map<
    string,
    {
      apiVersion: string;
      kind: string;
      name: string;
      namespace?: string;
      locations: Map<string, HelmDuplicateResourceLocation>;
    }
  >();

  for (const resource of projection.resources) {
    const id = identityKey(resource);
    let group = groups.get(id);
    if (!group) {
      group = {
        apiVersion: resource.apiVersion,
        kind: resource.kind,
        name: resource.name,
        ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
        locations: new Map<string, HelmDuplicateResourceLocation>(),
      };
      groups.set(id, group);
    }
    const loc = {
      templatePath: resource.source.templatePath,
      documentIndex: resource.source.documentIndex,
    };
    group.locations.set(locationKey(loc), loc);
  }

  const duplicates: HelmDuplicateResource[] = [];
  for (const group of groups.values()) {
    if (group.locations.size <= 1) continue;
    duplicates.push({
      code: 'duplicate-resource',
      apiVersion: group.apiVersion,
      kind: group.kind,
      name: group.name,
      ...(group.namespace === undefined ? {} : { namespace: group.namespace }),
      locations: [...group.locations.values()].sort(compareLocations),
      evidenceLevel: 'static_tool',
    });
  }
  duplicates.sort(compareDuplicates);

  return {
    chart: projection.chart,
    renderRevision: projection.renderRevision,
    completeness: projection.completeness,
    status: 'complete' as const,
    duplicates,
    validationDiagnostics: projection.diagnostics,
    diagnostics: [] as HelmDuplicateResourceDiagnostic[],
    evidenceCeiling: 'static_tool' as const,
  };
}
