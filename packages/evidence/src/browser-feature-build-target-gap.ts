/**
 * Offline comparison of multi-bundle browser build snapshots. Given normalized
 * browser versions, explicit delivery routes per bundle, required feature sets
 * and caller-supplied support tables, reports targets that previously received
 * a compatible bundle and now receive one lacking a required feature.
 *
 * Uses checkBrowserSupport conventions and supplied data only. Does not fetch
 * caniuse tables, run Browserslist, verify table provenance, or alter live
 * package exports or execution.
 */
import {
  checkBrowserSupport,
  BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserSupportSource,
  type BrowserTarget,
  type SupportStatus,
} from './browser-support-check.js';

export const BROWSER_FEATURE_BUILD_TARGET_GAP_VERSION = '1.0.0';

const LIMIT = 1000;
const MAX_RESULTS = 10_000;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface BuildBundleRequirement {
  readonly feature: string;
  readonly source: BrowserSupportSource;
}

export interface BuildBundle {
  readonly id: string;
  readonly requiredFeatures: readonly BuildBundleRequirement[];
}

export interface BuildDeliveryRoute {
  readonly bundleId: string;
  readonly targets: readonly BrowserTarget[];
  /** Optional tie-breaker when distinct bundles match a target; higher wins. */
  readonly priority?: number;
}

export interface BuildSnapshot {
  readonly complete: boolean;
  readonly versions: readonly BrowserTarget[];
  readonly bundles: readonly BuildBundle[];
  readonly routes: readonly BuildDeliveryRoute[];
  readonly table?: BrowserSupportInput['table'];
}

export interface BrowserFeatureBuildTargetGapInput {
  readonly before: BuildSnapshot;
  readonly after: BuildSnapshot;
}

export type RouteOutcome = 'selected' | 'unrouted' | 'ambiguous' | 'absent';
export type GapAttribution = 'routing' | 'requirements' | 'support-data';
export type GapKind =
  | 'regression'
  | 'unchanged-compatible'
  | 'unchanged-incompatible'
  | 'improved'
  | 'partial'
  | 'inconclusive';

export type InconclusiveReason =
  | 'incomplete-snapshot'
  | 'target-added'
  | 'target-removed'
  | 'unrouted-target'
  | 'ambiguous-route'
  | 'missing-support-data'
  | 'partial-support';

export interface TargetBundleState {
  readonly present: boolean;
  readonly routeOutcome: RouteOutcome;
  readonly bundleId: string | null;
  readonly matchedBundleIds: readonly string[];
  readonly status: SupportStatus | null;
  readonly lackingFeatures: readonly BrowserSupportDiagnostic[];
  readonly partialFeatures: readonly BrowserSupportDiagnostic[];
  readonly unknownFeatures: readonly BrowserSupportDiagnostic[];
}

export interface BrowserFeatureBuildTargetGapDiagnostic {
  readonly target: BrowserTarget;
  readonly kind: GapKind;
  readonly attributions: readonly GapAttribution[];
  readonly inconclusiveReasons: readonly InconclusiveReason[];
  readonly before: TargetBundleState;
  readonly after: TargetBundleState;
}

export interface BrowserFeatureBuildTargetGapResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_FEATURE_BUILD_TARGET_GAP_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: {
      readonly before: string | null;
      readonly after: string | null;
    };
    readonly evidenceLevel: 'static_tool';
  };
  readonly comparisonComplete: boolean;
  readonly absenceClaimAllowed: boolean;
  readonly targets: readonly BrowserFeatureBuildTargetGapDiagnostic[];
  readonly regressions: readonly BrowserFeatureBuildTargetGapDiagnostic[];
  readonly partial: readonly BrowserFeatureBuildTargetGapDiagnostic[];
  readonly inconclusive: readonly BrowserFeatureBuildTargetGapDiagnostic[];
}

interface NormalizedRoute {
  readonly bundleId: string;
  readonly targets: Set<string>;
  readonly priority: number | undefined;
}

