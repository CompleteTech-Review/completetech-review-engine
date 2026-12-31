import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export interface HelmStatefulOrdinalSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmStatefulSetOrdinalObservation {
  readonly name: string;
  readonly namespace?: string;
  readonly serviceName: string;
  readonly replicas: number;
  readonly ordinalsStart?: number;
  readonly source: HelmStatefulOrdinalSource;
}

export interface HelmGoverningServiceObservation {
  readonly name: string;
  readonly namespace?: string;
  readonly clusterIP?: string;
  readonly source: HelmStatefulOrdinalSource;
}

export interface HelmServiceEndpointReference {
  readonly field: string;
  readonly dnsName: string;
  readonly source: HelmStatefulOrdinalSource;
}

export interface HelmStatefulOrdinalRender {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly clusterDomain: string;
  readonly statefulSets: readonly HelmStatefulSetOrdinalObservation[];
  readonly services: readonly HelmGoverningServiceObservation[];
  readonly endpoints: readonly HelmServiceEndpointReference[];
}

export interface HelmStatefulOrdinalServiceInput {
  readonly renderContext: {
    readonly before: string;
    readonly after: string;
  };
  readonly before: HelmStatefulOrdinalRender;
  readonly after: HelmStatefulOrdinalRender;
}

export interface HelmOrdinalRange {
  readonly start: number;
  readonly endInclusive: number;
}

export interface HelmOrdinalRangeSnapshot {
  readonly replicas: number;
  readonly ordinalsStart: number;
  readonly validRange: HelmOrdinalRange | null;
  readonly inRange: boolean;
}

export type HelmOrdinalOutOfRangeReason =
  'scale-down' | 'start-shifted' | 'scale-down-and-start-shifted' | 'zero-replicas';

export type HelmOrdinalOutOfRangePosition = 'below-start' | 'above-end' | 'zero-replicas';

export interface HelmStatefulOrdinalFinding {
  readonly code: 'ordinal-out-of-range';
  readonly reason: HelmOrdinalOutOfRangeReason;
  readonly position: HelmOrdinalOutOfRangePosition;
  readonly ordinal: number;
  readonly endpoint: {
    readonly field: string;
    readonly dnsName: string;
    readonly source: {
      readonly before: HelmStatefulOrdinalSource;
      readonly after: HelmStatefulOrdinalSource;
    };
  };
  readonly statefulSet: {
    readonly name: string;
    readonly namespace: string;
    readonly serviceName: string;
    readonly source: {
      readonly before: HelmStatefulOrdinalSource;
      readonly after: HelmStatefulOrdinalSource;
    };
  };
  readonly governingService: {
    readonly name: string;
    readonly namespace: string;
    readonly source: {
      readonly before: HelmStatefulOrdinalSource;
      readonly after: HelmStatefulOrdinalSource;
    };
  };
  readonly before: HelmOrdinalRangeSnapshot;
  readonly after: HelmOrdinalRangeSnapshot;
  readonly evidenceLevel: 'static_tool';
}

export type HelmStatefulOrdinalDiagnosticCode =
  | 'incomparable-render-context'
  | 'incomparable-cluster-domain'
  | 'render-unavailable'
  | 'unresolved-dns-reference'
  | 'unresolved-statefulset'
  | 'ambiguous-statefulset'
  | 'governing-service-mismatch'
  | 'missing-governing-service'
  | 'ambiguous-governing-service'
  | 'non-headless-governing-service'
  | 'unverified-governing-service'
  | 'ambiguous-endpoint-reference'
  | 'already-out-of-range';

export interface HelmStatefulOrdinalDiagnostic {
  readonly code: HelmStatefulOrdinalDiagnosticCode;
  readonly completeness?: {
    readonly before: HelmRenderCompleteness;
    readonly after: HelmRenderCompleteness;
  };
  readonly endpoint?: {
    readonly field: string;
    readonly dnsName: string;
    readonly source: HelmStatefulOrdinalSource;
  };
  readonly statefulSet?: {
    readonly name: string;
    readonly namespace: string;
    readonly serviceName?: string;
    readonly sources: readonly HelmStatefulOrdinalSource[];
  };
  readonly governingService?: {
    readonly name: string;
    readonly namespace: string;
    readonly sources: readonly HelmStatefulOrdinalSource[];
  };
  readonly evidenceLevel: 'static_tool';
}

