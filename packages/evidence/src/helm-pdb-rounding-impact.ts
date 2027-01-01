import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export interface HelmPdbSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmPdbWorkloadDocument {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmPdbSource;
  readonly replicas?: unknown;
  readonly templateLabels: Readonly<Record<string, string>>;
}

export interface HelmPdbBudgetDocument {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmPdbSource;
  readonly minAvailable?: unknown;
  readonly maxUnavailable?: unknown;
  readonly selector?: unknown;
}

export interface HelmPdbRenderRevision {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly workloads: readonly HelmPdbWorkloadDocument[];
  readonly budgets: readonly HelmPdbBudgetDocument[];
}

export type HelmPdbSettingField = 'minAvailable' | 'maxUnavailable';
export type HelmPdbAllowanceState = 'zero-replicas' | 'none-allowed' | 'partial' | 'all-desired';

export interface HelmPdbEffectiveAllowance {
  readonly desiredReplicas: number;
  readonly settingField: HelmPdbSettingField;
  readonly rawSetting: number | string;
  readonly settingKind: 'integer' | 'percent';
  readonly percentValue?: number;
  readonly scaledSettingValue: number;
  readonly minHealthyReplicas: number;
  readonly disruptionsAllowed: number;
  readonly allowanceState: HelmPdbAllowanceState;
  readonly roundingApplied: boolean;
}

export type HelmPdbComparisonCode =
  | 'allowance-fell-to-zero'
  | 'allowance-reached-all-desired'
  | 'allowance-decreased'
  | 'allowance-increased'
  | 'effective-allowance-unchanged'
  | 'unchanged';

export type HelmPdbChangeKind =
  'setting-only' | 'replica-only' | 'setting-and-replica' | 'unchanged';

export interface HelmPdbResourceRef {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace: string;
  readonly beforeSource: HelmPdbSource;
  readonly afterSource: HelmPdbSource;
}

export interface HelmPdbRoundingComparison {
  readonly code: HelmPdbComparisonCode;
  readonly changeKind: HelmPdbChangeKind;
  readonly budget: HelmPdbResourceRef;
  readonly workload: HelmPdbResourceRef;
  readonly before: HelmPdbEffectiveAllowance;
  readonly after: HelmPdbEffectiveAllowance;
  readonly disruptionsAllowedDelta: number;
  readonly equivalentSetting: boolean;
  readonly comparisonKind: 'static_configuration_comparison';
  readonly predictsLivePodHealth: false;
  readonly evidenceLevel: 'static_tool';
}

export type HelmPdbDiagnosticCode =
  | 'render-unavailable'
  | 'missing-namespace'
  | 'invalid-selector'
  | 'budget-selector-unmatched'
  | 'ambiguous-budget-selector'
  | 'ambiguous-workload-budgets'
  | 'missing-budget-setting'
  | 'conflicting-budget-settings'
  | 'unsupported-budget-setting'
  | 'unavailable-desired-replicas'
  | 'invalid-desired-replicas'
  | 'duplicate-resource-identity';

export interface HelmPdbRoundingDiagnostic {
  readonly code: HelmPdbDiagnosticCode;
  readonly revision: 'before' | 'after';
  readonly source?: HelmPdbSource;
  readonly relatedSources?: readonly HelmPdbSource[];
  readonly evidenceLevel: 'static_tool';
}