interface NormalizedSnapshot {
  readonly complete: boolean;
  readonly versions: Map<string, BrowserTarget>;
  readonly bundles: Map<string, BuildBundle>;
  readonly featureSets: Map<string, string>;
  readonly routesByTarget: Map<string, { bundleId: string; priority: number | undefined }[]>;
  readonly table: BrowserSupportInput['table'] | undefined;
  readonly tableRevision: string | null;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER_PATTERN.test(value);
}

function isDenseArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) return false;
  }
  return true;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function targetKey(target: BrowserTarget): string {
  return JSON.stringify([target.browser, target.version]);
}

function validateTarget(value: unknown): BrowserTarget {
  if (!isObject(value) || !isIdentifier(value.browser) || !isIdentifier(value.version)) {
    return invalid();
  }
  return { browser: value.browser, version: value.version };
}

function normalizeSnapshot(raw: unknown): NormalizedSnapshot {
  if (!isObject(raw) || typeof raw.complete !== 'boolean') return invalid();
  if (!isDenseArray(raw.versions) || raw.versions.length > LIMIT) return invalid();
  if (!isDenseArray(raw.bundles) || raw.bundles.length > LIMIT) return invalid();
  if (!isDenseArray(raw.routes) || raw.routes.length > LIMIT) return invalid();

  const versions = new Map<string, BrowserTarget>();
  for (const item of raw.versions) {
    const target = validateTarget(item);
    const key = targetKey(target);
    if (!versions.has(key)) versions.set(key, target);
  }

  const bundles = new Map<string, BuildBundle>();
  const featureSets = new Map<string, string>();
  let totalRequirements = 0;
  for (const item of raw.bundles) {
    if (!isObject(item) || !isIdentifier(item.id) || bundles.has(item.id)) return invalid();
    if (!isDenseArray(item.requiredFeatures) || item.requiredFeatures.length > LIMIT) {
      return invalid();
    }
    totalRequirements += item.requiredFeatures.length;
    if (totalRequirements > LIMIT) return invalid();

    const requirements: BuildBundleRequirement[] = [];
    const uniqueFeatures = new Set<string>();
    for (const req of item.requiredFeatures) {
      if (!isObject(req) || !isIdentifier(req.feature)) return invalid();
      uniqueFeatures.add(req.feature);
      requirements.push({
        feature: req.feature,
        source: req.source as BrowserSupportSource,
      });
    }
    bundles.set(item.id, { id: item.id, requiredFeatures: requirements });
    featureSets.set(item.id, JSON.stringify([...uniqueFeatures].sort(compareStrings)));
  }

  if (totalRequirements * Math.max(1, versions.size) > MAX_RESULTS) return invalid();

  const table = raw.table as BrowserSupportInput['table'] | undefined;
  // Validate table shape and all requirement source coordinates via checkBrowserSupport.
  const allRequirements = [...bundles.values()].flatMap((bundle) => bundle.requiredFeatures);
  const validationCheck = checkBrowserSupport({
    usages: allRequirements,
    targets: [],
    ...(table === undefined ? {} : { table }),
  });

  const routes: NormalizedRoute[] = [];
  for (const item of raw.routes) {
    if (!isObject(item) || !isIdentifier(item.bundleId) || !bundles.has(item.bundleId)) {
      return invalid();
    }
    if (!isDenseArray(item.targets) || item.targets.length > LIMIT) return invalid();
    if (
      item.priority !== undefined &&
      (typeof item.priority !== 'number' || !Number.isFinite(item.priority))
    ) {
      return invalid();
    }
    const targets = new Set<string>();
    for (const rawTarget of item.targets) {
      targets.add(targetKey(validateTarget(rawTarget)));
    }
    routes.push({ bundleId: item.bundleId, targets, priority: item.priority });
  }

  const routesByTarget = new Map<string, { bundleId: string; priority: number | undefined }[]>();
  for (const route of routes) {
    for (const key of route.targets) {
      const list = routesByTarget.get(key) ?? [];
      list.push({ bundleId: route.bundleId, priority: route.priority });
      routesByTarget.set(key, list);
    }
  }

  return {
    complete: raw.complete,
    versions,
    bundles,
    featureSets,
    routesByTarget,
    table,
    tableRevision: validationCheck.provenance.tableRevision,
  };
}

