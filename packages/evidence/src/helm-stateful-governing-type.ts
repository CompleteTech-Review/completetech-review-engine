import { isIP } from 'node:net';
import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];
type ResourceSource = Resource['source'];
type RenderSide = 'before' | 'after';
type EvidenceLevel = 'static_tool';

export interface HelmStatefulSetSpec {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly serviceName?: string;
  readonly serviceNameState?: 'resolved' | 'unresolved';
}

export interface HelmGoverningServiceSpec {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly serviceType?: string;
  readonly clusterIP?: string;
  readonly clusterIPState?: 'resolved' | 'unresolved' | 'omitted';
}

export interface HelmExternalServiceRef {
  readonly namespace: string;
  readonly name: string;
}

export interface HelmStatefulGoverningRender {
  readonly inventory: HelmRenderInventory;
  readonly effectiveNamespace: string;
  readonly statefulSets: readonly HelmStatefulSetSpec[];
  readonly services: readonly HelmGoverningServiceSpec[];
  readonly externalServices?: readonly HelmExternalServiceRef[];
}

export interface HelmResourceCoordinate {
  readonly apiVersion: string;
  readonly kind: 'StatefulSet' | 'Service';
  readonly namespace: string;
  readonly name: string;
  readonly source: {
    readonly before: ResourceSource;
    readonly after: ResourceSource;
  };
}

export interface HelmHeadlessServiceTransition {
  readonly code: 'headless-governing-service-type-changed';
  readonly serviceName: string;
  readonly beforeClusterIP: 'None';
  readonly afterClusterIP: string;
  readonly beforeServiceType?: string;
  readonly afterServiceType?: string;
  readonly statefulSet: HelmResourceCoordinate;
  readonly service: HelmResourceCoordinate;
  readonly evidenceLevel: EvidenceLevel;
}

export type HelmStatefulGoverningDiagnostic =
  | {
      readonly code: 'incomparable-render-context' | 'render-unavailable';
      readonly evidenceLevel: EvidenceLevel;
    }
  | {
      readonly code: 'duplicate-identity';
      readonly render: RenderSide;
      readonly kind: 'StatefulSet' | 'Service';
      readonly namespace: string;
      readonly name: string;
      readonly sources: readonly ResourceSource[];
      readonly evidenceLevel: EvidenceLevel;
    }
  | {
      readonly code: 'governing-service-renamed';
      readonly namespace: string;
      readonly name: string;
      readonly beforeServiceName: string;
      readonly afterServiceName: string;
      readonly statefulSet: HelmResourceCoordinate;
      readonly evidenceLevel: EvidenceLevel;
    }
  | {
      readonly code:
        | 'governing-service-external'
        | 'governing-service-omitted'
        | 'governing-service-unresolved'
        | 'clusterip-omitted'
        | 'clusterip-unresolved';
      readonly namespace: string;
      readonly name: string;
      readonly serviceName?: string;
      readonly statefulSet: HelmResourceCoordinate;
      readonly service?: HelmResourceCoordinate;
      readonly evidenceLevel: EvidenceLevel;
    }
  | {
      readonly code: 'governing-service-missing';
      readonly namespace: string;
      readonly name: string;
      readonly serviceName: string;
      readonly missingIn: RenderSide | 'both';
      readonly statefulSet: HelmResourceCoordinate;
      readonly evidenceLevel: EvidenceLevel;
    };

export interface HelmStatefulGoverningTypeResult {
  readonly transitions: readonly HelmHeadlessServiceTransition[];
  readonly diagnostics: readonly HelmStatefulGoverningDiagnostic[];
  readonly truncated: boolean;
  readonly evidenceCeiling: EvidenceLevel;
}

type ClusterIPKind = 'headless' | 'concrete' | 'omitted' | 'unresolved';

interface IndexedResource {
  readonly resource: Resource;
  readonly namespace: string;
}

interface NormalizedService {
  readonly resource: Resource;
  readonly namespace: string;
  readonly serviceType?: string;
  readonly clusterIP?: string;
  readonly clusterIPKind: ClusterIPKind;
  readonly externalName: boolean;
}

interface NormalizedStatefulSet {
  readonly resource: Resource;
  readonly namespace: string;
  readonly serviceName?: string;
  readonly serviceNameState: 'resolved' | 'unresolved' | 'omitted';
}

