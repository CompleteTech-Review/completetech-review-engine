import type { HelmProbeKind } from './helm-named-probe-ports.js';
import type {
  HelmProbeTimingRender,
  HelmProbeTimingWorkloadIdentity,
} from './helm-probe-timing-budget.js';

const LIMIT = 10_000;
const probes = [
  ['startup', 'startupProbe'],
  ['liveness', 'livenessProbe'],
  ['readiness', 'readinessProbe'],
] as const;

interface Location {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly workload: HelmProbeTimingWorkloadIdentity;
  readonly container: string;
  readonly probeKind: HelmProbeKind;
  readonly evidenceLevel: 'static_tool';
}

type Threshold =
  | { readonly status: 'malformed' | 'unresolved'; readonly successThreshold?: never }
  | { readonly status: 'defaulted' | 'valid' | 'violation'; readonly successThreshold: number };

interface Finding extends Location {
  readonly code: 'invalid-probe-success-threshold';
  readonly successThreshold: number;
  readonly required: 1;
}

function threshold(probe: unknown, kind: HelmProbeKind): Threshold {
  if (probe === null || typeof probe !== 'object' || Array.isArray(probe)) {
    return { status: 'malformed' };
  }
  const prototype = Object.getPrototypeOf(probe);
  if (prototype !== Object.prototype && prototype !== null) return { status: 'malformed' };

  const field = Object.getOwnPropertyDescriptor(probe, 'successThreshold');
  if (!field) return { status: 'defaulted', successThreshold: 1 };
  const value: unknown = field.value;
  if (value === undefined || (typeof value === 'string' && value.startsWith('{{'))) {
    return { status: 'unresolved' };
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return { status: 'malformed' };
  if (kind === 'readiness' && value < 1) return { status: 'malformed' };
  return {
    status: kind !== 'readiness' && value !== 1 ? 'violation' : 'valid',
    successThreshold: value,
  };
}

const identifier = (value: unknown): boolean =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): boolean =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

function validate(render: HelmProbeTimingRender): void {
  if (
    !render ||
    !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const documents = new Set<string>();
  const containers = new Set<string>();
  for (const template of render.templates) {
    if (
      !template ||
      !pathValid(template.path) ||
      !Array.isArray(template.documents) ||
      documents.size + template.documents.length > LIMIT
    )
      throw new Error('invalid normalized input');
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
        containers.size + workload.containers.length > LIMIT
      )
        throw new Error('invalid normalized input');

      const source = JSON.stringify([template.path, document.documentIndex]);
      if (documents.has(source)) throw new Error('invalid normalized input');
      documents.add(source);
      for (const container of workload.containers) {
        if (!identifier(container?.name)) throw new Error('invalid normalized input');
        const key = JSON.stringify([
          workload.kind,
          workload.namespace,
          workload.name,
          container.name,
        ]);
        if (containers.has(key)) throw new Error('invalid normalized input');
        containers.add(key);
      }
    }
  }
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Checks successThreshold on a single caller-normalized Helm render. */
export function projectHelmProbeSuccessThresholds(render: HelmProbeTimingRender) {
  validate(render);
  const evidenceCeiling = 'static_tool' as const;
  const observations: (Location & Threshold)[] = [];
  const findings: Finding[] = [];
  if (render.completeness !== 'complete') {
    return {
      observations,
      findings,
      diagnostics: [
        {
          code: 'render-unavailable' as const,
          completeness: render.completeness,
          evidenceLevel: evidenceCeiling,
        },
      ],
      evidenceCeiling,
    };
  }

  for (const { path, documents } of render.templates) {
    for (const { documentIndex, workload } of documents) {
      const { kind, name, namespace } = workload;
      const identity = { kind, name, ...(namespace === undefined ? {} : { namespace }) };
      for (const container of workload.containers) {
        for (const [probeKind, property] of probes) {
          const probe = container[property];
          if (probe === undefined) continue;
          observations.push({
            templatePath: path,
            documentIndex,
            workload: identity,
            container: container.name,
            probeKind,
            evidenceLevel: evidenceCeiling,
            ...threshold(probe, probeKind),
          });
        }
      }
    }
  }

  // Stable sorting preserves the fixed probe order within each container.
  observations.sort(
    (a, b) =>
      compareText(a.templatePath, b.templatePath) ||
      a.documentIndex - b.documentIndex ||
      compareText(a.container, b.container),
  );
  for (const { status, successThreshold, ...location } of observations) {
    if (status === 'violation') {
      findings.push({
        ...location,
        code: 'invalid-probe-success-threshold',
        successThreshold,
        required: 1,
      });
    }
  }
  return { observations, findings, diagnostics: [], evidenceCeiling };
}
