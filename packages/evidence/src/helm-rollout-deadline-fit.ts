export type HelmRolloutDeadlineCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmRolloutDeadlineField = 'progressDeadlineSeconds' | 'minReadySeconds';
export type HelmRolloutDeadlineSideStatus = 'valid' | 'invalid' | 'omitted-default' | 'malformed';
export type HelmRolloutDeadlineComparison =
  'valid' | 'regressed' | 'repaired' | 'unchanged-invalid' | 'omitted-default' | 'malformed';
export type HelmRolloutDeadlineRevision = 'before' | 'after';

export interface HelmRolloutDeadlineDocument {
  readonly documentIndex: number;
  readonly resource: {
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    readonly progressDeadlineSeconds?: unknown;
    readonly minReadySeconds?: unknown;
  };
}

export interface HelmRolloutDeadlineTemplate {
  readonly path: string;
  readonly documents: readonly HelmRolloutDeadlineDocument[];
}

export interface HelmRolloutDeadlineRender {
  readonly completeness: HelmRolloutDeadlineCompleteness;
  readonly templates: readonly HelmRolloutDeadlineTemplate[];
}

export interface HelmRolloutDeadlineSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmRolloutDeadlineIdentity {
  readonly kind: 'Deployment';
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmRolloutDeadlineSideObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly status: HelmRolloutDeadlineSideStatus;
  readonly progressDeadlineSeconds?: number;
  readonly minReadySeconds?: number;
  readonly marginSeconds?: string;
  readonly omittedFields?: readonly HelmRolloutDeadlineField[];
  readonly malformedFields?: readonly HelmRolloutDeadlineField[];
}

export interface HelmRolloutDeadlineObservation {
  readonly deployment: HelmRolloutDeadlineIdentity;
  readonly before: HelmRolloutDeadlineSideObservation;
  readonly after: HelmRolloutDeadlineSideObservation;
  readonly comparison: HelmRolloutDeadlineComparison;
  readonly evidenceLevel: 'static_tool';
  readonly staticConfigOnly: true;
}

export interface HelmRolloutDeadlineFinding {
  readonly code: 'rollout-deadline-not-above-min-ready';
  readonly deployment: HelmRolloutDeadlineIdentity;
  readonly affectedRevision: 'after';
  readonly beforeSource: HelmRolloutDeadlineSource;
  readonly afterSource: HelmRolloutDeadlineSource;
  readonly beforeValues: {
    readonly progressDeadlineSeconds: number;
    readonly minReadySeconds: number;
    readonly marginSeconds: string;
  };
  readonly afterValues: {
    readonly progressDeadlineSeconds: number;
    readonly minReadySeconds: number;
    readonly marginSeconds: string;
  };
  readonly evidenceLevel: 'static_tool';
  readonly staticConfigOnly: true;
}

export type HelmRolloutDeadlineDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly beforeCompleteness: HelmRolloutDeadlineCompleteness;
      readonly afterCompleteness: HelmRolloutDeadlineCompleteness;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'duplicate-identity';
      readonly revision: HelmRolloutDeadlineRevision;
      readonly deployment: HelmRolloutDeadlineIdentity;
      readonly sources: readonly HelmRolloutDeadlineSource[];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'omitted-default';
      readonly deployment: HelmRolloutDeadlineIdentity;
      readonly beforeOmittedFields: readonly HelmRolloutDeadlineField[];
      readonly afterOmittedFields: readonly HelmRolloutDeadlineField[];
      readonly beforeSource: HelmRolloutDeadlineSource;
      readonly afterSource: HelmRolloutDeadlineSource;
      readonly evidenceLevel: 'static_tool';
    };

interface ParsedDeployment {
  readonly key: string;
  readonly deployment: HelmRolloutDeadlineIdentity;
  readonly observation: HelmRolloutDeadlineSideObservation;
  readonly source: HelmRolloutDeadlineSource;
}

interface CollectedRender {
  readonly unique: Map<string, ParsedDeployment>;
  readonly duplicates: Map<string, ParsedDeployment[]>;
}

