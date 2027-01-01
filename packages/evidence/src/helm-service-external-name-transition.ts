export type HelmExternalNameServiceType =
  'ClusterIP' | 'NodePort' | 'LoadBalancer' | 'ExternalName';
export type HelmExternalNameCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmExternalNamePort = { readonly name?: string; readonly port: number };
export interface HelmExternalNameSource {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}
export interface HelmExternalNameService {
  readonly source: HelmExternalNameSource;
  readonly type?: HelmExternalNameServiceType;
  readonly ports: readonly HelmExternalNamePort[];
}
export interface HelmExternalNameIngressReference {
  readonly source: HelmExternalNameSource;
  /** Stable normalized route location, such as defaultBackend or rule/path indices. */
  readonly routeId: string;
  readonly namespace: string;
  readonly serviceName: string;
  readonly port: { readonly name: string } | { readonly number: number };
}
export interface HelmExternalNameRevision {
  readonly completeness: HelmExternalNameCompleteness;
  readonly services: readonly HelmExternalNameService[];
  readonly references: readonly HelmExternalNameIngressReference[];
}

const LIMIT = 10_000;
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(v);
const pathValid = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sourceId = (s: HelmExternalNameSource) =>
  JSON.stringify([s.apiVersion, s.kind, s.namespace ?? null, s.name]);
const fullSourceId = (s: HelmExternalNameSource) =>
  JSON.stringify([s.templatePath, s.documentIndex, sourceId(s)]);
const key = (...parts: unknown[]) => JSON.stringify(parts);
const portKey = (p: { readonly name: string } | { readonly number: number }) =>
  'name' in p ? key('name', p.name) : key('number', p.number);
const validPort = (p: unknown): p is HelmExternalNamePort =>
  !!p &&
  typeof p === 'object' &&
  !Array.isArray(p) &&
  Number.isSafeInteger((p as HelmExternalNamePort).port) &&
  (p as HelmExternalNamePort).port >= 1 &&
  (p as HelmExternalNamePort).port <= 65535 &&
  ((p as HelmExternalNamePort).name === undefined || identifier((p as HelmExternalNamePort).name));
