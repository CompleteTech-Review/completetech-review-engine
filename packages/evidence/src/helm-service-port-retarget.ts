export type HelmServicePortProtocol = 'TCP' | 'UDP' | 'SCTP';
export type HelmServicePortCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmServicePortWorkloadKind = 'Deployment' | 'StatefulSet' | 'DaemonSet' | 'ReplicaSet';

export interface HelmServicePortEntry {
  readonly name?: string;
  readonly protocol?: HelmServicePortProtocol;
  readonly targetPort: string | number;
}

export interface HelmServiceContainerPort {
  readonly name?: string;
  readonly containerPort: number;
  readonly protocol?: HelmServicePortProtocol;
}

export interface HelmServiceContainer {
  readonly name: string;
  readonly ports: readonly HelmServiceContainerPort[];
}

export interface HelmServiceDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: 'Service';
  readonly name: string;
  readonly namespace?: string;
  readonly selector: Readonly<Record<string, string>>;
  readonly ports: readonly HelmServicePortEntry[];
}

export interface HelmWorkloadPortDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: HelmServicePortWorkloadKind;
  readonly name: string;
  readonly namespace?: string;
  readonly podLabels: Readonly<Record<string, string>>;
  /** Undefined means the normalized render did not supply container inventory for this workload. */
  readonly containers?: readonly HelmServiceContainer[];
}

export type HelmServicePortRetargetDocument = HelmServiceDocument | HelmWorkloadPortDocument;

export interface HelmServicePortRetargetRevision {
  readonly completeness: HelmServicePortCompleteness;
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmServicePortRetargetDocument[];
  }[];
}