function resolveRoute(
  snapshot: NormalizedSnapshot,
  tKey: string,
): { routeOutcome: RouteOutcome; bundleId: string | null; matchedBundleIds: string[] } {
  if (!snapshot.versions.has(tKey)) {
    return { routeOutcome: 'absent', bundleId: null, matchedBundleIds: [] };
  }
  const matches = snapshot.routesByTarget.get(tKey) ?? [];
  if (matches.length === 0) {
    return { routeOutcome: 'unrouted', bundleId: null, matchedBundleIds: [] };
  }

  // Collapse multiple routes that point to the same bundle id.
  const bundlePriorities = new Map<string, number | undefined>();
  for (const match of matches) {
    if (!bundlePriorities.has(match.bundleId)) {
      bundlePriorities.set(match.bundleId, match.priority);
    } else {
      const existing = bundlePriorities.get(match.bundleId);
      if (existing !== undefined && match.priority !== undefined) {
        bundlePriorities.set(match.bundleId, Math.max(existing, match.priority));
      } else {
        bundlePriorities.set(match.bundleId, undefined);
      }
    }
  }

  const matchedBundleIds = [...bundlePriorities.keys()].sort(compareStrings);
  if (matchedBundleIds.length === 1) {
    return { routeOutcome: 'selected', bundleId: matchedBundleIds[0]!, matchedBundleIds };
  }

  // Overlapping distinct bundles require finite priorities on every candidate and a unique max.
  const entries = matchedBundleIds.map((bundleId) => ({
    bundleId,
    priority: bundlePriorities.get(bundleId),
  }));
  if (entries.some((entry) => entry.priority === undefined)) {
    return { routeOutcome: 'ambiguous', bundleId: null, matchedBundleIds };
  }

  const maxPriority = Math.max(...entries.map((entry) => entry.priority!));
  const winners = entries.filter((entry) => entry.priority === maxPriority);
  if (winners.length !== 1) {
    return { routeOutcome: 'ambiguous', bundleId: null, matchedBundleIds };
  }

  return { routeOutcome: 'selected', bundleId: winners[0]!.bundleId, matchedBundleIds };
}

function summarizeDiagnostics(diagnostics: readonly BrowserSupportDiagnostic[]): {
  status: SupportStatus;
  lackingFeatures: BrowserSupportDiagnostic[];
  partialFeatures: BrowserSupportDiagnostic[];
  unknownFeatures: BrowserSupportDiagnostic[];
} {
  const lackingFeatures: BrowserSupportDiagnostic[] = [];
  const partialFeatures: BrowserSupportDiagnostic[] = [];
  const unknownFeatures: BrowserSupportDiagnostic[] = [];

  for (const diag of diagnostics) {
    if (diag.status === 'unsupported') lackingFeatures.push(diag);
    else if (diag.status === 'partial') partialFeatures.push(diag);
    else if (diag.status === 'unknown') unknownFeatures.push(diag);
  }

  const sortDiags = (list: BrowserSupportDiagnostic[]) =>
    list.sort(
      (a, b) =>
        compareStrings(a.feature, b.feature) ||
        compareStrings(a.source.path, b.source.path) ||
        a.source.line - b.source.line ||
        compareStrings(a.reason, b.reason),
    );
  sortDiags(lackingFeatures);
  sortDiags(partialFeatures);
  sortDiags(unknownFeatures);

  let status: SupportStatus = 'supported';
  if (lackingFeatures.length > 0) status = 'unsupported';
  else if (unknownFeatures.length > 0) status = 'unknown';
  else if (partialFeatures.length > 0) status = 'partial';

  return { status, lackingFeatures, partialFeatures, unknownFeatures };
}

