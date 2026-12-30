type SourceResource = {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
};
type Source = { readonly path: string; readonly resource: SourceResource };
type ServicePort = {
  readonly port: number;
  readonly name?: string;
  readonly targetPort?: number | string;
};
type IngressBackend =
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

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const sourceValid = (source: Source): boolean =>
  Boolean(
    source &&
    pathValid(source.path) &&
    source.resource &&
    Number.isSafeInteger(source.resource.documentIndex) &&
    source.resource.documentIndex >= 0 &&
    identifier(source.resource.apiVersion) &&
    identifier(source.resource.kind) &&
    identifier(source.resource.name) &&
    (source.resource.namespace === undefined || identifier(source.resource.namespace)),
  );
const namespaceOf = (resource: SourceResource) => resource.namespace ?? 'default';
const serviceKey = (namespace: string, name: string) => JSON.stringify([namespace, name]);
const validPortNumber = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;

function checkBackend(value: unknown): asserts value is IngressBackend {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid normalized input');
  const backend = value as Record<string, unknown>;
  if ('resource' in backend) {
    const resource = backend.resource;
    if (!resource || typeof resource !== 'object' || Array.isArray(resource))
      throw new Error('invalid normalized input');
    const target = resource as Record<string, unknown>;
    if (
      !identifier(target.kind) ||
      !identifier(target.name) ||
      (target.apiGroup !== undefined && !identifier(target.apiGroup))
    )
      throw new Error('invalid normalized input');
    return;
  }
  if (Object.keys(backend).length !== 1 || !('service' in backend))
    throw new Error('invalid normalized input');
  const service = backend.service;
  if (!service || typeof service !== 'object' || Array.isArray(service))
    throw new Error('invalid normalized input');
  const target = service as Record<string, unknown>;
  if (
    Object.keys(target).some((key) => key !== 'name' && key !== 'port') ||
    !identifier(target.name)
  )
    throw new Error('invalid normalized input');
  const port = target.port;
  if (!port || typeof port !== 'object' || Array.isArray(port))
    throw new Error('invalid normalized input');
  const valuePort = port as Record<string, unknown>;
  const isName =
    Object.keys(valuePort).length === 1 &&
    typeof valuePort.name === 'string' &&
    identifier(valuePort.name);
  const isNumber = Object.keys(valuePort).length === 1 && validPortNumber(valuePort.number);
  if (!isName && !isNumber) throw new Error('invalid normalized input');
}

