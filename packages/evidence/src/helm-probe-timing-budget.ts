export type HelmProbeTimingCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmStartupProbeTimingStatus =
  'resolved' | 'absent' | 'unresolved-default' | 'malformed';
export type HelmStartupProbeTimingComparison =
  | 'reduced'
  | 'increased'
  | 'unchanged'
  | 'absent'
  | 'probe-added'
  | 'probe-removed'
  | 'unresolved-default'
  | 'malformed';
export type HelmStartupProbeTimingField =
  'failureThreshold' | 'periodSeconds' | 'initialDelaySeconds';

export interface HelmProbeTimingContainer {
  readonly name: string;
  readonly startupProbe?: unknown;
  readonly readinessProbe?: unknown;
  readonly livenessProbe?: unknown;
}

export interface HelmProbeTimingDocument {
  readonly documentIndex: number;
  readonly workload: {
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    readonly containers: readonly HelmProbeTimingContainer[];
  };
}

export interface HelmProbeTimingTemplate {
  readonly path: string;
  readonly documents: readonly HelmProbeTimingDocument[];
}

export interface HelmProbeTimingRender {
  readonly completeness: HelmProbeTimingCompleteness;
  readonly templates: readonly HelmProbeTimingTemplate[];
}

export interface HelmStartupProbeSideObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly status: HelmStartupProbeTimingStatus;
  readonly failureThreshold?: number;
  readonly periodSeconds?: number;
  readonly initialDelaySeconds?: number;
  readonly allowanceSeconds?: string;
  readonly missingDefaults?: readonly ('failureThreshold' | 'periodSeconds')[];
  readonly malformedFields?: readonly (HelmStartupProbeTimingField | 'probe')[];
}