function evaluateBundleOnTarget(
  snapshot: NormalizedSnapshot,
  bundleId: string,
  target: BrowserTarget,
): {
  status: SupportStatus;
  lackingFeatures: BrowserSupportDiagnostic[];
  partialFeatures: BrowserSupportDiagnostic[];
  unknownFeatures: BrowserSupportDiagnostic[];
  diagnostics: readonly BrowserSupportDiagnostic[];
} {
  const bundle = snapshot.bundles.get(bundleId)!;
  if (bundle.requiredFeatures.length === 0) {
    return {
      status: 'supported',
      lackingFeatures: [],
      partialFeatures: [],
      unknownFeatures: [],
      diagnostics: [],
    };
  }
  const checked = checkBrowserSupport({
    usages: bundle.requiredFeatures,
    targets: [target],
    ...(snapshot.table === undefined ? {} : { table: snapshot.table }),
  });
  return {
    ...summarizeDiagnostics(checked.diagnostics),
    diagnostics: checked.diagnostics,
  };
}

function evaluateState(snapshot: NormalizedSnapshot, target: BrowserTarget): TargetBundleState {
  const tKey = targetKey(target);
  const route = resolveRoute(snapshot, tKey);
  if (route.routeOutcome !== 'selected' || route.bundleId === null) {
    return {
      present: snapshot.versions.has(tKey),
      routeOutcome: route.routeOutcome,
      bundleId: null,
      matchedBundleIds: route.matchedBundleIds,
      status: null,
      lackingFeatures: [],
      partialFeatures: [],
      unknownFeatures: [],
    };
  }
  const evaluated = evaluateBundleOnTarget(snapshot, route.bundleId, target);
  return {
    present: true,
    routeOutcome: 'selected',
    bundleId: route.bundleId,
    matchedBundleIds: route.matchedBundleIds,
    status: evaluated.status,
    lackingFeatures: evaluated.lackingFeatures,
    partialFeatures: evaluated.partialFeatures,
    unknownFeatures: evaluated.unknownFeatures,
  };
}

function diagnosticSignature(diag: BrowserSupportDiagnostic): string {
  return JSON.stringify([diag.status, diag.reason, diag.flags]);
}

function hasSupportDataChanged(
  beforeTable: BrowserSupportInput['table'] | undefined,
  afterTable: BrowserSupportInput['table'] | undefined,
  bundle: BuildBundle,
  target: BrowserTarget,
): boolean {
  if (bundle.requiredFeatures.length === 0) return false;
  const beforeCheck = checkBrowserSupport({
    usages: bundle.requiredFeatures,
    targets: [target],
    ...(beforeTable === undefined ? {} : { table: beforeTable }),
  });
  const afterCheck = checkBrowserSupport({
    usages: bundle.requiredFeatures,
    targets: [target],
    ...(afterTable === undefined ? {} : { table: afterTable }),
  });
  for (let i = 0; i < beforeCheck.diagnostics.length; i += 1) {
    if (
      diagnosticSignature(beforeCheck.diagnostics[i]!) !==
      diagnosticSignature(afterCheck.diagnostics[i]!)
    ) {
      return true;
    }
  }
  return false;
}

function attributeChange(
  before: NormalizedSnapshot,
  after: NormalizedSnapshot,
  beforeState: TargetBundleState,
  afterState: TargetBundleState,
  target: BrowserTarget,
): GapAttribution[] {
  const attributions = new Set<GapAttribution>();

  if (beforeState.present && afterState.present) {
    const routesChanged =
      beforeState.routeOutcome !== afterState.routeOutcome ||
      beforeState.bundleId !== afterState.bundleId ||
      JSON.stringify(beforeState.matchedBundleIds) !== JSON.stringify(afterState.matchedBundleIds);
    if (routesChanged) {
      attributions.add('routing');
    }
  }

  if (afterState.bundleId !== null) {
    const beforeFeatureSet = before.featureSets.get(afterState.bundleId);
    const afterFeatureSet = after.featureSets.get(afterState.bundleId);
    if (beforeFeatureSet !== undefined && beforeFeatureSet !== afterFeatureSet) {
      attributions.add('requirements');
    }

    const afterBundle = after.bundles.get(afterState.bundleId)!;
    if (hasSupportDataChanged(before.table, after.table, afterBundle, target)) {
      attributions.add('support-data');
    }
  }

  return [...attributions].sort(compareStrings);
}

