export type HelmServicePortProtocol = 'TCP' | 'UDP' | 'SCTP';

export type HelmServiceType = 'ClusterIP' | 'NodePort' | 'LoadBalancer' | 'ExternalName';

export type HelmNodePortAllocationScope = 'cluster' | 'unknown';

export type HelmServicePortRangeCompleteness = 'complete' | 'incomplete' | 'failed';

export interface HelmServicePortEntry {
  readonly name?: string;
  readonly port: number;
  readonly nodePort?: number;
  readonly protocol?: HelmServicePortProtocol;
}

export interface HelmServicePortRangeDocument {
  readonly documentIndex: number;
  readonly apiVersion: 'v1';
  readonly kind: 'Service';
  readonly name: string;
  readonly namespace?: string;
  readonly spec: {
    readonly type?: HelmServiceType;
    readonly allocateLoadBalancerNodePorts?: boolean;
    readonly ports?: readonly HelmServicePortEntry[];
  };
}

export interface HelmServicePortRangeTemplate {
  readonly path: string;
  readonly documents: readonly HelmServicePortRangeDocument[];
}

export interface HelmServicePortRangeRender {
  readonly completeness: HelmServicePortRangeCompleteness;
  readonly allocationScope: HelmNodePortAllocationScope;
  readonly templates: readonly HelmServicePortRangeTemplate[];
}

export interface HelmNodePortClaim {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly name: string;
  readonly namespace?: string;
  readonly serviceType: 'NodePort' | 'LoadBalancer';
  readonly portIndex: number;
  readonly port: number;
  readonly portName?: string;
  readonly protocol: HelmServicePortProtocol;
  readonly protocolDefaulted: boolean;
}

export interface HelmNodePortConflict {
  readonly code: 'node-port-conflict';
  readonly nodePort: number;
  readonly protocol: HelmServicePortProtocol;
  readonly scope: 'same-service' | 'cross-service';
  readonly claims: readonly HelmNodePortClaim[];
  readonly evidenceLevel: 'static_tool';
}

export interface HelmNodePortDiagnostic {
  readonly code: 'render-unavailable' | 'allocation-scope-unknown';
  readonly evidenceLevel: 'static_tool';
}

