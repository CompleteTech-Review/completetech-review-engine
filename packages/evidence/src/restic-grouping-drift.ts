/**
 * Offline RecoveryGuard comparison of caller-normalized restic retention grouping
 * dimensions across base and head revisions.
 *
 * A retained keep count can apply to a different set of snapshots when grouping
 * dimensions change. No restic command is invoked, no repository URL is retained
 * or accessed, no default grouping is inferred, and no predictions are made about
 * snapshot deletion, recovery success, or compliance.
 */
export const RESTIC_GROUPING_DRIFT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;

export type ResticGroupingDimension = 'host' | 'paths' | 'tags';

export interface ResticGroupingSource {
  readonly file: string;
  readonly line: number;
}

/**
 * Effective grouping setting for a retention policy.
 * An explicit empty array represents intentionally empty grouping (for example,
 * `--group-by ""`), distinct from `unknown`. No default grouping is inferred.
 */
export type ResticGroupingSetting =
  | { readonly kind: 'explicit'; readonly dimensions: readonly ResticGroupingDimension[] }
  | { readonly kind: 'unknown' };

export interface ResticGroupingPolicy {
  /** Trusted opaque repository label (not a URL). */
  readonly repository: string;
  /** Policy identifier within the repository. */
  readonly policyId: string;
  readonly grouping: ResticGroupingSetting;
  readonly source: ResticGroupingSource;
}

export interface ResticGroupingInventory {
  readonly inventoryComplete: boolean;
  readonly policies: readonly ResticGroupingPolicy[];
}

export interface ResticGroupingDriftInput {
  readonly base: ResticGroupingInventory;
  readonly head: ResticGroupingInventory;
}

export type ResticGroupingDriftStatus = 'unchanged' | 'changed' | 'added' | 'removed' | 'unknown';

export type ResticGroupingUncertaintyReason =
  | 'incomplete-base-inventory'
  | 'incomplete-head-inventory'
  | 'missing-from-incomplete-base'
  | 'missing-from-incomplete-head'
  | 'unknown-base-grouping'
  | 'unknown-head-grouping';

export interface ResticGroupingComparison {
  readonly repository: string;
  readonly policyId: string;
  readonly status: ResticGroupingDriftStatus;
  readonly baseDimensions?: readonly ResticGroupingDimension[];
  readonly headDimensions?: readonly ResticGroupingDimension[];
  readonly removedDimensions: readonly ResticGroupingDimension[];
  readonly addedDimensions: readonly ResticGroupingDimension[];
  readonly baseSource?: ResticGroupingSource;
  readonly headSource?: ResticGroupingSource;
  readonly uncertaintyReasons: readonly ResticGroupingUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export type ResticGroupingFindingKind = 'changed' | 'added' | 'removed' | 'unknown';

export interface ResticGroupingFinding {
  readonly kind: ResticGroupingFindingKind;
  readonly repository: string;
  readonly policyId: string;
  readonly baseDimensions?: readonly ResticGroupingDimension[];
  readonly headDimensions?: readonly ResticGroupingDimension[];
  readonly removedDimensions: readonly ResticGroupingDimension[];
  readonly addedDimensions: readonly ResticGroupingDimension[];
  readonly baseSource?: ResticGroupingSource;
  readonly headSource?: ResticGroupingSource;
  readonly uncertaintyReasons: readonly ResticGroupingUncertaintyReason[];
  readonly summary: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticGroupingDriftReport {
  readonly checkerVersion: typeof RESTIC_GROUPING_DRIFT_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly comparisons: readonly ResticGroupingComparison[];
  readonly findings: readonly ResticGroupingFinding[];
  readonly limitations: readonly string[];
}

const LIMITATIONS: readonly string[] = Object.freeze([
  'Grouping drift evaluates caller-normalized restic grouping declarations only; it does not predict snapshot deletion, retention outcomes, recovery success, or compliance.',
  'Repository and policy identities are caller-supplied opaque labels; no repository URL is retained or accessed.',
  'Effective grouping must be explicitly supplied for each policy; no restic default grouping is inferred, and an intentionally empty grouping is distinct from an unknown setting.',
  'No restic command is invoked, no snapshot or repository is accessed, and no restore drill or live check is performed.',
  'All outputs are model_inferred configuration observations only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) return false;
  }
  return true;
}

/** Opaque identifier regex that excludes URL schemes, slashes, and credentials. */
function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
}

function isDimension(value: unknown): value is ResticGroupingDimension {
  return value === 'host' || value === 'paths' || value === 'tags';
}

function isSource(value: unknown): value is ResticGroupingSource {
  return (
    isRecord(value) &&
    typeof value.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) >= 1
  );
}

