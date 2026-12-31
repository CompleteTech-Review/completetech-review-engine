type Resource = {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
};
type Source = { readonly path: string; readonly resource: Resource };
type Protocol = 'TCP' | 'UDP' | 'SCTP';
type ServicePort = {
  readonly name?: string;
  readonly port: number;
  readonly targetPort?: number | string;
  readonly protocol?: Protocol;
};
type ContainerPort = {
  readonly name?: string;
  readonly containerPort: number;
  readonly protocol?: Protocol;
};
type Workload = Source & {
  readonly templateLabels: Readonly<Record<string, string>>;
  readonly containers: readonly {
    readonly name: string;
    readonly ports: readonly ContainerPort[];
  }[];
};
type Service = Source & {
  readonly selector: Readonly<Record<string, string>>;
  readonly ports: readonly ServicePort[];
};

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const validPort = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;
const protocols = new Set<Protocol>(['TCP', 'UDP', 'SCTP']);
const namespaceOf = (resource: Resource, effectiveNamespace: string) =>
  resource.namespace ?? effectiveNamespace;
const resourceKey = (source: Source) =>
  JSON.stringify([
    source.resource.apiVersion,
    source.resource.kind,
    source.resource.name,
    source.resource.namespace ?? null,
  ]);
const servicePortKey = (port: ServicePort) =>
  JSON.stringify([
    port.name ?? null,
    port.port,
    port.targetPort ?? port.port,
    port.protocol ?? 'TCP',
  ]);

function labels(value: unknown): Readonly<Record<string, string>> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid normalized input');
  const entries = Object.entries(value);
  if (entries.length > LIMIT) throw new Error('invalid normalized input');
  const result: Record<string, string> = {};
  for (const [key, label] of entries) {
    if (!identifier(key) || typeof label !== 'string' || label.length > 256)
      throw new Error('invalid normalized input');
    result[key] = label;
  }
  return result;
}

function sourceValid(source: Source, kind: string, apiVersion: string): boolean {
  return Boolean(
    source &&
    pathValid(source.path) &&
    source.resource &&
    Number.isSafeInteger(source.resource.documentIndex) &&
    source.resource.documentIndex >= 0 &&
    source.resource.kind === kind &&
    source.resource.apiVersion === apiVersion &&
    identifier(source.resource.name) &&
    (source.resource.namespace === undefined || identifier(source.resource.namespace)),
  );
}

