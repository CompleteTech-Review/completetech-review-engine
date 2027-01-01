import { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type ProjectedResource = HelmRenderInventory['resources'][number];

export interface HelmServicePortObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly serviceType: 'ClusterIP' | 'NodePort' | 'LoadBalancer' | 'ExternalName';
  readonly allocateLoadBalancerNodePorts?: boolean;
  readonly ports: readonly {
    readonly port: number;
    readonly nodePort?: number;
    readonly protocol?: 'TCP' | 'UDP' | 'SCTP';
  }[];
}

export interface HelmNodePortClaim {
  readonly namespace: string;
  readonly service: string;
  readonly port: number;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly portIndex: number;
}

export interface HelmNodePortConflict {
  readonly code: 'node-port-conflict';
  readonly nodePort: number;
  readonly protocol: 'TCP' | 'UDP' | 'SCTP';
  readonly claims: readonly HelmNodePortClaim[];
  readonly evidenceLevel: 'static_tool';
}

const LIMIT = 10_000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const sourceKey = (path: string, index: number) => JSON.stringify([path, index]);
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const compareClaims = (a: HelmNodePortClaim, b: HelmNodePortClaim) =>
  compareText(a.namespace, b.namespace) ||
  compareText(a.service, b.service) ||
  compareText(a.templatePath, b.templatePath) ||
  a.documentIndex - b.documentIndex ||
  a.portIndex - b.portIndex;

/** Finds explicit NodePort collisions in one complete normalized Helm render. */
export function findHelmServicePortRangeConflicts(input: {
  readonly inventory: HelmRenderInventoryInput;
  readonly effectiveNamespace: string;
  readonly services: readonly HelmServicePortObservation[];
}) {
  if (
    !input ||
    !input.inventory ||
    !identifier(input.effectiveNamespace) ||
    !Array.isArray(input.services) ||
    input.services.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const projection = projectHelmRenderInventory(input.inventory);
  const bySource = new Map<string, ProjectedResource>();
  for (const resource of projection.resources) {
    if (resource.apiVersion === 'v1' && resource.kind === 'Service')
      bySource.set(
        sourceKey(resource.source.templatePath, resource.source.documentIndex),
        resource,
      );
  }

  const observations = new Map<string, string>();
  let portCount = 0;
  const claims = new Map<
    string,
    { nodePort: number; protocol: 'TCP' | 'UDP' | 'SCTP'; claims: HelmNodePortClaim[] }
  >();
  for (const service of input.services) {
    if (
      !service ||
      !pathValid(service.templatePath) ||
      !Number.isSafeInteger(service.documentIndex) ||
      service.documentIndex < 0 ||
      !['ClusterIP', 'NodePort', 'LoadBalancer', 'ExternalName'].includes(service.serviceType) ||
      (service.allocateLoadBalancerNodePorts !== undefined &&
        typeof service.allocateLoadBalancerNodePorts !== 'boolean') ||
      !Array.isArray(service.ports) ||
      service.ports.length > LIMIT
    )
      throw new Error('invalid normalized input');
    const key = sourceKey(service.templatePath, service.documentIndex);
    const resource = bySource.get(key);
    if (!resource) throw new Error('invalid normalized input');
    const serialized = JSON.stringify(service);
    const prior = observations.get(key);
    if (prior !== undefined) {
      if (prior !== serialized) throw new Error('invalid normalized input');
      continue;
    }
    observations.set(key, serialized);
    portCount += service.ports.length;
    if (portCount > LIMIT) throw new Error('invalid normalized input');

    for (let portIndex = 0; portIndex < service.ports.length; portIndex += 1) {
      const port = service.ports[portIndex];
      if (
        !port ||
        !Number.isSafeInteger(port.port) ||
        port.port < 1 ||
        port.port > 65535 ||
        (port.nodePort !== undefined &&
          (!Number.isSafeInteger(port.nodePort) || port.nodePort < 1 || port.nodePort > 65535)) ||
        (port.protocol !== undefined && !['TCP', 'UDP', 'SCTP'].includes(port.protocol))
      )
        throw new Error('invalid normalized input');
      if (
        port.nodePort === undefined ||
        (service.serviceType !== 'NodePort' && service.serviceType !== 'LoadBalancer') ||
        (service.serviceType === 'LoadBalancer' && service.allocateLoadBalancerNodePorts === false)
      )
        continue;
      const protocol = port.protocol ?? 'TCP';
      const claim: HelmNodePortClaim = {
        namespace: resource.namespace ?? input.effectiveNamespace,
        service: resource.name,
        port: port.port,
        templatePath: service.templatePath,
        documentIndex: service.documentIndex,
        portIndex,
      };
      const groupKey = JSON.stringify([port.nodePort, protocol]);
      const group = claims.get(groupKey) ?? {
        nodePort: port.nodePort,
        protocol,
        claims: [] as HelmNodePortClaim[],
      };
      group.claims.push(claim);
      claims.set(groupKey, group);
    }
  }

  if (projection.completeness !== 'complete') {
    return {
      chart: projection.chart,
      renderRevision: projection.renderRevision,
      completeness: projection.completeness,
      status: 'inconclusive' as const,
      conflicts: [] as HelmNodePortConflict[],
      diagnostics: [{ code: 'render-unavailable' as const, evidenceLevel: 'static_tool' as const }],
      validationDiagnostics: projection.diagnostics,
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const conflicts: HelmNodePortConflict[] = [...claims.values()]
    .filter((group) => group.claims.length > 1)
    .map((group): HelmNodePortConflict => ({
      code: 'node-port-conflict',
      nodePort: group.nodePort,
      protocol: group.protocol,
      claims: group.claims.sort(compareClaims),
      evidenceLevel: 'static_tool',
    }))
    .sort((a, b) => a.nodePort - b.nodePort || compareText(a.protocol, b.protocol));

  return {
    chart: projection.chart,
    renderRevision: projection.renderRevision,
    completeness: projection.completeness,
    status: 'complete' as const,
    conflicts,
    diagnostics: [] as { code: 'render-unavailable'; evidenceLevel: 'static_tool' }[],
    validationDiagnostics: projection.diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
}