export interface HelmPdbRoundingImpactResult {
  readonly chart: HelmChartIdentity;
  readonly beforeRevision: string;
  readonly afterRevision: string;
  readonly status: 'complete' | 'inconclusive';
  readonly comparisonKind: 'static_configuration_comparison';
  readonly predictsLivePodHealth: false;
  readonly comparisons: readonly HelmPdbRoundingComparison[];
  readonly diagnostics: readonly HelmPdbRoundingDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10000;
const WORKLOAD_KINDS = new Set(['Deployment', 'StatefulSet', 'ReplicaSet']);
const COMPLETENESS_VALUES = new Set<HelmRenderCompleteness>(['complete', 'incomplete', 'failed']);
const PERCENT_RE = /^(?:0|[1-9][0-9]{0,2})%$/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const compareSources = (a: HelmPdbSource, b: HelmPdbSource): number =>
  compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const sourceKey = (source: HelmPdbSource) =>
  JSON.stringify([source.templatePath, source.documentIndex]);

const identityKey = (resource: {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}) =>
  JSON.stringify([resource.namespace ?? null, resource.apiVersion, resource.kind, resource.name]);

function validateSource(value: unknown): HelmPdbSource {
  if (!isPlainObject(value)) throw new Error('invalid normalized input');
  if (!pathValid(value.templatePath)) throw new Error('invalid normalized input');
  if (!Number.isSafeInteger(value.documentIndex) || (value.documentIndex as number) < 0) {
    throw new Error('invalid normalized input');
  }
  return { templatePath: value.templatePath, documentIndex: value.documentIndex as number };
}

function validateLabels(value: unknown): Record<string, string> {
  if (!isPlainObject(value)) throw new Error('invalid normalized input');
  const entries = Object.entries(value);
  if (entries.length > LIMIT) throw new Error('invalid normalized input');
  const result: Record<string, string> = {};
  for (const [key, labelValue] of entries) {
    if (!identifier(key) || typeof labelValue !== 'string' || labelValue.length > 256) {
      throw new Error('invalid normalized input');
    }
    result[key] = labelValue;
  }
  return result;
}

function validateRevision(revision: unknown): HelmPdbRenderRevision {
  if (!isPlainObject(revision)) throw new Error('invalid normalized input');
  if (!isPlainObject(revision.chart)) throw new Error('invalid normalized input');
  if (
    !identifier(revision.chart.name) ||
    !identifier(revision.chart.version) ||
    !identifier(revision.renderRevision) ||
    !COMPLETENESS_VALUES.has(revision.completeness as HelmRenderCompleteness) ||
    !Array.isArray(revision.workloads) ||
    revision.workloads.length > LIMIT ||
    !Array.isArray(revision.budgets) ||
    revision.budgets.length > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }
  if (revision.workloads.length + revision.budgets.length > LIMIT) {
    throw new Error('invalid normalized input');
  }

  const seenSources = new Set<string>();
  const workloads: HelmPdbWorkloadDocument[] = [];
  for (const raw of revision.workloads) {
    if (!isPlainObject(raw)) throw new Error('invalid normalized input');
    if (
      !identifier(raw.apiVersion) ||
      !identifier(raw.kind) ||
      !identifier(raw.name) ||
      (raw.namespace !== undefined && !identifier(raw.namespace))
    ) {
      throw new Error('invalid normalized input');
    }
    const source = validateSource(raw.source);
    const sKey = sourceKey(source);
    if (seenSources.has(sKey)) throw new Error('invalid normalized input');
    seenSources.add(sKey);
    const templateLabels = validateLabels(raw.templateLabels);
    workloads.push({
      apiVersion: raw.apiVersion,
      kind: raw.kind,
      name: raw.name,
      ...(raw.namespace === undefined ? {} : { namespace: raw.namespace }),
      source,
      replicas: raw.replicas,
      templateLabels,
    });
  }

  const budgets: HelmPdbBudgetDocument[] = [];
  for (const raw of revision.budgets) {
    if (!isPlainObject(raw)) throw new Error('invalid normalized input');
    if (
      !identifier(raw.apiVersion) ||
      !identifier(raw.kind) ||
      !identifier(raw.name) ||
      (raw.namespace !== undefined && !identifier(raw.namespace))
    ) {
      throw new Error('invalid normalized input');
    }
    const source = validateSource(raw.source);
    const sKey = sourceKey(source);
    if (seenSources.has(sKey)) throw new Error('invalid normalized input');
    seenSources.add(sKey);
    budgets.push({
      apiVersion: raw.apiVersion,
      kind: raw.kind,
      name: raw.name,
      ...(raw.namespace === undefined ? {} : { namespace: raw.namespace }),
      source,
      ...(Object.hasOwn(raw, 'minAvailable') ? { minAvailable: raw.minAvailable } : {}),
      ...(Object.hasOwn(raw, 'maxUnavailable') ? { maxUnavailable: raw.maxUnavailable } : {}),
      ...(Object.hasOwn(raw, 'selector') ? { selector: raw.selector } : {}),
    });
  }

  return {
    chart: { name: revision.chart.name, version: revision.chart.version },
    renderRevision: revision.renderRevision,
    completeness: revision.completeness as HelmRenderCompleteness,
    workloads,
    budgets,
  };
}

type SelectorOutcome = 'match' | 'no-match' | 'invalid';

function matchSelector(
  selector: unknown,
  labels: Readonly<Record<string, string>>,
): SelectorOutcome {
  if (!isPlainObject(selector)) return 'invalid';
  let clauseCount = 0;
  let matched = true;

  if (selector.matchLabels !== undefined) {
    if (!isPlainObject(selector.matchLabels)) return 'invalid';
    const entries = Object.entries(selector.matchLabels);
    if (entries.length > LIMIT) return 'invalid';
    clauseCount += entries.length;
    for (const [key, value] of entries) {
      if (!identifier(key) || typeof value !== 'string' || value.length > 256) return 'invalid';
      if (!Object.hasOwn(labels, key) || labels[key] !== value) matched = false;
    }
  }

  if (selector.matchExpressions !== undefined) {
    if (!Array.isArray(selector.matchExpressions) || selector.matchExpressions.length > LIMIT) {
      return 'invalid';
    }
    clauseCount += selector.matchExpressions.length;
    for (const raw of selector.matchExpressions) {
      if (!isPlainObject(raw)) return 'invalid';
      const { key, operator, values } = raw;
      if (!identifier(key) || typeof operator !== 'string') return 'invalid';
      const exists = Object.hasOwn(labels, key);
      if (operator === 'In' || operator === 'NotIn') {
        if (
          !Array.isArray(values) ||
          values.length === 0 ||
          values.length > LIMIT ||
          values.some((v) => typeof v !== 'string' || v.length > 256)
        ) {
          return 'invalid';
        }
        const has = exists && (values as string[]).includes(labels[key]!);
        if ((operator === 'In' && !has) || (operator === 'NotIn' && has)) matched = false;
      } else if (operator === 'Exists' || operator === 'DoesNotExist') {
        if (values !== undefined && (!Array.isArray(values) || values.length !== 0)) {
          return 'invalid';
        }
        if ((operator === 'Exists' && !exists) || (operator === 'DoesNotExist' && exists)) {
          matched = false;
        }
      } else {
        return 'invalid';
      }
    }
  }

  if (clauseCount === 0) return 'invalid';
  return matched ? 'match' : 'no-match';
}

interface ParsedBudgetSetting {
  readonly settingField: HelmPdbSettingField;
  readonly rawSetting: number | string;
  readonly settingKind: 'integer' | 'percent';
  readonly percentValue?: number;
  readonly integerValue?: number;
}

function parseBudgetSetting(budget: HelmPdbBudgetDocument):
  | { readonly ok: true; readonly setting: ParsedBudgetSetting }
  | {
      readonly ok: false;
      readonly code:
        'missing-budget-setting' | 'conflicting-budget-settings' | 'unsupported-budget-setting';
    } {
  const hasMin = budget.minAvailable !== undefined && budget.minAvailable !== null;
  const hasMax = budget.maxUnavailable !== undefined && budget.maxUnavailable !== null;

  if (!hasMin && !hasMax) return { ok: false, code: 'missing-budget-setting' };
  if (hasMin && hasMax) return { ok: false, code: 'conflicting-budget-settings' };

  const settingField: HelmPdbSettingField = hasMin ? 'minAvailable' : 'maxUnavailable';
  const raw = hasMin ? budget.minAvailable : budget.maxUnavailable;

  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      return { ok: false, code: 'unsupported-budget-setting' };
    }
    return {
      ok: true,
      setting: {
        settingField,
        rawSetting: raw,
        settingKind: 'integer',
        integerValue: raw,
      },
    };
  }

  if (typeof raw === 'string' && PERCENT_RE.test(raw)) {
    const percentValue = Number(raw.slice(0, -1));
    if (Number.isSafeInteger(percentValue) && percentValue >= 0 && percentValue <= 100) {
      return {
        ok: true,
        setting: {
          settingField,
          rawSetting: raw,
          settingKind: 'percent',
          percentValue,
        },
      };
    }
  }

  return { ok: false, code: 'unsupported-budget-setting' };
}

