/** Offline comparison of HPA minimum replicas and Deployment rolling update maxUnavailable against declared minimum available replica requirements. */
export const HPA_ROLLOUT_MINIMUM_READY_FIT_VERSION = '1.0.0';

const MAX_ENTRIES = 100;
const MAX_NAME_LENGTH = 253;
const MAX_FILE_LENGTH = 1024;
const MAX_PERCENT_LENGTH = 16;
const MAX_INT32 = 2147483647;
const SHA_PATTERN = /^[a-f0-9]{40}$/;
const INVALID_INPUT_ERROR = 'invalid HPA rollout minimum ready fit input';

export interface HpaRolloutSourceLocation {
  readonly file: string;
  readonly line?: number;
}

export interface HpaRolloutDeploymentStrategy {
  readonly type?: string;
  readonly rollingUpdate?: {
    readonly maxUnavailable?: number | string | null;
    readonly maxSurge?: number | string | null;
  } | null;
}

export interface HpaRolloutWorkload {
  readonly namespace: string;
  readonly kind: string;
  readonly name: string;
  readonly strategy?: HpaRolloutDeploymentStrategy | null;
  readonly file: string;
  readonly line?: number;
}

export interface HpaRolloutAutoscaler {
  readonly namespace: string;
  readonly name: string;
  readonly target: {
    readonly kind: string;
    readonly name: string;
  };
  readonly minReplicas?: number | null;
  readonly file: string;
  readonly line?: number;
}

export interface HpaRolloutSnapshot {
  readonly sha: string;
  readonly complete: boolean;
  readonly workloads: readonly HpaRolloutWorkload[];
  readonly hpas: readonly HpaRolloutAutoscaler[];
}

export interface HpaRolloutMinimumReadyRequirement {
  readonly namespace: string;
  readonly kind: string;
  readonly name: string;
  readonly minimumAvailableReplicas?: number | null;
  readonly file?: string;
  readonly line?: number;
}

export interface CompareHpaRolloutMinimumReadyFitInput {
  readonly requirements: readonly HpaRolloutMinimumReadyRequirement[];
  readonly base: HpaRolloutSnapshot;
  readonly head: HpaRolloutSnapshot;
}

export interface HpaRolloutConfiguredBound {
  readonly minReplicas: number;
  readonly maxUnavailable: number | string;
  readonly effectiveMaxUnavailable: number;
  readonly minimumAvailableReplicas: number;
  readonly workloadLocation: HpaRolloutSourceLocation;
  readonly autoscalerName: string;
  readonly autoscalerLocation: HpaRolloutSourceLocation;
}

export interface HpaRolloutMinimumReadyFinding {
  readonly code: 'newly-insufficient-minimum-ready';
  readonly workload: {
    readonly namespace: string;
    readonly kind: 'Deployment';
    readonly name: string;
    readonly file: string;
    readonly line?: number;
  };
  readonly autoscaler: {
    readonly namespace: string;
    readonly name: string;
    readonly file: string;
    readonly line?: number;
  };
  readonly requiredMinimumAvailable: number;
  readonly requirementLocation?: HpaRolloutSourceLocation;
  readonly before: HpaRolloutConfiguredBound;
  readonly after: HpaRolloutConfiguredBound;
  readonly deficit: number;
  readonly baseSha: string;
  readonly headSha: string;
  readonly evidenceLevel: 'model_inferred';
  readonly explanation: string;
}

export type HpaRolloutMinimumReadyInconclusiveReason =
  | 'incomplete-snapshot'
  | 'unsupported-workload-kind'
  | 'duplicate-workload'
  | 'duplicate-controller'
  | 'missing-requirement'
  | 'unresolved-target'
  | 'unresolved-controller'
  | 'missing-min-replicas'
  | 'invalid-min-replicas'
  | 'unknown-strategy'
  | 'missing-max-unavailable'
  | 'invalid-max-unavailable';

export interface HpaRolloutMinimumReadyInconclusive {
  readonly reason: HpaRolloutMinimumReadyInconclusiveReason;
  readonly side: 'base' | 'head' | 'both';
  readonly target?: {
    readonly namespace: string;
    readonly kind: string;
    readonly name: string;
  };
  readonly locations: readonly HpaRolloutSourceLocation[];
  readonly baseSha: string;
  readonly headSha: string;
  readonly evidenceLevel: 'model_inferred';
  readonly explanation: string;
}

