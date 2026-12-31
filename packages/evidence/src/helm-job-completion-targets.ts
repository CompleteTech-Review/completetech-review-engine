export const HELM_JOB_COMPLETION_TARGET_LIMITS = {
  maxTemplates: 10_000,
  maxDocuments: 10_000,
} as const;

export type HelmJobRenderCompleteness = 'complete' | 'incomplete' | 'failed';

export type HelmJobCompletionStatus =
  'stalled' | 'suspended' | 'active' | 'no-target' | 'uncertain';

export type HelmJobCompletionReason =
  | 'zero-parallelism'
  | 'explicitly-suspended'
  | 'positive-parallelism'
  | 'zero-completion-target'
  | 'unsupported-completion-mode'
  | 'missing-effective-count'
  | 'missing-suspend-state';

export interface HelmJobCompletionTargetDocument {
  readonly documentIndex: number;
  readonly apiVersion: 'batch/v1';
  readonly kind: 'Job';
  readonly name: string;
  /** Omitted means the rendered manifest did not declare a namespace. */
  readonly namespace?: string;
  /** Declared spec.completionMode. Omitted defaults to NonIndexed. */
  readonly completionMode?: string;
  /** Effective declared spec.completions count, if present. */
  readonly completions?: number;
  /** Effective declared spec.parallelism count, if present. */
  readonly parallelism?: number;
  /** Explicit spec.suspend value, if present. */
  readonly suspend?: boolean;
}

export interface HelmJobCompletionTargetTemplate {
  readonly path: string;
  readonly documents: readonly HelmJobCompletionTargetDocument[];
}

export interface HelmJobCompletionTargetsInput {
  readonly completeness: HelmJobRenderCompleteness;
  readonly templates: readonly HelmJobCompletionTargetTemplate[];
}

export interface HelmJobCompletionObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly namespace?: string;
  readonly job: string;
  readonly apiVersion: 'batch/v1';
  readonly kind: 'Job';
  readonly completionMode?: string;
  readonly completions?: number;
  readonly parallelism?: number;
  readonly suspend?: boolean;
  readonly status: HelmJobCompletionStatus;
  readonly reason: HelmJobCompletionReason;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmJobCompletionDiagnostic {
  readonly code: 'render-unavailable';
  readonly completeness: 'incomplete' | 'failed';
  readonly evidenceLevel: 'static_tool';
}

