type Source = {
  readonly path: string;
  readonly resource: {
    readonly documentIndex: number;
    readonly apiVersion: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
  };
};
type ServicePort = { readonly port: number; readonly name?: string };
type Service = Source & { readonly ports: readonly ServicePort[] };
type Ingress = Source & { readonly spec: Record<string, unknown> };
type Snapshot = { readonly ingresses: readonly Ingress[]; readonly services: readonly Service[] };
type Route = {
  readonly source: Source;
  readonly ingressClassName: string;
  readonly namespace: string;
  readonly host: string;
  readonly path: string;
  readonly destination: {
    readonly namespace: string;
    readonly service: string;
    readonly port: number;
  };
};

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const sourceValid = (source: Source): boolean =>
  Boolean(
    source &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    source.resource &&
    Number.isSafeInteger(source.resource.documentIndex) &&
    source.resource.documentIndex >= 0 &&
    identifier(source.resource.apiVersion) &&
    identifier(source.resource.kind) &&
    identifier(source.resource.name) &&
    (source.resource.namespace === undefined || identifier(source.resource.namespace)),
  );
const namespaceOf = (source: Source) => source.resource.namespace ?? 'default';
const sourceKey = (source: Source) =>
  JSON.stringify([
    source.path,
    source.resource.documentIndex,
    namespaceOf(source),
    source.resource.name,
  ]);
const routeKey = (route: Route) =>
  JSON.stringify([
    route.ingressClassName,
    route.namespace,
    route.host,
    route.path,
    sourceKey(route.source),
    route.destination.namespace,
    route.destination.service,
    route.destination.port,
  ]);
const destinationKey = (route: Route) =>
  JSON.stringify([route.destination.namespace, route.destination.service, route.destination.port]);
const normalizeHost = (host: string) => host.toLowerCase().replace(/\.$/, '');

