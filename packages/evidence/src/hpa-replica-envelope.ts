/** Offline comparison of explicit HPA replica bounds across revisions. */
export const HPA_REPLICA_ENVELOPE_VERSION = '1.0.0';

const MAX_CHANGES = 100;
const MAX_FILE_LENGTH = 1024;
const MAX_INT32 = 2147483647;
const SHA_PATTERN = /^[a-f0-9]{40}$/;

export interface HpaManifestChange {
  readonly file: string;
  readonly line?: number;
  readonly manifest: unknown;
}

export interface HpaRevisionSnapshot {
  readonly sha: string;
  readonly changes: readonly HpaManifestChange[];
}

export interface CompareHpaReplicaEnvelopeInput {
  readonly base: HpaRevisionSnapshot;
  readonly head: HpaRevisionSnapshot;
}

export type HpaReplicaEnvelopeCode =
  'max-lowered' | 'min-raised' | 'target-changed' | 'inconclusive';

export type HpaReplicaEnvelopeReason =
  | 'missing-identity'
  | 'duplicate-object'
  | 'invalid-target'
  | 'inverted-bounds'
  | 'min-omitted'
  | 'invalid-min'
  | 'max-omitted'
  | 'invalid-max';

export interface HpaReplicaEnvelopeObservation {
  readonly code: HpaReplicaEnvelopeCode;
  readonly reason?: HpaReplicaEnvelopeReason;
  readonly field?: 'minReplicas' | 'maxReplicas';
  readonly namespace?: string;
  readonly name?: string;
  readonly file: string;
  readonly line?: number;
  readonly baseSha: string;
  readonly headSha: string;
  readonly before?: number;
  readonly after?: number;
  readonly evidenceLevel: 'model_inferred';
  readonly explanation: string;
}

interface ScaleTarget {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
}

type BoundCheck =
  | { readonly kind: 'valid'; readonly value: number }
  | { readonly kind: 'omitted' }
  | { readonly kind: 'invalid' };

interface ParsedHpaEntry {
  readonly namespace: string;
  readonly name: string;
  readonly file: string;
  readonly line?: number;
  readonly target: ScaleTarget | null;
  readonly min: BoundCheck;
  readonly max: BoundCheck;
}

const EXPLANATIONS = {
  'max-lowered': 'Explicit maxReplicas is lower in the head revision than in the base revision.',
  'min-raised': 'Explicit minReplicas is higher in the head revision than in the base revision.',
  'target-changed':
    'The scaleTargetRef differs between revisions; replica bound comparison is suppressed.',
  'missing-identity':
    'metadata.namespace and metadata.name must both be nonempty strings to match across revisions.',
  'duplicate-object':
    'Multiple autoscaling/v2 HorizontalPodAutoscaler entries share this namespace and name within a revision.',
  'invalid-target':
    'spec.scaleTargetRef is incomplete or invalid in one or both revisions; replica bound comparison is suppressed.',
  'inverted-bounds':
    'Explicit minReplicas exceeds explicit maxReplicas in one or both revisions; replica bound comparison is suppressed.',
  'min-omitted':
    'minReplicas is unset in one or both revisions; comparison is inconclusive without guessing a default.',
  'invalid-min':
    'minReplicas is not a valid nonnegative 32-bit integer in one or both revisions; comparison is inconclusive.',
  'max-omitted':
    'maxReplicas is omitted in one or both revisions; comparison is inconclusive without guessing a default.',
  'invalid-max':
    'maxReplicas is not a valid positive 32-bit integer in one or both revisions; comparison is inconclusive.',
} as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isInt32(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value <= MAX_INT32;
}

function classifyMin(value: unknown): BoundCheck {
  if (value === undefined || value === null) return { kind: 'omitted' };
  if (!isInt32(value) || value < 0) return { kind: 'invalid' };
  return { kind: 'valid', value };
}

function classifyMax(value: unknown): BoundCheck {
  if (value === undefined) return { kind: 'omitted' };
  if (!isInt32(value) || value < 1) return { kind: 'invalid' };
  return { kind: 'valid', value };
}

