import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type InventoryResource = HelmRenderInventory['resources'][number];
type SourceRef = InventoryResource['source'];

export type IngressBackend =
  | {
      readonly service: {
        readonly name: string;
        readonly port: { readonly name: string } | { readonly number: number };
      };
    }
  | {
      readonly resource: {
        readonly apiGroup?: string;
        readonly kind: string;
        readonly name: string;
      };
    };

export interface ServicePort {
  readonly port: number;
  readonly name?: string;
}

export interface ServicePortDeclaration {
  readonly apiVersion: 'v1';
  readonly kind: 'Service';
  readonly name: string;
  readonly namespace?: string;
  readonly source: SourceRef;
  readonly ports: readonly ServicePort[];
}

export interface IngressDefaultBackendDeclaration {
  readonly apiVersion: 'networking.k8s.io/v1';
  readonly kind: 'Ingress';
  readonly name: string;
  readonly namespace?: string;
  readonly source: SourceRef;
  /** Undefined or null indicates no explicit spec.defaultBackend on this Ingress. */
  readonly defaultBackend?: IngressBackend | null;
  /** Accepted when present so callers can supply full specs; never inspected for fallback inference. */
  readonly rules?: readonly unknown[];
}

export interface IngressDefaultBackendDeclarations {
  readonly ingresses: readonly IngressDefaultBackendDeclaration[];
  readonly services: readonly ServicePortDeclaration[];
}

export interface IngressDefaultDestination {
  readonly namespace: string;
  readonly service: string;
  readonly port: number;
}

interface IngressIdentity {
  readonly apiVersion: 'networking.k8s.io/v1';
  readonly kind: 'Ingress';
  readonly name: string;
  readonly namespace?: string;
}

export type HelmIngressDefaultBackendFinding =
  | (IngressIdentity & {
      readonly code: 'default-backend-changed';
      readonly beforeDestination: IngressDefaultDestination;
      readonly afterDestination: IngressDefaultDestination;
      readonly beforeBackend: IngressBackend;
      readonly afterBackend: IngressBackend;
      readonly beforeSource: SourceRef;
      readonly afterSource: SourceRef;
      readonly beforeServiceSource: SourceRef;
      readonly afterServiceSource: SourceRef;
      readonly evidenceLevel: 'static_tool';
    })
  | (IngressIdentity & {
      readonly code: 'default-backend-removed';
      readonly beforeDestination: IngressDefaultDestination;
      readonly beforeBackend: IngressBackend;
      readonly beforeSource: SourceRef;
      readonly afterSource: SourceRef;
      readonly beforeServiceSource: SourceRef;
      readonly evidenceLevel: 'static_tool';
    })
  | (IngressIdentity & {
      readonly code: 'default-backend-lost';
      readonly reason: 'missing-service' | 'missing-port';
      readonly beforeDestination: IngressDefaultDestination;
      readonly beforeBackend: IngressBackend;
      readonly afterBackend: IngressBackend;
      readonly beforeSource: SourceRef;
      readonly afterSource: SourceRef;
      readonly beforeServiceSource: SourceRef;
      readonly evidenceLevel: 'static_tool';
    });