function validateRevision(r: HelmExternalNameRevision): void {
  if (
    !r ||
    !['complete', 'incomplete', 'failed'].includes(r.completeness) ||
    !Array.isArray(r.services) ||
    !Array.isArray(r.references) ||
    r.services.length > LIMIT ||
    r.references.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const sources = new Set<string>();
  const services = new Set<string>();
  for (const s of r.services) {
    if (
      !s ||
      !s.source ||
      !pathValid(s.source.templatePath) ||
      !Number.isSafeInteger(s.source.documentIndex) ||
      s.source.documentIndex < 0 ||
      !identifier(s.source.apiVersion) ||
      s.source.kind !== 'Service' ||
      !identifier(s.source.name) ||
      (s.source.namespace !== undefined && !identifier(s.source.namespace)) ||
      (s.type !== undefined &&
        !['ClusterIP', 'NodePort', 'LoadBalancer', 'ExternalName'].includes(s.type)) ||
      !Array.isArray(s.ports) ||
      s.ports.length > LIMIT ||
      s.ports.some((p: unknown) => !validPort(p))
    )
      throw new Error('invalid normalized input');
    const id = sourceId(s.source);
    if (services.has(id) || sources.has(fullSourceId(s.source)))
      throw new Error('invalid normalized input');
    services.add(id);
    sources.add(fullSourceId(s.source));
    const seenPorts = new Set<string>();
    for (const p of s.ports) {
      const pk = portKey('name' in p ? { name: p.name! } : { number: p.port });
      if (seenPorts.has(pk)) throw new Error('invalid normalized input');
      seenPorts.add(pk);
    }
  }
  const refs = new Set<string>();
  for (const ref of r.references) {
    if (
      !ref ||
      !ref.source ||
      !pathValid(ref.source.templatePath) ||
      !Number.isSafeInteger(ref.source.documentIndex) ||
      ref.source.documentIndex < 0 ||
      ref.source.kind !== 'Ingress' ||
      !identifier(ref.source.apiVersion) ||
      !identifier(ref.source.name) ||
      (ref.source.namespace !== undefined && !identifier(ref.source.namespace)) ||
      !identifier(ref.routeId) ||
      !identifier(ref.namespace) ||
      !identifier(ref.serviceName) ||
      !ref.port ||
      typeof ref.port !== 'object' ||
      Array.isArray(ref.port) ||
      !(
        ('name' in ref.port && Object.keys(ref.port).length === 1 && identifier(ref.port.name)) ||
        ('number' in ref.port &&
          Object.keys(ref.port).length === 1 &&
          Number.isSafeInteger(ref.port.number) &&
          ref.port.number >= 1 &&
          ref.port.number <= 65535)
      )
    )
      throw new Error('invalid normalized input');
    const id = key(fullSourceId(ref.source), ref.routeId);
    if (refs.has(id)) throw new Error('invalid normalized input');
    refs.add(id);
  }
}

export function findHelmServiceExternalNameTransitions(input: {
  readonly before: HelmExternalNameRevision;
  readonly after: HelmExternalNameRevision;
}) {
  validateRevision(input?.before);
  validateRevision(input?.after);
  type Finding = {
    code: 'service-became-external-name';
    service: { name: string; namespace?: string };
    beforeType: HelmExternalNameServiceType;
    afterType: 'ExternalName';
    reference: {
      status: 'retained' | 'changed';
      source: HelmExternalNameSource;
      routeId: string;
      oldPort: { name: string } | { number: number };
      newPort: { name: string } | { number: number };
    };
    beforeSource: HelmExternalNameSource;
    afterSource: HelmExternalNameSource;
    evidenceLevel: 'static_tool';
  };
  const empty = input.before.completeness !== 'complete' || input.after.completeness !== 'complete';
  const findings: Finding[] = [];
  if (!empty) {
    const oldServices = new Map(input.before.services.map((s) => [sourceId(s.source), s]));
    const newServices = new Map(input.after.services.map((s) => [sourceId(s.source), s]));
    const oldRefs = new Map(
      input.before.references.map((r) => [key(fullSourceId(r.source), r.routeId), r]),
    );
    const afterRefs = new Map(
      input.after.references.map((r) => [key(fullSourceId(r.source), r.routeId), r]),
    );
    for (const [id, before] of oldServices) {
      const after = newServices.get(id);
      const beforeType = before.type ?? 'ClusterIP';
      if (!after || beforeType === 'ExternalName' || (after.type ?? 'ClusterIP') !== 'ExternalName')
        continue;
      for (const [refId, oldRef] of oldRefs) {
        if (
          oldRef.namespace !== (before.source.namespace ?? 'default') ||
          oldRef.serviceName !== before.source.name
        )
          continue;
        const oldPort = before.ports.find((p) =>
          'name' in oldRef.port ? p.name === oldRef.port.name : p.port === oldRef.port.number,
        );
        if (!oldPort) continue;
        const newRef = afterRefs.get(refId);
        if (
          !newRef ||
          key(newRef.namespace, newRef.serviceName) !== key(oldRef.namespace, oldRef.serviceName)
        )
          continue;
        const newTarget = newRef.port;
        const changed = portKey(newTarget) !== portKey(oldRef.port);
        findings.push({
          code: 'service-became-external-name',
          service: {
            name: before.source.name,
            ...(before.source.namespace === undefined
              ? {}
              : { namespace: before.source.namespace }),
          },
          beforeType,
          afterType: 'ExternalName',
          reference: {
            status: changed ? 'changed' : 'retained',
            source: newRef.source,
            routeId: oldRef.routeId,
            oldPort:
              'name' in oldRef.port ? { name: oldRef.port.name } : { number: oldRef.port.number },
            newPort: 'name' in newTarget ? { name: newTarget.name } : { number: newTarget.number },
          },
          beforeSource: before.source,
          afterSource: after.source,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  findings.sort(
    (a, b) =>
      cmp(a.service.namespace ?? '', b.service.namespace ?? '') ||
      cmp(a.service.name, b.service.name) ||
      cmp(fullSourceId(a.reference.source), fullSourceId(b.reference.source)) ||
      cmp(a.reference.routeId, b.reference.routeId),
  );
  return {
    status: empty ? ('inconclusive' as const) : ('complete' as const),
    findings,
    diagnostics: empty
      ? [
          {
            code: 'render-unavailable' as const,
            beforeCompleteness: input.before.completeness,
            afterCompleteness: input.after.completeness,
          },
        ]
      : [],
    evidenceCeiling: 'static_tool' as const,
  };
}