export type HpaRolloutMinimumReadyFitStatus =
  'no-new-deficit' | 'newly-insufficient' | 'inconclusive';

export interface CompareHpaRolloutMinimumReadyFitResult {
  readonly validatorVersion: typeof HPA_ROLLOUT_MINIMUM_READY_FIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly baseSha: string;
  readonly headSha: string;
  readonly status: HpaRolloutMinimumReadyFitStatus;
  readonly findings: readonly HpaRolloutMinimumReadyFinding[];
  readonly inconclusive: readonly HpaRolloutMinimumReadyInconclusive[];
  readonly limitations: readonly string[];
}

interface TargetIdentity {
  readonly namespace: string;
  readonly kind: string;
  readonly name: string;
}

type ParsedMaxUnavailable =
  | { readonly kind: 'integer'; readonly value: number; readonly raw: number }
  | { readonly kind: 'percent'; readonly percent: number; readonly raw: string };

type StrategyClassification =
  | { readonly kind: 'valid'; readonly maxUnavailable: ParsedMaxUnavailable }
  | {
      readonly kind: 'unknown-strategy' | 'missing-max-unavailable' | 'invalid-max-unavailable';
    };

type MinReplicasClassification =
  { readonly kind: 'valid'; readonly value: number } | { readonly kind: 'missing' | 'invalid' };

interface IndexedSnapshot {
  readonly workloadsByTarget: ReadonlyMap<string, readonly HpaRolloutWorkload[]>;
  readonly hpasByTarget: ReadonlyMap<string, readonly HpaRolloutAutoscaler[]>;
  readonly hpasByIdentity: ReadonlyMap<string, readonly HpaRolloutAutoscaler[]>;
}

const FINDING_EXPLANATION =
  'At the HPA minimum replica count and linked Deployment rolling update maxUnavailable, the configured minimum available replica lower bound drops below the declared requirement in the head revision; this is manifest-derived configuration evidence and does not assert actual downtime or runtime pod unavailability.';

const INCONCLUSIVE_EXPLANATIONS: Readonly<
  Record<HpaRolloutMinimumReadyInconclusiveReason, string>
> = {
  'incomplete-snapshot':
    'One or both revision snapshots are incomplete; rollout minimum ready comparisons are suppressed.',
  'unsupported-workload-kind':
    'Only exact Deployment targets are evaluated for RollingUpdate maxUnavailable lower bounds.',
  'duplicate-workload':
    'Multiple workloads share this exact namespace, kind, and name within a revision snapshot.',
  'duplicate-controller':
    'Multiple HPA controllers target this workload or share an HPA identity within a revision snapshot.',
  'missing-requirement':
    'No explicit minimum available replica requirement was declared for this Deployment; no default requirement is assumed.',
  'unresolved-target':
    'The target Deployment could not be uniquely resolved by exact namespace, kind, and name in one or both revisions.',
  'unresolved-controller':
    'No linked HPA targeting this exact namespace, kind, and name was found in one or both revisions.',
  'missing-min-replicas':
    'The linked HPA omits minReplicas in one or both revisions; no default minimum replica count is assumed.',
  'invalid-min-replicas':
    'The linked HPA has an invalid minReplicas value outside the nonnegative 32-bit integer range.',
  'unknown-strategy':
    'The Deployment omits strategy or uses a non-RollingUpdate or unknown rollout strategy in one or both revisions.',
  'missing-max-unavailable':
    'The Deployment RollingUpdate strategy omits maxUnavailable in one or both revisions; no Kubernetes default is assumed.',
  'invalid-max-unavailable':
    'The Deployment RollingUpdate maxUnavailable value is not a supported nonnegative 32-bit integer or integer percentage from 0% to 100%.',
};