export interface HelmIngressDefaultBackendAdded extends IngressIdentity {
  readonly code: 'default-backend-added';
  readonly afterDestination: IngressDefaultDestination;
  readonly afterBackend: IngressBackend;
  readonly beforeSource: SourceRef;
  readonly afterSource: SourceRef;
  readonly afterServiceSource: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

export type HelmIngressDefaultBackendUnassessedCode =
  | 'ambiguous-ingress'
  | 'ambiguous-service'
  | 'ambiguous-port'
  | 'missing-service'
  | 'missing-port'
  | 'missing-service-declaration'
  | 'unsupported-resource-backend'
  | 'render-data-unavailable'
  | 'prior-render-data-unavailable';

export interface HelmIngressDefaultBackendUnassessed extends IngressIdentity {
  readonly code: HelmIngressDefaultBackendUnassessedCode;
  readonly side: 'before' | 'after' | 'both';
  readonly beforeSource: SourceRef;
  readonly afterSource: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

export type HelmIngressDefaultBackendDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly beforeCompleteness: HelmRenderInventory['completeness'];
      readonly afterCompleteness: HelmRenderInventory['completeness'];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomparable-render-context';
      readonly evidenceLevel: 'static_tool';
    }
  | (IngressIdentity & {
      readonly code: 'unsupported-resource-backend';
      readonly side: 'before' | 'after';
      readonly source: SourceRef;
      readonly evidenceLevel: 'static_tool';
    });

export interface HelmIngressDefaultBackendDriftResult {
  readonly schemaVersion: 'helm-ingress-default-backend-drift/v1';
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly HelmIngressDefaultBackendFinding[];
  readonly added: readonly HelmIngressDefaultBackendAdded[];
  readonly unassessed: readonly HelmIngressDefaultBackendUnassessed[];
  readonly diagnostics: readonly HelmIngressDefaultBackendDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10_000;
const ALLOWED_INGRESS_KEYS = new Set([
  'apiVersion',
  'kind',
  'name',
  'namespace',
  'source',
  'defaultBackend',
  'rules',
]);
const ALLOWED_SERVICE_KEYS = new Set([
  'apiVersion',
  'kind',
  'name',
  'namespace',
  'source',
  'ports',
]);
const ALLOWED_SOURCE_KEYS = new Set(['templatePath', 'documentIndex']);
const ALLOWED_PORT_KEYS = new Set(['port', 'name']);
const ALLOWED_SERVICE_REF_KEYS = new Set(['name', 'port']);
const ALLOWED_RESOURCE_REF_KEYS = new Set(['apiGroup', 'kind', 'name']);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const hasOnlyKeys = (value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => allowed.has(key));

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const validPortNumber = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 65535;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const resourceKey = (resource: {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}): string =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.name, resource.namespace ?? null]);

const namespaceOf = (resource: { readonly namespace?: string }): string =>
  resource.namespace ?? 'default';

const serviceKey = (namespace: string, name: string): string => JSON.stringify([namespace, name]);

const coordinateKey = (source: SourceRef): string =>
  JSON.stringify([source.templatePath, source.documentIndex]);

const cloneSource = (source: SourceRef): SourceRef => ({
  templatePath: source.templatePath,
  documentIndex: source.documentIndex,
});

const identityFields = (resource: InventoryResource): IngressIdentity => ({
  apiVersion: 'networking.k8s.io/v1',
  kind: 'Ingress',
  name: resource.name,
  ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
});

function validateSource(value: unknown): SourceRef {
  if (
    !isPlainObject(value) ||
    !hasOnlyKeys(value, ALLOWED_SOURCE_KEYS) ||
    !pathValid(value.templatePath) ||
    !Number.isSafeInteger(value.documentIndex) ||
    (value.documentIndex as number) < 0
  )
    throw new Error('invalid normalized input');
  return { templatePath: value.templatePath, documentIndex: value.documentIndex as number };
}

function validateBackend(value: unknown): IngressBackend {
  if (!isPlainObject(value)) throw new Error('invalid normalized input');
  if ('resource' in value) {
    if (Object.keys(value).length !== 1 || !isPlainObject(value.resource))
      throw new Error('invalid normalized input');
    const target = value.resource;
    if (
      !hasOnlyKeys(target, ALLOWED_RESOURCE_REF_KEYS) ||
      !identifier(target.kind) ||
      !identifier(target.name) ||
      (target.apiGroup !== undefined && !identifier(target.apiGroup))
    )
      throw new Error('invalid normalized input');
    return {
      resource: {
        ...(target.apiGroup === undefined ? {} : { apiGroup: target.apiGroup }),
        kind: target.kind,
        name: target.name,
      },
    };
  }
  if (Object.keys(value).length !== 1 || !('service' in value) || !isPlainObject(value.service))
    throw new Error('invalid normalized input');
  const target = value.service;
  if (
    !hasOnlyKeys(target, ALLOWED_SERVICE_REF_KEYS) ||
    !identifier(target.name) ||
    !isPlainObject(target.port)
  )
    throw new Error('invalid normalized input');
  const port = target.port;
  const keys = Object.keys(port);
  if (keys.length !== 1) throw new Error('invalid normalized input');
  if (keys[0] === 'name' && identifier(port.name))
    return { service: { name: target.name, port: { name: port.name } } };
  if (keys[0] === 'number' && validPortNumber(port.number))
    return { service: { name: target.name, port: { number: port.number } } };
  throw new Error('invalid normalized input');
}

