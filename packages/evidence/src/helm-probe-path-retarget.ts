export type HelmProbePathKind = 'readiness' | 'liveness' | 'startup';
export type HelmProbePathCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmProbePathValueSource = 'explicit' | 'omitted-default';
export type HelmProbePathSideStatus =
  'resolved' | 'absent' | 'non-http' | 'unresolved-template' | 'unsupported-url' | 'malformed';
export type HelmProbePathComparison =
  | 'retargeted'
  | 'unchanged'
  | 'probe-added'
  | 'probe-removed'
  | 'handler-changed'
  | 'non-http'
  | 'unresolved-template'
  | 'unsupported-url'
  | 'malformed';

export interface HelmProbePathContainer {
  readonly name: string;
  readonly readinessProbe?: unknown;
  readonly livenessProbe?: unknown;
  readonly startupProbe?: unknown;
}

export interface HelmProbePathDocument {
  readonly documentIndex: number;
  readonly workload: {
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    readonly containers: readonly HelmProbePathContainer[];
  };
}

export interface HelmProbePathTemplate {
  readonly path: string;
  readonly documents: readonly HelmProbePathDocument[];
}

export interface HelmProbePathRender {
  readonly completeness: HelmProbePathCompleteness;
  readonly templates: readonly HelmProbePathTemplate[];
}

export interface HelmProbePathSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmProbePathWorkloadIdentity {
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmProbePathSideObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly status: HelmProbePathSideStatus;
  /** Emitted only when status is 'resolved'; never contains query data. */
  readonly path?: string;
  readonly pathSource?: HelmProbePathValueSource;
}

export interface HelmProbePathObservation {
  readonly workload: HelmProbePathWorkloadIdentity;
  readonly container: string;
  readonly probeKind: HelmProbePathKind;
  readonly before: HelmProbePathSideObservation;
  readonly after: HelmProbePathSideObservation;
  readonly comparison: HelmProbePathComparison;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmProbePathRetargetFinding {
  readonly code: 'probe-path-retargeted';
  readonly workload: HelmProbePathWorkloadIdentity;
  readonly container: string;
  readonly probeKind: HelmProbePathKind;
  readonly beforeSource: HelmProbePathSource;
  readonly afterSource: HelmProbePathSource;
  readonly beforePath: string;
  readonly afterPath: string;
  readonly beforePathSource: HelmProbePathValueSource;
  readonly afterPathSource: HelmProbePathValueSource;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmProbePathDiagnostic {
  readonly code: 'render-unavailable';
  readonly beforeCompleteness: HelmProbePathCompleteness;
  readonly afterCompleteness: HelmProbePathCompleteness;
  readonly evidenceLevel: 'static_tool';
}

interface ParsedContainerEntry {
  readonly key: string;
  readonly workload: HelmProbePathWorkloadIdentity;
  readonly container: string;
  readonly probes: Readonly<Record<HelmProbePathKind, HelmProbePathSideObservation>>;
}

const LIMIT = 10000;
const MAX_PROBE_PATH_LENGTH = 2048;
const COMPLETENESS_VALUES: readonly HelmProbePathCompleteness[] = [
  'complete',
  'incomplete',
  'failed',
];
const PROBE_KINDS = [
  ['readiness', 'readinessProbe'],
  ['liveness', 'livenessProbe'],
  ['startup', 'startupProbe'],
] as const;
const NON_HTTP_HANDLERS = ['tcpSocket', 'exec', 'grpc'] as const;

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const hasOwn = (object: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(object, key);

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const hasUnresolvedTemplate = (value: string): boolean =>
  value.includes('{{') ||
  value.includes('}}') ||
  value.includes('${') ||
  value.includes('$(') ||
  value.includes('<%') ||
  value.includes('%>');

const hasDisallowedPathChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code <= 0x20 ||
      code === 0x7f ||
      code === 0x5c || // \
      code === 0x3f || // ?
      code === 0x23 || // #
      code === 0x25 // %
    ) {
      return true;
    }
  }
  return false;
};