function parseTarget(spec: Record<string, unknown> | null): ScaleTarget | null {
  const ref = asRecord(spec?.scaleTargetRef);
  if (
    !ref ||
    !isNonemptyString(ref.apiVersion) ||
    !isNonemptyString(ref.kind) ||
    !isNonemptyString(ref.name)
  ) {
    return null;
  }
  return { apiVersion: ref.apiVersion, kind: ref.kind, name: ref.name };
}

function targetsMatch(a: ScaleTarget, b: ScaleTarget): boolean {
  return a.apiVersion === b.apiVersion && a.kind === b.kind && a.name === b.name;
}

function validateRevision(value: unknown): asserts value is HpaRevisionSnapshot {
  const rev = asRecord(value);
  if (
    !rev ||
    typeof rev.sha !== 'string' ||
    !SHA_PATTERN.test(rev.sha) ||
    !Array.isArray(rev.changes) ||
    rev.changes.length > MAX_CHANGES
  ) {
    throw new Error('invalid HPA replica envelope input');
  }
  for (const item of rev.changes) {
    const change = asRecord(item);
    if (
      !change ||
      typeof change.file !== 'string' ||
      change.file.length > MAX_FILE_LENGTH ||
      change.file.trim().length === 0 ||
      (change.line !== undefined &&
        (!Number.isSafeInteger(change.line) || (change.line as number) < 1))
    ) {
      throw new Error('invalid HPA replica envelope input');
    }
  }
}

function indexRevision(changes: readonly HpaManifestChange[]): {
  readonly entries: ReadonlyMap<string, ParsedHpaEntry>;
  readonly duplicates: ReadonlySet<string>;
  readonly missingIdentity: readonly HpaManifestChange[];
} {
  const entries = new Map<string, ParsedHpaEntry>();
  const duplicates = new Set<string>();
  const missingIdentity: HpaManifestChange[] = [];

  for (const change of changes) {
    const manifest = asRecord(change.manifest);
    if (
      !manifest ||
      manifest.apiVersion !== 'autoscaling/v2' ||
      manifest.kind !== 'HorizontalPodAutoscaler'
    ) {
      continue;
    }
    const metadata = asRecord(manifest.metadata);
    const namespace = metadata?.namespace;
    const name = metadata?.name;
    if (!isNonemptyString(namespace) || !isNonemptyString(name)) {
      missingIdentity.push(change);
      continue;
    }
    const key = JSON.stringify([namespace, name]);
    if (entries.has(key)) {
      duplicates.add(key);
      continue;
    }
    const spec = asRecord(manifest.spec);
    entries.set(key, {
      namespace,
      name,
      file: change.file,
      ...(change.line === undefined ? {} : { line: change.line }),
      target: parseTarget(spec),
      min: classifyMin(spec?.minReplicas),
      max: classifyMax(spec?.maxReplicas),
    });
  }

  return { entries, duplicates, missingIdentity };
}

