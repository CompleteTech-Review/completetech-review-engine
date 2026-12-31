import { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type ProjectedResource = HelmRenderInventory['resources'][number];

export interface HelmResourceLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export type HelmServiceOwnershipScope = 'chart-owned' | 'external' | 'unknown';

export interface HelmServiceOwnershipEvidence {
  readonly scope: HelmServiceOwnershipScope;
  readonly source: string;
}

export interface HelmStatefulSetObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly serviceName: string;
  readonly serviceOwnership?: HelmServiceOwnershipEvidence;
}

export interface HelmServiceObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly clusterIP?: string;
}

export interface HelmStatefulServiceLinksInput extends HelmRenderInventoryInput {
  readonly observations: {
    readonly chart: HelmRenderInventoryInput['chart'];
    readonly renderRevision: string;
    readonly statefulSets: readonly HelmStatefulSetObservation[];
    readonly services: readonly HelmServiceObservation[];
  };
}

export interface HelmMatchedService {
  readonly source: HelmResourceLocation;
  readonly clusterIP?: string;
}

export type HelmStatefulServiceLinkStatus =
  | 'resolved'
  | 'non-headless-service'
  | 'unverified-service-type'
  | 'ambiguous-service'
  | 'missing-chart-owned-service'
  | 'outside-inventory'
  | 'unconfirmed-ownership'
  | 'unresolved-namespace'
  | 'unobserved';

export interface HelmStatefulServiceLink {
  readonly status: HelmStatefulServiceLinkStatus;
  readonly statefulSet: {
    readonly name: string;
    readonly namespace?: string;
    readonly source: HelmResourceLocation;
  };
  readonly serviceName?: string;
  readonly serviceOwnership?: HelmServiceOwnershipEvidence;
  readonly matchedServices: readonly HelmMatchedService[];
  readonly evidenceLevel: 'static_tool';
}

export type HelmStatefulServiceDiagnosticCode =
  | 'render-unavailable'
  | 'absent-namespace'
  | 'service-name-unavailable'
  | 'duplicate-service-identity'
  | 'non-headless-governing-service'
  | 'cluster-ip-unknown'
  | 'missing-chart-owned-service'
  | 'external-service-reference'
  | 'ownership-evidence-missing';