/** Exact integer ceiling of total * percent / 100 using BigInt to avoid float drift and overflow. */
function ceilPercent(total: number, percent: number): number {
  if (total === 0 || percent === 0) return 0;
  return Number((BigInt(total) * BigInt(percent) + 99n) / 100n);
}

function computeAllowance(
  desiredReplicas: number,
  setting: ParsedBudgetSetting,
): HelmPdbEffectiveAllowance {
  const isPercent = setting.settingKind === 'percent';
  const scaledSettingValue = isPercent
    ? ceilPercent(desiredReplicas, setting.percentValue!)
    : setting.integerValue!;
  const roundingApplied = isPercent
    ? (BigInt(desiredReplicas) * BigInt(setting.percentValue!)) % 100n !== 0n
    : false;

  const minHealthyReplicas =
    setting.settingField === 'minAvailable'
      ? Math.min(desiredReplicas, scaledSettingValue)
      : desiredReplicas - Math.min(desiredReplicas, scaledSettingValue);
  const disruptionsAllowed =
    setting.settingField === 'minAvailable'
      ? Math.max(0, desiredReplicas - scaledSettingValue)
      : Math.min(desiredReplicas, scaledSettingValue);

  const allowanceState: HelmPdbAllowanceState =
    desiredReplicas === 0
      ? 'zero-replicas'
      : disruptionsAllowed === 0
        ? 'none-allowed'
        : disruptionsAllowed >= desiredReplicas
          ? 'all-desired'
          : 'partial';

  return {
    desiredReplicas,
    settingField: setting.settingField,
    rawSetting: setting.rawSetting,
    settingKind: setting.settingKind,
    ...(isPercent ? { percentValue: setting.percentValue! } : {}),
    scaledSettingValue,
    minHealthyReplicas,
    disruptionsAllowed,
    allowanceState,
    roundingApplied,
  };
}