/** Compares normalized Ingress references with a caller-scoped offline Service inventory. */
export function inspectHelmIngressBackends(input: {
  readonly completeNamespaces: readonly string[];
  readonly services: readonly (Source & { readonly ports: readonly ServicePort[] })[];
  readonly ingresses: readonly (Source & { readonly spec: Record<string, unknown> })[];
}) {
  if (
    !input ||
    !Array.isArray(input.completeNamespaces) ||
    !Array.isArray(input.services) ||
    !Array.isArray(input.ingresses) ||
    input.completeNamespaces.length > LIMIT ||
    input.services.length > LIMIT ||
    input.ingresses.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const completeNamespaces = new Set<string>();
  for (const namespace of input.completeNamespaces) {
    if (!identifier(namespace) || completeNamespaces.has(namespace))
      throw new Error('invalid normalized input');
    completeNamespaces.add(namespace);
  }
  const services = new Map<string, { source: Source; ports: readonly ServicePort[] }[]>();
  for (const service of input.services) {
    if (
      !sourceValid(service) ||
      service.resource.kind !== 'Service' ||
      service.resource.apiVersion !== 'v1' ||
      !Array.isArray(service.ports) ||
      service.ports.length > LIMIT
    )
      throw new Error('invalid normalized input');
    for (const port of service.ports) {
      if (
        !port ||
        typeof port !== 'object' ||
        !validPortNumber(port.port) ||
        (port.name !== undefined && !identifier(port.name)) ||
        (port.targetPort !== undefined &&
          !(validPortNumber(port.targetPort) || identifier(port.targetPort)))
      )
        throw new Error('invalid normalized input');
    }
    const key = serviceKey(namespaceOf(service.resource), service.resource.name);
    services.set(key, [
      ...(services.get(key) ?? []),
      { source: { path: service.path, resource: service.resource }, ports: service.ports },
    ]);
  }

  const observations: {
    code: 'ingress-service-backend';
    status:
      | 'resolved'
      | 'missing-service'
      | 'missing-port'
      | 'ambiguous-service'
      | 'unknown-external-dependency';
    service: { name: string; namespace: string; port: { name: string } | { number: number } };
    source: Source;
    route: { type: 'default' } | { type: 'path'; host?: string; path: string; pathType: string };
    serviceSource?: Source;
    evidenceLevel: 'static_tool';
  }[] = [];
  const diagnostics: {
    code: 'unsupported-resource-backend';
    source: Source;
    route: object;
    evidenceLevel: 'static_tool';
  }[] = [];
  const add = (entry: { backend: unknown; source: Source; route: object }) => {
    checkBackend(entry.backend);
    if ('resource' in entry.backend) {
      diagnostics.push({
        code: 'unsupported-resource-backend',
        source: entry.source,
        route: entry.route,
        evidenceLevel: 'static_tool',
      });
      return;
    }
    const namespace = namespaceOf(entry.source.resource);
    const target = entry.backend.service;
    const key = serviceKey(namespace, target.name);
    const candidates = services.get(key) ?? [];
    let status: (typeof observations)[number]['status'];
    let serviceSource: Source | undefined;
    if (candidates.length > 1) status = 'ambiguous-service';
    else if (candidates.length === 0)
      status = completeNamespaces.has(namespace)
        ? 'missing-service'
        : 'unknown-external-dependency';
    else {
      const matched = candidates[0]!;
      const found = matched.ports.some((port) =>
        'name' in target.port ? port.name === target.port.name : port.port === target.port.number,
      );
      status = found ? 'resolved' : 'missing-port';
      serviceSource = { path: matched.source.path, resource: matched.source.resource };
    }
    observations.push({
      code: 'ingress-service-backend',
      status,
      service: { name: target.name, namespace, port: target.port },
      source: entry.source,
      route: entry.route as (typeof observations)[number]['route'],
      ...(serviceSource ? { serviceSource } : {}),
      evidenceLevel: 'static_tool',
    });
  };

  for (const ingress of input.ingresses) {
    if (
      !sourceValid(ingress) ||
      ingress.resource.kind !== 'Ingress' ||
      ingress.resource.apiVersion !== 'networking.k8s.io/v1' ||
      !ingress.spec ||
      typeof ingress.spec !== 'object' ||
      Array.isArray(ingress.spec)
    )
      throw new Error('invalid normalized input');
    const source = { path: ingress.path, resource: ingress.resource };
    const spec = ingress.spec;
    if (spec.defaultBackend !== undefined)
      add({ backend: spec.defaultBackend, source, route: { type: 'default' } });
    if (spec.rules !== undefined) {
      if (!Array.isArray(spec.rules) || spec.rules.length > LIMIT)
        throw new Error('invalid normalized input');
      for (const rule of spec.rules) {
        if (!rule || typeof rule !== 'object' || Array.isArray(rule))
          throw new Error('invalid normalized input');
        const host = (rule as Record<string, unknown>).host;
        const http = (rule as Record<string, unknown>).http;
        if (http === undefined) continue;
        if (
          !http ||
          typeof http !== 'object' ||
          Array.isArray(http) ||
          !Array.isArray((http as Record<string, unknown>).paths)
        )
          throw new Error('invalid normalized input');
        for (const route of (http as { paths: unknown[] }).paths) {
          if (!route || typeof route !== 'object' || Array.isArray(route))
            throw new Error('invalid normalized input');
          const path = route as Record<string, unknown>;
          if (
            typeof path.path !== 'string' ||
            path.path.length > 2048 ||
            !['Exact', 'Prefix', 'ImplementationSpecific'].includes(String(path.pathType))
          )
            throw new Error('invalid normalized input');
          if (host !== undefined && (typeof host !== 'string' || host.length > 253))
            throw new Error('invalid normalized input');
          add({
            backend: path.backend,
            source,
            route: {
              type: 'path',
              ...(host === undefined ? {} : { host }),
              path: path.path,
              pathType: path.pathType as string,
            },
          });
        }
      }
    }
  }
  if (observations.length + diagnostics.length > LIMIT) throw new Error('invalid normalized input');
  return { observations, diagnostics, evidenceCeiling: 'static_tool' as const };
}