const hasUnsupportedUrlForm = (value: string): boolean => {
  if (value.length === 0 || value.length > MAX_PROBE_PATH_LENGTH) return true;
  if (hasDisallowedPathChar(value)) return true;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return true;
  if (!value.startsWith('/') || value.startsWith('//')) return true;
  if (value.includes('//')) return true;
  if (/(?:^|\/)\.\.?(?:\/|$)/.test(value)) return true;
  return false;
};

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function parseProbeSide(
  templatePath: string,
  documentIndex: number,
  probe: unknown,
): HelmProbePathSideObservation {
  if (probe === undefined) {
    return { templatePath, documentIndex, status: 'absent' };
  }
  if (!isPlainRecord(probe)) {
    return { templatePath, documentIndex, status: 'malformed' };
  }

  const hasHttpGet = hasOwn(probe, 'httpGet') && probe.httpGet !== undefined;
  const hasNonHttp = NON_HTTP_HANDLERS.some(
    (handler) => hasOwn(probe, handler) && probe[handler] !== undefined,
  );

  if (hasHttpGet && hasNonHttp) {
    return { templatePath, documentIndex, status: 'malformed' };
  }
  if (!hasHttpGet) {
    return { templatePath, documentIndex, status: hasNonHttp ? 'non-http' : 'malformed' };
  }

  const httpGet = probe.httpGet;
  if (!isPlainRecord(httpGet)) {
    return { templatePath, documentIndex, status: 'malformed' };
  }

  if (!hasOwn(httpGet, 'path') || httpGet.path === undefined) {
    return {
      templatePath,
      documentIndex,
      status: 'resolved',
      path: '/',
      pathSource: 'omitted-default',
    };
  }

  const rawPath = httpGet.path;
  if (typeof rawPath !== 'string') {
    return { templatePath, documentIndex, status: 'malformed' };
  }
  if (hasUnresolvedTemplate(rawPath)) {
    return { templatePath, documentIndex, status: 'unresolved-template' };
  }
  if (hasUnsupportedUrlForm(rawPath)) {
    return { templatePath, documentIndex, status: 'unsupported-url' };
  }

  return {
    templatePath,
    documentIndex,
    status: 'resolved',
    path: rawPath,
    pathSource: 'explicit',
  };
}

function validateAndCollect(render: HelmProbePathRender): Map<string, ParsedContainerEntry> {
  if (
    !render ||
    !COMPLETENESS_VALUES.includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }

  let documentCount = 0;
  const documentKeys = new Set<string>();
  const entries = new Map<string, ParsedContainerEntry>();

  for (const template of render.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents)) {
      throw new Error('invalid normalized input');
    }
    documentCount += template.documents.length;
    if (documentCount > LIMIT) throw new Error('invalid normalized input');

    for (const document of template.documents) {
      const workload = document?.workload;
      if (
        !Number.isSafeInteger(document?.documentIndex) ||
        document.documentIndex < 0 ||
        !workload ||
        !identifier(workload.kind) ||
        !identifier(workload.name) ||
        (workload.namespace !== undefined && !identifier(workload.namespace)) ||
        !Array.isArray(workload.containers) ||
        workload.containers.length > LIMIT
      ) {
        throw new Error('invalid normalized input');
      }

      const docKey = JSON.stringify([template.path, document.documentIndex]);
      if (documentKeys.has(docKey)) throw new Error('invalid normalized input');
      documentKeys.add(docKey);

      const containerNames = new Set<string>();
      for (const container of workload.containers) {
        if (!container || !identifier(container.name) || containerNames.has(container.name)) {
          throw new Error('invalid normalized input');
        }
        containerNames.add(container.name);

        const identityKey = JSON.stringify([
          workload.kind,
          workload.namespace ?? null,
          workload.name,
          container.name,
        ]);
        if (entries.has(identityKey)) throw new Error('invalid normalized input');

        entries.set(identityKey, {
          key: identityKey,
          workload: {
            kind: workload.kind,
            name: workload.name,
            ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
          },
          container: container.name,
          probes: {
            readiness: parseProbeSide(
              template.path,
              document.documentIndex,
              container.readinessProbe,
            ),
            liveness: parseProbeSide(
              template.path,
              document.documentIndex,
              container.livenessProbe,
            ),
            startup: parseProbeSide(template.path, document.documentIndex, container.startupProbe),
          },
        });
      }
    }
  }

  return entries;
}

