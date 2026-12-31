import type { HelmChartIdentity } from './helm-render-inventory.js';

export interface HelmIngressTlsRenderIdentity {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
}

export interface HelmIngressTlsSourceResource {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmIngressTlsSource {
  readonly path: string;
  readonly resource: HelmIngressTlsSourceResource;
}

export interface HelmIngressTlsSecret extends HelmIngressTlsSource {
  readonly render: HelmIngressTlsRenderIdentity;
}

export interface HelmIngressTlsEntry {
  readonly hosts?: readonly string[];
  readonly secretName?: string;
}

export interface HelmIngressTlsIngress extends HelmIngressTlsSource {
  readonly render: HelmIngressTlsRenderIdentity;
  readonly spec: {
    readonly tls?: readonly HelmIngressTlsEntry[];
  };
}

export type HelmIngressTlsStatus =
  'resolved' | 'missing-secret' | 'ambiguous-secret' | 'unknown-external-dependency';

export interface HelmIngressTlsObservation {
  readonly code: 'ingress-tls-secret';
  readonly status: HelmIngressTlsStatus;
  readonly secret: {
    readonly name: string;
    readonly namespace: string;
  };
  readonly source: HelmIngressTlsSource;
  readonly tlsIndex: number;
  readonly hosts?: readonly string[];
  readonly secretSource?: HelmIngressTlsSource;
  readonly secretSources?: readonly HelmIngressTlsSource[];
  readonly evidenceLevel: 'static_tool';
}

export interface HelmIngressTlsResult {
  readonly render: HelmIngressTlsRenderIdentity;
  readonly observations: readonly HelmIngressTlsObservation[];
  readonly skippedEntries: number;
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10000;
const ALLOWED_RENDER_KEYS = new Set(['chart', 'renderRevision']);
const ALLOWED_CHART_KEYS = new Set(['name', 'version']);
const ALLOWED_RESOURCE_KEYS = new Set(['documentIndex', 'apiVersion', 'kind', 'name', 'namespace']);
const ALLOWED_SECRET_KEYS = new Set(['render', 'path', 'resource']);
const ALLOWED_TLS_KEYS = new Set(['hosts', 'secretName']);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const hasOnlyKeys = (value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => allowed.has(key));

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const namespaceOf = (resource: HelmIngressTlsSourceResource): string =>
  resource.namespace ?? 'default';

const secretKey = (namespace: string, name: string): string => JSON.stringify([namespace, name]);

const coordinateKey = (source: HelmIngressTlsSource): string =>
  JSON.stringify([source.path, source.resource.documentIndex]);

const compareSources = (a: HelmIngressTlsSource, b: HelmIngressTlsSource): number =>
  compareText(a.path, b.path) ||
  a.resource.documentIndex - b.resource.documentIndex ||
  compareText(namespaceOf(a.resource), namespaceOf(b.resource)) ||
  compareText(a.resource.name, b.resource.name);

const cloneSource = (source: HelmIngressTlsSource): HelmIngressTlsSource => ({
  path: source.path,
  resource: {
    documentIndex: source.resource.documentIndex,
    apiVersion: source.resource.apiVersion,
    kind: source.resource.kind,
    name: source.resource.name,
    ...(source.resource.namespace === undefined ? {} : { namespace: source.resource.namespace }),
  },
});

const cloneRender = (render: HelmIngressTlsRenderIdentity): HelmIngressTlsRenderIdentity => ({
  chart: { name: render.chart.name, version: render.chart.version },
  renderRevision: render.renderRevision,
});

function validateRender(value: unknown): HelmIngressTlsRenderIdentity {
  if (!isPlainObject(value) || !hasOnlyKeys(value, ALLOWED_RENDER_KEYS))
    throw new Error('invalid normalized input');
  const chart = value.chart;
  if (
    !isPlainObject(chart) ||
    !hasOnlyKeys(chart, ALLOWED_CHART_KEYS) ||
    !identifier(chart.name) ||
    !identifier(chart.version) ||
    !identifier(value.renderRevision)
  )
    throw new Error('invalid normalized input');
  return {
    chart: { name: chart.name, version: chart.version },
    renderRevision: value.renderRevision,
  };
}

function assertSameRender(
  expected: HelmIngressTlsRenderIdentity,
  actual: HelmIngressTlsRenderIdentity,
): void {
  if (
    actual.chart.name !== expected.chart.name ||
    actual.chart.version !== expected.chart.version ||
    actual.renderRevision !== expected.renderRevision
  )
    throw new Error('render identity mismatch');
}

function validateSource(
  value: unknown,
  kind: 'Secret' | 'Ingress',
  apiVersion: string,
): HelmIngressTlsSource {
  if (!isPlainObject(value) || !pathValid(value.path)) throw new Error('invalid normalized input');
  const resource = value.resource;
  if (
    !isPlainObject(resource) ||
    !hasOnlyKeys(resource, ALLOWED_RESOURCE_KEYS) ||
    !Number.isSafeInteger(resource.documentIndex) ||
    (resource.documentIndex as number) < 0 ||
    resource.apiVersion !== apiVersion ||
    resource.kind !== kind ||
    !identifier(resource.name) ||
    (resource.namespace !== undefined && !identifier(resource.namespace))
  )
    throw new Error('invalid normalized input');
  return {
    path: value.path,
    resource: {
      documentIndex: resource.documentIndex as number,
      apiVersion,
      kind,
      name: resource.name,
      ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
    },
  };
}

/** Compares explicit Ingress TLS secretName references with a metadata-only Secret inventory. */
export function inspectHelmIngressTlsReferences(input: {
  readonly render: HelmIngressTlsRenderIdentity;
  readonly completeNamespaces: readonly string[];
  readonly secrets: readonly HelmIngressTlsSecret[];
  readonly ingresses: readonly HelmIngressTlsIngress[];
}): HelmIngressTlsResult {
  if (
    !isPlainObject(input) ||
    !Array.isArray(input.completeNamespaces) ||
    !Array.isArray(input.secrets) ||
    !Array.isArray(input.ingresses) ||
    input.completeNamespaces.length > LIMIT ||
    input.secrets.length > LIMIT ||
    input.ingresses.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const expectedRender = validateRender(input.render);

  const completeNamespaces = new Set<string>();
  for (const namespace of input.completeNamespaces) {
    if (!identifier(namespace) || completeNamespaces.has(namespace))
      throw new Error('invalid normalized input');
    completeNamespaces.add(namespace);
  }

  const secretCoordinates = new Set<string>();
  const secretsByKey = new Map<string, HelmIngressTlsSource[]>();
  for (const secret of input.secrets) {
    if (!isPlainObject(secret) || !hasOnlyKeys(secret, ALLOWED_SECRET_KEYS))
      throw new Error('invalid normalized input');
    assertSameRender(expectedRender, validateRender(secret.render));
    const source = validateSource(secret, 'Secret', 'v1');
    const coord = coordinateKey(source);
    if (secretCoordinates.has(coord)) throw new Error('invalid normalized input');
    secretCoordinates.add(coord);
    const key = secretKey(namespaceOf(source.resource), source.resource.name);
    const bucket = secretsByKey.get(key) ?? [];
    bucket.push(source);
    secretsByKey.set(key, bucket);
  }
  for (const bucket of secretsByKey.values()) {
    bucket.sort(compareSources);
  }

  const ingressCoordinates = new Set<string>();
  const observations: HelmIngressTlsObservation[] = [];
  let skippedEntries = 0;

  for (const ingress of input.ingresses) {
    if (!isPlainObject(ingress)) throw new Error('invalid normalized input');
    assertSameRender(expectedRender, validateRender(ingress.render));
    const source = validateSource(ingress, 'Ingress', 'networking.k8s.io/v1');
    if (!isPlainObject(ingress.spec)) throw new Error('invalid normalized input');
    const coord = coordinateKey(source);
    if (ingressCoordinates.has(coord)) throw new Error('invalid normalized input');
    ingressCoordinates.add(coord);

    const tls = ingress.spec.tls;
    if (tls === undefined) continue;
    if (!Array.isArray(tls) || tls.length > LIMIT) throw new Error('invalid normalized input');

    const namespace = namespaceOf(source.resource);
    for (let tlsIndex = 0; tlsIndex < tls.length; tlsIndex += 1) {
      const entry = tls[tlsIndex];
      if (!isPlainObject(entry) || !hasOnlyKeys(entry, ALLOWED_TLS_KEYS))
        throw new Error('invalid normalized input');

      let hosts: string[] | undefined;
      if (entry.hosts !== undefined) {
        if (!Array.isArray(entry.hosts) || entry.hosts.length > LIMIT)
          throw new Error('invalid normalized input');
        hosts = [];
        for (const host of entry.hosts) {
          if (typeof host !== 'string' || host.length === 0 || host.length > 253)
            throw new Error('invalid normalized input');
          hosts.push(host);
        }
        hosts.sort(compareText);
      }

      if (entry.secretName === undefined) {
        skippedEntries += 1;
        continue;
      }
      if (!identifier(entry.secretName)) throw new Error('invalid normalized input');

      const candidates = secretsByKey.get(secretKey(namespace, entry.secretName)) ?? [];
      let status: HelmIngressTlsStatus;
      let secretSource: HelmIngressTlsSource | undefined;
      let secretSources: readonly HelmIngressTlsSource[] | undefined;

      if (candidates.length > 1) {
        status = 'ambiguous-secret';
        secretSources = candidates.map(cloneSource);
      } else if (candidates.length === 0) {
        status = completeNamespaces.has(namespace)
          ? 'missing-secret'
          : 'unknown-external-dependency';
      } else {
        status = 'resolved';
        secretSource = cloneSource(candidates[0]!);
      }

      observations.push({
        code: 'ingress-tls-secret',
        status,
        secret: { name: entry.secretName, namespace },
        source: cloneSource(source),
        tlsIndex,
        ...(hosts === undefined ? {} : { hosts }),
        ...(secretSource === undefined ? {} : { secretSource }),
        ...(secretSources === undefined ? {} : { secretSources }),
        evidenceLevel: 'static_tool',
      });
      if (observations.length > LIMIT) throw new Error('invalid normalized input');
    }
  }

  observations.sort(
    (a, b) =>
      compareSources(a.source, b.source) ||
      a.tlsIndex - b.tlsIndex ||
      compareText(a.secret.namespace, b.secret.namespace) ||
      compareText(a.secret.name, b.secret.name),
  );

  return {
    render: cloneRender(expectedRender),
    observations,
    skippedEntries,
    evidenceCeiling: 'static_tool',
  };
}
