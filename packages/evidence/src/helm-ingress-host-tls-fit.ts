import type { HelmChartIdentity } from './helm-render-inventory.js';

export interface HelmIngressHostTlsRenderIdentity {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
}

export interface HelmIngressHostTlsResource {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmIngressHostTlsSource {
  readonly path: string;
  readonly resource: HelmIngressHostTlsResource;
}

export interface HelmIngressHostTlsRule {
  readonly host?: string;
}

export interface HelmIngressHostTlsTlsEntry {
  readonly hosts?: readonly string[];
  readonly secretName?: string;
}

export interface HelmIngressHostTlsIngress extends HelmIngressHostTlsSource {
  readonly render: HelmIngressHostTlsRenderIdentity;
  readonly spec: {
    readonly rules?: readonly HelmIngressHostTlsRule[];
    readonly tls?: readonly HelmIngressHostTlsTlsEntry[];
  };
}

export interface HelmIngressHostTlsSnapshot {
  readonly render: HelmIngressHostTlsRenderIdentity;
  readonly ingresses: readonly HelmIngressHostTlsIngress[];
}

export interface HelmIngressHostTlsFinding {
  readonly code: 'ingress-host-tls-omitted';
  readonly host: string;
  readonly namespace: string;
  readonly resourceName: string;
  readonly beforeSource: HelmIngressHostTlsSource;
  readonly afterSource: HelmIngressHostTlsSource;
  readonly beforeRuleIndices: readonly number[];
  readonly afterRuleIndices: readonly number[];
  readonly beforeTlsIndices: readonly number[];
  readonly beforeSecretNames: readonly string[];
  readonly evidenceLevel: 'static_tool';
}

export interface HelmIngressHostTlsSkipped {
  readonly wildcardRuleHosts: number;
  readonly defaultRuleHosts: number;
  readonly wildcardTlsHosts: number;
  readonly defaultTlsEntries: number;
  readonly ambiguousCoverageHosts: number;
}

export interface HelmIngressHostTlsResult {
  readonly beforeRender: HelmIngressHostTlsRenderIdentity;
  readonly afterRender: HelmIngressHostTlsRenderIdentity;
  readonly findings: readonly HelmIngressHostTlsFinding[];
  readonly skipped: HelmIngressHostTlsSkipped;
  readonly evidenceCeiling: 'static_tool';
}

interface ParsedIngress {
  readonly source: HelmIngressHostTlsSource;
  readonly namespace: string;
  readonly name: string;
  readonly literalRuleIndicesByHost: Map<string, number[]>;
  readonly literalTlsIndicesByHost: Map<string, number[]>;
  readonly literalTlsSecretNamesByHost: Map<string, Set<string>>;
  readonly wildcardTlsPatterns: string[];
  readonly hasDefaultTlsEntry: boolean;
}

const LIMIT = 10000;
const ALLOWED_SNAPSHOT_KEYS = new Set(['render', 'ingresses']);
const ALLOWED_RENDER_KEYS = new Set(['chart', 'renderRevision']);
const ALLOWED_CHART_KEYS = new Set(['name', 'version']);
const ALLOWED_RESOURCE_KEYS = new Set(['documentIndex', 'apiVersion', 'kind', 'name', 'namespace']);
const ALLOWED_INGRESS_KEYS = new Set(['render', 'path', 'resource', 'spec']);
const ALLOWED_SPEC_KEYS = new Set(['rules', 'tls']);
const ALLOWED_RULE_KEYS = new Set(['host']);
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

const compareNumber = (a: number, b: number): number => a - b;

const namespaceOf = (resource: HelmIngressHostTlsResource): string =>
  resource.namespace ?? 'default';

const normalizeHost = (host: string): string => host.toLowerCase().replace(/\.$/, '');

const resourceKey = (namespace: string, name: string): string => JSON.stringify([namespace, name]);

const coordinateKey = (source: HelmIngressHostTlsSource): string =>
  JSON.stringify([source.path, source.resource.documentIndex]);

const cloneSource = (source: HelmIngressHostTlsSource): HelmIngressHostTlsSource => ({
  path: source.path,
  resource: {
    documentIndex: source.resource.documentIndex,
    apiVersion: source.resource.apiVersion,
    kind: source.resource.kind,
    name: source.resource.name,
    ...(source.resource.namespace === undefined ? {} : { namespace: source.resource.namespace }),
  },
});

const cloneRender = (
  render: HelmIngressHostTlsRenderIdentity,
): HelmIngressHostTlsRenderIdentity => ({
  chart: { name: render.chart.name, version: render.chart.version },
  renderRevision: render.renderRevision,
});

function validateRender(value: unknown): HelmIngressHostTlsRenderIdentity {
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
  expected: HelmIngressHostTlsRenderIdentity,
  actual: HelmIngressHostTlsRenderIdentity,
): void {
  if (
    actual.chart.name !== expected.chart.name ||
    actual.chart.version !== expected.chart.version ||
    actual.renderRevision !== expected.renderRevision
  )
    throw new Error('render identity mismatch');
}

function validateSource(value: Record<string, unknown>): HelmIngressHostTlsSource {
  if (!pathValid(value.path)) throw new Error('invalid normalized input');
  const resource = value.resource;
  if (
    !isPlainObject(resource) ||
    !hasOnlyKeys(resource, ALLOWED_RESOURCE_KEYS) ||
    !Number.isSafeInteger(resource.documentIndex) ||
    (resource.documentIndex as number) < 0 ||
    resource.apiVersion !== 'networking.k8s.io/v1' ||
    resource.kind !== 'Ingress' ||
    !identifier(resource.name) ||
    (resource.namespace !== undefined && !identifier(resource.namespace))
  )
    throw new Error('invalid normalized input');
  return {
    path: value.path,
    resource: {
      documentIndex: resource.documentIndex as number,
      apiVersion: 'networking.k8s.io/v1',
      kind: 'Ingress',
      name: resource.name,
      ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
    },
  };
}

function matchesWildcardTls(host: string, pattern: string): boolean {
  if (!pattern.startsWith('*.')) return true;
  const suffix = pattern.slice(1);
  if (!host.endsWith(suffix)) return false;
  const prefix = host.slice(0, host.length - suffix.length);
  return prefix.length > 0 && !prefix.includes('.');
}

function addNumber(map: Map<string, number[]>, key: string, value: number): void {
  const bucket = map.get(key) ?? [];
  if (!bucket.includes(value)) bucket.push(value);
  map.set(key, bucket);
}

function parseSnapshot(
  snapshot: unknown,
  skipped: {
    wildcardRuleHosts: number;
    defaultRuleHosts: number;
    wildcardTlsHosts: number;
    defaultTlsEntries: number;
    ambiguousCoverageHosts: number;
  },
): {
  render: HelmIngressHostTlsRenderIdentity;
  ingressesByKey: Map<string, ParsedIngress>;
} {
  if (
    !isPlainObject(snapshot) ||
    !hasOnlyKeys(snapshot, ALLOWED_SNAPSHOT_KEYS) ||
    !Array.isArray(snapshot.ingresses) ||
    snapshot.ingresses.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const expectedRender = validateRender(snapshot.render);
  const coordinates = new Set<string>();
  const ingressesByKey = new Map<string, ParsedIngress>();

  for (const ingress of snapshot.ingresses) {
    if (!isPlainObject(ingress) || !hasOnlyKeys(ingress, ALLOWED_INGRESS_KEYS))
      throw new Error('invalid normalized input');
    assertSameRender(expectedRender, validateRender(ingress.render));
    const source = validateSource(ingress);
    if (!isPlainObject(ingress.spec) || !hasOnlyKeys(ingress.spec, ALLOWED_SPEC_KEYS))
      throw new Error('invalid normalized input');

    const coord = coordinateKey(source);
    if (coordinates.has(coord)) throw new Error('invalid normalized input');
    coordinates.add(coord);

    const namespace = namespaceOf(source.resource);
    const name = source.resource.name;
    const key = resourceKey(namespace, name);
    if (ingressesByKey.has(key)) throw new Error('invalid normalized input');

    const literalRuleIndicesByHost = new Map<string, number[]>();
    const literalTlsIndicesByHost = new Map<string, number[]>();
    const literalTlsSecretNamesByHost = new Map<string, Set<string>>();
    const wildcardTlsPatterns: string[] = [];
    let hasDefaultTlsEntry = false;

    const rules = ingress.spec.rules;
    if (rules !== undefined) {
      if (!Array.isArray(rules) || rules.length > LIMIT)
        throw new Error('invalid normalized input');
      for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex += 1) {
        const rule = rules[ruleIndex];
        if (!isPlainObject(rule) || !hasOnlyKeys(rule, ALLOWED_RULE_KEYS))
          throw new Error('invalid normalized input');
        if (rule.host === undefined || rule.host === '') {
          skipped.defaultRuleHosts += 1;
          continue;
        }
        if (typeof rule.host !== 'string' || rule.host.length > 253 || /\s/.test(rule.host))
          throw new Error('invalid normalized input');
        const normalized = normalizeHost(rule.host);
        if (normalized.length === 0) {
          skipped.defaultRuleHosts += 1;
          continue;
        }
        if (normalized.includes('*')) {
          skipped.wildcardRuleHosts += 1;
          continue;
        }
        addNumber(literalRuleIndicesByHost, normalized, ruleIndex);
      }
    }

    const tls = ingress.spec.tls;
    if (tls !== undefined) {
      if (!Array.isArray(tls) || tls.length > LIMIT) throw new Error('invalid normalized input');
      for (let tlsIndex = 0; tlsIndex < tls.length; tlsIndex += 1) {
        const entry = tls[tlsIndex];
        if (!isPlainObject(entry) || !hasOnlyKeys(entry, ALLOWED_TLS_KEYS))
          throw new Error('invalid normalized input');
        if (entry.secretName !== undefined && !identifier(entry.secretName))
          throw new Error('invalid normalized input');
        if (entry.hosts === undefined) {
          skipped.defaultTlsEntries += 1;
          hasDefaultTlsEntry = true;
          continue;
        }
        if (!Array.isArray(entry.hosts) || entry.hosts.length > LIMIT)
          throw new Error('invalid normalized input');
        if (entry.hosts.length === 0) {
          skipped.defaultTlsEntries += 1;
          hasDefaultTlsEntry = true;
          continue;
        }
        for (const host of entry.hosts) {
          if (typeof host !== 'string' || host.length === 0 || host.length > 253 || /\s/.test(host))
            throw new Error('invalid normalized input');
          const normalized = normalizeHost(host);
          if (normalized.length === 0) throw new Error('invalid normalized input');
          if (normalized.includes('*')) {
            skipped.wildcardTlsHosts += 1;
            wildcardTlsPatterns.push(normalized);
            continue;
          }
          addNumber(literalTlsIndicesByHost, normalized, tlsIndex);
          if (entry.secretName !== undefined) {
            const secretNames = literalTlsSecretNamesByHost.get(normalized) ?? new Set<string>();
            secretNames.add(entry.secretName);
            literalTlsSecretNamesByHost.set(normalized, secretNames);
          }
        }
      }
    }

    ingressesByKey.set(key, {
      source,
      namespace,
      name,
      literalRuleIndicesByHost,
      literalTlsIndicesByHost,
      literalTlsSecretNamesByHost,
      wildcardTlsPatterns,
      hasDefaultTlsEntry,
    });
  }

  return { render: expectedRender, ingressesByKey };
}

/**
 * Compares declared Ingress rule hosts with TLS host coverage across two renders
 * of the same Helm chart. Flags retained literal rule hosts that were listed in
 * that Ingress's TLS entries in `before` and omitted in `after`.
 */
export function compareHelmIngressHostTlsFit(input: {
  readonly before: HelmIngressHostTlsSnapshot;
  readonly after: HelmIngressHostTlsSnapshot;
}): HelmIngressHostTlsResult {
  if (!isPlainObject(input) || input.before === undefined || input.after === undefined)
    throw new Error('invalid normalized input');

  const skipped = {
    wildcardRuleHosts: 0,
    defaultRuleHosts: 0,
    wildcardTlsHosts: 0,
    defaultTlsEntries: 0,
    ambiguousCoverageHosts: 0,
  };

  const before = parseSnapshot(input.before, skipped);
  const after = parseSnapshot(input.after, skipped);

  if (before.render.chart.name !== after.render.chart.name)
    throw new Error('chart identity mismatch');

  const findings: HelmIngressHostTlsFinding[] = [];

  for (const [key, beforeIngress] of before.ingressesByKey.entries()) {
    const afterIngress = after.ingressesByKey.get(key);
    if (afterIngress === undefined) continue;

    for (const [host, beforeRuleIndices] of beforeIngress.literalRuleIndicesByHost.entries()) {
      const afterRuleIndices = afterIngress.literalRuleIndicesByHost.get(host);
      if (afterRuleIndices === undefined) continue;

      const beforeTlsIndices = beforeIngress.literalTlsIndicesByHost.get(host);
      if (beforeTlsIndices === undefined) continue;

      if (afterIngress.literalTlsIndicesByHost.has(host)) continue;

      if (
        afterIngress.hasDefaultTlsEntry ||
        afterIngress.wildcardTlsPatterns.some((pattern) => matchesWildcardTls(host, pattern))
      ) {
        skipped.ambiguousCoverageHosts += 1;
        continue;
      }

      const beforeSecretNames = [
        ...(beforeIngress.literalTlsSecretNamesByHost.get(host) ?? new Set<string>()),
      ].sort(compareText);

      findings.push({
        code: 'ingress-host-tls-omitted',
        host,
        namespace: beforeIngress.namespace,
        resourceName: beforeIngress.name,
        beforeSource: cloneSource(beforeIngress.source),
        afterSource: cloneSource(afterIngress.source),
        beforeRuleIndices: [...beforeRuleIndices].sort(compareNumber),
        afterRuleIndices: [...afterRuleIndices].sort(compareNumber),
        beforeTlsIndices: [...beforeTlsIndices].sort(compareNumber),
        beforeSecretNames,
        evidenceLevel: 'static_tool',
      });
      if (findings.length > LIMIT) throw new Error('invalid normalized input');
    }
  }

  findings.sort(
    (a, b) =>
      compareText(a.namespace, b.namespace) ||
      compareText(a.resourceName, b.resourceName) ||
      compareText(a.host, b.host),
  );

  return {
    beforeRender: cloneRender(before.render),
    afterRender: cloneRender(after.render),
    findings,
    skipped,
    evidenceCeiling: 'static_tool',
  };
}