const LIMITATIONS = Object.freeze([
  'Caller-normalized Deployment, HPA, and availability requirement snapshots are not authenticated or verified against a live Kubernetes cluster.',
  'Calculated bounds reflect only explicit HPA minReplicas and explicit RollingUpdate maxUnavailable; PodDisruptionBudget, maxSurge capacity, scheduling, node capacity, and readiness probes are outside this comparison.',
  'Manifest-derived configuration evidence is capped at model_inferred and does not prove actual downtime, rollout failure, or runtime availability.',
  'Omitted namespaces, HPA minimums, deployment strategies, maxUnavailable values, and requirements are treated as inconclusive rather than defaulted.',
]);

function fail(): never {
  throw new Error(INVALID_INPUT_ERROR);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) return false;
  }
  return true;
}

function isNonempty(value: unknown, max = MAX_NAME_LENGTH): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function isPositiveLine(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isNonnegativeInt32(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_INT32;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function targetKey(namespace: string, kind: string, name: string): string {
  return JSON.stringify([namespace, kind, name]);
}

function hpaIdentityKey(namespace: string, name: string): string {
  return JSON.stringify([namespace, name]);
}

function makeLocation(file: string, line?: number): HpaRolloutSourceLocation {
  return line === undefined ? { file } : { file, line };
}

function dedupeLocations(
  locations: readonly HpaRolloutSourceLocation[],
): readonly HpaRolloutSourceLocation[] {
  const unique = new Map<string, HpaRolloutSourceLocation>();
  for (const location of locations) {
    unique.set(JSON.stringify([location.file, location.line ?? null]), location);
  }
  return [...unique.values()].sort((a, b) => cmp(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0));
}

function combineSide(baseFlag: boolean, headFlag: boolean): 'base' | 'head' | 'both' {
  if (baseFlag && headFlag) return 'both';
  return baseFlag ? 'base' : 'head';
}

function classifyMinReplicas(value: unknown): MinReplicasClassification {
  if (value === undefined || value === null) return { kind: 'missing' };
  if (!isNonnegativeInt32(value)) return { kind: 'invalid' };
  return { kind: 'valid', value };
}

function parseMaxUnavailable(value: unknown): ParsedMaxUnavailable | null {
  if (typeof value === 'number') {
    if (!isNonnegativeInt32(value)) return null;
    return { kind: 'integer', value, raw: value };
  }
  if (typeof value === 'string') {
    if (value.length === 0 || value.length > MAX_PERCENT_LENGTH) return null;
    const match = /^([0-9]+)%$/.exec(value);
    if (!match) return null;
    const parsed = BigInt(match[1]!);
    if (parsed < 0n || parsed > 100n) return null;
    return { kind: 'percent', percent: Number(parsed), raw: value };
  }
  return null;
}

function classifyStrategy(
  strategy: HpaRolloutDeploymentStrategy | null | undefined,
): StrategyClassification {
  if (!strategy || strategy.type !== 'RollingUpdate') {
    return { kind: 'unknown-strategy' };
  }
  const rollingUpdate = strategy.rollingUpdate;
  if (!rollingUpdate) {
    return { kind: 'missing-max-unavailable' };
  }
  if (rollingUpdate.maxUnavailable === undefined || rollingUpdate.maxUnavailable === null) {
    return { kind: 'missing-max-unavailable' };
  }
  const parsed = parseMaxUnavailable(rollingUpdate.maxUnavailable);
  if (!parsed) {
    return { kind: 'invalid-max-unavailable' };
  }
  return { kind: 'valid', maxUnavailable: parsed };
}

/**
 * Computes Kubernetes Deployment RollingUpdate effective maxUnavailable at desired=minReplicas.
 * Matches Kubernetes GetScaledValueFromIntOrPercent(..., roundUp=false) and MaxUnavailable clamping.
 */
function computeEffectiveMaxUnavailable(
  minReplicas: number,
  maxUnavailable: ParsedMaxUnavailable,
): number {
  if (minReplicas === 0) return 0;
  if (maxUnavailable.kind === 'integer') {
    return Math.min(maxUnavailable.value, minReplicas);
  }
  return Number((BigInt(minReplicas) * BigInt(maxUnavailable.percent)) / 100n);
}

function validateSnapshot(value: unknown): asserts value is HpaRolloutSnapshot {
  const snapshot = asRecord(value);
  if (
    !snapshot ||
    typeof snapshot.sha !== 'string' ||
    !SHA_PATTERN.test(snapshot.sha) ||
    typeof snapshot.complete !== 'boolean' ||
    !isDenseArray(snapshot.workloads) ||
    snapshot.workloads.length > MAX_ENTRIES ||
    !isDenseArray(snapshot.hpas) ||
    snapshot.hpas.length > MAX_ENTRIES
  ) {
    fail();
  }

  for (const entry of snapshot.workloads) {
    const workload = asRecord(entry);
    if (
      !workload ||
      !isNonempty(workload.namespace) ||
      !isNonempty(workload.kind) ||
      !isNonempty(workload.name) ||
      !isNonempty(workload.file, MAX_FILE_LENGTH) ||
      (workload.line !== undefined && !isPositiveLine(workload.line))
    ) {
      fail();
    }
    if (workload.strategy !== undefined && workload.strategy !== null) {
      const strategy = asRecord(workload.strategy);
      if (!strategy) fail();
      if (strategy.rollingUpdate !== undefined && strategy.rollingUpdate !== null) {
        if (!asRecord(strategy.rollingUpdate)) fail();
      }
    }
  }

  for (const entry of snapshot.hpas) {
    const hpa = asRecord(entry);
    if (
      !hpa ||
      !isNonempty(hpa.namespace) ||
      !isNonempty(hpa.name) ||
      !isNonempty(hpa.file, MAX_FILE_LENGTH) ||
      (hpa.line !== undefined && !isPositiveLine(hpa.line))
    ) {
      fail();
    }
    const target = asRecord(hpa.target);
    if (!target || !isNonempty(target.kind) || !isNonempty(target.name)) {
      fail();
    }
  }
}

function validateInput(input: unknown): asserts input is CompareHpaRolloutMinimumReadyFitInput {
  const root = asRecord(input);
  if (!root || !isDenseArray(root.requirements) || root.requirements.length > MAX_ENTRIES) {
    fail();
  }
  const seenRequirements = new Set<string>();
  for (const entry of root.requirements) {
    const req = asRecord(entry);
    if (
      !req ||
      !isNonempty(req.namespace) ||
      !isNonempty(req.kind) ||
      !isNonempty(req.name) ||
      (req.file !== undefined && !isNonempty(req.file, MAX_FILE_LENGTH)) ||
      (req.line !== undefined && (req.file === undefined || !isPositiveLine(req.line))) ||
      (req.minimumAvailableReplicas !== undefined &&
        req.minimumAvailableReplicas !== null &&
        !isNonnegativeInt32(req.minimumAvailableReplicas))
    ) {
      fail();
    }
    const key = targetKey(req.namespace, req.kind, req.name);
    if (seenRequirements.has(key)) fail();
    seenRequirements.add(key);
  }
  validateSnapshot(root.base);
  validateSnapshot(root.head);
}

function indexSnapshot(snapshot: HpaRolloutSnapshot): IndexedSnapshot {
  const workloadsByTarget = new Map<string, HpaRolloutWorkload[]>();
  for (const workload of snapshot.workloads) {
    const key = targetKey(workload.namespace, workload.kind, workload.name);
    const list = workloadsByTarget.get(key) ?? [];
    list.push(workload);
    workloadsByTarget.set(key, list);
  }

  const hpasByTarget = new Map<string, HpaRolloutAutoscaler[]>();
  const hpasByIdentity = new Map<string, HpaRolloutAutoscaler[]>();
  for (const hpa of snapshot.hpas) {
    const tKey = targetKey(hpa.namespace, hpa.target.kind, hpa.target.name);
    const targetList = hpasByTarget.get(tKey) ?? [];
    targetList.push(hpa);
    hpasByTarget.set(tKey, targetList);

    const idKey = hpaIdentityKey(hpa.namespace, hpa.name);
    const idList = hpasByIdentity.get(idKey) ?? [];
    idList.push(hpa);
    hpasByIdentity.set(idKey, idList);
  }

  return { workloadsByTarget, hpasByTarget, hpasByIdentity };
}

function findDuplicateControllers(
  index: IndexedSnapshot,
  key: string,
): readonly HpaRolloutAutoscaler[] {
  const targeting = index.hpasByTarget.get(key) ?? [];
  if (targeting.length > 1) return targeting;
  if (targeting.length === 1) {
    const hpa = targeting[0]!;
    const sameIdentity = index.hpasByIdentity.get(hpaIdentityKey(hpa.namespace, hpa.name)) ?? [];
    if (sameIdentity.length > 1) return sameIdentity;
  }
  return [];
}

/**
 * Compare HPA minimum replicas and a linked Deployment's RollingUpdate maxUnavailable
 * against declared minimum available replica requirements across base and head snapshots.
 *
 * Callers must authorize inputs and bind both snapshots to the intended review revisions.
 */
export function compareHpaRolloutMinimumReadyFit(
  input: CompareHpaRolloutMinimumReadyFitInput,
): CompareHpaRolloutMinimumReadyFitResult {
  validateInput(input);

  const baseSha = input.base.sha;
  const headSha = input.head.sha;

  if (!input.base.complete || !input.head.complete) {
    const side = combineSide(!input.base.complete, !input.head.complete);
    return {
      validatorVersion: HPA_ROLLOUT_MINIMUM_READY_FIT_VERSION,
      evidenceLevel: 'model_inferred',
      baseSha,
      headSha,
      status: 'inconclusive',
      findings: [],
      inconclusive: [
        {
          reason: 'incomplete-snapshot',
          side,
          locations: [],
          baseSha,
          headSha,
          evidenceLevel: 'model_inferred',
          explanation: INCONCLUSIVE_EXPLANATIONS['incomplete-snapshot'],
        },
      ],
      limitations: [...LIMITATIONS],
    };
  }

  const baseIndex = indexSnapshot(input.base);
  const headIndex = indexSnapshot(input.head);

  const requirementsByKey = new Map<string, HpaRolloutMinimumReadyRequirement>();
  const candidateTargets = new Map<string, TargetIdentity>();

  for (const req of input.requirements) {
    const key = targetKey(req.namespace, req.kind, req.name);
    requirementsByKey.set(key, req);
    candidateTargets.set(key, { namespace: req.namespace, kind: req.kind, name: req.name });
  }

  for (const hpa of input.head.hpas) {
    if (hpa.target.kind !== 'Deployment') continue;
    const key = targetKey(hpa.namespace, hpa.target.kind, hpa.target.name);
    if (!candidateTargets.has(key)) {
      candidateTargets.set(key, {
        namespace: hpa.namespace,
        kind: hpa.target.kind,
        name: hpa.target.name,
      });
    }
  }

  const sortedTargets = [...candidateTargets.entries()].sort(([, a], [, b]) => {
    return cmp(a.namespace, b.namespace) || cmp(a.kind, b.kind) || cmp(a.name, b.name);
  });

  const findings: HpaRolloutMinimumReadyFinding[] = [];
  const inconclusive: HpaRolloutMinimumReadyInconclusive[] = [];

  const pushInconclusive = (
    reason: HpaRolloutMinimumReadyInconclusiveReason,
    side: 'base' | 'head' | 'both',
    target: TargetIdentity,
    locations: readonly HpaRolloutSourceLocation[],
  ) => {
    inconclusive.push({
      reason,
      side,
      target,
      locations: dedupeLocations(locations),
      baseSha,
      headSha,
      evidenceLevel: 'model_inferred',
      explanation: INCONCLUSIVE_EXPLANATIONS[reason],
    });
  };

  for (const [key, target] of sortedTargets) {
    const req = requirementsByKey.get(key);
    const reqLoc = req?.file !== undefined ? [makeLocation(req.file, req.line)] : [];
    const baseWorkloads = baseIndex.workloadsByTarget.get(key) ?? [];
    const headWorkloads = headIndex.workloadsByTarget.get(key) ?? [];
    const baseHpas = baseIndex.hpasByTarget.get(key) ?? [];
    const headHpas = headIndex.hpasByTarget.get(key) ?? [];

    if (target.kind !== 'Deployment') {
      pushInconclusive('unsupported-workload-kind', 'both', target, [
        ...reqLoc,
        ...baseWorkloads.map((w) => makeLocation(w.file, w.line)),
        ...headWorkloads.map((w) => makeLocation(w.file, w.line)),
      ]);
      continue;
    }

    if (baseWorkloads.length > 1 || headWorkloads.length > 1) {
      const locs = [
        ...(baseWorkloads.length > 1 ? baseWorkloads : []),
        ...(headWorkloads.length > 1 ? headWorkloads : []),
      ].map((w) => makeLocation(w.file, w.line));
      pushInconclusive(
        'duplicate-workload',
        combineSide(baseWorkloads.length > 1, headWorkloads.length > 1),
        target,
        locs,
      );
      continue;
    }

    const baseDupControllers = findDuplicateControllers(baseIndex, key);
    const headDupControllers = findDuplicateControllers(headIndex, key);
    if (baseDupControllers.length > 0 || headDupControllers.length > 0) {
      const locs = [...baseDupControllers, ...headDupControllers].map((h) =>
        makeLocation(h.file, h.line),
      );
      pushInconclusive(
        'duplicate-controller',
        combineSide(baseDupControllers.length > 0, headDupControllers.length > 0),
        target,
        locs,
      );
      continue;
    }

    if (
      !req ||
      req.minimumAvailableReplicas === undefined ||
      req.minimumAvailableReplicas === null
    ) {
      pushInconclusive('missing-requirement', 'head', target, [
        ...reqLoc,
        ...headWorkloads.map((w) => makeLocation(w.file, w.line)),
        ...headHpas.map((h) => makeLocation(h.file, h.line)),
      ]);
      continue;
    }

    if (baseWorkloads.length === 0 || headWorkloads.length === 0) {
      pushInconclusive(
        'unresolved-target',
        combineSide(baseWorkloads.length === 0, headWorkloads.length === 0),
        target,
        [
          ...reqLoc,
          ...baseWorkloads.map((w) => makeLocation(w.file, w.line)),
          ...headWorkloads.map((w) => makeLocation(w.file, w.line)),
          ...baseHpas.map((h) => makeLocation(h.file, h.line)),
          ...headHpas.map((h) => makeLocation(h.file, h.line)),
        ],
      );
      continue;
    }

    if (baseHpas.length === 0 || headHpas.length === 0) {
      pushInconclusive(
        'unresolved-controller',
        combineSide(baseHpas.length === 0, headHpas.length === 0),
        target,
        [
          ...reqLoc,
          ...baseWorkloads.map((w) => makeLocation(w.file, w.line)),
          ...headWorkloads.map((w) => makeLocation(w.file, w.line)),
          ...baseHpas.map((h) => makeLocation(h.file, h.line)),
          ...headHpas.map((h) => makeLocation(h.file, h.line)),
        ],
      );
      continue;
    }

    const baseWorkload = baseWorkloads[0]!;
    const headWorkload = headWorkloads[0]!;
    const baseHpa = baseHpas[0]!;
    const headHpa = headHpas[0]!;

    const baseMin = classifyMinReplicas(baseHpa.minReplicas);
    const headMin = classifyMinReplicas(headHpa.minReplicas);
    if (baseMin.kind !== 'valid' || headMin.kind !== 'valid') {
      const matchKind =
        baseMin.kind === 'invalid' || headMin.kind === 'invalid' ? 'invalid' : 'missing';
      const reason = matchKind === 'invalid' ? 'invalid-min-replicas' : 'missing-min-replicas';
      const locs = [
        ...(baseMin.kind === matchKind ? [makeLocation(baseHpa.file, baseHpa.line)] : []),
        ...(headMin.kind === matchKind ? [makeLocation(headHpa.file, headHpa.line)] : []),
      ];
      pushInconclusive(
        reason,
        combineSide(baseMin.kind === matchKind, headMin.kind === matchKind),
        target,
        locs,
      );
      continue;
    }

    const baseStrategy = classifyStrategy(baseWorkload.strategy);
    const headStrategy = classifyStrategy(headWorkload.strategy);
    if (baseStrategy.kind !== 'valid' || headStrategy.kind !== 'valid') {
      const reason: 'unknown-strategy' | 'invalid-max-unavailable' | 'missing-max-unavailable' =
        baseStrategy.kind === 'unknown-strategy' || headStrategy.kind === 'unknown-strategy'
          ? 'unknown-strategy'
          : baseStrategy.kind === 'invalid-max-unavailable' ||
              headStrategy.kind === 'invalid-max-unavailable'
            ? 'invalid-max-unavailable'
            : 'missing-max-unavailable';
      const locs = [
        ...(baseStrategy.kind === reason
          ? [makeLocation(baseWorkload.file, baseWorkload.line)]
          : []),
        ...(headStrategy.kind === reason
          ? [makeLocation(headWorkload.file, headWorkload.line)]
          : []),
      ];
      pushInconclusive(
        reason,
        combineSide(baseStrategy.kind === reason, headStrategy.kind === reason),
        target,
        locs,
      );
      continue;
    }

    const beforeEffective = computeEffectiveMaxUnavailable(
      baseMin.value,
      baseStrategy.maxUnavailable,
    );
    const beforeMinimumAvailable = baseMin.value - beforeEffective;
    const afterEffective = computeEffectiveMaxUnavailable(
      headMin.value,
      headStrategy.maxUnavailable,
    );
    const afterMinimumAvailable = headMin.value - afterEffective;
    const requiredMinimumAvailable = req.minimumAvailableReplicas;

    if (
      beforeMinimumAvailable >= requiredMinimumAvailable &&
      afterMinimumAvailable < requiredMinimumAvailable
    ) {
      findings.push({
        code: 'newly-insufficient-minimum-ready',
        workload: {
          namespace: headWorkload.namespace,
          kind: 'Deployment',
          name: headWorkload.name,
          file: headWorkload.file,
          ...(headWorkload.line === undefined ? {} : { line: headWorkload.line }),
        },
        autoscaler: {
          namespace: headHpa.namespace,
          name: headHpa.name,
          file: headHpa.file,
          ...(headHpa.line === undefined ? {} : { line: headHpa.line }),
        },
        requiredMinimumAvailable,
        ...(req.file === undefined
          ? {}
          : { requirementLocation: makeLocation(req.file, req.line) }),
        before: {
          minReplicas: baseMin.value,
          maxUnavailable: baseStrategy.maxUnavailable.raw,
          effectiveMaxUnavailable: beforeEffective,
          minimumAvailableReplicas: beforeMinimumAvailable,
          workloadLocation: makeLocation(baseWorkload.file, baseWorkload.line),
          autoscalerName: baseHpa.name,
          autoscalerLocation: makeLocation(baseHpa.file, baseHpa.line),
        },
        after: {
          minReplicas: headMin.value,
          maxUnavailable: headStrategy.maxUnavailable.raw,
          effectiveMaxUnavailable: afterEffective,
          minimumAvailableReplicas: afterMinimumAvailable,
          workloadLocation: makeLocation(headWorkload.file, headWorkload.line),
          autoscalerName: headHpa.name,
          autoscalerLocation: makeLocation(headHpa.file, headHpa.line),
        },
        deficit: requiredMinimumAvailable - afterMinimumAvailable,
        baseSha,
        headSha,
        evidenceLevel: 'model_inferred',
        explanation: FINDING_EXPLANATION,
      });
    }
  }

  findings.sort(
    (a, b) =>
      cmp(a.workload.namespace, b.workload.namespace) ||
      cmp(a.workload.name, b.workload.name) ||
      cmp(a.autoscaler.name, b.autoscaler.name) ||
      cmp(a.workload.file, b.workload.file) ||
      (a.workload.line ?? 0) - (b.workload.line ?? 0),
  );

  inconclusive.sort(
    (a, b) =>
      cmp(a.target?.namespace ?? '', b.target?.namespace ?? '') ||
      cmp(a.target?.kind ?? '', b.target?.kind ?? '') ||
      cmp(a.target?.name ?? '', b.target?.name ?? '') ||
      cmp(a.reason, b.reason) ||
      cmp(a.side, b.side),
  );

  const status: HpaRolloutMinimumReadyFitStatus =
    inconclusive.length > 0
      ? 'inconclusive'
      : findings.length > 0
        ? 'newly-insufficient'
        : 'no-new-deficit';

  return {
    validatorVersion: HPA_ROLLOUT_MINIMUM_READY_FIT_VERSION,
    evidenceLevel: 'model_inferred',
    baseSha,
    headSha,
    status,
    findings,
    inconclusive,
    limitations: [...LIMITATIONS],
  };
}
