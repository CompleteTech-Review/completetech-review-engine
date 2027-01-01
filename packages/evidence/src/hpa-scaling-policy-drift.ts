/**
 * Offline comparison of effective one-period scale-up allowance for retained
 * autoscaling/v2 HPAs with explicitly resolved Pods and Percent policies.
 */
export const HPA_SCALING_POLICY_DRIFT_VERSION = '1.0.0';

const MAX_CHANGES = 100;
const MAX_FILE_LENGTH = 1024;
const MAX_POLICIES = 100;
const MAX_INT32 = 2147483647;
const MAX_PERIOD_SECONDS = 1800;
const SHA_PATTERN = /^[a-f0-9]{40}$/;

export interface HpaScalingPolicyManifestChange {
  readonly file: string;
  readonly line?: number;
  readonly manifest: unknown;
}

export interface HpaScalingPolicyRevisionSnapshot {
  readonly sha: string;
  readonly changes: readonly HpaScalingPolicyManifestChange[];
}

export interface CompareHpaScalingPolicyDriftInput {
  readonly base: HpaScalingPolicyRevisionSnapshot;
  readonly head: HpaScalingPolicyRevisionSnapshot;
  readonly currentReplicas: number;
  readonly assumeNoRecentScaleEvents: true;
}

export type HpaScalingSelectPolicy = 'Max' | 'Min' | 'Disabled';

export type HpaScalingPolicyDriftCode =
  | 'allowance-reduced'
  | 'clamped-by-max-replicas'
  | 'policy-reduced-while-clamped'
  | 'target-changed'
  | 'inconclusive';

export type HpaScalingPolicyReductionCause = 'disabled' | 'selection-policy' | 'policy-values';

export type HpaScalingPolicyDriftReason =
  | 'missing-identity'
  | 'duplicate-object'
  | 'invalid-target'
  | 'ambiguous-target'
  | 'max-omitted'
  | 'invalid-max'
  | 'missing-scale-up-behavior'
  | 'missing-select-policy'
  | 'invalid-select-policy'
  | 'missing-policies'
  | 'invalid-policies'
  | 'too-many-policies'
  | 'invalid-policy'
  | 'unequal-periods';

export interface HpaScalingPolicyDriftObservation {
  readonly code: HpaScalingPolicyDriftCode;
  readonly cause?: HpaScalingPolicyReductionCause;
  readonly reason?: HpaScalingPolicyDriftReason;
  readonly namespace?: string;
  readonly name?: string;
  readonly file: string;
  readonly line?: number;
  readonly baseSha: string;
  readonly headSha: string;
  readonly currentReplicas: number;
  readonly periodSeconds?: number;
  readonly beforeSelectPolicy?: HpaScalingSelectPolicy;
  readonly afterSelectPolicy?: HpaScalingSelectPolicy;
  readonly beforeRawIncrease?: number;
  readonly afterRawIncrease?: number;
  readonly beforeEffectiveIncrease?: number;
  readonly afterEffectiveIncrease?: number;
  readonly beforeMaxReplicas?: number;
  readonly afterMaxReplicas?: number;
  readonly beforeClamped?: boolean;
  readonly afterClamped?: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly explanation: string;
}

interface ScaleTarget {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
}

interface ResolvedPolicy {
  readonly type: 'Pods' | 'Percent';
  readonly value: number;
  readonly periodSeconds: number;
}

type MaxBoundCheck =
  | { readonly kind: 'valid'; readonly value: number }
  | { readonly kind: 'omitted' }
  | { readonly kind: 'invalid' };

type ScaleUpCheck =
  | {
      readonly kind: 'resolved';
      readonly selectPolicy: HpaScalingSelectPolicy;
      readonly policies: readonly ResolvedPolicy[];
      readonly periodSeconds?: number;
    }
  | {
      readonly kind: 'inconclusive';
      readonly reason: HpaScalingPolicyDriftReason;
    };