export interface HelmTemplateSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmResourceIdentity {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmServicePortRetargetFinding {
  readonly code: 'service-port-retargeted';
  readonly service: HelmResourceIdentity;
  readonly portName: string;
  readonly protocol: HelmServicePortProtocol;
  readonly beforeTargetPort: string | number;
  readonly afterTargetPort: string | number;
  readonly beforeContainerPort: number;
  readonly afterContainerPort: number;
  readonly beforeSource: HelmTemplateSource;
  readonly afterSource: HelmTemplateSource;
  readonly selectedWorkloads: readonly (HelmResourceIdentity & {
    readonly beforeSource: HelmTemplateSource;
    readonly afterSource: HelmTemplateSource;
  })[];
  readonly evidenceLevel: 'static_tool';
}

export type HelmServicePortUnprovenCode =
  | 'unmatched-revision'
  | 'selector-churn'
  | 'empty-selector'
  | 'no-selected-workloads'
  | 'missing-containers'
  | 'conflicting-named-ports'
  | 'missing-target-port'
  | 'mixed-target-ports';

export interface HelmServicePortUnproven {
  readonly code: HelmServicePortUnprovenCode;
  readonly side: 'before' | 'after' | 'both';
  readonly service: HelmResourceIdentity;
  readonly portName: string;
  readonly protocol: HelmServicePortProtocol;
  readonly beforeSource?: HelmTemplateSource;
  readonly afterSource?: HelmTemplateSource;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmServicePortDiagnostic {
  readonly code: 'render-unavailable';
  readonly beforeCompleteness: HelmServicePortCompleteness;
  readonly afterCompleteness: HelmServicePortCompleteness;
}

interface ParsedServicePort {
  readonly key: string;
  readonly serviceKey: string;
  readonly service: HelmResourceIdentity;
  readonly namespaceKey: string | null;
  readonly selector: Readonly<Record<string, string>>;
  readonly selectorSignature: string;
  readonly portName: string;
  readonly protocol: HelmServicePortProtocol;
  readonly targetPort: string | number;
  readonly source: HelmTemplateSource;
}

interface ParsedWorkload {
  readonly key: string;
  readonly identity: HelmResourceIdentity;
  readonly namespaceKey: string | null;
  readonly podLabels: Readonly<Record<string, string>>;
  readonly containers?: readonly HelmServiceContainer[];
  readonly source: HelmTemplateSource;
}

type PortResolution =
  | {
      readonly status: 'resolved';
      readonly containerPort: number;
      readonly selectedWorkloads: readonly ParsedWorkload[];
    }
  | {
      readonly status: Exclude<
        HelmServicePortUnprovenCode,
        'unmatched-revision' | 'selector-churn'
      >;
    };

const LIMIT = 10_000;
const COMPARISONS_LIMIT = 100_000;
const PROTOCOLS = new Set<HelmServicePortProtocol>(['TCP', 'UDP', 'SCTP']);
const WORKLOAD_KINDS = new Set<HelmServicePortWorkloadKind>([
  'Deployment',
  'StatefulSet',
  'DaemonSet',
  'ReplicaSet',
]);

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const labelKey = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 253 &&
  /^[A-Za-z0-9](?:[A-Za-z0-9_.:/-]*[A-Za-z0-9])?$/.test(value);
const labelValue = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 63 &&
  (value === '' || /^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/.test(value));
const validPortNumber = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 65535;
const validProtocol = (value: unknown): value is HelmServicePortProtocol =>
  value === undefined ||
  (typeof value === 'string' && PROTOCOLS.has(value as HelmServicePortProtocol));
const identityKey = (
  doc: Pick<HelmResourceIdentity, 'apiVersion' | 'kind' | 'name' | 'namespace'>,
) => JSON.stringify([doc.apiVersion, doc.kind, doc.name, doc.namespace ?? null]);
const buildIdentity = (doc: HelmResourceIdentity): HelmResourceIdentity => ({
  apiVersion: doc.apiVersion,
  kind: doc.kind,
  name: doc.name,
  ...(doc.namespace !== undefined ? { namespace: doc.namespace } : {}),
});

function readLabels(value: unknown): Readonly<Record<string, string>> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid normalized input');
  const entries = Object.entries(value);
  if (entries.length > LIMIT) throw new Error('invalid normalized input');
  const result: Record<string, string> = {};
  for (const [key, entryValue] of entries) {
    if (!labelKey(key) || !labelValue(entryValue)) throw new Error('invalid normalized input');
    result[key] = entryValue;
  }
  return result;
}

function selectorSignatureOf(selector: Readonly<Record<string, string>>): string {
  return JSON.stringify(Object.entries(selector).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function selectorMatches(
  selector: Readonly<Record<string, string>>,
  labels: Readonly<Record<string, string>>,
): boolean {
  const entries = Object.entries(selector);
  return entries.length > 0 && entries.every(([key, value]) => labels[key] === value);
}

function collectRevision(revision: HelmServicePortRetargetRevision): {
  readonly servicePorts: Map<string, ParsedServicePort>;
  readonly workloads: ParsedWorkload[];
} {
  if (
    !revision ||
    !['complete', 'incomplete', 'failed'].includes(revision.completeness) ||
    !Array.isArray(revision.templates) ||
    revision.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');

  let documentCount = 0;
  let servicePortCount = 0;
  let containerCount = 0;
  let containerPortCount = 0;
  const documentSources = new Set<string>();
  const serviceIdentities = new Set<string>();
  const workloadIdentities = new Set<string>();
  const servicePorts = new Map<string, ParsedServicePort>();
  const workloads: ParsedWorkload[] = [];

  for (const template of revision.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents))
      throw new Error('invalid normalized input');
    documentCount += template.documents.length;
    if (documentCount > LIMIT) throw new Error('invalid normalized input');

    for (const document of template.documents) {
      if (
        !document ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0 ||
        !identifier(document.apiVersion) ||
        !identifier(document.kind) ||
        !identifier(document.name) ||
        (document.namespace !== undefined && !identifier(document.namespace))
      )
        throw new Error('invalid normalized input');

      const docSourceKey = JSON.stringify([template.path, document.documentIndex]);
      if (documentSources.has(docSourceKey)) throw new Error('invalid normalized input');
      documentSources.add(docSourceKey);

      const source: HelmTemplateSource = {
        templatePath: template.path,
        documentIndex: document.documentIndex,
      };
      const identity = buildIdentity(document);
      const idKey = identityKey(identity);
      const namespaceKey = document.namespace ?? null;

      if (document.kind === 'Service') {
        if (
          serviceIdentities.has(idKey) ||
          !Array.isArray(document.ports) ||
          document.ports.length > LIMIT
        )
          throw new Error('invalid normalized input');
        serviceIdentities.add(idKey);
        const selector = readLabels(document.selector);
        const selectorSignature = selectorSignatureOf(selector);
        const seenPortKeys = new Set<string>();

        for (const port of document.ports) {
          servicePortCount += 1;
          if (servicePortCount > LIMIT || !port) throw new Error('invalid normalized input');
          if (port.name !== undefined && !identifier(port.name))
            throw new Error('invalid normalized input');
          if (!validProtocol(port.protocol)) throw new Error('invalid normalized input');
          const protocol: HelmServicePortProtocol = port.protocol ?? 'TCP';
          const validTarget =
            validPortNumber(port.targetPort) ||
            (typeof port.targetPort === 'string' && identifier(port.targetPort));
          if (!validTarget) throw new Error('invalid normalized input');
          if (port.name === undefined) continue;

          const portLocalKey = JSON.stringify([port.name, protocol]);
          if (seenPortKeys.has(portLocalKey)) throw new Error('invalid normalized input');
          seenPortKeys.add(portLocalKey);

          const key = JSON.stringify([idKey, port.name, protocol]);
          servicePorts.set(key, {
            key,
            serviceKey: idKey,
            service: identity,
            namespaceKey,
            selector,
            selectorSignature,
            portName: port.name,
            protocol,
            targetPort: port.targetPort,
            source,
          });
        }
      } else if (WORKLOAD_KINDS.has(document.kind)) {
        if (workloadIdentities.has(idKey)) throw new Error('invalid normalized input');
        workloadIdentities.add(idKey);
        const podLabels = readLabels(document.podLabels);

        let parsedContainers: HelmServiceContainer[] | undefined;
        if (document.containers !== undefined) {
          if (!Array.isArray(document.containers) || document.containers.length > LIMIT)
            throw new Error('invalid normalized input');
          const containerNames = new Set<string>();
          parsedContainers = [];
          for (const container of document.containers) {
            containerCount += 1;
            if (
              containerCount > LIMIT ||
              !container ||
              !identifier(container.name) ||
              containerNames.has(container.name) ||
              !Array.isArray(container.ports) ||
              container.ports.length > LIMIT
            )
              throw new Error('invalid normalized input');
            containerNames.add(container.name);
            const ports: HelmServiceContainerPort[] = [];
            for (const port of container.ports) {
              containerPortCount += 1;
              if (
                containerPortCount > LIMIT ||
                !port ||
                !validPortNumber(port.containerPort) ||
                (port.name !== undefined && !identifier(port.name)) ||
                !validProtocol(port.protocol)
              )
                throw new Error('invalid normalized input');
              ports.push({
                ...(port.name !== undefined ? { name: port.name } : {}),
                containerPort: port.containerPort,
                protocol: port.protocol ?? 'TCP',
              });
            }
            parsedContainers.push({ name: container.name, ports });
          }
        }

        workloads.push({
          key: idKey,
          identity,
          namespaceKey,
          podLabels,
          ...(parsedContainers !== undefined ? { containers: parsedContainers } : {}),
          source,
        });
      } else {
        throw new Error('invalid normalized input');
      }
    }
  }

  return { servicePorts, workloads };
}

function resolveServicePort(
  entry: ParsedServicePort,
  workloads: readonly ParsedWorkload[],
  counter: { comparisons: number },
): PortResolution {
  if (Object.keys(entry.selector).length === 0) return { status: 'empty-selector' };
  const selected: ParsedWorkload[] = [];
  for (const workload of workloads) {
    if (workload.namespaceKey !== entry.namespaceKey) continue;
    counter.comparisons += 1;
    if (counter.comparisons > COMPARISONS_LIMIT) throw new Error('invalid normalized input');
    if (selectorMatches(entry.selector, workload.podLabels)) selected.push(workload);
  }
  if (selected.length === 0) return { status: 'no-selected-workloads' };

  const resolvedPorts = new Set<number>();
  for (const workload of selected) {
    if (workload.containers === undefined || workload.containers.length === 0)
      return { status: 'missing-containers' };

    const podMatches = new Set<number>();
    for (const container of workload.containers) {
      for (const port of container.ports) {
        if ((port.protocol ?? 'TCP') !== entry.protocol) continue;
        if (typeof entry.targetPort === 'string') {
          if (port.name === entry.targetPort) podMatches.add(port.containerPort);
        } else if (port.containerPort === entry.targetPort) {
          podMatches.add(port.containerPort);
        }
      }
    }

    if (podMatches.size === 0) return { status: 'missing-target-port' };
    if (podMatches.size > 1) return { status: 'conflicting-named-ports' };
    const [singlePort] = podMatches;
    resolvedPorts.add(singlePort!);
  }

  if (resolvedPorts.size > 1) return { status: 'mixed-target-ports' };
  const [containerPort] = resolvedPorts;
  selected.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { status: 'resolved', containerPort: containerPort!, selectedWorkloads: selected };
}

function sameWorkloadSelection(
  before: readonly ParsedWorkload[],
  after: readonly ParsedWorkload[],
): boolean {
  if (before.length !== after.length) return false;
  return before.every((workload, index) => workload.key === after[index]?.key);
}

/**
 * Compares two caller-normalized Helm renders to detect named Service ports whose resolved
 * declared container port changed while the Service selector and selected workloads stayed the same.
 */
export function findHelmServicePortRetargets(input: {
  readonly before: HelmServicePortRetargetRevision;
  readonly after: HelmServicePortRetargetRevision;
}) {
  if (!input?.before || !input?.after) throw new Error('invalid normalized input');
  const before = collectRevision(input.before);
  const after = collectRevision(input.after);

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return {
      schemaVersion: 'helm-service-port-retarget/v1' as const,
      status: 'inconclusive' as const,
      findings: [] as HelmServicePortRetargetFinding[],
      unproven: [] as HelmServicePortUnproven[],
      diagnostics: [
        {
          code: 'render-unavailable' as const,
          beforeCompleteness: input.before.completeness,
          afterCompleteness: input.after.completeness,
        },
      ] as HelmServicePortDiagnostic[],
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const counter = { comparisons: 0 };
  const findings: HelmServicePortRetargetFinding[] = [];
  const unproven: HelmServicePortUnproven[] = [];
  const allKeys = new Set<string>([...before.servicePorts.keys(), ...after.servicePorts.keys()]);

  for (const key of allKeys) {
    const prior = before.servicePorts.get(key);
    const current = after.servicePorts.get(key);

    if (!prior || !current) {
      const present = (prior ?? current)!;
      unproven.push({
        code: 'unmatched-revision',
        side: prior ? 'before' : 'after',
        service: present.service,
        portName: present.portName,
        protocol: present.protocol,
        ...(prior ? { beforeSource: prior.source } : { afterSource: current!.source }),
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    const beforeResolution = resolveServicePort(prior, before.workloads, counter);
    const afterResolution = resolveServicePort(current, after.workloads, counter);

    if (prior.selectorSignature !== current.selectorSignature) {
      unproven.push({
        code: 'selector-churn',
        service: current.service,
        portName: current.portName,
        protocol: current.protocol,
        side: 'both',
        beforeSource: prior.source,
        afterSource: current.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (beforeResolution.status !== 'resolved' || afterResolution.status !== 'resolved') {
      const beforeFailed = beforeResolution.status !== 'resolved';
      const afterFailed = afterResolution.status !== 'resolved';
      const code =
        afterResolution.status !== 'resolved'
          ? afterResolution.status
          : beforeResolution.status !== 'resolved'
            ? beforeResolution.status
            : 'missing-target-port';
      unproven.push({
        code,
        side: beforeFailed && afterFailed ? 'both' : beforeFailed ? 'before' : 'after',
        service: current.service,
        portName: current.portName,
        protocol: current.protocol,
        beforeSource: prior.source,
        afterSource: current.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (
      !sameWorkloadSelection(beforeResolution.selectedWorkloads, afterResolution.selectedWorkloads)
    ) {
      unproven.push({
        code: 'selector-churn',
        service: current.service,
        portName: current.portName,
        protocol: current.protocol,
        side: 'both',
        beforeSource: prior.source,
        afterSource: current.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (beforeResolution.containerPort === afterResolution.containerPort) continue;

    findings.push({
      code: 'service-port-retargeted',
      service: current.service,
      portName: current.portName,
      protocol: current.protocol,
      beforeTargetPort: prior.targetPort,
      afterTargetPort: current.targetPort,
      beforeContainerPort: beforeResolution.containerPort,
      afterContainerPort: afterResolution.containerPort,
      beforeSource: prior.source,
      afterSource: current.source,
      selectedWorkloads: afterResolution.selectedWorkloads.map((workload, index) => ({
        ...workload.identity,
        beforeSource: beforeResolution.selectedWorkloads[index]!.source,
        afterSource: workload.source,
      })),
      evidenceLevel: 'static_tool',
    });
  }

  findings.sort((a, b) => {
    const left = JSON.stringify([a.service, a.portName, a.protocol]);
    const right = JSON.stringify([b.service, b.portName, b.protocol]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  unproven.sort((a, b) => {
    const left = JSON.stringify([a.service, a.portName, a.protocol, a.code, a.side]);
    const right = JSON.stringify([b.service, b.portName, b.protocol, b.code, b.side]);
    return left < right ? -1 : left > right ? 1 : 0;
  });

  return {
    schemaVersion: 'helm-service-port-retarget/v1' as const,
    status: 'complete' as const,
    findings,
    unproven,
    diagnostics: [] as HelmServicePortDiagnostic[],
    evidenceCeiling: 'static_tool' as const,
  };
}