function normalizeGrouping(value: unknown): ResticGroupingSetting {
  if (!isRecord(value)) fail();
  if (value.kind === 'unknown') return { kind: 'unknown' };
  if (value.kind === 'explicit' && isDenseArray(value.dimensions)) {
    const dimensions = new Set<ResticGroupingDimension>();
    for (const dim of value.dimensions) {
      if (!isDimension(dim)) fail();
      dimensions.add(dim);
    }
    return { kind: 'explicit', dimensions: [...dimensions].sort(compareText) };
  }
  fail();
}

function policyKey(repository: string, policyId: string): string {
  return JSON.stringify([repository, policyId]);
}

interface NormalizedPolicy {
  readonly repository: string;
  readonly policyId: string;
  readonly grouping: ResticGroupingSetting;
  readonly source: ResticGroupingSource;
}

interface NormalizedInventory {
  readonly inventoryComplete: boolean;
  readonly policies: Map<string, NormalizedPolicy>;
}

function normalizeInventory(value: unknown): NormalizedInventory {
  if (!isRecord(value) || typeof value.inventoryComplete !== 'boolean') fail();
  if (!isDenseArray(value.policies) || value.policies.length > ITEM_LIMIT) fail();

  const policies = new Map<string, NormalizedPolicy>();
  for (const item of value.policies) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.repository) ||
      !isIdentifier(item.policyId) ||
      !isSource(item.source)
    ) {
      fail();
    }
    const key = policyKey(item.repository, item.policyId);
    if (policies.has(key)) fail();
    policies.set(key, {
      repository: item.repository,
      policyId: item.policyId,
      grouping: normalizeGrouping(item.grouping),
      source: { file: item.source.file, line: item.source.line },
    });
  }
  return { inventoryComplete: value.inventoryComplete, policies };
}

function formatDimensions(dimensions: readonly ResticGroupingDimension[]): string {
  return dimensions.length === 0 ? 'empty' : dimensions.join(', ');
}

function buildFindingSummary(comparison: ResticGroupingComparison): string {
  const scope = `repository ${comparison.repository}, policy ${comparison.policyId}`;
  if (comparison.status === 'changed') {
    const parts: string[] = [];
    if (comparison.removedDimensions.length > 0) {
      parts.push(`removed [${comparison.removedDimensions.join(', ')}]`);
    }
    if (comparison.addedDimensions.length > 0) {
      parts.push(`added [${comparison.addedDimensions.join(', ')}]`);
    }
    return `Restic retention grouping changed for ${scope}: ${parts.join(' and ')}; the same keep count can apply to a different set of snapshots.`;
  }
  if (comparison.status === 'added') {
    return `Restic retention policy added for ${scope} with grouping ${comparison.headDimensions === undefined ? 'unknown' : `[${formatDimensions(comparison.headDimensions)}]`}.`;
  }
  if (comparison.status === 'removed') {
    return `Restic retention policy removed for ${scope} with prior grouping ${comparison.baseDimensions === undefined ? 'unknown' : `[${formatDimensions(comparison.baseDimensions)}]`}.`;
  }
  return `Restic retention grouping drift for ${scope} is unknown (${comparison.uncertaintyReasons.join(', ')}).`;
}

/**
 * Compares normalized restic retention grouping dimensions for matching
 * `(repository, policyId)` identities across base and head revisions.
 */