export interface HelmProbeTimingWorkloadIdentity {
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmProbeTimingObservation {
  readonly workload: HelmProbeTimingWorkloadIdentity;
  readonly container: string;
  readonly before: HelmStartupProbeSideObservation;
  readonly after: HelmStartupProbeSideObservation;
  readonly comparison: HelmStartupProbeTimingComparison;
  readonly allowanceDeltaSeconds?: string;
  /** Nominal failureThreshold * periodSeconds allowance only; not an exact restart time or measured failure. */
  readonly nominalAllowanceOnly: true;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmProbeTimingReductionFinding {
  readonly code: 'startup-probe-allowance-reduced';
  readonly workload: HelmProbeTimingWorkloadIdentity;
  readonly container: string;
  readonly beforeSource: { readonly templatePath: string; readonly documentIndex: number };
  readonly afterSource: { readonly templatePath: string; readonly documentIndex: number };
  readonly beforeAllowanceSeconds: string;
  readonly afterAllowanceSeconds: string;
  readonly allowanceDeltaSeconds: string;
  readonly nominalAllowanceOnly: true;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmProbeTimingDiagnostic {
  readonly code: 'render-unavailable';
  readonly beforeCompleteness: HelmProbeTimingCompleteness;
  readonly afterCompleteness: HelmProbeTimingCompleteness;
  readonly evidenceLevel: 'static_tool';
}

interface ParsedEntry {
  readonly key: string;
  readonly workload: HelmProbeTimingWorkloadIdentity;
  readonly container: string;
  readonly observation: HelmStartupProbeSideObservation;
  readonly allowance?: bigint;
}

const LIMIT = 10000;
const COMPLETENESS_VALUES: readonly HelmProbeTimingCompleteness[] = [
  'complete',
  'incomplete',
  'failed',
];
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
const isNonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareEntries(
  a: Pick<ParsedEntry, 'workload' | 'container'>,
  b: Pick<ParsedEntry, 'workload' | 'container'>,
): number {
  return (
    compareText(a.workload.kind, b.workload.kind) ||
    compareText(a.workload.namespace ?? '', b.workload.namespace ?? '') ||
    compareText(a.workload.name, b.workload.name) ||
    compareText(a.container, b.container)
  );
}

function parseStartupProbe(
  templatePath: string,
  documentIndex: number,
  probe: unknown,
): { readonly observation: HelmStartupProbeSideObservation; readonly allowance?: bigint } {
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
  const malformedFields: HelmStartupProbeTimingField[] = [];
  const missingDefaults: ('failureThreshold' | 'periodSeconds')[] = [];

  let failureThreshold: number | undefined;
  if (record.failureThreshold === undefined) {
    missingDefaults.push('failureThreshold');
  } else if (isPositiveSafeInteger(record.failureThreshold)) {
    failureThreshold = record.failureThreshold;
  } else {
    malformedFields.push('failureThreshold');
  }

  let periodSeconds: number | undefined;
  if (record.periodSeconds === undefined) {
    missingDefaults.push('periodSeconds');
  } else if (isPositiveSafeInteger(record.periodSeconds)) {
    periodSeconds = record.periodSeconds;
  } else {
    malformedFields.push('periodSeconds');
  }

  let initialDelaySeconds: number | undefined;
  if (record.initialDelaySeconds !== undefined) {
    if (isNonNegativeSafeInteger(record.initialDelaySeconds)) {
      initialDelaySeconds = record.initialDelaySeconds;
    } else {
      malformedFields.push('initialDelaySeconds');
    }
  }

  missingDefaults.sort(compareText);
  malformedFields.sort(compareText);

  const base = {
    templatePath,
    documentIndex,
    ...(failureThreshold === undefined ? {} : { failureThreshold }),
    ...(periodSeconds === undefined ? {} : { periodSeconds }),
    ...(initialDelaySeconds === undefined ? {} : { initialDelaySeconds }),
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

  if (missingDefaults.length > 0) {
    return {
      observation: {
        ...base,
        status: 'unresolved-default',
        missingDefaults,
      },
    };
  }

  const allowance = BigInt(failureThreshold!) * BigInt(periodSeconds!);
  return {
    observation: {
      ...base,
      status: 'resolved',
      allowanceSeconds: allowance.toString(),
    },
    allowance,
  };
}

function validateAndCollect(render: HelmProbeTimingRender): Map<string, ParsedEntry> {
  if (
    !render ||
    !COMPLETENESS_VALUES.includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');

  let documentCount = 0;
  const documentKeys = new Set<string>();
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

        const identityKey = JSON.stringify([
          workload.kind,
          workload.namespace ?? null,
          workload.name,
          container.name,
        ]);
        if (entries.has(identityKey)) throw new Error('invalid normalized input');

        const parsed = parseStartupProbe(
          template.path,
          document.documentIndex,
          container.startupProbe,
        );
        entries.set(identityKey, {
          key: identityKey,
          workload: {
            kind: workload.kind,
            name: workload.name,
            ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
          },
          container: container.name,
          observation: parsed.observation,
          ...(parsed.allowance === undefined ? {} : { allowance: parsed.allowance }),
        });
      }
    }
  }

  return entries;
}

/**
 * Compares normalized startup probe timing budgets across retained workload containers.
 * Reports reductions in the nominal failureThreshold * periodSeconds allowance only;
 * this is not an exact restart time or a measured failure.
 */
export function compareHelmProbeTimingBudgets(input: {
  readonly before: HelmProbeTimingRender;
  readonly after: HelmProbeTimingRender;
}): {
  readonly observations: readonly HelmProbeTimingObservation[];
  readonly findings: readonly HelmProbeTimingReductionFinding[];
  readonly diagnostics: readonly HelmProbeTimingDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (!input || !input.before || !input.after) throw new Error('invalid normalized input');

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

  const retained: { before: ParsedEntry; after: ParsedEntry }[] = [];
  for (const [key, beforeEntry] of beforeEntries) {
    const afterEntry = afterEntries.get(key);
    if (afterEntry !== undefined) {
      retained.push({ before: beforeEntry, after: afterEntry });
    }
  }
  retained.sort((a, b) => compareEntries(a.before, b.before));

  const observations: HelmProbeTimingObservation[] = [];
  const findings: HelmProbeTimingReductionFinding[] = [];

  for (const { before, after } of retained) {
    const bStatus = before.observation.status;
    const aStatus = after.observation.status;

    let comparison: HelmStartupProbeTimingComparison;
    let allowanceDeltaSeconds: string | undefined;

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
      const delta = after.allowance! - before.allowance!;
      allowanceDeltaSeconds = delta.toString();
      comparison = delta < 0n ? 'reduced' : delta > 0n ? 'increased' : 'unchanged';
    }

    const observation: HelmProbeTimingObservation = {
      workload: before.workload,
      container: before.container,
      before: before.observation,
      after: after.observation,
      comparison,
      ...(allowanceDeltaSeconds === undefined ? {} : { allowanceDeltaSeconds }),
      nominalAllowanceOnly: true,
      evidenceLevel: 'static_tool',
    };
    observations.push(observation);

    if (comparison === 'reduced') {
      findings.push({
        code: 'startup-probe-allowance-reduced',
        workload: before.workload,
        container: before.container,
        beforeSource: {
          templatePath: before.observation.templatePath,
          documentIndex: before.observation.documentIndex,
        },
        afterSource: {
          templatePath: after.observation.templatePath,
          documentIndex: after.observation.documentIndex,
        },
        beforeAllowanceSeconds: before.observation.allowanceSeconds!,
        afterAllowanceSeconds: after.observation.allowanceSeconds!,
        allowanceDeltaSeconds: allowanceDeltaSeconds!,
        nominalAllowanceOnly: true,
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