function indexInventory(inventory: HelmRenderInventory): {
  readonly byCoord: Map<string, InventoryResource>;
  readonly ingressesById: Map<string, InventoryResource[]>;
  readonly servicesByNsName: Map<string, InventoryResource[]>;
} {
  if (!isPlainObject(inventory) || !Array.isArray(inventory.resources))
    throw new Error('invalid normalized input');
  if (inventory.resources.length > LIMIT) throw new Error('invalid normalized input');

  const byCoord = new Map<string, InventoryResource>();
  const ingressesById = new Map<string, InventoryResource[]>();
  const servicesByNsName = new Map<string, InventoryResource[]>();

  for (const resource of inventory.resources) {
    if (
      !isPlainObject(resource) ||
      !identifier(resource.apiVersion) ||
      !identifier(resource.kind) ||
      !identifier(resource.name) ||
      (resource.namespace !== undefined && !identifier(resource.namespace))
    )
      throw new Error('invalid normalized input');
    const source = validateSource(resource.source);
    const coord = coordinateKey(source);
    if (byCoord.has(coord)) throw new Error('invalid normalized input');
    byCoord.set(coord, resource);

    if (resource.apiVersion === 'networking.k8s.io/v1' && resource.kind === 'Ingress') {
      const id = resourceKey(resource);
      const bucket = ingressesById.get(id) ?? [];
      bucket.push(resource);
      ingressesById.set(id, bucket);
    } else if (resource.apiVersion === 'v1' && resource.kind === 'Service') {
      const key = serviceKey(namespaceOf(resource), resource.name);
      const bucket = servicesByNsName.get(key) ?? [];
      bucket.push(resource);
      servicesByNsName.set(key, bucket);
    }
  }

  return { byCoord, ingressesById, servicesByNsName };
}