export interface HelmStatefulOrdinalServiceResult {
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly HelmStatefulOrdinalFinding[];
  readonly diagnostics: readonly HelmStatefulOrdinalDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10000;

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const fieldValid = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.[\]-]{0,255}$/.test(value);

const dnsTextValid = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 && !/\s/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const clusterIpValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 256 &&
  (value === '' || /^[A-Za-z0-9.:-]+$/.test(value));

const isCompleteness = (value: unknown): value is HelmRenderCompleteness =>
  value === 'complete' || value === 'incomplete' || value === 'failed';

const sourceValid = (source: unknown): source is HelmStatefulOrdinalSource =>
  Boolean(
    source &&
    typeof source === 'object' &&
    pathValid((source as HelmStatefulOrdinalSource).templatePath) &&
    Number.isSafeInteger((source as HelmStatefulOrdinalSource).documentIndex) &&
    (source as HelmStatefulOrdinalSource).documentIndex >= 0,
  );

function fail(): never {
  throw new Error('invalid normalized input');
}

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareSources = (a: HelmStatefulOrdinalSource, b: HelmStatefulOrdinalSource): number =>
  compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const identityKey = (namespace: string, name: string): string => JSON.stringify([namespace, name]);

const dnsLabelValid = (label: string): boolean =>
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);

function normalizeClusterDomain(raw: unknown): string {
  if (typeof raw !== 'string') fail();
  const normalized = (raw.endsWith('.') ? raw.slice(0, -1) : raw).toLowerCase();
  if (normalized.length === 0 || normalized.length > 253) fail();
  const labels = normalized.split('.');
  if (labels.some((label) => !dnsLabelValid(label))) fail();
  return normalized;
}

function normalizeDnsName(raw: string): string {
  return (raw.endsWith('.') ? raw.slice(0, -1) : raw).toLowerCase();
}

interface ParsedPodDns {
  readonly normalizedDnsName: string;
  readonly statefulSetName: string;
  readonly ordinal: number;
  readonly serviceName: string;
  readonly namespace: string;
}

function parsePodDnsName(rawDnsName: string, clusterDomain: string): ParsedPodDns | null {
  const normalized = normalizeDnsName(rawDnsName);
  const suffix = `.svc.${clusterDomain}`;
  if (!normalized.endsWith(suffix)) return null;

  const prefix = normalized.slice(0, -suffix.length);
  const parts = prefix.split('.');
  if (parts.length !== 3) return null;

  const [podName, serviceName, namespace] = parts as [string, string, string];
  if (!dnsLabelValid(podName) || !dnsLabelValid(serviceName) || !dnsLabelValid(namespace)) {
    return null;
  }

  const dashIndex = podName.lastIndexOf('-');
  if (dashIndex <= 0 || dashIndex === podName.length - 1) return null;

  const statefulSetName = podName.slice(0, dashIndex);
  const ordinalText = podName.slice(dashIndex + 1);
  if (!/^(?:0|[1-9][0-9]*)$/.test(ordinalText)) return null;

  const ordinal = Number(ordinalText);
  if (!Number.isSafeInteger(ordinal) || ordinal < 0) return null;

  return {
    normalizedDnsName: normalized,
    statefulSetName,
    ordinal,
    serviceName,
    namespace,
  };
}

function computeRange(replicas: number, ordinalsStart: number): HelmOrdinalRange | null {
  if (replicas === 0) return null;
  return {
    start: ordinalsStart,
    endInclusive: ordinalsStart + replicas - 1,
  };
}

function evaluateOrdinal(
  ordinal: number,
  replicas: number,
  ordinalsStart: number,
): HelmOrdinalRangeSnapshot {
  const validRange = computeRange(replicas, ordinalsStart);
  const inRange =
    validRange !== null && ordinal >= validRange.start && ordinal <= validRange.endInclusive;
  return { replicas, ordinalsStart, validRange, inRange };
}