interface ParsedHpaEntry {
  readonly namespace: string;
  readonly name: string;
  readonly file: string;
  readonly line?: number;
  readonly target: ScaleTarget | null;
  readonly max: MaxBoundCheck;
  readonly scaleUp: ScaleUpCheck;
}

const EXPLANATIONS = {
  'allowance-reduced':
    'Explicit scale-up policy changes reduce the effective one-period replica increase after applying maxReplicas, assuming no recent scale events.',
  'clamped-by-max-replicas':
    'Effective one-period scale-up allowance is lower solely because maxReplicas clamps the unchanged or higher policy allowance, assuming no recent scale events.',
  'policy-reduced-while-clamped':
    'Explicit scale-up policy changes lower the raw one-period allowance, but maxReplicas clamps both revisions to the same effective increase.',
  'target-changed':
    'The scaleTargetRef differs between revisions; one-period scale-up policy comparison is suppressed.',
  'missing-identity':
    'metadata.namespace and metadata.name must both be nonempty strings to match across revisions.',
  'duplicate-object':
    'Multiple autoscaling/v2 HorizontalPodAutoscaler entries share this namespace and name within a revision.',
  'invalid-target':
    'spec.scaleTargetRef is incomplete or invalid in one or both revisions; scale-up policy comparison is suppressed.',
  'ambiguous-target':
    'Multiple autoscaling/v2 HorizontalPodAutoscaler entries in this namespace reference the same scaleTargetRef; comparison is suppressed.',
  'max-omitted':
    'spec.maxReplicas is omitted in one or both revisions; effective scale-up allowance is inconclusive without guessing a default.',
  'invalid-max':
    'spec.maxReplicas is not a valid positive 32-bit integer in one or both revisions; effective scale-up allowance is inconclusive.',
  'missing-scale-up-behavior':
    'spec.behavior.scaleUp is absent in one or both revisions; comparison is inconclusive without assuming controller defaults.',
  'missing-select-policy':
    'spec.behavior.scaleUp.selectPolicy is omitted in one or both revisions; comparison is inconclusive without assuming Max.',
  'invalid-select-policy':
    'spec.behavior.scaleUp.selectPolicy is not one of Max, Min, or Disabled in one or both revisions.',
  'missing-policies':
    'spec.behavior.scaleUp.policies is missing or empty in one or both revisions for an enabled selectPolicy.',
  'invalid-policies': 'spec.behavior.scaleUp.policies is not an array in one or both revisions.',
  'too-many-policies':
    'spec.behavior.scaleUp.policies exceeds the bounded limit of 100 entries in one or both revisions.',
  'invalid-policy':
    'An entry in spec.behavior.scaleUp.policies has an invalid type, value, or periodSeconds in one or both revisions.',
  'unequal-periods':
    'Resolved scale-up policies do not share a single common periodSeconds across both revisions.',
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

function classifyMax(value: unknown): MaxBoundCheck {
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

function targetKey(namespace: string, target: ScaleTarget): string {
  return JSON.stringify([namespace, target.apiVersion, target.kind, target.name]);
}

function parseScaleUp(spec: Record<string, unknown> | null): ScaleUpCheck {
  const behavior = asRecord(spec?.behavior);
  const scaleUp = asRecord(behavior?.scaleUp);
  if (!scaleUp) {
    return { kind: 'inconclusive', reason: 'missing-scale-up-behavior' };
  }

  const selectPolicy = scaleUp.selectPolicy;
  if (selectPolicy === undefined || selectPolicy === null) {
    return { kind: 'inconclusive', reason: 'missing-select-policy' };
  }
  if (selectPolicy !== 'Max' && selectPolicy !== 'Min' && selectPolicy !== 'Disabled') {
    return { kind: 'inconclusive', reason: 'invalid-select-policy' };
  }

  const rawPolicies = scaleUp.policies;
  if (selectPolicy === 'Disabled' && (rawPolicies === undefined || rawPolicies === null)) {
    return { kind: 'resolved', selectPolicy, policies: [] };
  }

  if (rawPolicies === undefined || rawPolicies === null) {
    return { kind: 'inconclusive', reason: 'missing-policies' };
  }
  if (!Array.isArray(rawPolicies)) {
    return { kind: 'inconclusive', reason: 'invalid-policies' };
  }
  if (rawPolicies.length === 0) {
    if (selectPolicy === 'Disabled') {
      return { kind: 'resolved', selectPolicy, policies: [] };
    }
    return { kind: 'inconclusive', reason: 'missing-policies' };
  }
  if (rawPolicies.length > MAX_POLICIES) {
    return { kind: 'inconclusive', reason: 'too-many-policies' };
  }

  const policies: ResolvedPolicy[] = [];
  let commonPeriod: number | undefined;
  for (const item of rawPolicies) {
    const policy = asRecord(item);
    if (
      !policy ||
      (policy.type !== 'Pods' && policy.type !== 'Percent') ||
      !isInt32(policy.value) ||
      policy.value < 1 ||
      !isInt32(policy.periodSeconds) ||
      policy.periodSeconds < 1 ||
      policy.periodSeconds > MAX_PERIOD_SECONDS
    ) {
      return { kind: 'inconclusive', reason: 'invalid-policy' };
    }
    if (commonPeriod === undefined) {
      commonPeriod = policy.periodSeconds;
    } else if (commonPeriod !== policy.periodSeconds) {
      return { kind: 'inconclusive', reason: 'unequal-periods' };
    }
    policies.push({
      type: policy.type,
      value: policy.value,
      periodSeconds: policy.periodSeconds,
    });
  }

  return {
    kind: 'resolved',
    selectPolicy,
    policies,
    ...(commonPeriod === undefined ? {} : { periodSeconds: commonPeriod }),
  };
}

function validateRevision(value: unknown): asserts value is HpaScalingPolicyRevisionSnapshot {
  const rev = asRecord(value);
  if (
    !rev ||
    typeof rev.sha !== 'string' ||
    !SHA_PATTERN.test(rev.sha) ||
    !Array.isArray(rev.changes) ||
    rev.changes.length > MAX_CHANGES
  ) {
    throw new Error('invalid HPA scaling policy drift input');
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
      throw new Error('invalid HPA scaling policy drift input');
    }
  }
}

function indexRevision(changes: readonly HpaScalingPolicyManifestChange[]): {
  readonly entries: ReadonlyMap<string, ParsedHpaEntry>;
  readonly duplicates: ReadonlySet<string>;
  readonly missingIdentity: readonly HpaScalingPolicyManifestChange[];
  readonly targetCounts: ReadonlyMap<string, number>;
} {
  const entries = new Map<string, ParsedHpaEntry>();
  const duplicates = new Set<string>();
  const missingIdentity: HpaScalingPolicyManifestChange[] = [];
  const targetCounts = new Map<string, number>();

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
    const target = parseTarget(spec);
    if (target) {
      const tKey = targetKey(namespace, target);
      targetCounts.set(tKey, (targetCounts.get(tKey) ?? 0) + 1);
    }
    entries.set(key, {
      namespace,
      name,
      file: change.file,
      ...(change.line === undefined ? {} : { line: change.line }),
      target,
      max: classifyMax(spec?.maxReplicas),
      scaleUp: parseScaleUp(spec),
    });
  }

  return { entries, duplicates, missingIdentity, targetCounts };
}