function readSnapshot(snapshot: Snapshot): Route[] {
  if (
    !snapshot ||
    !Array.isArray(snapshot.ingresses) ||
    !Array.isArray(snapshot.services) ||
    snapshot.ingresses.length > LIMIT ||
    snapshot.services.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const services = new Map<string, Service[]>();
  for (const service of snapshot.services) {
    if (
      !sourceValid(service) ||
      service.resource.apiVersion !== 'v1' ||
      service.resource.kind !== 'Service' ||
      !Array.isArray(service.ports) ||
      service.ports.length > LIMIT
    )
      throw new Error('invalid normalized input');
    for (const port of service.ports) {
      if (
        !port ||
        !Number.isInteger(port.port) ||
        port.port < 1 ||
        port.port > 65535 ||
        (port.name !== undefined && !identifier(port.name))
      )
        throw new Error('invalid normalized input');
    }
    const key = JSON.stringify([namespaceOf(service), service.resource.name]);
    services.set(key, [...(services.get(key) ?? []), service]);
  }

  const routes: Route[] = [];
  for (const ingress of snapshot.ingresses) {
    if (
      !sourceValid(ingress) ||
      ingress.resource.apiVersion !== 'networking.k8s.io/v1' ||
      ingress.resource.kind !== 'Ingress' ||
      !ingress.spec ||
      typeof ingress.spec !== 'object' ||
      Array.isArray(ingress.spec)
    )
      throw new Error('invalid normalized input');
    const className = ingress.spec.ingressClassName;
    if (className !== undefined && !identifier(className))
      throw new Error('invalid normalized input');
    const rules = ingress.spec.rules;
    if (rules === undefined) continue;
    if (!Array.isArray(rules) || rules.length > LIMIT) throw new Error('invalid normalized input');
    for (const rule of rules) {
      if (!rule || typeof rule !== 'object' || Array.isArray(rule))
        throw new Error('invalid normalized input');
      const value = rule as Record<string, unknown>;
      if (value.host !== undefined && (typeof value.host !== 'string' || value.host.length > 253))
        throw new Error('invalid normalized input');
      if (value.http === undefined) continue;
      if (!value.http || typeof value.http !== 'object' || Array.isArray(value.http))
        throw new Error('invalid normalized input');
      const paths = (value.http as Record<string, unknown>).paths;
      if (!Array.isArray(paths) || paths.length > LIMIT)
        throw new Error('invalid normalized input');
      for (const item of paths) {
        if (!item || typeof item !== 'object' || Array.isArray(item))
          throw new Error('invalid normalized input');
        const path = item as Record<string, unknown>;
        if (
          typeof path.path !== 'string' ||
          path.path.length > 2048 ||
          typeof path.pathType !== 'string' ||
          !['Exact', 'Prefix', 'ImplementationSpecific'].includes(path.pathType)
        )
          throw new Error('invalid normalized input');
        // These shapes cannot be compared reliably without controller-specific rules.
        if (className === undefined || path.pathType !== 'Exact' || typeof value.host !== 'string')
          continue;
        const host = normalizeHost(value.host);
        if (!host || host.includes('*')) continue;
        const backend = path.backend;
        if (!backend || typeof backend !== 'object' || Array.isArray(backend)) continue;
        const serviceRef = (backend as Record<string, unknown>).service;
        if (!serviceRef || typeof serviceRef !== 'object' || Array.isArray(serviceRef)) continue;
        const target = serviceRef as Record<string, unknown>;
        if (!identifier(target.name) || !target.port || typeof target.port !== 'object') continue;
        const portRef = target.port as Record<string, unknown>;
        const isName = Object.keys(portRef).length === 1 && identifier(portRef.name);
        const isNumber =
          Object.keys(portRef).length === 1 &&
          Number.isInteger(portRef.number) &&
          (portRef.number as number) >= 1 &&
          (portRef.number as number) <= 65535;
        if (!isName && !isNumber) continue;
        const namespace = namespaceOf(ingress);
        const candidates = services.get(JSON.stringify([namespace, target.name])) ?? [];
        if (candidates.length !== 1) continue;
        const matched = candidates[0]!;
        const matchedPorts = matched.ports.filter((port) =>
          isName ? port.name === portRef.name : port.port === portRef.number,
        );
        if (matchedPorts.length !== 1) continue;
        routes.push({
          source: { path: ingress.path, resource: ingress.resource },
          ingressClassName: className,
          namespace,
          host,
          path: path.path,
          destination: {
            namespace,
            service: target.name,
            port: matchedPorts[0]!.port,
          },
        });
        if (routes.length > LIMIT) throw new Error('invalid normalized input');
      }
    }
  }
  return routes;
}

/** Finds newly introduced exact route pairs with distinct, resolved Service destinations. */
export function inspectHelmIngressRouteCollisions(input: {
  readonly before: Snapshot;
  readonly after: Snapshot;
}) {
  if (!input || !input.before || !input.after) throw new Error('invalid normalized input');
  const prior = readSnapshot(input.before);
  const current = readSnapshot(input.after);
  const priorPairs = new Set<string>();
  const pairKey = (a: Route, b: Route) => [routeKey(a), routeKey(b)].sort().join('|');
  for (let left = 0; left < prior.length; left += 1) {
    for (let right = left + 1; right < prior.length; right += 1) {
      const a = prior[left]!;
      const b = prior[right]!;
      if (
        a.ingressClassName === b.ingressClassName &&
        a.namespace === b.namespace &&
        a.host === b.host &&
        a.path === b.path &&
        destinationKey(a) !== destinationKey(b)
      )
        priorPairs.add(pairKey(a, b));
    }
  }
  const collisions: {
    readonly code: 'ingress-exact-route-collision';
    readonly route: {
      readonly ingressClassName: string;
      readonly namespace: string;
      readonly host: string;
      readonly path: string;
    };
    readonly sources: readonly [Source, Source];
    readonly destinations: readonly [Route['destination'], Route['destination']];
    readonly evidenceLevel: 'static_tool';
    readonly message: string;
  }[] = [];
  for (let left = 0; left < current.length; left += 1) {
    for (let right = left + 1; right < current.length; right += 1) {
      const a = current[left]!;
      const b = current[right]!;
      if (
        a.ingressClassName !== b.ingressClassName ||
        a.namespace !== b.namespace ||
        a.host !== b.host ||
        a.path !== b.path ||
        destinationKey(a) === destinationKey(b) ||
        priorPairs.has(pairKey(a, b))
      )
        continue;
      collisions.push({
        code: 'ingress-exact-route-collision',
        route: {
          ingressClassName: a.ingressClassName,
          namespace: a.namespace,
          host: a.host,
          path: a.path,
        },
        sources: [a.source, b.source],
        destinations: [a.destination, b.destination],
        evidenceLevel: 'static_tool',
        message:
          'Multiple Ingress routes claim the same exact host and path with different Service destinations; controller configuration may be ambiguous.',
      });
    }
  }
  return { collisions, evidenceCeiling: 'static_tool' as const };
}