interface ValidatedStatefulSet {
  readonly name: string;
  readonly namespace?: string;
  readonly serviceName: string;
  readonly replicas: number;
  readonly ordinalsStart: number;
  readonly source: HelmStatefulOrdinalSource;
}

interface ValidatedService {
  readonly name: string;
  readonly namespace?: string;
  readonly clusterIP?: string;
  readonly source: HelmStatefulOrdinalSource;
}

interface ValidatedEndpoint {
  readonly field: string;
  readonly dnsName: string;
  readonly normalizedDnsName: string;
  readonly source: HelmStatefulOrdinalSource;
}

interface IndexedRender {
  readonly clusterDomain: string;
  readonly statefulSetsByIdentity: ReadonlyMap<string, readonly ValidatedStatefulSet[]>;
  readonly servicesByIdentity: ReadonlyMap<string, readonly ValidatedService[]>;
  readonly endpointsByKey: ReadonlyMap<string, readonly ValidatedEndpoint[]>;
}

function validateAndIndexRender(render: HelmStatefulOrdinalRender): IndexedRender {
  if (
    !render ||
    !render.chart ||
    !identifier(render.chart.name) ||
    !identifier(render.chart.version) ||
    !identifier(render.renderRevision) ||
    !isCompleteness(render.completeness) ||
    !Array.isArray(render.statefulSets) ||
    render.statefulSets.length > LIMIT ||
    !Array.isArray(render.services) ||
    render.services.length > LIMIT ||
    !Array.isArray(render.endpoints) ||
    render.endpoints.length > LIMIT
  ) {
    fail();
  }

  const clusterDomain = normalizeClusterDomain(render.clusterDomain);

  const statefulSetsByIdentity = new Map<string, ValidatedStatefulSet[]>();
  const seenStsLocations = new Set<string>();
  for (const sts of render.statefulSets) {
    if (
      !sts ||
      !identifier(sts.name) ||
      (sts.namespace !== undefined && !identifier(sts.namespace)) ||
      !identifier(sts.serviceName) ||
      !Number.isSafeInteger(sts.replicas) ||
      sts.replicas < 0 ||
      (sts.ordinalsStart !== undefined &&
        (!Number.isSafeInteger(sts.ordinalsStart) || sts.ordinalsStart < 0)) ||
      !sourceValid(sts.source)
    ) {
      fail();
    }
    const ordinalsStart = sts.ordinalsStart ?? 0;
    if (!Number.isSafeInteger(ordinalsStart + sts.replicas)) fail();

    const locKey = JSON.stringify([sts.source.templatePath, sts.source.documentIndex, sts.name]);
    if (seenStsLocations.has(locKey)) fail();
    seenStsLocations.add(locKey);

    if (sts.namespace === undefined) continue;
    const key = identityKey(sts.namespace, sts.name);
    const list = statefulSetsByIdentity.get(key) ?? [];
    list.push({
      name: sts.name,
      namespace: sts.namespace,
      serviceName: sts.serviceName,
      replicas: sts.replicas,
      ordinalsStart,
      source: {
        templatePath: sts.source.templatePath,
        documentIndex: sts.source.documentIndex,
      },
    });
    statefulSetsByIdentity.set(key, list);
  }

  for (const list of statefulSetsByIdentity.values()) {
    list.sort((a, b) => compareSources(a.source, b.source));
  }

  const servicesByIdentity = new Map<string, ValidatedService[]>();
  const seenSvcLocations = new Set<string>();
  for (const svc of render.services) {
    if (
      !svc ||
      !identifier(svc.name) ||
      (svc.namespace !== undefined && !identifier(svc.namespace)) ||
      (svc.clusterIP !== undefined && !clusterIpValid(svc.clusterIP)) ||
      !sourceValid(svc.source)
    ) {
      fail();
    }

    const locKey = JSON.stringify([svc.source.templatePath, svc.source.documentIndex, svc.name]);
    if (seenSvcLocations.has(locKey)) fail();
    seenSvcLocations.add(locKey);

    if (svc.namespace === undefined) continue;
    const key = identityKey(svc.namespace, svc.name);
    const list = servicesByIdentity.get(key) ?? [];
    list.push({
      name: svc.name,
      namespace: svc.namespace,
      ...(svc.clusterIP === undefined ? {} : { clusterIP: svc.clusterIP }),
      source: {
        templatePath: svc.source.templatePath,
        documentIndex: svc.source.documentIndex,
      },
    });
    servicesByIdentity.set(key, list);
  }

  for (const list of servicesByIdentity.values()) {
    list.sort((a, b) => compareSources(a.source, b.source));
  }

  const endpointsByKey = new Map<string, ValidatedEndpoint[]>();
  const seenEndpointLocations = new Set<string>();
  for (const ep of render.endpoints) {
    if (!ep || !fieldValid(ep.field) || !dnsTextValid(ep.dnsName) || !sourceValid(ep.source)) {
      fail();
    }
    const normalizedDnsName = normalizeDnsName(ep.dnsName);
    const locKey = JSON.stringify([
      ep.source.templatePath,
      ep.source.documentIndex,
      ep.field,
      normalizedDnsName,
    ]);
    if (seenEndpointLocations.has(locKey)) fail();
    seenEndpointLocations.add(locKey);

    const matchKey = JSON.stringify([ep.field, normalizedDnsName]);
    const list = endpointsByKey.get(matchKey) ?? [];
    list.push({
      field: ep.field,
      dnsName: normalizedDnsName,
      normalizedDnsName,
      source: {
        templatePath: ep.source.templatePath,
        documentIndex: ep.source.documentIndex,
      },
    });
    endpointsByKey.set(matchKey, list);
  }

  for (const list of endpointsByKey.values()) {
    list.sort((a, b) => compareSources(a.source, b.source));
  }

  return {
    clusterDomain,
    statefulSetsByIdentity,
    servicesByIdentity,
    endpointsByKey,
  };
}

