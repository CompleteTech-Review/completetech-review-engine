export type HelmServicePortNameProtocol = 'TCP' | 'UDP' | 'SCTP';
export type HelmServicePortNameCompleteness = 'complete' | 'incomplete' | 'failed';

export interface HelmServicePortNameEntry {
  readonly name?: string;
  readonly port: number;
  readonly protocol?: HelmServicePortNameProtocol;
}

export interface HelmServicePortNameServiceDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: 'Service';
  readonly name: string;
  readonly namespace?: string;
  readonly ports: readonly HelmServicePortNameEntry[];
}

export interface HelmServicePortNameRevision {
  readonly completeness: HelmServicePortNameCompleteness;
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmServicePortNameServiceDocument[];
  }[];
}

export interface HelmServicePortNameFinding {
  readonly code: 'service-port-name-changed';
  readonly service: {
    readonly apiVersion: string;
    readonly kind: 'Service';
    readonly name: string;
    readonly namespace?: string;
  };
  readonly port: number;
  readonly protocol: HelmServicePortNameProtocol;
  readonly beforeName?: string;
  readonly afterName?: string;
  readonly beforeNameAvailability: 'still-available' | 'removed' | 'unnamed';
  readonly beforeSource: { readonly templatePath: string; readonly documentIndex: number };
  readonly afterSource: { readonly templatePath: string; readonly documentIndex: number };
  readonly evidenceLevel: 'static_tool';
}

/** Compares only caller-normalized Service port inventories. */
export function findHelmServicePortNameContinuity(input: {
  readonly before: HelmServicePortNameRevision;
  readonly after: HelmServicePortNameRevision;
}) {
  const before = collect(input?.before);
  const after = collect(input?.after);
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return {
      schemaVersion: 'helm-service-port-name-continuity/v1' as const,
      status: 'inconclusive' as const,
      findings: [] as HelmServicePortNameFinding[],
      diagnostics: [
        {
          code: 'render-unavailable' as const,
          beforeCompleteness: input.before.completeness,
          afterCompleteness: input.after.completeness,
        },
      ],
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const findings: HelmServicePortNameFinding[] = [];
  for (const [key, prior] of before.ports) {
    const current = after.ports.get(key);
    if (!current || prior.name === current.name) continue;
    const priorNameStillAvailable =
      prior.name !== undefined && after.namesByService.get(prior.serviceKey)?.has(prior.name);
    findings.push({
      code: 'service-port-name-changed',
      service: prior.service,
      port: prior.port,
      protocol: prior.protocol,
      ...(prior.name !== undefined ? { beforeName: prior.name } : {}),
      ...(current.name !== undefined ? { afterName: current.name } : {}),
      beforeNameAvailability:
        prior.name === undefined
          ? 'unnamed'
          : priorNameStillAvailable
            ? 'still-available'
            : 'removed',
      beforeSource: prior.source,
      afterSource: current.source,
      evidenceLevel: 'static_tool',
    });
  }
  findings.sort((a, b) => {
    const left = JSON.stringify([
      a.service.apiVersion,
      a.service.kind,
      a.service.name,
      a.service.namespace ?? null,
      a.port,
      a.protocol,
    ]);
    const right = JSON.stringify([
      b.service.apiVersion,
      b.service.kind,
      b.service.name,
      b.service.namespace ?? null,
      b.port,
      b.protocol,
    ]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return {
    schemaVersion: 'helm-service-port-name-continuity/v1' as const,
    status: 'complete' as const,
    findings,
    diagnostics: [] as {
      readonly code: 'render-unavailable';
      readonly beforeCompleteness: HelmServicePortNameCompleteness;
      readonly afterCompleteness: HelmServicePortNameCompleteness;
    }[],
    evidenceCeiling: 'static_tool' as const,
  };
}

interface PortRecord {
  readonly key: string;
  readonly serviceKey: string;
  readonly service: HelmServicePortNameFinding['service'];
  readonly port: number;
  readonly protocol: HelmServicePortNameProtocol;
  readonly name?: string;
  readonly source: { readonly templatePath: string; readonly documentIndex: number };
}

const LIMIT = 10_000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const validProtocol = (value: unknown): value is HelmServicePortNameProtocol | undefined =>
  value === undefined || value === 'TCP' || value === 'UDP' || value === 'SCTP';
const identityKey = (doc: { apiVersion: string; name: string; namespace?: string }) =>
  JSON.stringify([doc.apiVersion, 'Service', doc.name, doc.namespace ?? null]);

function collect(revision: HelmServicePortNameRevision) {
  if (
    !revision ||
    !['complete', 'incomplete', 'failed'].includes(revision.completeness) ||
    !Array.isArray(revision.templates) ||
    revision.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const ports = new Map<string, PortRecord>();
  const namesByService = new Map<string, Set<string>>();
  const identities = new Set<string>();
  const sources = new Set<string>();
  let documentCount = 0;
  let portCount = 0;
  for (const template of revision.templates) {
    if (
      !template ||
      typeof template.path !== 'string' ||
      template.path.length > 512 ||
      !/^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(template.path) ||
      !Array.isArray(template.documents)
    )
      throw new Error('invalid normalized input');
    documentCount += template.documents.length;
    if (documentCount > LIMIT) throw new Error('invalid normalized input');
    for (const doc of template.documents) {
      if (
        !doc ||
        !Number.isSafeInteger(doc.documentIndex) ||
        doc.documentIndex < 0 ||
        !identifier(doc.apiVersion) ||
        doc.kind !== 'Service' ||
        !identifier(doc.name) ||
        (doc.namespace !== undefined && !identifier(doc.namespace)) ||
        !Array.isArray(doc.ports) ||
        doc.ports.length > LIMIT
      )
        throw new Error('invalid normalized input');
      const sourceKey = JSON.stringify([template.path, doc.documentIndex]);
      const serviceKey = identityKey(doc);
      if (sources.has(sourceKey) || identities.has(serviceKey))
        throw new Error('invalid normalized input');
      sources.add(sourceKey);
      identities.add(serviceKey);
      const service = {
        apiVersion: doc.apiVersion,
        kind: 'Service' as const,
        name: doc.name,
        ...(doc.namespace !== undefined ? { namespace: doc.namespace } : {}),
      };
      const local = new Set<string>();
      const serviceNames = new Set<string>();
      for (const entry of doc.ports) {
        portCount += 1;
        if (
          portCount > LIMIT ||
          !entry ||
          !Number.isSafeInteger(entry.port) ||
          entry.port < 1 ||
          entry.port > 65535 ||
          (entry.name !== undefined && !identifier(entry.name)) ||
          !validProtocol(entry.protocol)
        )
          throw new Error('invalid normalized input');
        const protocol = entry.protocol ?? 'TCP';
        const key = JSON.stringify([serviceKey, entry.port, protocol]);
        if (local.has(key)) throw new Error('invalid normalized input');
        local.add(key);
        if (entry.name !== undefined) serviceNames.add(entry.name);
        ports.set(key, {
          key,
          serviceKey,
          service,
          port: entry.port,
          protocol,
          ...(entry.name !== undefined ? { name: entry.name } : {}),
          source: { templatePath: template.path, documentIndex: doc.documentIndex },
        });
      }
      namesByService.set(serviceKey, serviceNames);
    }
  }
  return { ports, namesByService };
}