export interface HelmServicePortRangeConflictResult {
  readonly status: 'complete' | 'inconclusive';
  readonly completeness: HelmServicePortRangeCompleteness;
  readonly allocationScope: HelmNodePortAllocationScope;
  readonly conflicts: readonly HelmNodePortConflict[];
  readonly automaticAllocationCount: number;
  readonly nonAllocatingNodePortCount: number;
  readonly ordinaryPortCount: number;
  readonly duplicateObservationCount: number;
  readonly diagnostics: readonly HelmNodePortDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10_000;
const PROTOCOLS: readonly HelmServicePortProtocol[] = ['TCP', 'UDP', 'SCTP'];
const SERVICE_TYPES: readonly HelmServiceType[] = [
  'ClusterIP',
  'NodePort',
  'LoadBalancer',
  'ExternalName',
];
const COMPLETENESS_VALUES: readonly HelmServicePortRangeCompleteness[] = [
  'complete',
  'incomplete',
  'failed',
];
const SCOPE_VALUES: readonly HelmNodePortAllocationScope[] = ['cluster', 'unknown'];

const isIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const isValidPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const isValidPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 65_535;

const isValidNodePort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 65_535;

const isProtocol = (value: unknown): value is HelmServicePortProtocol =>
  typeof value === 'string' && PROTOCOLS.includes(value as HelmServicePortProtocol);

const isServiceType = (value: unknown): value is HelmServiceType =>
  typeof value === 'string' && SERVICE_TYPES.includes(value as HelmServiceType);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareClaims = (a: HelmNodePortClaim, b: HelmNodePortClaim): number =>
  compareStrings(a.templatePath, b.templatePath) ||
  a.documentIndex - b.documentIndex ||
  a.portIndex - b.portIndex;

const compareConflicts = (a: HelmNodePortConflict, b: HelmNodePortConflict): number =>
  a.nodePort - b.nodePort || compareStrings(a.protocol, b.protocol);

const isAllocatingService = (
  serviceType: HelmServiceType,
  allocateLoadBalancerNodePorts: boolean | undefined,
): serviceType is 'NodePort' | 'LoadBalancer' => {
  if (serviceType === 'NodePort') return true;
  if (serviceType === 'LoadBalancer') return allocateLoadBalancerNodePorts !== false;
  return false;
};

function validateAndFingerprintDocument(document: HelmServicePortRangeDocument): {
  readonly serviceType: HelmServiceType;
  readonly allocateLoadBalancerNodePorts: boolean | undefined;
  readonly ports: readonly HelmServicePortEntry[];
  readonly fingerprint: string;
} {
  if (
    !isPlainObject(document) ||
    !Number.isSafeInteger(document.documentIndex) ||
    document.documentIndex < 0 ||
    document.apiVersion !== 'v1' ||
    document.kind !== 'Service' ||
    !isIdentifier(document.name) ||
    (document.namespace !== undefined && !isIdentifier(document.namespace)) ||
    !isPlainObject(document.spec)
  ) {
    throw new Error('invalid normalized input');
  }

  const rawType = document.spec.type === undefined ? 'ClusterIP' : document.spec.type;
  if (!isServiceType(rawType)) {
    throw new Error('invalid normalized input');
  }
  const serviceType: HelmServiceType = rawType;

  const allocateLoadBalancerNodePorts = document.spec.allocateLoadBalancerNodePorts;
  if (
    allocateLoadBalancerNodePorts !== undefined &&
    typeof allocateLoadBalancerNodePorts !== 'boolean'
  ) {
    throw new Error('invalid normalized input');
  }

  const ports = document.spec.ports === undefined ? [] : document.spec.ports;
  if (!Array.isArray(ports) || ports.length > LIMIT) {
    throw new Error('invalid normalized input');
  }

  const normalizedPorts: (string | number | null)[][] = [];
  for (const entry of ports) {
    if (
      !isPlainObject(entry) ||
      !isValidPort(entry.port) ||
      (entry.name !== undefined && !isIdentifier(entry.name)) ||
      (entry.nodePort !== undefined && !isValidNodePort(entry.nodePort))
    ) {
      throw new Error('invalid normalized input');
    }
    if (entry.protocol !== undefined && !isProtocol(entry.protocol)) {
      throw new Error('invalid normalized input');
    }
    const protocol: HelmServicePortProtocol = entry.protocol === undefined ? 'TCP' : entry.protocol;
    normalizedPorts.push([entry.name ?? null, entry.port, entry.nodePort ?? null, protocol]);
  }

  const fingerprint = JSON.stringify([
    document.apiVersion,
    document.kind,
    document.name,
    document.namespace ?? null,
    serviceType,
    allocateLoadBalancerNodePorts ?? null,
    normalizedPorts,
  ]);

  return { serviceType, allocateLoadBalancerNodePorts, ports, fingerprint };
}

/** Finds explicit NodePort collisions within a single normalized Helm cluster inventory. */
export function findHelmServicePortRangeConflicts(
  input: HelmServicePortRangeRender,
): HelmServicePortRangeConflictResult {
  if (
    !isPlainObject(input) ||
    !COMPLETENESS_VALUES.includes(input.completeness) ||
    !SCOPE_VALUES.includes(input.allocationScope) ||
    !Array.isArray(input.templates) ||
    input.templates.length > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }

  let documentCount = 0;
  let portCount = 0;
  let automaticAllocationCount = 0;
  let nonAllocatingNodePortCount = 0;
  let ordinaryPortCount = 0;
  let duplicateObservationCount = 0;

  const seenDocuments = new Map<string, string>();
  const claimsByPort = new Map<string, HelmNodePortClaim[]>();

  for (const template of input.templates) {
    if (
      !isPlainObject(template) ||
      !isValidPath(template.path) ||
      !Array.isArray(template.documents)
    ) {
      throw new Error('invalid normalized input');
    }
    if (template.documents.length > LIMIT || documentCount + template.documents.length > LIMIT) {
      throw new Error('invalid normalized input');
    }

    for (const document of template.documents) {
      const validated = validateAndFingerprintDocument(document);
      const docKey = JSON.stringify([template.path, document.documentIndex]);
      const priorFingerprint = seenDocuments.get(docKey);
      if (priorFingerprint !== undefined) {
        if (priorFingerprint !== validated.fingerprint) {
          throw new Error('invalid normalized input');
        }
        duplicateObservationCount += 1;
        continue;
      }

      documentCount += 1;
      portCount += validated.ports.length;
      if (documentCount > LIMIT || portCount > LIMIT) {
        throw new Error('invalid normalized input');
      }
      seenDocuments.set(docKey, validated.fingerprint);

      const allocating = isAllocatingService(
        validated.serviceType,
        validated.allocateLoadBalancerNodePorts,
      );

      for (let portIndex = 0; portIndex < validated.ports.length; portIndex += 1) {
        const entry = validated.ports[portIndex]!;
        const hasExplicitNodePort = entry.nodePort !== undefined && entry.nodePort > 0;

        if (!allocating) {
          if (hasExplicitNodePort) {
            nonAllocatingNodePortCount += 1;
          } else {
            ordinaryPortCount += 1;
          }
          continue;
        }

        if (!hasExplicitNodePort) {
          automaticAllocationCount += 1;
          continue;
        }

        const protocolDefaulted = entry.protocol === undefined;
        const protocol: HelmServicePortProtocol = entry.protocol ?? 'TCP';
        const claim: HelmNodePortClaim = {
          templatePath: template.path,
          documentIndex: document.documentIndex,
          name: document.name,
          ...(document.namespace === undefined ? {} : { namespace: document.namespace }),
          serviceType: validated.serviceType,
          portIndex,
          port: entry.port,
          ...(entry.name === undefined ? {} : { portName: entry.name }),
          protocol,
          protocolDefaulted,
        };

        const key = JSON.stringify([entry.nodePort, protocol]);
        const existing = claimsByPort.get(key);
        if (existing) {
          existing.push(claim);
        } else {
          claimsByPort.set(key, [claim]);
        }
      }
    }
  }

  const diagnostics: HelmNodePortDiagnostic[] = [];
  if (input.completeness !== 'complete') {
    diagnostics.push({ code: 'render-unavailable', evidenceLevel: 'static_tool' });
  }
  if (input.allocationScope !== 'cluster') {
    diagnostics.push({ code: 'allocation-scope-unknown', evidenceLevel: 'static_tool' });
  }

  if (diagnostics.length > 0) {
    return {
      status: 'inconclusive',
      completeness: input.completeness,
      allocationScope: input.allocationScope,
      conflicts: [],
      automaticAllocationCount,
      nonAllocatingNodePortCount,
      ordinaryPortCount,
      duplicateObservationCount,
      diagnostics,
      evidenceCeiling: 'static_tool',
    };
  }

  const conflicts: HelmNodePortConflict[] = [];
  for (const [key, claims] of claimsByPort.entries()) {
    if (claims.length <= 1) continue;
    const [nodePort, protocol] = JSON.parse(key) as [number, HelmServicePortProtocol];
    const sortedClaims = [...claims].sort(compareClaims);
    const serviceKeys = new Set(
      sortedClaims.map((claim) => JSON.stringify([claim.templatePath, claim.documentIndex])),
    );
    conflicts.push({
      code: 'node-port-conflict',
      nodePort,
      protocol,
      scope: serviceKeys.size === 1 ? 'same-service' : 'cross-service',
      claims: sortedClaims,
      evidenceLevel: 'static_tool',
    });
  }
  conflicts.sort(compareConflicts);

  return {
    status: 'complete',
    completeness: input.completeness,
    allocationScope: input.allocationScope,
    conflicts,
    automaticAllocationCount,
    nonAllocatingNodePortCount,
    ordinaryPortCount,
    duplicateObservationCount,
    diagnostics: [],
    evidenceCeiling: 'static_tool',
  };
}
