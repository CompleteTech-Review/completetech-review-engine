import { inspectHelmIngressBackends } from './helm-ingress-backends.js';

type Render = Parameters<typeof inspectHelmIngressBackends>[0];
type Source = Render['services'][number]['resource'] extends infer R
  ? { readonly path: string; readonly resource: R }
  : never;
type ServicePort = Render['services'][number]['ports'][number];
type PortReference = { readonly name: string } | { readonly number: number };
type BackendObservations = ReturnType<typeof inspectHelmIngressBackends>;
type Observation = BackendObservations['observations'][number];
type Route = Observation['route'];

export type HelmIngressPortRetargetEndpoint = {
  readonly port: number;
  readonly targetPort: number | string;
  readonly portName?: string;
  readonly reference: PortReference;
  readonly ingressSource: Source;
  readonly serviceSource: Source;
};

export type HelmIngressPortRetargetFinding = {
  readonly code: 'ingress-port-retarget';
  readonly namespace: string;
  readonly ingressName: string;
  readonly route: Route;
  readonly service: { readonly name: string; readonly namespace: string };
  readonly before: HelmIngressPortRetargetEndpoint;
  readonly after: HelmIngressPortRetargetEndpoint;
  readonly evidenceLevel: 'static_tool';
};

export type HelmIngressPortRetargetDiagnostic = {
  readonly code: 'incomplete-namespace' | 'ambiguous-route' | 'ambiguous-port' | 'service-changed';
  readonly namespace: string;
  readonly ingressName: string;
  readonly route: Route;
  readonly evidenceLevel: 'static_tool';
};

const namespaceOf = (resource: Source['resource']) => resource.namespace ?? 'default';
const serviceKey = (namespace: string, name: string) => JSON.stringify([namespace, name]);
const routeKey = (namespace: string, ingressName: string, route: Route) =>
  route.type === 'default'
    ? JSON.stringify([namespace, ingressName, 'default'])
    : JSON.stringify([
        namespace,
        ingressName,
        'path',
        route.host ?? null,
        route.path,
        route.pathType,
      ]);

function indexServices(render: Render) {
  const byKey = new Map<string, readonly ServicePort[] | 'ambiguous'>();
  for (const service of render.services) {
    const key = serviceKey(namespaceOf(service.resource), service.resource.name);
    byKey.set(key, byKey.has(key) ? 'ambiguous' : service.ports);
  }
  return byKey;
}

function indexObservations(observations: readonly Observation[]) {
  const byRoute = new Map<string, Observation[]>();
  for (const observation of observations) {
    const key = routeKey(
      namespaceOf(observation.source.resource),
      observation.source.resource.name,
      observation.route,
    );
    const list = byRoute.get(key);
    if (list) list.push(observation);
    else byRoute.set(key, [observation]);
  }
  return byRoute;
}

function resolvePort(
  ports: readonly ServicePort[],
  reference: PortReference,
):
  | { status: 'resolved'; port: ServicePort; targetPort: number | string }
  | { status: 'ambiguous' | 'missing' } {
  const matches = ports.filter((entry) =>
    'name' in reference ? entry.name === reference.name : entry.port === reference.number,
  );
  if (matches.length === 0) return { status: 'missing' };
  if (matches.length > 1) return { status: 'ambiguous' };
  const matched = matches[0]!;
  return {
    status: 'resolved',
    port: matched,
    targetPort: matched.targetPort ?? matched.port,
  };
}

/**
 * Detects Ingress routes that still resolve in both normalized Helm renders
 * but now select a different Service port target.
 *
 * Static missing-link checks remain in `before` and `after` and are kept
 * separate from `findings`. Findings are capped at `static_tool` and do not
 * claim live traffic reachability or runtime behavior.
 */
export function inspectHelmIngressPortRetargets(input: {
  readonly before: Render;
  readonly after: Render;
}) {
  if (!input || typeof input !== 'object' || !input.before || !input.after)
    throw new Error('invalid normalized input');

  const beforeBackends = inspectHelmIngressBackends(input.before);
  const afterBackends = inspectHelmIngressBackends(input.after);

  const beforeComplete = new Set(input.before.completeNamespaces);
  const afterComplete = new Set(input.after.completeNamespaces);
  const beforeServices = indexServices(input.before);
  const afterServices = indexServices(input.after);
  const beforeByRoute = indexObservations(beforeBackends.observations);
  const afterByRoute = indexObservations(afterBackends.observations);

  const findings: HelmIngressPortRetargetFinding[] = [];
  const diagnostics: HelmIngressPortRetargetDiagnostic[] = [];

  for (const [key, beforeMatches] of beforeByRoute) {
    const afterMatches = afterByRoute.get(key);
    if (!afterMatches) continue;

    const sample = beforeMatches[0]!;
    const namespace = namespaceOf(sample.source.resource);
    const ingressName = sample.source.resource.name;
    const route = sample.route;

    if (!beforeComplete.has(namespace) || !afterComplete.has(namespace)) {
      diagnostics.push({
        code: 'incomplete-namespace',
        namespace,
        ingressName,
        route,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (beforeMatches.length > 1 || afterMatches.length > 1) {
      diagnostics.push({
        code: 'ambiguous-route',
        namespace,
        ingressName,
        route,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    const beforeObs = beforeMatches[0]!;
    const afterObs = afterMatches[0]!;
    if (beforeObs.status !== 'resolved' || afterObs.status !== 'resolved') continue;

    if (beforeObs.service.name !== afterObs.service.name) {
      diagnostics.push({
        code: 'service-changed',
        namespace,
        ingressName,
        route,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    const svcKey = serviceKey(namespace, beforeObs.service.name);
    const beforePorts = beforeServices.get(svcKey);
    const afterPorts = afterServices.get(svcKey);
    if (!beforePorts || !afterPorts || beforePorts === 'ambiguous' || afterPorts === 'ambiguous')
      continue;

    const beforeResolved = resolvePort(beforePorts, beforeObs.service.port);
    const afterResolved = resolvePort(afterPorts, afterObs.service.port);
    if (beforeResolved.status === 'ambiguous' || afterResolved.status === 'ambiguous') {
      diagnostics.push({
        code: 'ambiguous-port',
        namespace,
        ingressName,
        route,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (beforeResolved.status !== 'resolved' || afterResolved.status !== 'resolved') continue;

    if (
      beforeResolved.port.port === afterResolved.port.port &&
      beforeResolved.targetPort === afterResolved.targetPort
    )
      continue;

    findings.push({
      code: 'ingress-port-retarget',
      namespace,
      ingressName,
      route,
      service: { name: beforeObs.service.name, namespace },
      before: {
        port: beforeResolved.port.port,
        targetPort: beforeResolved.targetPort,
        ...(beforeResolved.port.name === undefined ? {} : { portName: beforeResolved.port.name }),
        reference: beforeObs.service.port,
        ingressSource: beforeObs.source,
        serviceSource: beforeObs.serviceSource!,
      },
      after: {
        port: afterResolved.port.port,
        targetPort: afterResolved.targetPort,
        ...(afterResolved.port.name === undefined ? {} : { portName: afterResolved.port.name }),
        reference: afterObs.service.port,
        ingressSource: afterObs.source,
        serviceSource: afterObs.serviceSource!,
      },
      evidenceLevel: 'static_tool',
    });
  }

  return {
    findings,
    diagnostics,
    before: beforeBackends,
    after: afterBackends,
    evidenceCeiling: 'static_tool' as const,
  };
}