const LIMIT = 10000;
const EVIDENCE_LEVEL: EvidenceLevel = 'static_tool';

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const coordKey = (namespace: string, name: string) => JSON.stringify([namespace, name]);
const sourceKey = (templatePath: string, documentIndex: number) =>
  JSON.stringify([templatePath, documentIndex]);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const compareSources = (a: ResourceSource, b: ResourceSource) =>
  compare(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

function fail(): never {
  throw new Error('invalid normalized input');
}

function isStatefulSet(resource: Resource): boolean {
  return resource.apiVersion === 'apps/v1' && resource.kind === 'StatefulSet';
}

function isService(resource: Resource): boolean {
  return resource.apiVersion === 'v1' && resource.kind === 'Service';
}

function validateSource(templatePath: unknown, documentIndex: unknown): string {
  if (
    !pathValid(templatePath) ||
    !Number.isSafeInteger(documentIndex) ||
    (documentIndex as number) < 0
  )
    fail();
  return sourceKey(templatePath, documentIndex as number);
}

function classifyClusterIP(spec: HelmGoverningServiceSpec): ClusterIPKind {
  const { clusterIP, clusterIPState } = spec;
  if (clusterIP !== undefined && (typeof clusterIP !== 'string' || clusterIP.length > 256)) fail();
  if (
    clusterIPState !== undefined &&
    clusterIPState !== 'resolved' &&
    clusterIPState !== 'unresolved' &&
    clusterIPState !== 'omitted'
  )
    fail();

  if (clusterIPState === 'omitted') {
    if (clusterIP !== undefined && clusterIP !== '') fail();
    return 'omitted';
  }
  if (clusterIPState === 'unresolved') {
    return 'unresolved';
  }
  if (clusterIPState === 'resolved') {
    if (clusterIP === 'None') return 'headless';
    if (clusterIP !== undefined && isIP(clusterIP) !== 0) return 'concrete';
    fail();
  }

  if (clusterIP === undefined || clusterIP === '') return 'omitted';
  if (clusterIP === 'None') return 'headless';
  if (isIP(clusterIP) !== 0) return 'concrete';
  return 'unresolved';
}

function indexRender(render: HelmStatefulGoverningRender, side: RenderSide) {
  if (
    !render ||
    !render.inventory ||
    !render.inventory.chart ||
    !identifier(render.inventory.chart.name) ||
    !identifier(render.inventory.chart.version) ||
    !identifier(render.inventory.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(render.inventory.completeness) ||
    !identifier(render.effectiveNamespace) ||
    !Array.isArray(render.inventory.resources) ||
    render.inventory.resources.length > LIMIT ||
    !Array.isArray(render.statefulSets) ||
    render.statefulSets.length > LIMIT ||
    !Array.isArray(render.services) ||
    render.services.length > LIMIT ||
    (render.externalServices !== undefined &&
      (!Array.isArray(render.externalServices) || render.externalServices.length > LIMIT))
  )
    fail();

  const bySource = new Map<string, IndexedResource>();
  const statefulSetCoords = new Map<string, IndexedResource[]>();
  const serviceCoords = new Map<string, IndexedResource[]>();

  for (const resource of render.inventory.resources) {
    if (
      !resource ||
      !resource.source ||
      !identifier(resource.apiVersion) ||
      !identifier(resource.kind) ||
      !identifier(resource.name) ||
      (resource.namespace !== undefined && !identifier(resource.namespace))
    )
      fail();
    const sKey = validateSource(resource.source.templatePath, resource.source.documentIndex);
    if (bySource.has(sKey)) fail();
    const namespace = resource.namespace ?? render.effectiveNamespace;
    const entry: IndexedResource = { resource, namespace };
    bySource.set(sKey, entry);

    if (isStatefulSet(resource)) {
      const cKey = coordKey(namespace, resource.name);
      const list = statefulSetCoords.get(cKey) ?? [];
      list.push(entry);
      statefulSetCoords.set(cKey, list);
    } else if (isService(resource)) {
      const cKey = coordKey(namespace, resource.name);
      const list = serviceCoords.get(cKey) ?? [];
      list.push(entry);
      serviceCoords.set(cKey, list);
    }
  }

  const externalServices = new Set<string>();
  for (const ext of render.externalServices ?? []) {
    if (!ext || !identifier(ext.namespace) || !identifier(ext.name)) fail();
    const cKey = coordKey(ext.namespace, ext.name);
    if (externalServices.has(cKey)) fail();
    externalServices.add(cKey);
  }

  const seenStatefulSetSources = new Set<string>();
  const statefulSetSpecs = new Map<string, NormalizedStatefulSet>();
  for (const spec of render.statefulSets) {
    if (!spec) fail();
    const sKey = validateSource(spec.templatePath, spec.documentIndex);
    if (seenStatefulSetSources.has(sKey)) fail();
    seenStatefulSetSources.add(sKey);
    const entry = bySource.get(sKey);
    if (!entry || !isStatefulSet(entry.resource)) fail();
    if (
      spec.serviceNameState !== undefined &&
      spec.serviceNameState !== 'resolved' &&
      spec.serviceNameState !== 'unresolved'
    )
      fail();
    let serviceNameState: 'resolved' | 'unresolved' | 'omitted';
    if (spec.serviceNameState === 'unresolved') {
      if (
        spec.serviceName !== undefined &&
        (typeof spec.serviceName !== 'string' || spec.serviceName.length > 256)
      )
        fail();
      serviceNameState = 'unresolved';
    } else if (spec.serviceName === undefined || spec.serviceName === '') {
      if (spec.serviceNameState === 'resolved') fail();
      serviceNameState = 'omitted';
    } else {
      if (!identifier(spec.serviceName)) fail();
      serviceNameState = 'resolved';
    }
    const cKey = coordKey(entry.namespace, entry.resource.name);
    if (!statefulSetSpecs.has(cKey)) {
      statefulSetSpecs.set(cKey, {
        resource: entry.resource,
        namespace: entry.namespace,
        ...(serviceNameState === 'resolved' && spec.serviceName !== undefined
          ? { serviceName: spec.serviceName }
          : {}),
        serviceNameState,
      });
    }
  }

  const seenServiceSources = new Set<string>();
  const serviceSpecs = new Map<string, NormalizedService>();
  for (const spec of render.services) {
    if (!spec) fail();
    const sKey = validateSource(spec.templatePath, spec.documentIndex);
    if (seenServiceSources.has(sKey)) fail();
    seenServiceSources.add(sKey);
    const entry = bySource.get(sKey);
    if (!entry || !isService(entry.resource)) fail();
    if (spec.serviceType !== undefined && !identifier(spec.serviceType)) fail();
    const clusterIPKind = classifyClusterIP(spec);
    const cKey = coordKey(entry.namespace, entry.resource.name);
    if (!serviceSpecs.has(cKey)) {
      serviceSpecs.set(cKey, {
        resource: entry.resource,
        namespace: entry.namespace,
        ...(spec.serviceType === undefined ? {} : { serviceType: spec.serviceType }),
        ...(spec.clusterIP === undefined || spec.clusterIP === ''
          ? {}
          : { clusterIP: spec.clusterIP }),
        clusterIPKind,
        externalName: spec.serviceType === 'ExternalName',
      });
    }
  }

  const duplicateStatefulSets = new Set<string>();
  const duplicateServices = new Set<string>();
  const duplicateDiagnostics: HelmStatefulGoverningDiagnostic[] = [];

  for (const [cKey, entries] of statefulSetCoords) {
    if (entries.length > 1) {
      duplicateStatefulSets.add(cKey);
      const first = entries[0]!;
      duplicateDiagnostics.push({
        code: 'duplicate-identity',
        render: side,
        kind: 'StatefulSet',
        namespace: first.namespace,
        name: first.resource.name,
        sources: entries.map((e) => e.resource.source).sort(compareSources),
        evidenceLevel: EVIDENCE_LEVEL,
      });
    }
  }
  for (const [cKey, entries] of serviceCoords) {
    if (entries.length > 1) {
      duplicateServices.add(cKey);
      const first = entries[0]!;
      duplicateDiagnostics.push({
        code: 'duplicate-identity',
        render: side,
        kind: 'Service',
        namespace: first.namespace,
        name: first.resource.name,
        sources: entries.map((e) => e.resource.source).sort(compareSources),
        evidenceLevel: EVIDENCE_LEVEL,
      });
    }
  }

  return {
    statefulSetCoords,
    serviceCoords,
    statefulSetSpecs,
    serviceSpecs,
    externalServices,
    duplicateStatefulSets,
    duplicateServices,
    duplicateDiagnostics,
  };
}

function coordinate(
  kind: 'StatefulSet' | 'Service',
  before: Resource,
  after: Resource,
  namespace: string,
): HelmResourceCoordinate {
  return {
    apiVersion: kind === 'StatefulSet' ? 'apps/v1' : 'v1',
    kind,
    namespace,
    name: after.name,
    source: {
      before: {
        templatePath: before.source.templatePath,
        documentIndex: before.source.documentIndex,
      },
      after: { templatePath: after.source.templatePath, documentIndex: after.source.documentIndex },
    },
  };
}

function diagnosticSortKey(diagnostic: HelmStatefulGoverningDiagnostic): string {
  switch (diagnostic.code) {
    case 'incomparable-render-context':
    case 'render-unavailable':
      return JSON.stringify([diagnostic.code]);
    case 'duplicate-identity':
      return JSON.stringify([
        diagnostic.code,
        diagnostic.render,
        diagnostic.kind,
        diagnostic.namespace,
        diagnostic.name,
      ]);
    case 'governing-service-renamed':
      return JSON.stringify([
        diagnostic.code,
        diagnostic.namespace,
        diagnostic.name,
        diagnostic.beforeServiceName,
        diagnostic.afterServiceName,
      ]);
    case 'governing-service-missing':
      return JSON.stringify([
        diagnostic.code,
        diagnostic.namespace,
        diagnostic.name,
        diagnostic.serviceName,
        diagnostic.missingIn,
      ]);
    default:
      return JSON.stringify([
        diagnostic.code,
        diagnostic.namespace,
        diagnostic.name,
        diagnostic.serviceName ?? '',
      ]);
  }
}

function transitionSortKey(transition: HelmHeadlessServiceTransition): string {
  return JSON.stringify([
    transition.statefulSet.namespace,
    transition.statefulSet.name,
    transition.service.namespace,
    transition.service.name,
    transition.afterClusterIP,
  ]);
}

/**
 * Checks whether an existing StatefulSet loses a headless governing Service
 * when that Service explicitly changes clusterIP from `None` to a concrete IP
 * across two complete normalized Helm renders.
 */
export function compareHelmStatefulGoverningType(input: {
  readonly before: HelmStatefulGoverningRender;
  readonly after: HelmStatefulGoverningRender;
  readonly renderContext: { readonly before: string; readonly after: string };
}): HelmStatefulGoverningTypeResult {
  if (
    !input ||
    !input.before ||
    !input.after ||
    !input.renderContext ||
    !identifier(input.renderContext.before) ||
    !identifier(input.renderContext.after)
  )
    fail();

  const beforeIndex = indexRender(input.before, 'before');
  const afterIndex = indexRender(input.after, 'after');

  if (input.before.inventory.chart.name !== input.after.inventory.chart.name) fail();

  if (input.renderContext.before !== input.renderContext.after) {
    return {
      transitions: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: EVIDENCE_LEVEL }],
      truncated: false,
      evidenceCeiling: EVIDENCE_LEVEL,
    };
  }

  if (
    input.before.inventory.completeness !== 'complete' ||
    input.after.inventory.completeness !== 'complete'
  ) {
    return {
      transitions: [],
      diagnostics: [{ code: 'render-unavailable', evidenceLevel: EVIDENCE_LEVEL }],
      truncated: false,
      evidenceCeiling: EVIDENCE_LEVEL,
    };
  }

  const transitions: HelmHeadlessServiceTransition[] = [];
  const diagnostics: HelmStatefulGoverningDiagnostic[] = [
    ...beforeIndex.duplicateDiagnostics,
    ...afterIndex.duplicateDiagnostics,
  ];

  const allStatefulSetKeys = new Set<string>([
    ...beforeIndex.statefulSetCoords.keys(),
    ...afterIndex.statefulSetCoords.keys(),
  ]);

  for (const stsKey of [...allStatefulSetKeys].sort(compare)) {
    const beforeEntries = beforeIndex.statefulSetCoords.get(stsKey);
    const afterEntries = afterIndex.statefulSetCoords.get(stsKey);
    if (!beforeEntries || !afterEntries) continue;
    if (
      beforeIndex.duplicateStatefulSets.has(stsKey) ||
      afterIndex.duplicateStatefulSets.has(stsKey)
    )
      continue;

    const beforeResource = beforeEntries[0]!;
    const afterResource = afterEntries[0]!;
    const stsCoord = coordinate(
      'StatefulSet',
      beforeResource.resource,
      afterResource.resource,
      afterResource.namespace,
    );

    const beforeSpec = beforeIndex.statefulSetSpecs.get(stsKey);
    const afterSpec = afterIndex.statefulSetSpecs.get(stsKey);

    if (!beforeSpec || !afterSpec) {
      diagnostics.push({
        code: 'governing-service-unresolved',
        namespace: afterResource.namespace,
        name: afterResource.resource.name,
        statefulSet: stsCoord,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    if (
      beforeSpec.serviceNameState === 'unresolved' ||
      afterSpec.serviceNameState === 'unresolved'
    ) {
      diagnostics.push({
        code: 'governing-service-unresolved',
        namespace: afterResource.namespace,
        name: afterResource.resource.name,
        statefulSet: stsCoord,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    if (beforeSpec.serviceNameState === 'omitted' || afterSpec.serviceNameState === 'omitted') {
      diagnostics.push({
        code: 'governing-service-omitted',
        namespace: afterResource.namespace,
        name: afterResource.resource.name,
        statefulSet: stsCoord,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    const beforeServiceName = beforeSpec.serviceName!;
    const afterServiceName = afterSpec.serviceName!;

    if (beforeServiceName !== afterServiceName) {
      diagnostics.push({
        code: 'governing-service-renamed',
        namespace: afterResource.namespace,
        name: afterResource.resource.name,
        beforeServiceName,
        afterServiceName,
        statefulSet: stsCoord,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    const serviceName = afterServiceName;
    const svcKey = coordKey(afterResource.namespace, serviceName);

    if (beforeIndex.duplicateServices.has(svcKey) || afterIndex.duplicateServices.has(svcKey)) {
      continue;
    }

    const beforeSvcEntries = beforeIndex.serviceCoords.get(svcKey);
    const afterSvcEntries = afterIndex.serviceCoords.get(svcKey);
    const beforeExternal = beforeIndex.externalServices.has(svcKey);
    const afterExternal = afterIndex.externalServices.has(svcKey);

    if (beforeExternal || afterExternal) {
      diagnostics.push({
        code: 'governing-service-external',
        namespace: afterResource.namespace,
        name: afterResource.resource.name,
        serviceName,
        statefulSet: stsCoord,
        ...(beforeSvcEntries && afterSvcEntries
          ? {
              service: coordinate(
                'Service',
                beforeSvcEntries[0]!.resource,
                afterSvcEntries[0]!.resource,
                afterResource.namespace,
              ),
            }
          : {}),
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    if (!beforeSvcEntries || !afterSvcEntries) {
      const missingIn: RenderSide | 'both' =
        !beforeSvcEntries && !afterSvcEntries ? 'both' : !beforeSvcEntries ? 'before' : 'after';
      diagnostics.push({
        code: 'governing-service-missing',
        namespace: afterResource.namespace,
        name: afterResource.resource.name,
        serviceName,
        missingIn,
        statefulSet: stsCoord,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    const svcCoord = coordinate(
      'Service',
      beforeSvcEntries[0]!.resource,
      afterSvcEntries[0]!.resource,
      afterResource.namespace,
    );

    const beforeSvc = beforeIndex.serviceSpecs.get(svcKey);
    const afterSvc = afterIndex.serviceSpecs.get(svcKey);

    if (beforeSvc?.externalName || afterSvc?.externalName) {
      diagnostics.push({
        code: 'governing-service-external',
        namespace: afterResource.namespace,
        name: afterResource.resource.name,
        serviceName,
        statefulSet: stsCoord,
        service: svcCoord,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    if (!beforeSvc || !afterSvc) {
      diagnostics.push({
        code: 'clusterip-unresolved',
        namespace: afterResource.namespace,
        name: afterResource.resource.name,
        serviceName,
        statefulSet: stsCoord,
        service: svcCoord,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    if (beforeSvc.clusterIPKind === 'unresolved' || afterSvc.clusterIPKind === 'unresolved') {
      diagnostics.push({
        code: 'clusterip-unresolved',
        namespace: afterResource.namespace,
        name: afterResource.resource.name,
        serviceName,
        statefulSet: stsCoord,
        service: svcCoord,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    if (beforeSvc.clusterIPKind === 'omitted' || afterSvc.clusterIPKind === 'omitted') {
      diagnostics.push({
        code: 'clusterip-omitted',
        namespace: afterResource.namespace,
        name: afterResource.resource.name,
        serviceName,
        statefulSet: stsCoord,
        service: svcCoord,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    if (beforeSvc.clusterIPKind === 'headless' && afterSvc.clusterIPKind === 'concrete') {
      transitions.push({
        code: 'headless-governing-service-type-changed',
        serviceName,
        beforeClusterIP: 'None',
        afterClusterIP: afterSvc.clusterIP!,
        ...(beforeSvc.serviceType === undefined
          ? {}
          : { beforeServiceType: beforeSvc.serviceType }),
        ...(afterSvc.serviceType === undefined ? {} : { afterServiceType: afterSvc.serviceType }),
        statefulSet: stsCoord,
        service: svcCoord,
        evidenceLevel: EVIDENCE_LEVEL,
      });
    }
  }

  transitions.sort((a, b) => compare(transitionSortKey(a), transitionSortKey(b)));
  diagnostics.sort((a, b) => compare(diagnosticSortKey(a), diagnosticSortKey(b)));

  const truncated = transitions.length > LIMIT || diagnostics.length > LIMIT;
  return {
    transitions: transitions.slice(0, LIMIT),
    diagnostics: diagnostics.slice(0, LIMIT),
    truncated,
    evidenceCeiling: EVIDENCE_LEVEL,
  };
}