export interface HelmStatefulServiceDiagnostic {
  readonly code: HelmStatefulServiceDiagnosticCode;
  readonly templatePath?: string;
  readonly documentIndex?: number;
  readonly statefulSetName?: string;
  readonly namespace?: string;
  readonly serviceName?: string;
  readonly matchedServices?: readonly HelmMatchedService[];
  readonly evidenceLevel: 'static_tool';
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const clusterIpValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 256 &&
  (value === '' || /^[A-Za-z0-9.:-]+$/.test(value));
const fail = (): never => {
  throw new Error('invalid normalized input');
};
const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const locationKey = (templatePath: string, documentIndex: number) =>
  JSON.stringify([templatePath, documentIndex]);
const serviceKey = (namespace: string, name: string) => JSON.stringify([namespace, name]);

const compareLocations = (a: HelmResourceLocation, b: HelmResourceLocation): number =>
  compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const compareMatchedServices = (a: HelmMatchedService, b: HelmMatchedService): number =>
  compareLocations(a.source, b.source);

const compareLinks = (a: HelmStatefulServiceLink, b: HelmStatefulServiceLink): number =>
  (a.statefulSet.namespace === undefined ? 0 : 1) -
    (b.statefulSet.namespace === undefined ? 0 : 1) ||
  compareStrings(a.statefulSet.namespace ?? '', b.statefulSet.namespace ?? '') ||
  compareStrings(a.statefulSet.name, b.statefulSet.name) ||
  compareLocations(a.statefulSet.source, b.statefulSet.source);

const compareDiagnostics = (
  a: HelmStatefulServiceDiagnostic,
  b: HelmStatefulServiceDiagnostic,
): number =>
  compareStrings(a.code, b.code) ||
  compareStrings(a.templatePath ?? '', b.templatePath ?? '') ||
  (a.documentIndex ?? -1) - (b.documentIndex ?? -1) ||
  compareStrings(a.statefulSetName ?? '', b.statefulSetName ?? '') ||
  compareStrings(a.namespace ?? '', b.namespace ?? '') ||
  compareStrings(a.serviceName ?? '', b.serviceName ?? '');

const isStatefulSet = (resource: ProjectedResource) =>
  resource.apiVersion === 'apps/v1' && resource.kind === 'StatefulSet';

const isService = (resource: ProjectedResource) =>
  resource.apiVersion === 'v1' && resource.kind === 'Service';

function validateOwnership(
  ownership: HelmServiceOwnershipEvidence | undefined,
): HelmServiceOwnershipEvidence | undefined {
  if (ownership === undefined) return undefined;
  if (
    !ownership ||
    !['chart-owned', 'external', 'unknown'].includes(ownership.scope) ||
    !identifier(ownership.source)
  )
    fail();
  return { scope: ownership.scope, source: ownership.source };
}

/**
 * Checks rendered StatefulSet serviceName references against v1 Service identities
 * in the same Helm render projection. Offline and bounded; never queries a cluster.
 */
export function checkHelmStatefulServiceLinks(input: HelmStatefulServiceLinksInput) {
  const projection = projectHelmRenderInventory(input);

  if (
    !input.observations ||
    !input.observations.chart ||
    input.observations.chart.name !== projection.chart.name ||
    input.observations.chart.version !== projection.chart.version ||
    input.observations.renderRevision !== projection.renderRevision ||
    !Array.isArray(input.observations.statefulSets) ||
    input.observations.statefulSets.length > LIMIT ||
    !Array.isArray(input.observations.services) ||
    input.observations.services.length > LIMIT
  )
    fail();

  const resourcesByLocation = new Map<string, ProjectedResource>();
  for (const resource of projection.resources) {
    resourcesByLocation.set(
      locationKey(resource.source.templatePath, resource.source.documentIndex),
      resource,
    );
  }

  const statefulSetObservations = new Map<
    string,
    { serviceName: string; serviceOwnership?: HelmServiceOwnershipEvidence }
  >();
  for (const entry of input.observations.statefulSets) {
    if (
      !entry ||
      !pathValid(entry.templatePath) ||
      !Number.isSafeInteger(entry.documentIndex) ||
      entry.documentIndex < 0 ||
      !identifier(entry.serviceName)
    )
      fail();
    const key = locationKey(entry.templatePath, entry.documentIndex);
    if (statefulSetObservations.has(key)) fail();
    const resource = resourcesByLocation.get(key);
    if (!resource || !isStatefulSet(resource)) fail();
    const serviceOwnership = validateOwnership(entry.serviceOwnership);
    statefulSetObservations.set(key, {
      serviceName: entry.serviceName,
      ...(serviceOwnership === undefined ? {} : { serviceOwnership }),
    });
  }

  const serviceClusterIps = new Map<string, string | undefined>();
  for (const entry of input.observations.services) {
    if (
      !entry ||
      !pathValid(entry.templatePath) ||
      !Number.isSafeInteger(entry.documentIndex) ||
      entry.documentIndex < 0 ||
      (entry.clusterIP !== undefined && !clusterIpValid(entry.clusterIP))
    )
      fail();
    const key = locationKey(entry.templatePath, entry.documentIndex);
    if (serviceClusterIps.has(key)) fail();
    const resource = resourcesByLocation.get(key);
    if (!resource || !isService(resource)) fail();
    serviceClusterIps.set(key, entry.clusterIP);
  }

  if (projection.completeness !== 'complete') {
    return {
      chart: projection.chart,
      renderRevision: projection.renderRevision,
      completeness: projection.completeness,
      status: 'inconclusive' as const,
      links: [] as HelmStatefulServiceLink[],
      validationDiagnostics: projection.diagnostics,
      diagnostics: [
        { code: 'render-unavailable' as const, evidenceLevel: 'static_tool' as const },
      ] as HelmStatefulServiceDiagnostic[],
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const servicesByIdentity = new Map<string, HelmMatchedService[]>();
  const servicesWithoutNamespace = new Set<string>();
  for (const resource of projection.resources) {
    if (!isService(resource)) continue;
    if (resource.namespace === undefined) {
      servicesWithoutNamespace.add(resource.name);
      continue;
    }
    const key = serviceKey(resource.namespace, resource.name);
    const list = servicesByIdentity.get(key) ?? [];
    const clusterIP = serviceClusterIps.get(
      locationKey(resource.source.templatePath, resource.source.documentIndex),
    );
    list.push({
      source: {
        templatePath: resource.source.templatePath,
        documentIndex: resource.source.documentIndex,
      },
      ...(clusterIP === undefined ? {} : { clusterIP }),
    });
    servicesByIdentity.set(key, list);
  }

  for (const list of servicesByIdentity.values()) {
    list.sort(compareMatchedServices);
  }

  const links: HelmStatefulServiceLink[] = [];
  const diagnostics: HelmStatefulServiceDiagnostic[] = [];

  for (const resource of projection.resources) {
    if (!isStatefulSet(resource)) continue;
    const loc: HelmResourceLocation = {
      templatePath: resource.source.templatePath,
      documentIndex: resource.source.documentIndex,
    };
    const key = locationKey(loc.templatePath, loc.documentIndex);
    const obs = statefulSetObservations.get(key);

    const baseStatefulSet = {
      name: resource.name,
      ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
      source: loc,
    };
    const baseDiagnostic = {
      templatePath: loc.templatePath,
      documentIndex: loc.documentIndex,
      statefulSetName: resource.name,
      ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
      evidenceLevel: 'static_tool' as const,
    };

    if (!obs) {
      links.push({
        status: 'unobserved',
        statefulSet: baseStatefulSet,
        matchedServices: [],
        evidenceLevel: 'static_tool',
      });
      diagnostics.push({ code: 'service-name-unavailable', ...baseDiagnostic });
      continue;
    }

    const baseLink = {
      statefulSet: baseStatefulSet,
      serviceName: obs.serviceName,
      ...(obs.serviceOwnership === undefined ? {} : { serviceOwnership: obs.serviceOwnership }),
      evidenceLevel: 'static_tool' as const,
    };
    const diagWithService = { ...baseDiagnostic, serviceName: obs.serviceName };

    if (resource.namespace === undefined) {
      links.push({ ...baseLink, status: 'unresolved-namespace', matchedServices: [] });
      diagnostics.push({ code: 'absent-namespace', ...diagWithService });
      continue;
    }

    const matches = servicesByIdentity.get(serviceKey(resource.namespace, obs.serviceName)) ?? [];

    if (matches.length > 1) {
      links.push({ ...baseLink, status: 'ambiguous-service', matchedServices: matches });
      diagnostics.push({
        code: 'duplicate-service-identity',
        ...diagWithService,
        matchedServices: matches,
      });
      continue;
    }

    if (matches.length === 1) {
      const match = matches[0]!;
      if (match.clusterIP === 'None') {
        links.push({ ...baseLink, status: 'resolved', matchedServices: matches });
      } else if (match.clusterIP === undefined) {
        links.push({ ...baseLink, status: 'unverified-service-type', matchedServices: matches });
        diagnostics.push({
          code: 'cluster-ip-unknown',
          ...diagWithService,
          matchedServices: matches,
        });
      } else {
        links.push({ ...baseLink, status: 'non-headless-service', matchedServices: matches });
        diagnostics.push({
          code: 'non-headless-governing-service',
          ...diagWithService,
          matchedServices: matches,
        });
      }
      continue;
    }

    if (servicesWithoutNamespace.has(obs.serviceName)) {
      links.push({ ...baseLink, status: 'unresolved-namespace', matchedServices: [] });
      diagnostics.push({ code: 'absent-namespace', ...diagWithService });
    } else if (obs.serviceOwnership?.scope === 'chart-owned') {
      links.push({ ...baseLink, status: 'missing-chart-owned-service', matchedServices: [] });
      diagnostics.push({ code: 'missing-chart-owned-service', ...diagWithService });
    } else if (obs.serviceOwnership?.scope === 'external') {
      links.push({ ...baseLink, status: 'outside-inventory', matchedServices: [] });
      diagnostics.push({ code: 'external-service-reference', ...diagWithService });
    } else {
      links.push({ ...baseLink, status: 'unconfirmed-ownership', matchedServices: [] });
      diagnostics.push({ code: 'ownership-evidence-missing', ...diagWithService });
    }
  }

  links.sort(compareLinks);
  diagnostics.sort(compareDiagnostics);

  return {
    chart: projection.chart,
    renderRevision: projection.renderRevision,
    completeness: projection.completeness,
    status: 'complete' as const,
    links,
    validationDiagnostics: projection.diagnostics,
    diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
}