type ResolvedEndpoint =
  | {
      readonly ok: true;
      readonly parsed: ParsedPodDns;
      readonly statefulSet: ValidatedStatefulSet;
      readonly service: ValidatedService;
    }
  | {
      readonly ok: false;
      readonly diagnostic: HelmStatefulOrdinalDiagnostic;
    };

function resolveEndpoint(endpoint: ValidatedEndpoint, render: IndexedRender): ResolvedEndpoint {
  const endpointInfo = {
    field: endpoint.field,
    dnsName: endpoint.normalizedDnsName,
    source: endpoint.source,
  };

  const parsed = parsePodDnsName(endpoint.normalizedDnsName, render.clusterDomain);
  if (!parsed) {
    return {
      ok: false,
      diagnostic: {
        code: 'unresolved-dns-reference',
        endpoint: endpointInfo,
        evidenceLevel: 'static_tool',
      },
    };
  }

  const stsKey = identityKey(parsed.namespace, parsed.statefulSetName);
  const stsMatches = render.statefulSetsByIdentity.get(stsKey) ?? [];
  if (stsMatches.length === 0) {
    return {
      ok: false,
      diagnostic: {
        code: 'unresolved-statefulset',
        endpoint: endpointInfo,
        statefulSet: {
          name: parsed.statefulSetName,
          namespace: parsed.namespace,
          sources: [],
        },
        evidenceLevel: 'static_tool',
      },
    };
  }
  if (stsMatches.length > 1) {
    return {
      ok: false,
      diagnostic: {
        code: 'ambiguous-statefulset',
        endpoint: endpointInfo,
        statefulSet: {
          name: parsed.statefulSetName,
          namespace: parsed.namespace,
          sources: stsMatches.map((m) => m.source),
        },
        evidenceLevel: 'static_tool',
      },
    };
  }

  const statefulSet = stsMatches[0]!;
  if (statefulSet.serviceName !== parsed.serviceName) {
    return {
      ok: false,
      diagnostic: {
        code: 'governing-service-mismatch',
        endpoint: endpointInfo,
        statefulSet: {
          name: statefulSet.name,
          namespace: parsed.namespace,
          serviceName: statefulSet.serviceName,
          sources: [statefulSet.source],
        },
        governingService: {
          name: parsed.serviceName,
          namespace: parsed.namespace,
          sources: [],
        },
        evidenceLevel: 'static_tool',
      },
    };
  }

  const svcKey = identityKey(parsed.namespace, parsed.serviceName);
  const svcMatches = render.servicesByIdentity.get(svcKey) ?? [];
  if (svcMatches.length === 0) {
    return {
      ok: false,
      diagnostic: {
        code: 'missing-governing-service',
        endpoint: endpointInfo,
        statefulSet: {
          name: statefulSet.name,
          namespace: parsed.namespace,
          serviceName: statefulSet.serviceName,
          sources: [statefulSet.source],
        },
        governingService: {
          name: parsed.serviceName,
          namespace: parsed.namespace,
          sources: [],
        },
        evidenceLevel: 'static_tool',
      },
    };
  }
  if (svcMatches.length > 1) {
    return {
      ok: false,
      diagnostic: {
        code: 'ambiguous-governing-service',
        endpoint: endpointInfo,
        governingService: {
          name: parsed.serviceName,
          namespace: parsed.namespace,
          sources: svcMatches.map((m) => m.source),
        },
        evidenceLevel: 'static_tool',
      },
    };
  }

  const service = svcMatches[0]!;
  if (service.clusterIP === undefined) {
    return {
      ok: false,
      diagnostic: {
        code: 'unverified-governing-service',
        endpoint: endpointInfo,
        governingService: {
          name: service.name,
          namespace: parsed.namespace,
          sources: [service.source],
        },
        evidenceLevel: 'static_tool',
      },
    };
  }
  if (service.clusterIP !== 'None') {
    return {
      ok: false,
      diagnostic: {
        code: 'non-headless-governing-service',
        endpoint: endpointInfo,
        governingService: {
          name: service.name,
          namespace: parsed.namespace,
          sources: [service.source],
        },
        evidenceLevel: 'static_tool',
      },
    };
  }

  return { ok: true, parsed, statefulSet, service };
}