/**
 * Compares before and after multi-bundle browser build snapshots and reports
 * target-level regressions, unchanged compatible fallbacks, partial results,
 * and inconclusive comparisons with deterministic attribution.
 */
export function assessBrowserFeatureBuildTargetGap(
  input: BrowserFeatureBuildTargetGapInput,
): BrowserFeatureBuildTargetGapResult {
  if (!isObject(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);

  const allTargets = new Map<string, BrowserTarget>();
  for (const [k, v] of before.versions) allTargets.set(k, v);
  for (const [k, v] of after.versions) if (!allTargets.has(k)) allTargets.set(k, v);

  const sortedTargets = [...allTargets.values()].sort(
    (a, b) => compareStrings(a.browser, b.browser) || compareStrings(a.version, b.version),
  );

  const targets: BrowserFeatureBuildTargetGapDiagnostic[] = [];
  const incompleteSnapshot = !before.complete || !after.complete;

  for (const target of sortedTargets) {
    const beforeState = evaluateState(before, target);
    const afterState = evaluateState(after, target);
    const attributions = attributeChange(before, after, beforeState, afterState, target);
    const inconclusiveReasons = new Set<InconclusiveReason>();
    let kind: GapKind;

    if (incompleteSnapshot) inconclusiveReasons.add('incomplete-snapshot');
    if (!beforeState.present && afterState.present) inconclusiveReasons.add('target-added');
    if (beforeState.present && !afterState.present) inconclusiveReasons.add('target-removed');
    if (beforeState.routeOutcome === 'unrouted' || afterState.routeOutcome === 'unrouted') {
      inconclusiveReasons.add('unrouted-target');
    }
    if (beforeState.routeOutcome === 'ambiguous' || afterState.routeOutcome === 'ambiguous') {
      inconclusiveReasons.add('ambiguous-route');
    }

    if (inconclusiveReasons.size > 0) {
      kind = 'inconclusive';
    } else if (beforeState.status === 'supported' && afterState.status === 'unsupported') {
      kind = 'regression';
    } else if (beforeState.status === 'supported' && afterState.status === 'supported') {
      kind = 'unchanged-compatible';
    } else if (beforeState.status === 'unsupported' && afterState.status === 'unsupported') {
      kind = 'unchanged-incompatible';
    } else if (beforeState.status === 'unsupported' && afterState.status === 'supported') {
      kind = 'improved';
    } else if (beforeState.status === 'unknown' || afterState.status === 'unknown') {
      inconclusiveReasons.add('missing-support-data');
      kind = 'inconclusive';
    } else if (afterState.status === 'unsupported' && beforeState.status === 'partial') {
      inconclusiveReasons.add('partial-support');
      kind = 'inconclusive';
    } else {
      inconclusiveReasons.add('partial-support');
      kind = 'partial';
    }

    targets.push({
      target: { browser: target.browser, version: target.version },
      kind,
      attributions,
      inconclusiveReasons: [...inconclusiveReasons].sort(compareStrings),
      before: beforeState,
      after: afterState,
    });
  }

  const regressions = targets.filter((entry) => entry.kind === 'regression');
  const partial = targets.filter((entry) => entry.kind === 'partial');
  const inconclusive = targets.filter((entry) => entry.kind === 'inconclusive');
  const comparisonComplete = !incompleteSnapshot && inconclusive.length === 0;
  const absenceClaimAllowed = comparisonComplete && targets.length > 0;

  return {
    provenance: {
      validatorVersion: BROWSER_FEATURE_BUILD_TARGET_GAP_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision: {
        before: before.tableRevision,
        after: after.tableRevision,
      },
      evidenceLevel: 'static_tool',
    },
    comparisonComplete,
    absenceClaimAllowed,
    targets,
    regressions,
    partial,
    inconclusive,
  };
}