export interface HelmJobCompletionTargetsResult {
  readonly completeness: HelmJobRenderCompleteness;
  readonly status: 'complete' | 'inconclusive';
  readonly observations: readonly HelmJobCompletionObservation[];
  readonly findings: readonly HelmJobCompletionObservation[];
  readonly suspended: readonly HelmJobCompletionObservation[];
  readonly uncertain: readonly HelmJobCompletionObservation[];
  readonly diagnostics: readonly HelmJobCompletionDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const INVALID_INPUT = 'invalid normalized input';

const fail = (): never => {
  throw new Error(INVALID_INPUT);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const isNonNegativeSafeInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareObservations = (
  a: HelmJobCompletionObservation,
  b: HelmJobCompletionObservation,
): number =>
  compareStrings(a.namespace ?? '', b.namespace ?? '') ||
  compareStrings(a.job, b.job) ||
  compareStrings(a.templatePath, b.templatePath) ||
  a.documentIndex - b.documentIndex;

function classifyJob(document: HelmJobCompletionTargetDocument): {
  status: HelmJobCompletionStatus;
  reason: HelmJobCompletionReason;
} {
  if (document.completionMode !== undefined && document.completionMode !== 'NonIndexed') {
    return { status: 'uncertain', reason: 'unsupported-completion-mode' };
  }
  if (document.completions === undefined || document.parallelism === undefined) {
    return { status: 'uncertain', reason: 'missing-effective-count' };
  }
  if (document.completions === 0) {
    return { status: 'no-target', reason: 'zero-completion-target' };
  }
  if (document.suspend === true) {
    return { status: 'suspended', reason: 'explicitly-suspended' };
  }
  if (document.parallelism > 0) {
    return { status: 'active', reason: 'positive-parallelism' };
  }
  if (document.suspend === false) {
    return { status: 'stalled', reason: 'zero-parallelism' };
  }
  return { status: 'uncertain', reason: 'missing-suspend-state' };
}

/**
 * Checks normalized Kubernetes `batch/v1` Job manifests for ordinary fixed-count
 * completion targets that cannot progress under the declared static configuration.
 *
 * Operates strictly offline: does not schedule workloads, read cluster state,
 * or assert deployment failure.
 */
export function checkHelmJobCompletionTargets(
  input: HelmJobCompletionTargetsInput,
): HelmJobCompletionTargetsResult {
  if (
    !isRecord(input) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness as string) ||
    !Array.isArray(input.templates) ||
    input.templates.length > HELM_JOB_COMPLETION_TARGET_LIMITS.maxTemplates
  ) {
    fail();
  }

  let documentCount = 0;
  const seenSources = new Set<string>();
  const seenJobs = new Set<string>();
  const entries: { templatePath: string; document: HelmJobCompletionTargetDocument }[] = [];

  for (const template of input.templates) {
    if (!isRecord(template) || !pathValid(template.path) || !Array.isArray(template.documents)) {
      fail();
    }
    documentCount += template.documents.length;
    if (documentCount > HELM_JOB_COMPLETION_TARGET_LIMITS.maxDocuments) {
      fail();
    }

    for (const document of template.documents) {
      if (
        !isRecord(document) ||
        !isNonNegativeSafeInteger(document.documentIndex) ||
        document.apiVersion !== 'batch/v1' ||
        document.kind !== 'Job' ||
        !identifier(document.name) ||
        (document.namespace !== undefined && !identifier(document.namespace)) ||
        (document.completionMode !== undefined && !identifier(document.completionMode)) ||
        (document.completions !== undefined && !isNonNegativeSafeInteger(document.completions)) ||
        (document.parallelism !== undefined && !isNonNegativeSafeInteger(document.parallelism)) ||
        (document.suspend !== undefined && typeof document.suspend !== 'boolean')
      ) {
        fail();
      }

      const sourceKey = JSON.stringify([template.path, document.documentIndex]);
      if (seenSources.has(sourceKey)) fail();
      seenSources.add(sourceKey);

      const jobKey = JSON.stringify([document.namespace ?? null, document.name]);
      if (seenJobs.has(jobKey)) fail();
      seenJobs.add(jobKey);

      entries.push({
        templatePath: template.path,
        document: {
          documentIndex: document.documentIndex,
          apiVersion: 'batch/v1',
          kind: 'Job',
          name: document.name,
          ...(document.namespace === undefined ? {} : { namespace: document.namespace }),
          ...(document.completionMode === undefined
            ? {}
            : { completionMode: document.completionMode }),
          ...(document.completions === undefined ? {} : { completions: document.completions }),
          ...(document.parallelism === undefined ? {} : { parallelism: document.parallelism }),
          ...(document.suspend === undefined ? {} : { suspend: document.suspend }),
        },
      });
    }
  }

  if (input.completeness !== 'complete') {
    return {
      completeness: input.completeness,
      status: 'inconclusive',
      observations: [],
      findings: [],
      suspended: [],
      uncertain: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          completeness: input.completeness,
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    };
  }

  const observations: HelmJobCompletionObservation[] = [];
  const findings: HelmJobCompletionObservation[] = [];
  const suspended: HelmJobCompletionObservation[] = [];
  const uncertain: HelmJobCompletionObservation[] = [];

  for (const { templatePath, document } of entries) {
    const { status, reason } = classifyJob(document);
    const observation: HelmJobCompletionObservation = {
      templatePath,
      documentIndex: document.documentIndex,
      ...(document.namespace === undefined ? {} : { namespace: document.namespace }),
      job: document.name,
      apiVersion: document.apiVersion,
      kind: document.kind,
      ...(document.completionMode === undefined ? {} : { completionMode: document.completionMode }),
      ...(document.completions === undefined ? {} : { completions: document.completions }),
      ...(document.parallelism === undefined ? {} : { parallelism: document.parallelism }),
      ...(document.suspend === undefined ? {} : { suspend: document.suspend }),
      status,
      reason,
      evidenceLevel: 'static_tool',
    };

    observations.push(observation);
    if (status === 'stalled') findings.push(observation);
    else if (status === 'suspended') suspended.push(observation);
    else if (status === 'uncertain') uncertain.push(observation);
  }

  observations.sort(compareObservations);
  findings.sort(compareObservations);
  suspended.sort(compareObservations);
  uncertain.sort(compareObservations);

  return {
    completeness: input.completeness,
    status: 'complete',
    observations,
    findings,
    suspended,
    uncertain,
    diagnostics: [],
    evidenceCeiling: 'static_tool',
  };
}