interface MatchedPair {
  readonly pairKey: string;
  readonly namespace: string;
  readonly budget: HelmPdbBudgetDocument;
  readonly workload: HelmPdbWorkloadDocument;
  readonly allowance: HelmPdbEffectiveAllowance;
}

function resolveRevisionPairs(
  revisionName: 'before' | 'after',
  revision: HelmPdbRenderRevision,
): {
  readonly pairs: Map<string, MatchedPair>;
  readonly diagnostics: HelmPdbRoundingDiagnostic[];
} {
  const diagnostics: HelmPdbRoundingDiagnostic[] = [];
  const pairs = new Map<string, MatchedPair>();

  const workloads = revision.workloads.filter(
    (w) => w.apiVersion === 'apps/v1' && WORKLOAD_KINDS.has(w.kind),
  );
  const budgets = revision.budgets.filter(
    (b) => b.apiVersion === 'policy/v1' && b.kind === 'PodDisruptionBudget',
  );

  const workloadIdentityCounts = new Map<string, number>();
  for (const w of workloads) {
    const key = identityKey(w);
    workloadIdentityCounts.set(key, (workloadIdentityCounts.get(key) ?? 0) + 1);
  }
  const budgetIdentityCounts = new Map<string, number>();
  for (const b of budgets) {
    const key = identityKey(b);
    budgetIdentityCounts.set(key, (budgetIdentityCounts.get(key) ?? 0) + 1);
  }

  const eligibleWorkloads: HelmPdbWorkloadDocument[] = [];
  for (const w of workloads) {
    if ((workloadIdentityCounts.get(identityKey(w)) ?? 0) > 1) {
      diagnostics.push({
        code: 'duplicate-resource-identity',
        revision: revisionName,
        source: w.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (w.namespace === undefined) {
      diagnostics.push({
        code: 'missing-namespace',
        revision: revisionName,
        source: w.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    eligibleWorkloads.push(w);
  }

  const eligibleBudgets: HelmPdbBudgetDocument[] = [];
  for (const b of budgets) {
    if ((budgetIdentityCounts.get(identityKey(b)) ?? 0) > 1) {
      diagnostics.push({
        code: 'duplicate-resource-identity',
        revision: revisionName,
        source: b.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (b.namespace === undefined) {
      diagnostics.push({
        code: 'missing-namespace',
        revision: revisionName,
        source: b.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    eligibleBudgets.push(b);
  }

  const budgetToWorkloads = new Map<string, HelmPdbWorkloadDocument[]>();
  const workloadToBudgets = new Map<string, HelmPdbBudgetDocument[]>();

  for (const budget of eligibleBudgets) {
    const bKey = sourceKey(budget.source);
    let selectorValid = true;
    const matched: HelmPdbWorkloadDocument[] = [];

    const initialCheck = matchSelector(budget.selector, {});
    if (initialCheck === 'invalid') {
      selectorValid = false;
    } else {
      for (const workload of eligibleWorkloads) {
        if (workload.namespace !== budget.namespace) continue;
        const outcome = matchSelector(budget.selector, workload.templateLabels);
        if (outcome === 'invalid') {
          selectorValid = false;
          break;
        }
        if (outcome === 'match') matched.push(workload);
      }
    }

    if (!selectorValid) {
      diagnostics.push({
        code: 'invalid-selector',
        revision: revisionName,
        source: budget.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (matched.length === 0) {
      diagnostics.push({
        code: 'budget-selector-unmatched',
        revision: revisionName,
        source: budget.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    budgetToWorkloads.set(bKey, matched);
    for (const w of matched) {
      const wKey = sourceKey(w.source);
      workloadToBudgets.set(wKey, [...(workloadToBudgets.get(wKey) ?? []), budget]);
    }
  }

  const ambiguousWorkloads = new Set<string>();
  for (const [wKey, matchedBudgets] of workloadToBudgets.entries()) {
    if (matchedBudgets.length > 1) {
      ambiguousWorkloads.add(wKey);
      const workload = eligibleWorkloads.find((w) => sourceKey(w.source) === wKey)!;
      diagnostics.push({
        code: 'ambiguous-workload-budgets',
        revision: revisionName,
        source: workload.source,
        relatedSources: matchedBudgets.map((b) => b.source).sort(compareSources),
        evidenceLevel: 'static_tool',
      });
    }
  }

  for (const budget of eligibleBudgets) {
    const bKey = sourceKey(budget.source);
    const matched = budgetToWorkloads.get(bKey);
    if (!matched) continue;

    if (matched.length > 1) {
      diagnostics.push({
        code: 'ambiguous-budget-selector',
        revision: revisionName,
        source: budget.source,
        relatedSources: matched.map((w) => w.source).sort(compareSources),
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    const workload = matched[0]!;
    if (ambiguousWorkloads.has(sourceKey(workload.source))) continue;

    const settingResult = parseBudgetSetting(budget);
    if (!settingResult.ok) {
      diagnostics.push({
        code: settingResult.code,
        revision: revisionName,
        source: budget.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (workload.replicas === undefined || workload.replicas === null) {
      diagnostics.push({
        code: 'unavailable-desired-replicas',
        revision: revisionName,
        source: workload.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (
      typeof workload.replicas !== 'number' ||
      !Number.isSafeInteger(workload.replicas) ||
      workload.replicas < 0
    ) {
      diagnostics.push({
        code: 'invalid-desired-replicas',
        revision: revisionName,
        source: workload.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    const allowance = computeAllowance(workload.replicas, settingResult.setting);
    const pairKey = JSON.stringify([
      budget.namespace!,
      budget.name,
      workload.apiVersion,
      workload.kind,
      workload.name,
    ]);
    pairs.set(pairKey, {
      pairKey,
      namespace: budget.namespace!,
      budget,
      workload,
      allowance,
    });
  }

  return { pairs, diagnostics };
}

function classifyComparison(
  before: HelmPdbEffectiveAllowance,
  after: HelmPdbEffectiveAllowance,
): {
  readonly code: HelmPdbComparisonCode;
  readonly changeKind: HelmPdbChangeKind;
  readonly equivalentSetting: boolean;
} {
  const settingChanged =
    before.settingField !== after.settingField || before.rawSetting !== after.rawSetting;
  const replicasChanged = before.desiredReplicas !== after.desiredReplicas;
  const changeKind: HelmPdbChangeKind =
    settingChanged && replicasChanged
      ? 'setting-and-replica'
      : settingChanged
        ? 'setting-only'
        : replicasChanged
          ? 'replica-only'
          : 'unchanged';

  const allowanceChanged = before.disruptionsAllowed !== after.disruptionsAllowed;
  const equivalentSetting = !allowanceChanged && settingChanged;

  let code: HelmPdbComparisonCode;
  if (after.disruptionsAllowed === 0 && before.disruptionsAllowed > 0) {
    code = 'allowance-fell-to-zero';
  } else if (
    after.desiredReplicas > 0 &&
    after.disruptionsAllowed === after.desiredReplicas &&
    (before.desiredReplicas === 0 || before.disruptionsAllowed < before.desiredReplicas)
  ) {
    code = 'allowance-reached-all-desired';
  } else if (allowanceChanged) {
    code =
      after.disruptionsAllowed < before.disruptionsAllowed
        ? 'allowance-decreased'
        : 'allowance-increased';
  } else if (changeKind !== 'unchanged') {
    code = 'effective-allowance-unchanged';
  } else {
    code = 'unchanged';
  }

  return { code, changeKind, equivalentSetting };
}

const compareDiagnostics = (a: HelmPdbRoundingDiagnostic, b: HelmPdbRoundingDiagnostic): number =>
  compareStrings(a.revision, b.revision) ||
  compareStrings(a.code, b.code) ||
  compareStrings(a.source?.templatePath ?? '', b.source?.templatePath ?? '') ||
  (a.source?.documentIndex ?? -1) - (b.source?.documentIndex ?? -1);

const compareComparisons = (a: HelmPdbRoundingComparison, b: HelmPdbRoundingComparison): number =>
  compareStrings(a.budget.namespace, b.budget.namespace) ||
  compareStrings(a.budget.name, b.budget.name) ||
  compareStrings(a.workload.apiVersion, b.workload.apiVersion) ||
  compareStrings(a.workload.kind, b.workload.kind) ||
  compareStrings(a.workload.name, b.workload.name);

/**
 * Compares static effective voluntary disruption allowances across two rendered chart revisions
 * for explicitly matched PodDisruptionBudgets and workloads using Kubernetes integer rounding.
 * Results are static configuration comparisons and do not predict live pod health.
 */
export function compareHelmPdbRoundingImpact(input: {
  readonly before: HelmPdbRenderRevision;
  readonly after: HelmPdbRenderRevision;
}): HelmPdbRoundingImpactResult {
  if (!isPlainObject(input)) throw new Error('invalid normalized input');
  const before = validateRevision(input.before);
  const after = validateRevision(input.after);

  if (before.chart.name !== after.chart.name || before.chart.version !== after.chart.version) {
    throw new Error('invalid normalized input');
  }

  const unavailable: HelmPdbRoundingDiagnostic[] = [];
  if (before.completeness !== 'complete') {
    unavailable.push({
      code: 'render-unavailable',
      revision: 'before',
      evidenceLevel: 'static_tool',
    });
  }
  if (after.completeness !== 'complete') {
    unavailable.push({
      code: 'render-unavailable',
      revision: 'after',
      evidenceLevel: 'static_tool',
    });
  }
  if (unavailable.length > 0) {
    return {
      chart: before.chart,
      beforeRevision: before.renderRevision,
      afterRevision: after.renderRevision,
      status: 'inconclusive',
      comparisonKind: 'static_configuration_comparison',
      predictsLivePodHealth: false,
      comparisons: [],
      diagnostics: unavailable,
      evidenceCeiling: 'static_tool',
    };
  }

  const resolvedBefore = resolveRevisionPairs('before', before);
  const resolvedAfter = resolveRevisionPairs('after', after);
  const diagnostics = [...resolvedBefore.diagnostics, ...resolvedAfter.diagnostics].sort(
    compareDiagnostics,
  );

  const comparisons: HelmPdbRoundingComparison[] = [];
  for (const [pairKey, beforePair] of resolvedBefore.pairs.entries()) {
    const afterPair = resolvedAfter.pairs.get(pairKey);
    if (!afterPair) continue;
    const { code, changeKind, equivalentSetting } = classifyComparison(
      beforePair.allowance,
      afterPair.allowance,
    );
    comparisons.push({
      code,
      changeKind,
      budget: {
        apiVersion: 'policy/v1',
        kind: 'PodDisruptionBudget',
        name: beforePair.budget.name,
        namespace: beforePair.namespace,
        beforeSource: beforePair.budget.source,
        afterSource: afterPair.budget.source,
      },
      workload: {
        apiVersion: beforePair.workload.apiVersion,
        kind: beforePair.workload.kind,
        name: beforePair.workload.name,
        namespace: beforePair.namespace,
        beforeSource: beforePair.workload.source,
        afterSource: afterPair.workload.source,
      },
      before: beforePair.allowance,
      after: afterPair.allowance,
      disruptionsAllowedDelta:
        afterPair.allowance.disruptionsAllowed - beforePair.allowance.disruptionsAllowed,
      equivalentSetting,
      comparisonKind: 'static_configuration_comparison',
      predictsLivePodHealth: false,
      evidenceLevel: 'static_tool',
    });
  }

  comparisons.sort(compareComparisons);

  return {
    chart: before.chart,
    beforeRevision: before.renderRevision,
    afterRevision: after.renderRevision,
    status: 'complete',
    comparisonKind: 'static_configuration_comparison',
    predictsLivePodHealth: false,
    comparisons,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
