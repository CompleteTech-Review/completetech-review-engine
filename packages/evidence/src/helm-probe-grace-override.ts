export type HelmProbeGraceCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmProbeGraceProbeKind = 'livenessProbe' | 'startupProbe';
export type HelmProbeGraceValueSource = 'probe' | 'pod' | 'default';
export type HelmProbeGraceSideStatus = 'resolved' | 'absent' | 'unresolved-default' | 'malformed';
export type HelmProbeGraceComparison =
  | 'reduced'
  | 'increased'
  | 'unchanged'
  | 'absent'
  | 'probe-added'
  | 'probe-removed'
  | 'unresolved-default'
  | 'malformed';
export type HelmProbeGraceMalformedField =
  'probe' | 'probe.terminationGracePeriodSeconds' | 'pod.terminationGracePeriodSeconds';
export type HelmProbeGraceResponsibleField =
  'probe.terminationGracePeriodSeconds' | 'pod.terminationGracePeriodSeconds' | 'both';

export interface HelmProbeGraceContainer {
  readonly name: string;
  readonly livenessProbe?: unknown;
  readonly startupProbe?: unknown;
  /** Accepted on normalized input so callers can pass full containers; excluded from comparison. */
  readonly readinessProbe?: unknown;
}

export interface HelmProbeGraceDocument {
  readonly documentIndex: number;
  readonly workload: {
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    readonly terminationGracePeriodSeconds?: unknown;
    readonly containers: readonly HelmProbeGraceContainer[];
  };
}

export interface HelmProbeGraceTemplate {
  readonly path: string;
  readonly documents: readonly HelmProbeGraceDocument[];
}

export interface HelmProbeGraceRender {
  readonly completeness: HelmProbeGraceCompleteness;
  readonly templates: readonly HelmProbeGraceTemplate[];
}

export interface HelmProbeGraceWorkloadIdentity {
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmProbeGraceSideObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly status: HelmProbeGraceSideStatus;
  readonly source?: HelmProbeGraceValueSource;
  readonly probeSeconds?: number;
  readonly podSeconds?: number;
  readonly effectiveSeconds?: string;
  readonly missingDefaults?: readonly 'terminationGracePeriodSeconds'[];
  readonly malformedFields?: readonly HelmProbeGraceMalformedField[];
}