const LIMIT = 10000;
const COMPLETENESS_VALUES: readonly HelmRolloutDeadlineCompleteness[] = [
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

function compareIdentities(a: HelmRolloutDeadlineIdentity, b: HelmRolloutDeadlineIdentity): number {
  return compareText(a.namespace ?? '', b.namespace ?? '') || compareText(a.name, b.name);
}

function compareSources(a: HelmRolloutDeadlineSource, b: HelmRolloutDeadlineSource): number {
  return compareText(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;
}

function parseDeploymentFields(
  templatePath: string,
  documentIndex: number,
  progressDeadlineSecondsRaw: unknown,
  minReadySecondsRaw: unknown,
): HelmRolloutDeadlineSideObservation {
  const omittedFields: HelmRolloutDeadlineField[] = [];
  const malformedFields: HelmRolloutDeadlineField[] = [];

  let progressDeadlineSeconds: number | undefined;
  if (progressDeadlineSecondsRaw === undefined) {
    omittedFields.push('progressDeadlineSeconds');
  } else if (isPositiveSafeInteger(progressDeadlineSecondsRaw)) {
    progressDeadlineSeconds = progressDeadlineSecondsRaw;
  } else {
    malformedFields.push('progressDeadlineSeconds');
  }

  let minReadySeconds: number | undefined;
  if (minReadySecondsRaw === undefined) {
    omittedFields.push('minReadySeconds');
  } else if (isNonNegativeSafeInteger(minReadySecondsRaw)) {
    minReadySeconds = minReadySecondsRaw;
  } else {
    malformedFields.push('minReadySeconds');
  }

  omittedFields.sort(compareText);
  malformedFields.sort(compareText);

  const base = {
    templatePath,
    documentIndex,
    ...(progressDeadlineSeconds === undefined ? {} : { progressDeadlineSeconds }),
    ...(minReadySeconds === undefined ? {} : { minReadySeconds }),
  };

  if (malformedFields.length > 0) {
    return {
      ...base,
      status: 'malformed',
      malformedFields,
    };
  }

  if (omittedFields.length > 0) {
    return {
      ...base,
      status: 'omitted-default',
      omittedFields,
    };
  }

  const margin = BigInt(progressDeadlineSeconds!) - BigInt(minReadySeconds!);
  return {
    ...base,
    status: margin > 0n ? 'valid' : 'invalid',
    marginSeconds: margin.toString(),
  };
}

function validateAndCollect(render: HelmRolloutDeadlineRender): CollectedRender {
  if (
    !render ||
    !COMPLETENESS_VALUES.includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');

  let documentCount = 0;
  const documentKeys = new Set<string>();
  const grouped = new Map<string, ParsedDeployment[]>();

  for (const template of render.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents))
      throw new Error('invalid normalized input');
    documentCount += template.documents.length;
    if (documentCount > LIMIT) throw new Error('invalid normalized input');

    for (const document of template.documents) {
      const resource = document?.resource;
      if (
        !Number.isSafeInteger(document?.documentIndex) ||
        document.documentIndex < 0 ||
        !resource ||
        !identifier(resource.kind) ||
        !identifier(resource.name) ||
        (resource.namespace !== undefined && !identifier(resource.namespace))
      )
        throw new Error('invalid normalized input');

      const docKey = JSON.stringify([template.path, document.documentIndex]);
      if (documentKeys.has(docKey)) throw new Error('invalid normalized input');
      documentKeys.add(docKey);

      if (resource.kind !== 'Deployment') continue;

      const identityKey = JSON.stringify([resource.namespace ?? null, resource.name]);
      const source: HelmRolloutDeadlineSource = {
        templatePath: template.path,
        documentIndex: document.documentIndex,
      };
      const entry: ParsedDeployment = {
        key: identityKey,
        deployment: {
          kind: 'Deployment',
          name: resource.name,
          ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
        },
        observation: parseDeploymentFields(
          template.path,
          document.documentIndex,
          resource.progressDeadlineSeconds,
          resource.minReadySeconds,
        ),
        source,
      };

      const existing = grouped.get(identityKey);
      if (existing) {
        existing.push(entry);
      } else {
        grouped.set(identityKey, [entry]);
      }
    }
  }

  const unique = new Map<string, ParsedDeployment>();
  const duplicates = new Map<string, ParsedDeployment[]>();
  for (const [key, list] of grouped) {
    if (list.length === 1) {
      unique.set(key, list[0]!);
    } else {
      duplicates.set(key, list);
    }
  }

  return { unique, duplicates };
}

/**
 * Compares normalized Deployment progressDeadlineSeconds and minReadySeconds
 * across retained Deployments in two complete Helm renders. Reports cases where
 * a previously valid explicit deadline becomes less than or equal to the explicit
 * minimum ready time. Performs static configuration comparison only; it does not
 * simulate rollouts or call any cluster API.
 */
export function compareHelmRolloutDeadlineFit(input: {
  readonly before: HelmRolloutDeadlineRender;
  readonly after: HelmRolloutDeadlineRender;
}): {
  readonly observations: readonly HelmRolloutDeadlineObservation[];
  readonly findings: readonly HelmRolloutDeadlineFinding[];
  readonly diagnostics: readonly HelmRolloutDeadlineDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (!input || !input.before || !input.after) throw new Error('invalid normalized input');

  const beforeCollected = validateAndCollect(input.before);
  const afterCollected = validateAndCollect(input.after);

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

  const diagnostics: HelmRolloutDeadlineDiagnostic[] = [];
  for (const [revision, duplicates] of [
    ['before', beforeCollected.duplicates],
    ['after', afterCollected.duplicates],
  ] as const) {
    const ordered = [...duplicates.values()].sort((a, b) =>
      compareIdentities(a[0]!.deployment, b[0]!.deployment),
    );
    for (const entries of ordered) {
      diagnostics.push({
        code: 'duplicate-identity',
        revision,
        deployment: entries[0]!.deployment,
        sources: entries.map((entry) => entry.source).sort(compareSources),
        evidenceLevel: 'static_tool',
      });
    }
  }

  const retained: { before: ParsedDeployment; after: ParsedDeployment }[] = [];
  for (const [key, beforeEntry] of beforeCollected.unique) {
    if (afterCollected.duplicates.has(key)) continue;
    const afterEntry = afterCollected.unique.get(key);
    if (afterEntry !== undefined) {
      retained.push({ before: beforeEntry, after: afterEntry });
    }
  }
  retained.sort((a, b) => compareIdentities(a.before.deployment, b.before.deployment));

  const observations: HelmRolloutDeadlineObservation[] = [];
  const findings: HelmRolloutDeadlineFinding[] = [];

  for (const { before, after } of retained) {
    const bStatus = before.observation.status;
    const aStatus = after.observation.status;

    let comparison: HelmRolloutDeadlineComparison;
    if (bStatus === 'malformed' || aStatus === 'malformed') {
      comparison = 'malformed';
    } else if (bStatus === 'omitted-default' || aStatus === 'omitted-default') {
      comparison = 'omitted-default';
    } else if (bStatus === 'valid' && aStatus === 'invalid') {
      comparison = 'regressed';
    } else if (bStatus === 'invalid' && aStatus === 'valid') {
      comparison = 'repaired';
    } else if (bStatus === 'invalid' && aStatus === 'invalid') {
      comparison = 'unchanged-invalid';
    } else {
      comparison = 'valid';
    }

    observations.push({
      deployment: before.deployment,
      before: before.observation,
      after: after.observation,
      comparison,
      evidenceLevel: 'static_tool',
      staticConfigOnly: true,
    });

    if (comparison === 'omitted-default') {
      diagnostics.push({
        code: 'omitted-default',
        deployment: before.deployment,
        beforeOmittedFields: before.observation.omittedFields ?? [],
        afterOmittedFields: after.observation.omittedFields ?? [],
        beforeSource: before.source,
        afterSource: after.source,
        evidenceLevel: 'static_tool',
      });
    }

    if (comparison === 'regressed') {
      findings.push({
        code: 'rollout-deadline-not-above-min-ready',
        deployment: before.deployment,
        affectedRevision: 'after',
        beforeSource: before.source,
        afterSource: after.source,
        beforeValues: {
          progressDeadlineSeconds: before.observation.progressDeadlineSeconds!,
          minReadySeconds: before.observation.minReadySeconds!,
          marginSeconds: before.observation.marginSeconds!,
        },
        afterValues: {
          progressDeadlineSeconds: after.observation.progressDeadlineSeconds!,
          minReadySeconds: after.observation.minReadySeconds!,
          marginSeconds: after.observation.marginSeconds!,
        },
        evidenceLevel: 'static_tool',
        staticConfigOnly: true,
      });
    }
  }

  return {
    observations,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
