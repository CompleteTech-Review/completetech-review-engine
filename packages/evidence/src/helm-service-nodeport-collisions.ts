import { projectHelmRenderInventory } from './helm-render-inventory.js';

type InventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
export type HelmServiceNodePortProtocol = 'TCP' | 'UDP' | 'SCTP';
type SourceRef = { readonly templatePath: string; readonly documentIndex: number };

export interface HelmServiceNodePort {
  readonly port: number;
  readonly nodePort?: number;
  readonly protocol?: string;
  readonly name?: string;
}
export interface HelmServiceNodePortDocument extends SourceRef {
  readonly cluster: string;
  readonly ports: readonly HelmServiceNodePort[];
}
export interface HelmServiceNodePortReference {
  readonly source: SourceRef;
  readonly service: {
    readonly apiVersion: string;
    readonly kind: 'Service';
    readonly name: string;
    readonly namespace?: string;
  };
  readonly portIndex: number;
  readonly servicePort: number;
  readonly servicePortName?: string;
  readonly nodePort: number;
  readonly protocol: HelmServiceNodePortProtocol;
}

const LIMIT = 10_000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const sourceKey = (source: SourceRef) =>
  JSON.stringify([source.templatePath, source.documentIndex]);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Finds explicit nodePort overlaps in a bound Helm render, without cluster access. */
export function findHelmServiceNodePortCollisions(input: {
  readonly inventory: InventoryInput;
  readonly services: readonly HelmServiceNodePortDocument[];
}) {
  if (!input || !input.inventory || !Array.isArray(input.services) || input.services.length > LIMIT)
    throw new Error('invalid normalized input');
  const projection = projectHelmRenderInventory(input.inventory);
  const resources = new Map(
    projection.resources.map((resource) => [sourceKey(resource.source), resource]),
  );
  const seen = new Set<string>();
  let portCount = 0;
  const declarations: (HelmServiceNodePortReference & { cluster: string })[] = [];
  for (const service of input.services) {
    if (
      !service ||
      !pathValid(service.templatePath) ||
      !Number.isSafeInteger(service.documentIndex) ||
      service.documentIndex < 0 ||
      !identifier(service.cluster) ||
      !Array.isArray(service.ports) ||
      service.ports.length > LIMIT
    )
      throw new Error('invalid normalized input');
    const key = sourceKey(service);
    const resource = resources.get(key);
    if (!resource || resource.apiVersion !== 'v1' || resource.kind !== 'Service' || seen.has(key))
      throw new Error('invalid normalized input');
    seen.add(key);
    for (let portIndex = 0; portIndex < service.ports.length; portIndex += 1) {
      const port = service.ports[portIndex];
      portCount += 1;
      if (
        portCount > LIMIT ||
        !port ||
        !Number.isSafeInteger(port.port) ||
        port.port < 1 ||
        port.port > 65535 ||
        (port.nodePort !== undefined &&
          (!Number.isSafeInteger(port.nodePort) || port.nodePort < 0 || port.nodePort > 65535)) ||
        (port.protocol !== undefined &&
          (typeof port.protocol !== 'string' || port.protocol.length > 64)) ||
        (port.name !== undefined && !identifier(port.name))
      )
        throw new Error('invalid normalized input');
      if (port.nodePort === undefined || port.nodePort === 0) continue;
      const protocol = port.protocol ?? 'TCP';
      if (protocol !== 'TCP' && protocol !== 'UDP' && protocol !== 'SCTP') continue;
      declarations.push({
        cluster: service.cluster,
        source: { templatePath: service.templatePath, documentIndex: service.documentIndex },
        service: {
          apiVersion: resource.apiVersion,
          kind: 'Service',
          name: resource.name,
          ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
        },
        portIndex,
        servicePort: port.port,
        ...(port.name === undefined ? {} : { servicePortName: port.name }),
        nodePort: port.nodePort,
        protocol,
      });
    }
  }
  const collisions: {
    cluster: string;
    protocol: HelmServiceNodePortProtocol;
    nodePort: number;
    first: HelmServiceNodePortReference;
    second: HelmServiceNodePortReference;
    evidenceLevel: 'static_tool';
  }[] = [];
  if (projection.completeness === 'complete') {
    declarations.sort(
      (a, b) =>
        compare(a.cluster, b.cluster) ||
        compare(a.protocol, b.protocol) ||
        a.nodePort - b.nodePort ||
        compare(sourceKey(a.source), sourceKey(b.source)) ||
        a.portIndex - b.portIndex,
    );
    for (let left = 0; left < declarations.length; left += 1) {
      const a = declarations[left]!;
      for (let right = left + 1; right < declarations.length; right += 1) {
        const b = declarations[right]!;
        if (a.cluster !== b.cluster || a.protocol !== b.protocol || a.nodePort !== b.nodePort)
          continue;
        if (sourceKey(a.source) === sourceKey(b.source)) continue;
        if (collisions.length >= LIMIT) throw new Error('invalid normalized input');
        const ref = (value: typeof a): HelmServiceNodePortReference => ({
          source: value.source,
          service: value.service,
          portIndex: value.portIndex,
          servicePort: value.servicePort,
          ...(value.servicePortName === undefined
            ? {}
            : { servicePortName: value.servicePortName }),
          nodePort: value.nodePort,
          protocol: value.protocol,
        });
        collisions.push({
          cluster: a.cluster,
          protocol: a.protocol,
          nodePort: a.nodePort,
          first: ref(a),
          second: ref(b),
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    status:
      projection.completeness === 'complete' ? ('complete' as const) : ('inconclusive' as const),
    chart: projection.chart,
    renderRevision: projection.renderRevision,
    completeness: projection.completeness,
    collisions,
    diagnostics:
      projection.completeness === 'complete'
        ? []
        : [{ code: 'render-unavailable' as const, evidenceLevel: null }],
    evidenceLevel: projection.completeness === 'complete' ? ('static_tool' as const) : null,
    evidenceCeiling: 'static_tool' as const,
  };
}