/** Checks normalized Service targets against selector-matched pod template ports offline. */
export function inspectHelmServiceProtocolLinks(input: {
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly effectiveNamespace: string;
  readonly services: readonly Service[];
  readonly workloads: readonly Workload[];
}) {
  if (
    !input ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !identifier(input.effectiveNamespace) ||
    !Array.isArray(input.services) ||
    !Array.isArray(input.workloads) ||
    input.services.length > LIMIT ||
    input.workloads.length > LIMIT
  )
    throw new Error('invalid normalized input');

  let portCount = 0;
  const seenServices = new Set<string>();
  const services = input.services.map((service) => {
    if (
      !sourceValid(service, 'Service', 'v1') ||
      !Array.isArray(service.ports) ||
      service.ports.length > LIMIT
    )
      throw new Error('invalid normalized input');
    const identity = resourceKey(service);
    if (seenServices.has(identity)) throw new Error('invalid normalized input');
    seenServices.add(identity);
    const selector = labels(service.selector);
    const seenPorts = new Set<string>();
    for (const port of service.ports) {
      if (
        !port ||
        !validPort(port.port) ||
        (port.name !== undefined && !identifier(port.name)) ||
        (port.targetPort !== undefined &&
          !(validPort(port.targetPort) || identifier(port.targetPort))) ||
        (port.protocol !== undefined && !protocols.has(port.protocol))
      )
        throw new Error('invalid normalized input');
      const key = servicePortKey(port);
      if (seenPorts.has(key)) throw new Error('invalid normalized input');
      seenPorts.add(key);
      portCount += 1;
      if (portCount > LIMIT) throw new Error('invalid normalized input');
    }
    return { service, selector };
  });

  const seenWorkloads = new Set<string>();
  for (const workload of input.workloads) {
    if (
      !workload ||
      !pathValid(workload.path) ||
      !workload.resource ||
      !Number.isSafeInteger(workload.resource.documentIndex) ||
      workload.resource.documentIndex < 0 ||
      workload.resource.apiVersion !== 'apps/v1' ||
      !['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet'].includes(workload.resource.kind) ||
      !identifier(workload.resource.name) ||
      (workload.resource.namespace !== undefined && !identifier(workload.resource.namespace)) ||
      !Array.isArray(workload.containers) ||
      workload.containers.length > LIMIT
    )
      throw new Error('invalid normalized input');
    const identity = resourceKey(workload);
    if (seenWorkloads.has(identity)) throw new Error('invalid normalized input');
    seenWorkloads.add(identity);
    labels(workload.templateLabels);
    const containers = new Set<string>();
    for (const container of workload.containers) {
      if (!container || !identifier(container.name) || !Array.isArray(container.ports))
        throw new Error('invalid normalized input');
      if (containers.has(container.name)) throw new Error('invalid normalized input');
      containers.add(container.name);
      if (container.ports.length > LIMIT) throw new Error('invalid normalized input');
      for (const port of container.ports) {
        if (
          !port ||
          !validPort(port.containerPort) ||
          (port.name !== undefined && !identifier(port.name)) ||
          (port.protocol !== undefined && !protocols.has(port.protocol))
        )
          throw new Error('invalid normalized input');
        portCount += 1;
        if (portCount > LIMIT) throw new Error('invalid normalized input');
      }
    }
  }

  const observations: {
    code: 'service-target-protocol';
    status: 'resolved' | 'protocol-mismatch' | 'no-target' | 'ambiguous-target' | 'unresolved';
    service: { name: string; namespace: string; port: number; portName?: string };
    workload?: { kind: string; name: string; namespace: string };
    targetPort?: number;
    serviceProtocol: Protocol;
    targetProtocol?: Protocol;
    source: { path: string; resource: Resource };
    workloadSource?: { path: string; resource: Resource };
    evidenceLevel: 'static_tool';
  }[] = [];

  for (const { service, selector } of services) {
    const namespace = namespaceOf(service.resource, input.effectiveNamespace);
    const matching: readonly Workload[] = (input.workloads as readonly Workload[]).filter(
      (workload) => {
        if (
          namespaceOf(workload.resource, input.effectiveNamespace) !== namespace ||
          Object.keys(selector).length === 0
        )
          return false;
        const templateLabels = workload.templateLabels;
        return Object.entries(selector).every(([key, value]) => templateLabels[key] === value);
      },
    );
    for (const port of service.ports) {
      const target = port.targetPort ?? port.port;
      const serviceProtocol = port.protocol ?? 'TCP';
      if (input.completeness !== 'complete' || matching.length === 0) {
        observations.push({
          code: 'service-target-protocol',
          status: 'unresolved',
          service: {
            name: service.resource.name,
            namespace,
            port: port.port,
            ...(port.name ? { portName: port.name } : {}),
          },
          serviceProtocol,
          source: { path: service.path, resource: service.resource },
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      for (const workload of matching) {
        const declared: ContainerPort[] = workload.containers.flatMap(
          (container: Workload['containers'][number]) => container.ports,
        );
        const candidates = declared.filter((candidate) =>
          typeof target === 'string'
            ? candidate.name === target
            : candidate.containerPort === target,
        );
        const compatible = candidates.filter(
          (candidate) => (candidate.protocol ?? 'TCP') === serviceProtocol,
        );
        let status: 'resolved' | 'protocol-mismatch' | 'no-target' | 'ambiguous-target';
        if (compatible.length > 1) status = 'ambiguous-target';
        else if (compatible.length === 1) status = 'resolved';
        else if (candidates.length > 0) status = 'protocol-mismatch';
        else status = 'no-target';
        const resolved =
          compatible.length === 1
            ? compatible[0]
            : candidates.length === 1
              ? candidates[0]
              : undefined;
        observations.push({
          code: 'service-target-protocol',
          status,
          service: {
            name: service.resource.name,
            namespace,
            port: port.port,
            ...(port.name ? { portName: port.name } : {}),
          },
          workload: {
            kind: workload.resource.kind,
            name: workload.resource.name,
            namespace: namespaceOf(workload.resource, input.effectiveNamespace),
          },
          ...(status === 'resolved' && resolved ? { targetPort: resolved.containerPort } : {}),
          serviceProtocol,
          ...(status === 'protocol-mismatch' && resolved
            ? { targetPort: resolved.containerPort, targetProtocol: resolved.protocol ?? 'TCP' }
            : status === 'resolved' && resolved
              ? { targetProtocol: resolved.protocol ?? 'TCP' }
              : {}),
          source: { path: service.path, resource: service.resource },
          workloadSource: { path: workload.path, resource: workload.resource },
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  observations.sort((a, b) =>
    JSON.stringify([
      a.service.namespace,
      a.service.name,
      a.service.port,
      a.workload?.namespace,
      a.workload?.kind,
      a.workload?.name,
    ]).localeCompare(
      JSON.stringify([
        b.service.namespace,
        b.service.name,
        b.service.port,
        b.workload?.namespace,
        b.workload?.kind,
        b.workload?.name,
      ]),
    ),
  );
  return { observations, evidenceCeiling: 'static_tool' as const };
}