export function reviewResticGroupingDrift(
  input: ResticGroupingDriftInput,
): ResticGroupingDriftReport {
  if (!isRecord(input)) fail();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);

  const allKeys = new Set([...base.policies.keys(), ...head.policies.keys()]);
  const comparisons: ResticGroupingComparison[] = [...allKeys]
    .map((key) => {
      const basePolicy = base.policies.get(key);
      const headPolicy = head.policies.get(key);
      const identity = basePolicy ?? headPolicy!;

      const baseDimensions =
        basePolicy?.grouping.kind === 'explicit' ? [...basePolicy.grouping.dimensions] : undefined;
      const headDimensions =
        headPolicy?.grouping.kind === 'explicit' ? [...headPolicy.grouping.dimensions] : undefined;
      const baseSource = basePolicy
        ? { file: basePolicy.source.file, line: basePolicy.source.line }
        : undefined;
      const headSource = headPolicy
        ? { file: headPolicy.source.file, line: headPolicy.source.line }
        : undefined;

      const reasons: ResticGroupingUncertaintyReason[] = [];
      let status: ResticGroupingDriftStatus;
      let removedDimensions: ResticGroupingDimension[] = [];
      let addedDimensions: ResticGroupingDimension[] = [];

      if (basePolicy && headPolicy) {
        if (basePolicy.grouping.kind === 'unknown') reasons.push('unknown-base-grouping');
        if (headPolicy.grouping.kind === 'unknown') reasons.push('unknown-head-grouping');

        if (reasons.length > 0) {
          status = 'unknown';
        } else {
          const baseSet = new Set(baseDimensions!);
          const headSet = new Set(headDimensions!);
          removedDimensions = baseDimensions!.filter((dim) => !headSet.has(dim));
          addedDimensions = headDimensions!.filter((dim) => !baseSet.has(dim));
          status =
            removedDimensions.length > 0 || addedDimensions.length > 0 ? 'changed' : 'unchanged';
        }
      } else if (basePolicy) {
        if (!head.inventoryComplete) {
          reasons.push('incomplete-head-inventory', 'missing-from-incomplete-head');
          status = 'unknown';
        } else {
          status = 'removed';
        }
      } else {
        if (!base.inventoryComplete) {
          reasons.push('incomplete-base-inventory', 'missing-from-incomplete-base');
          status = 'unknown';
        } else {
          status = 'added';
        }
      }

      reasons.sort(compareText);
      return {
        repository: identity.repository,
        policyId: identity.policyId,
        status,
        ...(baseDimensions === undefined ? {} : { baseDimensions }),
        ...(headDimensions === undefined ? {} : { headDimensions }),
        removedDimensions,
        addedDimensions,
        ...(baseSource === undefined ? {} : { baseSource }),
        ...(headSource === undefined ? {} : { headSource }),
        uncertaintyReasons: reasons,
        evidenceLevel: 'model_inferred' as const,
      };
    })
    .sort((a, b) => compareText(a.repository, b.repository) || compareText(a.policyId, b.policyId));

  const findings: ResticGroupingFinding[] = comparisons
    .filter(
      (
        comparison,
      ): comparison is ResticGroupingComparison & {
        readonly status: ResticGroupingFindingKind;
      } => comparison.status !== 'unchanged',
    )
    .map((comparison) => ({
      kind: comparison.status,
      repository: comparison.repository,
      policyId: comparison.policyId,
      ...(comparison.baseDimensions === undefined
        ? {}
        : { baseDimensions: [...comparison.baseDimensions] }),
      ...(comparison.headDimensions === undefined
        ? {}
        : { headDimensions: [...comparison.headDimensions] }),
      removedDimensions: [...comparison.removedDimensions],
      addedDimensions: [...comparison.addedDimensions],
      ...(comparison.baseSource === undefined ? {} : { baseSource: { ...comparison.baseSource } }),
      ...(comparison.headSource === undefined ? {} : { headSource: { ...comparison.headSource } }),
      uncertaintyReasons: [...comparison.uncertaintyReasons],
      summary: buildFindingSummary(comparison),
      evidenceLevel: 'model_inferred',
    }));

  return {
    checkerVersion: RESTIC_GROUPING_DRIFT_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    comparisons,
    findings,
    limitations: [...LIMITATIONS],
  };
}