function indexDeclarations(
  inventory: ReturnType<typeof indexInventory>,
  declarations: IngressDefaultBackendDeclarations,
): {
  readonly ingressDecls: Map<string, IngressBackend | null>;
  readonly serviceDecls: Map<string, readonly ServicePort[]>;
} {
  if (
    !isPlainObject(declarations) ||
    !Array.isArray(declarations.ingresses) ||
    !Array.isArray(declarations.services) ||
    declarations.ingresses.length > LIMIT ||
    declarations.services.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const ingressDecls = new Map<string, IngressBackend | null>();
  for (const entry of declarations.ingresses) {
    if (
      !isPlainObject(entry) ||
      !hasOnlyKeys(entry, ALLOWED_INGRESS_KEYS) ||
      entry.apiVersion !== 'networking.k8s.io/v1' ||
      entry.kind !== 'Ingress' ||
      !identifier(entry.name) ||
      (entry.namespace !== undefined && !identifier(entry.namespace))
    )
      throw new Error('invalid normalized input');
    if (entry.rules !== undefined && (!Array.isArray(entry.rules) || entry.rules.length > LIMIT))
      throw new Error('invalid normalized input');
    const source = validateSource(entry.source);
    const coord = coordinateKey(source);
    const inv = inventory.byCoord.get(coord);
    const entryKey = resourceKey({
      apiVersion: entry.apiVersion,
      kind: entry.kind,
      name: entry.name,
      ...(entry.namespace === undefined ? {} : { namespace: entry.namespace }),
    });
    if (!inv || resourceKey(inv) !== entryKey || ingressDecls.has(coord))
      throw new Error('invalid normalized input');
    const backend =
      entry.defaultBackend === undefined || entry.defaultBackend === null
        ? null
        : validateBackend(entry.defaultBackend);
    ingressDecls.set(coord, backend);
  }

  const serviceDecls = new Map<string, readonly ServicePort[]>();
  for (const entry of declarations.services) {
    if (
      !isPlainObject(entry) ||
      !hasOnlyKeys(entry, ALLOWED_SERVICE_KEYS) ||
      entry.apiVersion !== 'v1' ||
      entry.kind !== 'Service' ||
      !identifier(entry.name) ||
      (entry.namespace !== undefined && !identifier(entry.namespace)) ||
      !Array.isArray(entry.ports) ||
      entry.ports.length > LIMIT
    )
      throw new Error('invalid normalized input');
    const source = validateSource(entry.source);
    const coord = coordinateKey(source);
    const inv = inventory.byCoord.get(coord);
    const entryKey = resourceKey({
      apiVersion: entry.apiVersion,
      kind: entry.kind,
      name: entry.name,
      ...(entry.namespace === undefined ? {} : { namespace: entry.namespace }),
    });
    if (!inv || resourceKey(inv) !== entryKey || serviceDecls.has(coord))
      throw new Error('invalid normalized input');
    const ports: ServicePort[] = [];
    for (const port of entry.ports) {
      if (
        !isPlainObject(port) ||
        !hasOnlyKeys(port, ALLOWED_PORT_KEYS) ||
        !validPortNumber(port.port) ||
        (port.name !== undefined && !identifier(port.name))
      )
        throw new Error('invalid normalized input');
      ports.push({
        port: port.port,
        ...(port.name === undefined ? {} : { name: port.name }),
      });
    }
    serviceDecls.set(coord, ports);
  }

  return { ingressDecls, serviceDecls };
}

type ResolvedState =
  | { readonly kind: 'absent' }
  | {
      readonly kind: 'resolved';
      readonly destination: IngressDefaultDestination;
      readonly backend: IngressBackend;
      readonly serviceSource: SourceRef;
    }
  | { readonly kind: 'unsupported-resource-backend' }
  | { readonly kind: 'missing-service'; readonly backend: IngressBackend }
  | { readonly kind: 'missing-port'; readonly backend: IngressBackend }
  | { readonly kind: 'ambiguous-service' }
  | { readonly kind: 'ambiguous-port' }
  | { readonly kind: 'missing-service-declaration' };

function resolveDefaultBackend(
  ingress: InventoryResource,
  backend: IngressBackend | null,
  inventory: ReturnType<typeof indexInventory>,
  serviceDecls: Map<string, readonly ServicePort[]>,
): ResolvedState {
  if (backend === null) return { kind: 'absent' };
  if ('resource' in backend) return { kind: 'unsupported-resource-backend' };

  const namespace = namespaceOf(ingress);
  const target = backend.service;
  const candidates = inventory.servicesByNsName.get(serviceKey(namespace, target.name)) ?? [];
  if (candidates.length === 0) return { kind: 'missing-service', backend };
  if (candidates.length > 1) return { kind: 'ambiguous-service' };

  const serviceResource = candidates[0]!;
  const serviceCoord = coordinateKey(serviceResource.source);
  const ports = serviceDecls.get(serviceCoord);
  if (ports === undefined) return { kind: 'missing-service-declaration' };

  const matchedPorts = ports.filter((port) =>
    'name' in target.port ? port.name === target.port.name : port.port === target.port.number,
  );
  if (matchedPorts.length === 0) return { kind: 'missing-port', backend };
  if (matchedPorts.length > 1) return { kind: 'ambiguous-port' };

  return {
    kind: 'resolved',
    destination: {
      namespace,
      service: target.name,
      port: matchedPorts[0]!.port,
    },
    backend,
    serviceSource: cloneSource(serviceResource.source),
  };
}

const sameDestination = (a: IngressDefaultDestination, b: IngressDefaultDestination): boolean =>
  a.namespace === b.namespace && a.service === b.service && a.port === b.port;

const sortByIdentity = <T extends IngressIdentity>(a: T, b: T): number =>
  compareText(a.namespace ?? '', b.namespace ?? '') || compareText(a.name, b.name);

/**
 * Compares explicit spec.defaultBackend destinations of retained rendered Ingress resources
 * independently of named host and path rules. Binds supplied declarations to verified render
 * inventory documents and resolves Service names and ports strictly within the Ingress namespace.
 * Does not infer controller-specific fallback behavior or query a cluster.
 */
export function compareHelmIngressDefaultBackendDrift(input: {
  readonly before: HelmRenderInventory;
  readonly after: HelmRenderInventory;
  readonly beforeDeclarations: IngressDefaultBackendDeclarations;
  readonly afterDeclarations: IngressDefaultBackendDeclarations;
  readonly renderContext: { readonly before: string; readonly after: string };
}): HelmIngressDefaultBackendDriftResult {
  if (
    !isPlainObject(input) ||
    !isPlainObject(input.before) ||
    !isPlainObject(input.after) ||
    !isPlainObject(input.renderContext) ||
    !identifier(input.renderContext.before) ||
    !identifier(input.renderContext.after) ||
    !isPlainObject(input.before.chart) ||
    !isPlainObject(input.after.chart) ||
    !identifier(input.before.chart.name) ||
    input.before.chart.name !== input.after.chart.name ||
    !['complete', 'incomplete', 'failed'].includes(input.before.completeness) ||
    !['complete', 'incomplete', 'failed'].includes(input.after.completeness) ||
    !Array.isArray(input.before.resources) ||
    !Array.isArray(input.after.resources) ||
    input.before.resources.length > LIMIT ||
    input.after.resources.length > LIMIT
  )
    throw new Error('invalid normalized input');

  if (input.renderContext.before !== input.renderContext.after) {
    return {
      schemaVersion: 'helm-ingress-default-backend-drift/v1',
      status: 'inconclusive',
      findings: [],
      added: [],
      unassessed: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return {
      schemaVersion: 'helm-ingress-default-backend-drift/v1',
      status: 'inconclusive',
      findings: [],
      added: [],
      unassessed: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          beforeCompleteness: input.before.completeness,
          afterCompleteness: input.after.completeness,
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    };
  }

  const beforeInv = indexInventory(input.before);
  const afterInv = indexInventory(input.after);
  const beforeDecls = indexDeclarations(beforeInv, input.beforeDeclarations);
  const afterDecls = indexDeclarations(afterInv, input.afterDeclarations);

  const findings: HelmIngressDefaultBackendFinding[] = [];
  const added: HelmIngressDefaultBackendAdded[] = [];
  const unassessed: HelmIngressDefaultBackendUnassessed[] = [];
  const diagnostics: HelmIngressDefaultBackendDiagnostic[] = [];

  const retainedIds = [...afterInv.ingressesById.keys()]
    .filter((id) => beforeInv.ingressesById.has(id))
    .sort(compareText);

  for (const id of retainedIds) {
    const beforeMatches = beforeInv.ingressesById.get(id)!;
    const afterMatches = afterInv.ingressesById.get(id)!;
    const beforeResource = beforeMatches[0]!;
    const afterResource = afterMatches[0]!;
    const identity = identityFields(afterResource);
    const beforeSource = cloneSource(beforeResource.source);
    const afterSource = cloneSource(afterResource.source);

    if (beforeMatches.length > 1 || afterMatches.length > 1) {
      unassessed.push({
        code: 'ambiguous-ingress',
        side:
          beforeMatches.length > 1 && afterMatches.length > 1
            ? 'both'
            : beforeMatches.length > 1
              ? 'before'
              : 'after',
        ...identity,
        beforeSource,
        afterSource,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    const beforeCoord = coordinateKey(beforeResource.source);
    const afterCoord = coordinateKey(afterResource.source);
    const hasBefore = beforeDecls.ingressDecls.has(beforeCoord);
    const hasAfter = afterDecls.ingressDecls.has(afterCoord);

    if (!hasAfter) {
      unassessed.push({
        code: 'render-data-unavailable',
        side: 'after',
        ...identity,
        beforeSource,
        afterSource,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (!hasBefore) {
      unassessed.push({
        code: 'prior-render-data-unavailable',
        side: 'before',
        ...identity,
        beforeSource,
        afterSource,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    const beforeState = resolveDefaultBackend(
      beforeResource,
      beforeDecls.ingressDecls.get(beforeCoord)!,
      beforeInv,
      beforeDecls.serviceDecls,
    );
    const afterState = resolveDefaultBackend(
      afterResource,
      afterDecls.ingressDecls.get(afterCoord)!,
      afterInv,
      afterDecls.serviceDecls,
    );

    if (
      beforeState.kind === 'unsupported-resource-backend' ||
      afterState.kind === 'unsupported-resource-backend'
    ) {
      const both =
        beforeState.kind === 'unsupported-resource-backend' &&
        afterState.kind === 'unsupported-resource-backend';
      const side = both
        ? 'both'
        : beforeState.kind === 'unsupported-resource-backend'
          ? 'before'
          : 'after';
      unassessed.push({
        code: 'unsupported-resource-backend',
        side,
        ...identity,
        beforeSource,
        afterSource,
        evidenceLevel: 'static_tool',
      });
      if (beforeState.kind === 'unsupported-resource-backend') {
        diagnostics.push({
          code: 'unsupported-resource-backend',
          side: 'before',
          ...identity,
          source: beforeSource,
          evidenceLevel: 'static_tool',
        });
      }
      if (afterState.kind === 'unsupported-resource-backend') {
        diagnostics.push({
          code: 'unsupported-resource-backend',
          side: 'after',
          ...identity,
          source: afterSource,
          evidenceLevel: 'static_tool',
        });
      }
      continue;
    }

    if (beforeState.kind === 'resolved' && afterState.kind === 'resolved') {
      if (sameDestination(beforeState.destination, afterState.destination)) continue;
      findings.push({
        code: 'default-backend-changed',
        ...identity,
        beforeDestination: beforeState.destination,
        afterDestination: afterState.destination,
        beforeBackend: beforeState.backend,
        afterBackend: afterState.backend,
        beforeSource,
        afterSource,
        beforeServiceSource: beforeState.serviceSource,
        afterServiceSource: afterState.serviceSource,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (beforeState.kind === 'resolved' && afterState.kind === 'absent') {
      findings.push({
        code: 'default-backend-removed',
        ...identity,
        beforeDestination: beforeState.destination,
        beforeBackend: beforeState.backend,
        beforeSource,
        afterSource,
        beforeServiceSource: beforeState.serviceSource,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (
      beforeState.kind === 'resolved' &&
      (afterState.kind === 'missing-service' || afterState.kind === 'missing-port')
    ) {
      findings.push({
        code: 'default-backend-lost',
        reason: afterState.kind,
        ...identity,
        beforeDestination: beforeState.destination,
        beforeBackend: beforeState.backend,
        afterBackend: afterState.backend,
        beforeSource,
        afterSource,
        beforeServiceSource: beforeState.serviceSource,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (beforeState.kind === 'absent' && afterState.kind === 'resolved') {
      added.push({
        code: 'default-backend-added',
        ...identity,
        afterDestination: afterState.destination,
        afterBackend: afterState.backend,
        beforeSource,
        afterSource,
        afterServiceSource: afterState.serviceSource,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (beforeState.kind === 'absent' && afterState.kind === 'absent') continue;

    const beforeUnresolved = beforeState.kind !== 'resolved' && beforeState.kind !== 'absent';
    const afterUnresolved = afterState.kind !== 'resolved' && afterState.kind !== 'absent';
    const side =
      beforeUnresolved && afterUnresolved ? 'both' : beforeUnresolved ? 'before' : 'after';
    const code = (
      afterUnresolved ? afterState.kind : beforeState.kind
    ) as HelmIngressDefaultBackendUnassessedCode;
    unassessed.push({
      code,
      side,
      ...identity,
      beforeSource,
      afterSource,
      evidenceLevel: 'static_tool',
    });
  }

  findings.sort((a, b) => sortByIdentity(a, b) || compareText(a.code, b.code));
  added.sort(sortByIdentity);
  unassessed.sort(
    (a, b) => sortByIdentity(a, b) || compareText(a.code, b.code) || compareText(a.side, b.side),
  );
  diagnostics.sort((a, b) => {
    const left = JSON.stringify([
      a.code,
      'name' in a ? (a.namespace ?? '') : '',
      'name' in a ? a.name : '',
      'side' in a ? a.side : '',
    ]);
    const right = JSON.stringify([
      b.code,
      'name' in b ? (b.namespace ?? '') : '',
      'name' in b ? b.name : '',
      'side' in b ? b.side : '',
    ]);
    return compareText(left, right);
  });

  return {
    schemaVersion: 'helm-ingress-default-backend-drift/v1',
    status: 'complete',
    findings,
    added,
    unassessed,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