export interface HelmProbeGraceObservation {
  readonly workload: HelmProbeGraceWorkloadIdentity;
  readonly container: string;
  readonly probeKind: HelmProbeGraceProbeKind;
  readonly before: HelmProbeGraceSideObservation;
  readonly after: HelmProbeGraceSideObservation;
  readonly comparison: HelmProbeGraceComparison;
  readonly effectiveDeltaSeconds?: string;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmProbeGraceReductionFinding {
  readonly code: 'probe-termination-grace-reduced';
  readonly workload: HelmProbeGraceWorkloadIdentity;
  readonly container: string;
  readonly probeKind: HelmProbeGraceProbeKind;
  readonly beforeSource: { readonly templatePath: string; readonly documentIndex: number };
  readonly afterSource: { readonly templatePath: string; readonly documentIndex: number };
  readonly beforeEffectiveSeconds: string;
  readonly afterEffectiveSeconds: string;
  readonly effectiveDeltaSeconds: string;
  readonly beforeValueSource: HelmProbeGraceValueSource;
  readonly afterValueSource: HelmProbeGraceValueSource;
  readonly responsibleField: HelmProbeGraceResponsibleField;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmProbeGraceDiagnostic {
  readonly code: 'render-unavailable';
  readonly beforeCompleteness: HelmProbeGraceCompleteness;
  readonly afterCompleteness: HelmProbeGraceCompleteness;
  readonly evidenceLevel: 'static_tool';
}

interface ParsedEntry {
  readonly key: string;
  readonly workload: HelmProbeGraceWorkloadIdentity;
  readonly container: string;
  readonly probeKind: HelmProbeGraceProbeKind;
  readonly observation: HelmProbeGraceSideObservation;
  readonly effective?: bigint;
}

const LIMIT = 10_000;
const COMPLETENESS_VALUES: readonly HelmProbeGraceCompleteness[] = [
  'complete',
  'incomplete',
  'failed',
];
const PROBE_KINDS: readonly HelmProbeGraceProbeKind[] = ['livenessProbe', 'startupProbe'];
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const isNonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareEntries(
  a: Pick<ParsedEntry, 'workload' | 'container' | 'probeKind'>,
  b: Pick<ParsedEntry, 'workload' | 'container' | 'probeKind'>,
): number {
  return (
    compareText(a.workload.kind, b.workload.kind) ||
    compareText(a.workload.namespace ?? '', b.workload.namespace ?? '') ||
    compareText(a.workload.name, b.workload.name) ||
    compareText(a.container, b.container) ||
    compareText(a.probeKind, b.probeKind)
  );
}

function parseProbeGrace(
  templatePath: string,
  documentIndex: number,
  probe: unknown,
  podValue: unknown,
  defaultSeconds: number | undefined,
): { readonly observation: HelmProbeGraceSideObservation; readonly effective?: bigint } {
  if (probe === undefined) {
    return { observation: { templatePath, documentIndex, status: 'absent' } };
  }

  if (probe === null || typeof probe !== 'object' || Array.isArray(probe)) {
    return {
      observation: {
        templatePath,
        documentIndex,
        status: 'malformed',
        malformedFields: ['probe'],
      },
    };
  }

  const record = probe as Record<string, unknown>;
  const malformedFields: HelmProbeGraceMalformedField[] = [];

  let probeSeconds: number | undefined;
  if (record.terminationGracePeriodSeconds !== undefined) {
    if (isNonNegativeSafeInteger(record.terminationGracePeriodSeconds)) {
      probeSeconds = record.terminationGracePeriodSeconds;
    } else {
      malformedFields.push('probe.terminationGracePeriodSeconds');
    }
  }

  let podSeconds: number | undefined;
  if (podValue !== undefined) {
    if (isNonNegativeSafeInteger(podValue)) {
      podSeconds = podValue;
    } else {
      malformedFields.push('pod.terminationGracePeriodSeconds');
    }
  }

  malformedFields.sort(compareText);

  const base = {
    templatePath,
    documentIndex,
    ...(probeSeconds === undefined ? {} : { probeSeconds }),
    ...(podSeconds === undefined ? {} : { podSeconds }),
  };

  if (malformedFields.length > 0) {
    return {
      observation: {
        ...base,
        status: 'malformed',
        malformedFields,
      },
    };
  }

  if (probeSeconds !== undefined) {
    const effective = BigInt(probeSeconds);
    return {
      observation: {
        ...base,
        status: 'resolved',
        source: 'probe',
        effectiveSeconds: effective.toString(),
      },
      effective,
    };
  }

  if (podSeconds !== undefined) {
    const effective = BigInt(podSeconds);
    return {
      observation: {
        ...base,
        status: 'resolved',
        source: 'pod',
        effectiveSeconds: effective.toString(),
      },
      effective,
    };
  }

  if (defaultSeconds !== undefined) {
    const effective = BigInt(defaultSeconds);
    return {
      observation: {
        ...base,
        status: 'resolved',
        source: 'default',
        effectiveSeconds: effective.toString(),
      },
      effective,
    };
  }

  return {
    observation: {
      ...base,
      status: 'unresolved-default',
      missingDefaults: ['terminationGracePeriodSeconds'],
    },
  };
}

function validateAndCollect(
  render: HelmProbeGraceRender,
  defaultSeconds: number | undefined,
): Map<string, ParsedEntry> {
  if (
    !render ||
    !COMPLETENESS_VALUES.includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');

  let documentCount = 0;
  const documentKeys = new Set<string>();
  const containerKeys = new Set<string>();
  const entries = new Map<string, ParsedEntry>();

  for (const template of render.templates) {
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

      const docKey = JSON.stringify([template.path, document.documentIndex]);
      if (documentKeys.has(docKey)) throw new Error('invalid normalized input');
      documentKeys.add(docKey);

      const containerNames = new Set<string>();
      for (const container of workload.containers) {
        if (!container || !identifier(container.name) || containerNames.has(container.name))
          throw new Error('invalid normalized input');
        containerNames.add(container.name);

        const containerIdentityKey = JSON.stringify([
          workload.kind,
          workload.namespace ?? null,
          workload.name,
          container.name,
        ]);
        if (containerKeys.has(containerIdentityKey)) throw new Error('invalid normalized input');
        containerKeys.add(containerIdentityKey);

        const workloadIdentity: HelmProbeGraceWorkloadIdentity = {
          kind: workload.kind,
          name: workload.name,
          ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
        };

        for (const probeKind of PROBE_KINDS) {
          const parsed = parseProbeGrace(
            template.path,
            document.documentIndex,
            container[probeKind],
            workload.terminationGracePeriodSeconds,
            defaultSeconds,
          );
          const key = JSON.stringify([
            workload.kind,
            workload.namespace ?? null,
            workload.name,
            container.name,
            probeKind,
          ]);
          entries.set(key, {
            key,
            workload: workloadIdentity,
            container: container.name,
            probeKind,
            observation: parsed.observation,
            ...(parsed.effective === undefined ? {} : { effective: parsed.effective }),
          });
        }
      }
    }
  }

  return entries;
}

function determineResponsibleField(
  before: HelmProbeGraceSideObservation,
  after: HelmProbeGraceSideObservation,
): HelmProbeGraceResponsibleField {
  const bSource = before.source!;
  const aSource = after.source!;

  if (bSource === 'probe' && aSource === 'pod') {
    if (
      before.podSeconds !== undefined &&
      after.podSeconds !== undefined &&
      after.podSeconds < before.podSeconds
    ) {
      return 'both';
    }
    return 'probe.terminationGracePeriodSeconds';
  }
  if (aSource === 'probe' || bSource === 'probe') {
    return 'probe.terminationGracePeriodSeconds';
  }
  return 'pod.terminationGracePeriodSeconds';
}

/**
 * Compares effective termination grace periods for failed liveness and startup probes
 * across retained workload containers in two caller-normalized Helm renders.
 * Resolves explicit probe overrides before falling back to pod values or an optional
 * caller-supplied default, without imposing a minimum duration.
 */
export function compareHelmProbeGraceOverrides(input: {
  readonly before: HelmProbeGraceRender;
  readonly after: HelmProbeGraceRender;
  readonly defaultTerminationGracePeriodSeconds?: unknown;
}): {
  readonly observations: readonly HelmProbeGraceObservation[];
  readonly findings: readonly HelmProbeGraceReductionFinding[];
  readonly diagnostics: readonly HelmProbeGraceDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (!input || !input.before || !input.after) throw new Error('invalid normalized input');

  let defaultSeconds: number | undefined;
  if (input.defaultTerminationGracePeriodSeconds !== undefined) {
    if (!isNonNegativeSafeInteger(input.defaultTerminationGracePeriodSeconds)) {
      throw new Error('invalid normalized input');
    }
    defaultSeconds = input.defaultTerminationGracePeriodSeconds;
  }

  const beforeEntries = validateAndCollect(input.before, defaultSeconds);
  const afterEntries = validateAndCollect(input.after, defaultSeconds);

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

  const retained: { before: ParsedEntry; after: ParsedEntry }[] = [];
  for (const [key, beforeEntry] of beforeEntries) {
    const afterEntry = afterEntries.get(key);
    if (afterEntry !== undefined) {
      retained.push({ before: beforeEntry, after: afterEntry });
    }
  }
  retained.sort((a, b) => compareEntries(a.before, b.before));

  const observations: HelmProbeGraceObservation[] = [];
  const findings: HelmProbeGraceReductionFinding[] = [];

  for (const { before, after } of retained) {
    const bStatus = before.observation.status;
    const aStatus = after.observation.status;

    let comparison: HelmProbeGraceComparison;
    let effectiveDeltaSeconds: string | undefined;

    if (bStatus === 'malformed' || aStatus === 'malformed') {
      comparison = 'malformed';
    } else if (bStatus === 'unresolved-default' || aStatus === 'unresolved-default') {
      comparison = 'unresolved-default';
    } else if (bStatus === 'absent' && aStatus === 'absent') {
      comparison = 'absent';
    } else if (bStatus === 'absent' && aStatus === 'resolved') {
      comparison = 'probe-added';
    } else if (bStatus === 'resolved' && aStatus === 'absent') {
      comparison = 'probe-removed';
    } else {
      const delta = after.effective! - before.effective!;
      effectiveDeltaSeconds = delta.toString();
      comparison = delta < 0n ? 'reduced' : delta > 0n ? 'increased' : 'unchanged';
    }

    const observation: HelmProbeGraceObservation = {
      workload: before.workload,
      container: before.container,
      probeKind: before.probeKind,
      before: before.observation,
      after: after.observation,
      comparison,
      ...(effectiveDeltaSeconds === undefined ? {} : { effectiveDeltaSeconds }),
      evidenceLevel: 'static_tool',
    };
    observations.push(observation);

    if (comparison === 'reduced') {
      findings.push({
        code: 'probe-termination-grace-reduced',
        workload: before.workload,
        container: before.container,
        probeKind: before.probeKind,
        beforeSource: {
          templatePath: before.observation.templatePath,
          documentIndex: before.observation.documentIndex,
        },
        afterSource: {
          templatePath: after.observation.templatePath,
          documentIndex: after.observation.documentIndex,
        },
        beforeEffectiveSeconds: before.observation.effectiveSeconds!,
        afterEffectiveSeconds: after.observation.effectiveSeconds!,
        effectiveDeltaSeconds: effectiveDeltaSeconds!,
        beforeValueSource: before.observation.source!,
        afterValueSource: after.observation.source!,
        responsibleField: determineResponsibleField(before.observation, after.observation),
        evidenceLevel: 'static_tool',
      });
    }
  }

  return {
    observations,
    findings,
    diagnostics: [],
    evidenceCeiling: 'static_tool',
  };
}