function isInverted(entry: ParsedHpaEntry): boolean {
  return (
    entry.min.kind === 'valid' && entry.max.kind === 'valid' && entry.min.value > entry.max.value
  );
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compare explicit replica bounds across revisions for matching namespaced
 * autoscaling/v2 HorizontalPodAutoscaler objects.
 *
 * Callers must authorize access and bind both snapshots to the intended revisions.
 */
export function compareHpaReplicaEnvelope(input: CompareHpaReplicaEnvelopeInput): {
  readonly validatorVersion: typeof HPA_REPLICA_ENVELOPE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly HpaReplicaEnvelopeObservation[];
} {
  const root = asRecord(input);
  if (!root) throw new Error('invalid HPA replica envelope input');
  validateRevision(root.base);
  validateRevision(root.head);

  const baseSha = input.base.sha;
  const headSha = input.head.sha;
  const baseIndex = indexRevision(input.base.changes);
  const headIndex = indexRevision(input.head.changes);

  const observations: HpaReplicaEnvelopeObservation[] = [];

  for (const change of headIndex.missingIdentity) {
    observations.push({
      code: 'inconclusive',
      reason: 'missing-identity',
      file: change.file,
      ...(change.line === undefined ? {} : { line: change.line }),
      baseSha,
      headSha,
      evidenceLevel: 'model_inferred',
      explanation: EXPLANATIONS['missing-identity'],
    });
  }

  for (const [key, headEntry] of headIndex.entries) {
    const baseEntry = baseIndex.entries.get(key);
    if (!baseEntry) continue;

    const location = {
      namespace: headEntry.namespace,
      name: headEntry.name,
      file: headEntry.file,
      ...(headEntry.line === undefined ? {} : { line: headEntry.line }),
      baseSha,
      headSha,
      evidenceLevel: 'model_inferred' as const,
    };

    if (baseIndex.duplicates.has(key) || headIndex.duplicates.has(key)) {
      observations.push({
        code: 'inconclusive',
        reason: 'duplicate-object',
        ...location,
        explanation: EXPLANATIONS['duplicate-object'],
      });
      continue;
    }

    if (!baseEntry.target || !headEntry.target) {
      observations.push({
        code: 'inconclusive',
        reason: 'invalid-target',
        ...location,
        explanation: EXPLANATIONS['invalid-target'],
      });
      continue;
    }

    if (!targetsMatch(baseEntry.target, headEntry.target)) {
      observations.push({
        code: 'target-changed',
        ...location,
        explanation: EXPLANATIONS['target-changed'],
      });
      continue;
    }

    if (isInverted(baseEntry) || isInverted(headEntry)) {
      observations.push({
        code: 'inconclusive',
        reason: 'inverted-bounds',
        ...location,
        explanation: EXPLANATIONS['inverted-bounds'],
      });
      continue;
    }

    if (baseEntry.min.kind === 'valid' && headEntry.min.kind === 'valid') {
      if (headEntry.min.value > baseEntry.min.value) {
        observations.push({
          code: 'min-raised',
          field: 'minReplicas',
          ...location,
          before: baseEntry.min.value,
          after: headEntry.min.value,
          explanation: EXPLANATIONS['min-raised'],
        });
      }
    } else {
      const reason: HpaReplicaEnvelopeReason =
        baseEntry.min.kind === 'invalid' || headEntry.min.kind === 'invalid'
          ? 'invalid-min'
          : 'min-omitted';
      observations.push({
        code: 'inconclusive',
        reason,
        field: 'minReplicas',
        ...location,
        ...(baseEntry.min.kind === 'valid' ? { before: baseEntry.min.value } : {}),
        ...(headEntry.min.kind === 'valid' ? { after: headEntry.min.value } : {}),
        explanation: EXPLANATIONS[reason],
      });
    }

    if (baseEntry.max.kind === 'valid' && headEntry.max.kind === 'valid') {
      if (headEntry.max.value < baseEntry.max.value) {
        observations.push({
          code: 'max-lowered',
          field: 'maxReplicas',
          ...location,
          before: baseEntry.max.value,
          after: headEntry.max.value,
          explanation: EXPLANATIONS['max-lowered'],
        });
      }
    } else {
      const reason: HpaReplicaEnvelopeReason =
        baseEntry.max.kind === 'invalid' || headEntry.max.kind === 'invalid'
          ? 'invalid-max'
          : 'max-omitted';
      observations.push({
        code: 'inconclusive',
        reason,
        field: 'maxReplicas',
        ...location,
        ...(baseEntry.max.kind === 'valid' ? { before: baseEntry.max.value } : {}),
        ...(headEntry.max.kind === 'valid' ? { after: headEntry.max.value } : {}),
        explanation: EXPLANATIONS[reason],
      });
    }
  }

  observations.sort(
    (a, b) =>
      compareStrings(a.namespace ?? '', b.namespace ?? '') ||
      compareStrings(a.name ?? '', b.name ?? '') ||
      compareStrings(a.code, b.code) ||
      compareStrings(a.field ?? '', b.field ?? '') ||
      compareStrings(a.reason ?? '', b.reason ?? '') ||
      compareStrings(a.file, b.file) ||
      (a.line ?? 0) - (b.line ?? 0),
  );

  return {
    validatorVersion: HPA_REPLICA_ENVELOPE_VERSION,
    evidenceLevel: 'model_inferred',
    observations,
  };
}
