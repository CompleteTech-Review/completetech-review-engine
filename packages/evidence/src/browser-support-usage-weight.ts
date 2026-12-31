/** Offline weighted comparison of normalized required-feature support observations. */
export const BROWSER_SUPPORT_USAGE_WEIGHT_VERSION = '1.0.0';

import type { SupportStatus } from './browser-support-check.js';

const MAX_TARGETS = 1000;
const MAX_FEATURES = 1000;
const MAX_OBSERVATIONS = 10_000;

export interface WeightedBrowserTarget {
  readonly browser: string;
  readonly version: string;
  readonly weight: number;
}

export interface BrowserSupportObservation {
  readonly browser: string;
  readonly version: string;
  readonly feature: string;
  readonly status: SupportStatus;
}

export interface BrowserSupportUsageWeightInput {
  readonly requiredFeatures: readonly string[];
  readonly targets: readonly WeightedBrowserTarget[];
  readonly before: readonly BrowserSupportObservation[];
  readonly after: readonly BrowserSupportObservation[];
  readonly tableRevision?: string;
}

export interface BrowserSupportTargetWitness extends WeightedBrowserTarget {
  readonly before: 'affected' | 'unaffected' | 'uncertain';
  readonly after: 'affected' | 'unaffected' | 'uncertain';
  readonly unsupportedFeatures: readonly string[];
  readonly uncertainFeatures: readonly string[];
}

export interface BrowserSupportUsageWeightResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_SUPPORT_USAGE_WEIGHT_VERSION;
    readonly tableRevision: string | null;
    readonly evidenceLevel: 'static_tool' | 'unknown';
  };
  readonly denominator: number;
  readonly newlyAffectedWeight: number;
  readonly recoveredWeight: number;
  readonly unresolvedWeight: number;
  readonly newlyAffected: readonly BrowserSupportTargetWitness[];
  readonly recovered: readonly BrowserSupportTargetWitness[];
  readonly unresolved: readonly BrowserSupportTargetWitness[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function targetKey(browser: string, version: string): string {
  return JSON.stringify([browser, version]);
}

function observationKey(browser: string, version: string, feature: string): string {
  return JSON.stringify([browser, version, feature]);
}

function normalizeObservations(
  value: unknown,
  targets: ReadonlySet<string>,
  features: ReadonlySet<string>,
): Map<string, SupportStatus> {
  if (!Array.isArray(value) || value.length > MAX_OBSERVATIONS) return invalid();
  const observations = new Map<string, SupportStatus>();
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) return invalid();
    const item = value[i];
    if (
      !isObject(item) ||
      !identifier(item.browser) ||
      !identifier(item.version) ||
      !identifier(item.feature) ||
      !['supported', 'unsupported', 'partial', 'unknown'].includes(item.status as string)
    )
      return invalid();
    const target = targetKey(item.browser, item.version);
    if (!targets.has(target) || !features.has(item.feature)) return invalid();
    const key = observationKey(item.browser, item.version, item.feature);
    if (observations.has(key)) return invalid();
    observations.set(key, item.status as SupportStatus);
  }
  return observations;
}

function stateFor(
  target: WeightedBrowserTarget,
  features: readonly string[],
  observations: ReadonlyMap<string, SupportStatus>,
): { state: BrowserSupportTargetWitness['before']; unsupported: string[]; uncertain: string[] } {
  const unsupported: string[] = [];
  const uncertain: string[] = [];
  for (const feature of features) {
    const status = observations.get(observationKey(target.browser, target.version, feature));
    if (status === 'unsupported') unsupported.push(feature);
    else if (status !== 'supported') uncertain.push(feature);
  }
  return {
    state: unsupported.length ? 'affected' : uncertain.length ? 'uncertain' : 'unaffected',
    unsupported,
    uncertain,
  };
}

function witnessOrder(a: BrowserSupportTargetWitness, b: BrowserSupportTargetWitness): number {
  return a.browser < b.browser
    ? -1
    : a.browser > b.browser
      ? 1
      : a.version < b.version
        ? -1
        : a.version > b.version
          ? 1
          : 0;
}