function classifyComparison(
  before: HelmProbePathSideObservation,
  after: HelmProbePathSideObservation,
): HelmProbePathComparison {
  if (before.status === 'malformed' || after.status === 'malformed') {
    return 'malformed';
  }
  if (before.status === 'absent') {
    return 'probe-added';
  }
  if (after.status === 'absent') {
    return 'probe-removed';
  }
  if (before.status === 'non-http' && after.status === 'non-http') {
    return 'non-http';
  }
  if (before.status === 'non-http' || after.status === 'non-http') {
    return 'handler-changed';
  }
  if (before.status === 'unresolved-template' || after.status === 'unresolved-template') {
    return 'unresolved-template';
  }
  if (before.status === 'unsupported-url' || after.status === 'unsupported-url') {
    return 'unsupported-url';
  }
  return before.path === after.path ? 'unchanged' : 'retargeted';
}

function compareObservations(
  a: Pick<HelmProbePathObservation, 'workload' | 'container' | 'probeKind'>,
  b: Pick<HelmProbePathObservation, 'workload' | 'container' | 'probeKind'>,
): number {
  return (
    compareText(a.workload.kind, b.workload.kind) ||
    compareText(a.workload.namespace ?? '', b.workload.namespace ?? '') ||
    compareText(a.workload.name, b.workload.name) ||
    compareText(a.container, b.container) ||
    compareText(a.probeKind, b.probeKind)
  );
}

/**
 * Compares explicit HTTP probe paths across matched rendered workload containers.
 * Matches probes by purpose (readiness, liveness, startup) rather than position.
 * Offline and bounded; never requests endpoints or assesses runtime health.
 */
export function compareHelmProbePaths(input: {
  readonly before: HelmProbePathRender;
  readonly after: HelmProbePathRender;
}): {
  readonly observations: readonly HelmProbePathObservation[];
  readonly findings: readonly HelmProbePathRetargetFinding[];
  readonly diagnostics: readonly HelmProbePathDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (!input || !input.before || !input.after) {
    throw new Error('invalid normalized input');
  }

  const beforeEntries = validateAndCollect(input.before);
  const afterEntries = validateAndCollect(input.after);

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return {
      observations: [],
      findings: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          beforeCompleteness: input.before.completeness,
          afterCompleteness: input.after.completeness,
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    };
  }

  const observations: HelmProbePathObservation[] = [];
  const findings: HelmProbePathRetargetFinding[] = [];

  for (const [key, beforeEntry] of beforeEntries) {
    const afterEntry = afterEntries.get(key);
    if (afterEntry === undefined) continue;

    for (const [probeKind] of PROBE_KINDS) {
      const beforeProbe = beforeEntry.probes[probeKind];
      const afterProbe = afterEntry.probes[probeKind];
      if (beforeProbe.status === 'absent' && afterProbe.status === 'absent') continue;

      const comparison = classifyComparison(beforeProbe, afterProbe);
      observations.push({
        workload: beforeEntry.workload,
        container: beforeEntry.container,
        probeKind,
        before: beforeProbe,
        after: afterProbe,
        comparison,
        evidenceLevel: 'static_tool',
      });

      if (comparison === 'retargeted') {
        findings.push({
          code: 'probe-path-retargeted',
          workload: beforeEntry.workload,
          container: beforeEntry.container,
          probeKind,
          beforeSource: {
            templatePath: beforeProbe.templatePath,
            documentIndex: beforeProbe.documentIndex,
          },
          afterSource: {
            templatePath: afterProbe.templatePath,
            documentIndex: afterProbe.documentIndex,
          },
          beforePath: beforeProbe.path!,
          afterPath: afterProbe.path!,
          beforePathSource: beforeProbe.pathSource!,
          afterPathSource: afterProbe.pathSource!,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  observations.sort(compareObservations);
  findings.sort(compareObservations);

  return {
    observations,
    findings,
    diagnostics: [],
    evidenceCeiling: 'static_tool',
  };
}
