export type HelmProbeKind = 'readiness' | 'liveness' | 'startup';
export type HelmProbeStatus = 'resolved' | 'missing' | 'unknown' | 'ambiguous';

export interface HelmNamedProbePort {
  readonly name?: string;
  readonly containerPort: number;
}
export interface HelmNamedProbeContainer {
  readonly name: string;
  /** Undefined means the normalized render did not provide this inventory. */
  readonly ports?: readonly HelmNamedProbePort[];
  readonly readinessProbe?: unknown;
  readonly livenessProbe?: unknown;
  readonly startupProbe?: unknown;
}
export interface HelmNamedProbeDocument {
  readonly documentIndex: number;
  readonly workload: {
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    readonly containers: readonly HelmNamedProbeContainer[];
  };
}
export type HelmNamedProbeCompleteness = 'complete' | 'incomplete' | 'failed';

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const probeKinds = [
  ['readiness', 'readinessProbe'],
  ['liveness', 'livenessProbe'],
  ['startup', 'startupProbe'],
] as const;

/** Checks explicit named HTTP/TCP probe targets in a caller-normalized Helm render. */
export function projectHelmNamedProbePorts(input: {
  readonly completeness: HelmNamedProbeCompleteness;
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmNamedProbeDocument[];
  }[];
}) {
  if (
    !input ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');

  let documentCount = 0;
  const keys = new Set<string>();
  for (const template of input.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents))
      throw new Error('invalid normalized input');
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
      )
        throw new Error('invalid normalized input');
      const key = JSON.stringify([template.path, document.documentIndex]);
      if (keys.has(key)) throw new Error('invalid normalized input');
      keys.add(key);
      const containerNames = new Set<string>();
      for (const container of workload.containers) {
        if (
          !container ||
          !identifier(container.name) ||
          containerNames.has(container.name) ||
          (container.ports !== undefined &&
            (!Array.isArray(container.ports) ||
              container.ports.length > LIMIT ||
              container.ports.some(
                (port: HelmNamedProbePort) =>
                  !port ||
                  !Number.isSafeInteger(port.containerPort) ||
                  port.containerPort < 1 ||
                  port.containerPort > 65535 ||
                  (port.name !== undefined && !identifier(port.name)),
              )))
        )
          throw new Error('invalid normalized input');
        containerNames.add(container.name);
      }
    }
  }

  if (input.completeness !== 'complete') {
    return {
      observations: [],
      findings: [],
      diagnostics: [{ code: 'render-unavailable' as const, completeness: input.completeness }],
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const observations = [];
  const findings = [];
  for (const template of input.templates) {
    for (const document of template.documents) {
      const workload = document.workload;
      for (const container of workload.containers) {
        for (const [probeKind, probeProperty] of probeKinds) {
          const probe = container[probeProperty];
          if (probe === undefined) continue;
          if (probe === null || typeof probe !== 'object' || Array.isArray(probe))
            throw new Error('invalid normalized input');
          const action =
            (probe as Record<string, unknown>).httpGet ??
            (probe as Record<string, unknown>).tcpSocket;
          if (action === undefined) continue;
          if (action === null || typeof action !== 'object' || Array.isArray(action))
            throw new Error('invalid normalized input');
          const target = (action as Record<string, unknown>).port;
          if (target === undefined || typeof target === 'number') continue;
          if (!identifier(target)) throw new Error('invalid normalized input');
          const namedPorts =
            container.ports?.filter((port: HelmNamedProbePort) => port.name === target) ?? [];
          const status: HelmProbeStatus =
            container.ports === undefined
              ? 'missing'
              : namedPorts.length === 0
                ? 'unknown'
                : namedPorts.length > 1
                  ? 'ambiguous'
                  : 'resolved';
          const observation = {
            templatePath: template.path,
            documentIndex: document.documentIndex,
            workload: {
              kind: workload.kind,
              name: workload.name,
              ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
            },
            container: container.name,
            probeKind,
            protocol: (probe as Record<string, unknown>).httpGet !== undefined ? 'http' : 'tcp',
            target,
            status,
            ...(status === 'resolved' ? { containerPort: namedPorts[0]!.containerPort } : {}),
            evidenceLevel: 'static_tool' as const,
          };
          observations.push(observation);
          if (status !== 'resolved') findings.push(observation);
        }
      }
    }
  }
  return { observations, findings, diagnostics: [], evidenceCeiling: 'static_tool' as const };
}