/** Measures weighted cohort transitions without multiplying a target by feature count. */
export function measureBrowserSupportUsageWeight(
  input: BrowserSupportUsageWeightInput,
): BrowserSupportUsageWeightResult {
  if (!isObject(input)) return invalid();
  const { requiredFeatures, targets } = input;
  if (
    !Array.isArray(requiredFeatures) ||
    requiredFeatures.length === 0 ||
    requiredFeatures.length > MAX_FEATURES ||
    !Array.isArray(targets) ||
    targets.length === 0 ||
    targets.length > MAX_TARGETS ||
    (input.tableRevision !== undefined && !identifier(input.tableRevision))
  )
    return invalid();

  const featureSet = new Set<string>();
  for (let i = 0; i < requiredFeatures.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(requiredFeatures, i)) return invalid();
    const feature = requiredFeatures[i];
    if (!identifier(feature) || featureSet.has(feature)) return invalid();
    featureSet.add(feature);
  }

  const targetSet = new Set<string>();
  let denominator = 0;
  for (let i = 0; i < targets.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(targets, i)) return invalid();
    const target = targets[i];
    if (
      !isObject(target) ||
      !identifier(target.browser) ||
      !identifier(target.version) ||
      typeof target.weight !== 'number' ||
      !Number.isSafeInteger(target.weight) ||
      target.weight < 0
    )
      return invalid();
    const key = targetKey(target.browser, target.version);
    if (targetSet.has(key)) return invalid();
    targetSet.add(key);
    denominator += target.weight;
    if (!Number.isSafeInteger(denominator)) return invalid();
  }
  if (targets.length * requiredFeatures.length > MAX_OBSERVATIONS) return invalid();

  const before = normalizeObservations(input.before, targetSet, featureSet);
  const after = normalizeObservations(input.after, targetSet, featureSet);
  const newlyAffected: BrowserSupportTargetWitness[] = [];
  const recovered: BrowserSupportTargetWitness[] = [];
  const unresolved: BrowserSupportTargetWitness[] = [];
  let newlyAffectedWeight = 0;
  let recoveredWeight = 0;
  let unresolvedWeight = 0;

  for (const target of targets) {
    const beforeState = stateFor(target, requiredFeatures, before);
    const afterState = stateFor(target, requiredFeatures, after);
    let bucket: BrowserSupportTargetWitness[] | undefined;
    if (target.weight > 0) {
      if (beforeState.state === 'unaffected' && afterState.state === 'affected') {
        bucket = newlyAffected;
        newlyAffectedWeight += target.weight;
      } else if (beforeState.state === 'affected' && afterState.state === 'unaffected') {
        bucket = recovered;
        recoveredWeight += target.weight;
      } else if (beforeState.state === 'uncertain' || afterState.state === 'uncertain') {
        bucket = unresolved;
        unresolvedWeight += target.weight;
      }
    }
    if (bucket) {
      bucket.push({
        ...target,
        before: beforeState.state,
        after: afterState.state,
        unsupportedFeatures: [
          ...new Set([...beforeState.unsupported, ...afterState.unsupported]),
        ].sort(),
        uncertainFeatures: [...new Set([...beforeState.uncertain, ...afterState.uncertain])].sort(),
      });
    }
  }

  newlyAffected.sort(witnessOrder);
  recovered.sort(witnessOrder);
  unresolved.sort(witnessOrder);
  return {
    provenance: {
      validatorVersion: BROWSER_SUPPORT_USAGE_WEIGHT_VERSION,
      tableRevision: input.tableRevision ?? null,
      evidenceLevel:
        input.tableRevision &&
        before.size === targets.length * requiredFeatures.length &&
        after.size === targets.length * requiredFeatures.length
          ? 'static_tool'
          : 'unknown',
    },
    denominator,
    newlyAffectedWeight,
    recoveredWeight,
    unresolvedWeight,
    newlyAffected,
    recovered,
    unresolved,
  };
}