function classifyReason(
  before: HelmOrdinalRangeSnapshot,
  after: HelmOrdinalRangeSnapshot,
): HelmOrdinalOutOfRangeReason {
  if (after.replicas === 0) return 'zero-replicas';
  const scaledDown = after.replicas < before.replicas;
  const startShifted = after.ordinalsStart !== before.ordinalsStart;
  if (scaledDown && startShifted) return 'scale-down-and-start-shifted';
  if (startShifted) return 'start-shifted';
  return 'scale-down';
}

function classifyPosition(
  ordinal: number,
  after: HelmOrdinalRangeSnapshot,
): HelmOrdinalOutOfRangePosition {
  if (after.validRange === null) return 'zero-replicas';
  if (ordinal < after.validRange.start) return 'below-start';
  return 'above-end';
}

const compareFindings = (a: HelmStatefulOrdinalFinding, b: HelmStatefulOrdinalFinding): number =>
  compareStrings(a.statefulSet.namespace, b.statefulSet.namespace) ||
  compareStrings(a.statefulSet.name, b.statefulSet.name) ||
  a.ordinal - b.ordinal ||
  compareStrings(a.endpoint.field, b.endpoint.field) ||
  compareStrings(a.endpoint.dnsName, b.endpoint.dnsName) ||
  compareSources(a.endpoint.source.after, b.endpoint.source.after);

const compareDiagnostics = (
  a: HelmStatefulOrdinalDiagnostic,
  b: HelmStatefulOrdinalDiagnostic,
): number =>
  compareStrings(a.code, b.code) ||
  compareStrings(a.endpoint?.field ?? '', b.endpoint?.field ?? '') ||
  compareStrings(a.endpoint?.dnsName ?? '', b.endpoint?.dnsName ?? '') ||
  compareStrings(a.statefulSet?.namespace ?? '', b.statefulSet?.namespace ?? '') ||
  compareStrings(a.statefulSet?.name ?? '', b.statefulSet?.name ?? '');

/**
 * Checks retained explicit service endpoints referring to individual StatefulSet
 * pod DNS names against the rendered replica and starting ordinal range.
 * Offline and bounded; performs no DNS or cluster lookups.
 */