function policyIncrease(policy: ResolvedPolicy, currentReplicas: number): bigint {
  if (policy.type === 'Pods') {
    return BigInt(policy.value);
  }
  const numerator = BigInt(currentReplicas) * BigInt(policy.value);
  const quotient = numerator / 100n;
  const remainder = numerator % 100n;
  return remainder === 0n ? quotient : quotient + 1n;
}

function computeRawIncrease(
  selectPolicy: HpaScalingSelectPolicy,
  policies: readonly ResolvedPolicy[],
  currentReplicas: number,
): bigint {
  if (selectPolicy === 'Disabled') return 0n;
  let result = policyIncrease(policies[0]!, currentReplicas);
  for (let i = 1; i < policies.length; i += 1) {
    const value = policyIncrease(policies[i]!, currentReplicas);
    if (selectPolicy === 'Max' ? value > result : value < result) {
      result = value;
    }
  }
  return result;
}

function toSafeDisplayNumber(value: bigint): number | undefined {
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : undefined;
}

function policyMultisetKey(policies: readonly ResolvedPolicy[]): string {
  return policies
    .map((p) => `${p.type}:${p.value}:${p.periodSeconds}`)
    .sort()
    .join('|');
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compare the effective one-period scale-up allowance for retained namespaced
 * autoscaling/v2 HorizontalPodAutoscaler objects across two revisions.
 *
 * Callers must authorize access and bind both snapshots to the intended revisions.
 */
export function compareHpaScalingPolicyDrift(input: CompareHpaScalingPolicyDriftInput): {
  readonly validatorVersion: typeof HPA_SCALING_POLICY_DRIFT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assumption: 'no-recent-scale-events';
  readonly observations: readonly HpaScalingPolicyDriftObservation[];
} {
  const root = asRecord(input);
  if (!root) throw new Error('invalid HPA scaling policy drift input');
  validateRevision(root.base);
  validateRevision(root.head);
  if (
    !isInt32(root.currentReplicas) ||
    root.currentReplicas < 1 ||
    root.assumeNoRecentScaleEvents !== true
  ) {
    throw new Error('invalid HPA scaling policy drift input');
  }

  const { currentReplicas } = input;
  const baseSha = input.base.sha;
  const headSha = input.head.sha;
  const baseIndex = indexRevision(input.base.changes);
  const headIndex = indexRevision(input.head.changes);

  const observations: HpaScalingPolicyDriftObservation[] = [];

  for (const change of headIndex.missingIdentity) {
    observations.push({
      code: 'inconclusive',
      reason: 'missing-identity',
      file: change.file,
      ...(change.line === undefined ? {} : { line: change.line }),
      baseSha,
      headSha,
      currentReplicas,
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
      currentReplicas,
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

    const tKey = targetKey(headEntry.namespace, headEntry.target);
    if (
      (baseIndex.targetCounts.get(tKey) ?? 0) > 1 ||
      (headIndex.targetCounts.get(tKey) ?? 0) > 1
    ) {
      observations.push({
        code: 'inconclusive',
        reason: 'ambiguous-target',
        ...location,
        explanation: EXPLANATIONS['ambiguous-target'],
      });
      continue;
    }

    if (baseEntry.max.kind !== 'valid' || headEntry.max.kind !== 'valid') {
      const reason: HpaScalingPolicyDriftReason =
        baseEntry.max.kind === 'invalid' || headEntry.max.kind === 'invalid'
          ? 'invalid-max'
          : 'max-omitted';
      observations.push({
        code: 'inconclusive',
        reason,
        ...location,
        explanation: EXPLANATIONS[reason],
      });
      continue;
    }

    if (baseEntry.scaleUp.kind === 'inconclusive') {
      observations.push({
        code: 'inconclusive',
        reason: baseEntry.scaleUp.reason,
        ...location,
        explanation: EXPLANATIONS[baseEntry.scaleUp.reason],
      });
      continue;
    }

    if (headEntry.scaleUp.kind === 'inconclusive') {
      observations.push({
        code: 'inconclusive',
        reason: headEntry.scaleUp.reason,
        ...location,
        explanation: EXPLANATIONS[headEntry.scaleUp.reason],
      });
      continue;
    }

    const baseScaleUp = baseEntry.scaleUp;
    const headScaleUp = headEntry.scaleUp;

    const basePeriod = baseScaleUp.periodSeconds;
    const headPeriod = headScaleUp.periodSeconds;
    if (basePeriod !== undefined && headPeriod !== undefined && basePeriod !== headPeriod) {
      observations.push({
        code: 'inconclusive',
        reason: 'unequal-periods',
        ...location,
        explanation: EXPLANATIONS['unequal-periods'],
      });
      continue;
    }

    const commonPeriod = basePeriod ?? headPeriod;
    const baseRaw = computeRawIncrease(
      baseScaleUp.selectPolicy,
      baseScaleUp.policies,
      currentReplicas,
    );
    const headRaw = computeRawIncrease(
      headScaleUp.selectPolicy,
      headScaleUp.policies,
      currentReplicas,
    );

    const baseHeadroom = BigInt(Math.max(0, baseEntry.max.value - currentReplicas));
    const headHeadroom = BigInt(Math.max(0, headEntry.max.value - currentReplicas));
    const baseEffective = baseRaw < baseHeadroom ? baseRaw : baseHeadroom;
    const headEffective = headRaw < headHeadroom ? headRaw : headHeadroom;
    const baseClamped = baseRaw > baseHeadroom;
    const headClamped = headRaw > headHeadroom;

    const baseRawNumber = toSafeDisplayNumber(baseRaw);
    const headRawNumber = toSafeDisplayNumber(headRaw);

    const details = {
      ...(commonPeriod === undefined ? {} : { periodSeconds: commonPeriod }),
      beforeSelectPolicy: baseScaleUp.selectPolicy,
      afterSelectPolicy: headScaleUp.selectPolicy,
      ...(baseRawNumber === undefined ? {} : { beforeRawIncrease: baseRawNumber }),
      ...(headRawNumber === undefined ? {} : { afterRawIncrease: headRawNumber }),
      beforeEffectiveIncrease: Number(baseEffective),
      afterEffectiveIncrease: Number(headEffective),
      beforeMaxReplicas: baseEntry.max.value,
      afterMaxReplicas: headEntry.max.value,
      beforeClamped: baseClamped,
      afterClamped: headClamped,
    };

    const cause: HpaScalingPolicyReductionCause =
      baseScaleUp.selectPolicy !== 'Disabled' && headScaleUp.selectPolicy === 'Disabled'
        ? 'disabled'
        : baseScaleUp.selectPolicy === 'Max' &&
            headScaleUp.selectPolicy === 'Min' &&
            policyMultisetKey(baseScaleUp.policies) === policyMultisetKey(headScaleUp.policies)
          ? 'selection-policy'
          : 'policy-values';

    if (headEffective < baseEffective) {
      if (headRaw < baseRaw) {
        observations.push({
          code: 'allowance-reduced',
          cause,
          ...location,
          ...details,
          explanation: EXPLANATIONS['allowance-reduced'],
        });
      } else {
        observations.push({
          code: 'clamped-by-max-replicas',
          ...location,
          ...details,
          explanation: EXPLANATIONS['clamped-by-max-replicas'],
        });
      }
    } else if (headEffective === baseEffective && headRaw < baseRaw) {
      observations.push({
        code: 'policy-reduced-while-clamped',
        cause,
        ...location,
        ...details,
        explanation: EXPLANATIONS['policy-reduced-while-clamped'],
      });
    }
  }

  observations.sort(
    (a, b) =>
      compareStrings(a.namespace ?? '', b.namespace ?? '') ||
      compareStrings(a.name ?? '', b.name ?? '') ||
      compareStrings(a.code, b.code) ||
      compareStrings(a.reason ?? '', b.reason ?? '') ||
      compareStrings(a.file, b.file) ||
      (a.line ?? 0) - (b.line ?? 0),
  );

  return {
    validatorVersion: HPA_SCALING_POLICY_DRIFT_VERSION,
    evidenceLevel: 'model_inferred',
    assumption: 'no-recent-scale-events',
    observations,
  };
}