export function checkHelmStatefulOrdinalServices(
  input: HelmStatefulOrdinalServiceInput,
): HelmStatefulOrdinalServiceResult {
  if (
    !input ||
    !input.renderContext ||
    !identifier(input.renderContext.before) ||
    !identifier(input.renderContext.after) ||
    !input.before ||
    !input.after
  ) {
    fail();
  }

  const before = validateAndIndexRender(input.before);
  const after = validateAndIndexRender(input.after);

  if (input.before.chart.name !== input.after.chart.name) fail();

  if (input.renderContext.before !== input.renderContext.after) {
    return {
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }

  if (before.clusterDomain !== after.clusterDomain) {
    return {
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ code: 'incomparable-cluster-domain', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return {
      status: 'inconclusive',
      findings: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          completeness: {
            before: input.before.completeness,
            after: input.after.completeness,
          },
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    };
  }

  const findings: HelmStatefulOrdinalFinding[] = [];
  const diagnostics: HelmStatefulOrdinalDiagnostic[] = [];

  const retainedKeys = Array.from(before.endpointsByKey.keys())
    .filter((key) => after.endpointsByKey.has(key))
    .sort(compareStrings);

  for (const key of retainedKeys) {
    const beforeMatches = before.endpointsByKey.get(key)!;
    const afterMatches = after.endpointsByKey.get(key)!;

    if (beforeMatches.length > 1 || afterMatches.length > 1) {
      const sample = afterMatches[0] ?? beforeMatches[0]!;
      diagnostics.push({
        code: 'ambiguous-endpoint-reference',
        endpoint: {
          field: sample.field,
          dnsName: sample.normalizedDnsName,
          source: sample.source,
        },
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    const beforeEp = beforeMatches[0]!;
    const afterEp = afterMatches[0]!;

    const beforeResolved = resolveEndpoint(beforeEp, before);
    if (!beforeResolved.ok) {
      diagnostics.push(beforeResolved.diagnostic);
      continue;
    }

    const afterResolved = resolveEndpoint(afterEp, after);
    if (!afterResolved.ok) {
      diagnostics.push(afterResolved.diagnostic);
      continue;
    }

    const ordinal = afterResolved.parsed.ordinal;
    const beforeSnapshot = evaluateOrdinal(
      ordinal,
      beforeResolved.statefulSet.replicas,
      beforeResolved.statefulSet.ordinalsStart,
    );
    const afterSnapshot = evaluateOrdinal(
      ordinal,
      afterResolved.statefulSet.replicas,
      afterResolved.statefulSet.ordinalsStart,
    );

    if (afterSnapshot.inRange) {
      continue;
    }

    if (!beforeSnapshot.inRange) {
      diagnostics.push({
        code: 'already-out-of-range',
        endpoint: {
          field: afterEp.field,
          dnsName: afterEp.normalizedDnsName,
          source: afterEp.source,
        },
        statefulSet: {
          name: afterResolved.statefulSet.name,
          namespace: afterResolved.parsed.namespace,
          serviceName: afterResolved.statefulSet.serviceName,
          sources: [afterResolved.statefulSet.source],
        },
        governingService: {
          name: afterResolved.service.name,
          namespace: afterResolved.parsed.namespace,
          sources: [afterResolved.service.source],
        },
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    findings.push({
      code: 'ordinal-out-of-range',
      reason: classifyReason(beforeSnapshot, afterSnapshot),
      position: classifyPosition(ordinal, afterSnapshot),
      ordinal,
      endpoint: {
        field: afterEp.field,
        dnsName: afterEp.normalizedDnsName,
        source: {
          before: beforeEp.source,
          after: afterEp.source,
        },
      },
      statefulSet: {
        name: afterResolved.statefulSet.name,
        namespace: afterResolved.parsed.namespace,
        serviceName: afterResolved.statefulSet.serviceName,
        source: {
          before: beforeResolved.statefulSet.source,
          after: afterResolved.statefulSet.source,
        },
      },
      governingService: {
        name: afterResolved.service.name,
        namespace: afterResolved.parsed.namespace,
        source: {
          before: beforeResolved.service.source,
          after: afterResolved.service.source,
        },
      },
      before: beforeSnapshot,
      after: afterSnapshot,
      evidenceLevel: 'static_tool',
    });
  }

  findings.sort(compareFindings);
  diagnostics.sort(compareDiagnostics);

  return {
    status: 'complete',
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
