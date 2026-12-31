/** Offline assessment of complete feature flows across exact browser targets. */
import {
  checkBrowserFeatureFallbacks,
  BROWSER_FEATURE_FALLBACKS_VERSION,
  type BrowserFeatureFallbackUsage,
  type BrowserFeatureFallbackUsageResult,
  type BrowserFeatureFallbackPathResult,
} from './browser-feature-fallbacks.js';
import {
  BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserTarget,
} from './browser-support-check.js';

export const BROWSER_TARGET_INTERSECTION_VERSION = '1.0.0';

export interface BrowserTargetIntersectionFlow {
  readonly id: string;
  readonly usages: readonly BrowserFeatureFallbackUsage[];
}

export interface BrowserTargetIntersectionInput {
  readonly flows: readonly BrowserTargetIntersectionFlow[];
  readonly targets: readonly BrowserTarget[];
  readonly table?: BrowserSupportInput['table'];
  readonly expectedTableRevision?: string;
}

export type BrowserTargetIntersectionStatus = 'supported' | 'incompatible' | 'unresolved';

export interface BrowserTargetIntersectionBlockingUsage {
  readonly usageIndex: number;
  readonly primary: readonly BrowserSupportDiagnostic[];
  readonly fallbackPaths: readonly BrowserFeatureFallbackPathResult[];
}

export interface BrowserTargetIntersectionResult {
  readonly flowId: string;
  readonly target: BrowserTarget | null;
  readonly status: BrowserTargetIntersectionStatus;
  readonly blockingUsages: readonly BrowserTargetIntersectionBlockingUsage[];
}

export interface BrowserTargetIntersectionAssessment {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_TARGET_INTERSECTION_VERSION;
    readonly fallbackCheckVersion: typeof BROWSER_FEATURE_FALLBACKS_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly tableRevisionMatches: boolean;
    readonly evidenceLevel: 'static_tool';
  };
  readonly results: readonly BrowserTargetIntersectionResult[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

/**
 * A flow passes on a target when each usage has a supported primary or one
 * wholly supported fallback path on that same target. Inputs are normalized;
 * this function reads only the provided table and does not run browsers.
 */
export function assessBrowserTargetIntersection(
  input: BrowserTargetIntersectionInput,
): BrowserTargetIntersectionAssessment {
  if (
    !isObject(input) ||
    !Array.isArray(input.flows) ||
    !Array.isArray(input.targets) ||
    input.flows.length > 1000 ||
    input.targets.length > 1000 ||
    (input.expectedTableRevision !== undefined && !isIdentifier(input.expectedTableRevision))
  )
    return invalid();

  const flowIds = new Set<string>();
  let totalRequirements = 0;
  for (const flow of input.flows) {
    if (
      !isObject(flow) ||
      !isIdentifier(flow.id) ||
      flowIds.has(flow.id) ||
      !Array.isArray(flow.usages)
    )
      return invalid();
    flowIds.add(flow.id);
    totalRequirements += flow.usages.length;
    for (const usage of flow.usages) {
      if (!isObject(usage) || !Array.isArray(usage.fallbackPaths)) return invalid();
      for (const path of usage.fallbackPaths) {
        if (!isObject(path) || !Array.isArray(path.requirements)) return invalid();
        totalRequirements += path.requirements.length;
      }
    }
  }
  if (totalRequirements * Math.max(1, input.targets.length) > 10_000) return invalid();

  checkBrowserFeatureFallbacks({
    usages: [],
    targets: input.targets,
    ...(input.table === undefined ? {} : { table: input.table }),
    ...(input.expectedTableRevision === undefined
      ? {}
      : { expectedTableRevision: input.expectedTableRevision }),
  });

  const results: BrowserTargetIntersectionResult[] = [];
  let tableRevision: string | null = null;
  let tableRevisionMatches =
    input.expectedTableRevision === undefined ||
    input.table?.revision === input.expectedTableRevision;
  let checkedAny = false;

  for (const flow of input.flows) {
    const normalizedFlow = flow as unknown as BrowserTargetIntersectionFlow;
    const usageResults: BrowserFeatureFallbackUsageResult[] = normalizedFlow.usages.map((usage) => {
      const checked = checkBrowserFeatureFallbacks({
        usages: [usage],
        targets: input.targets,
        ...(input.table === undefined ? {} : { table: input.table }),
        ...(input.expectedTableRevision === undefined
          ? {}
          : { expectedTableRevision: input.expectedTableRevision }),
      });
      if (!checkedAny) {
        checkedAny = true;
        tableRevision = checked.provenance.tableRevision;
        tableRevisionMatches = checked.provenance.tableRevisionMatches;
      }
      return checked.usages[0]!;
    });

    const targets = uniqueTargets(input.targets);
    for (const target of targets.length ? targets : [null]) {
      const blockingUsages: BrowserTargetIntersectionBlockingUsage[] = [];
      let hasIncompatibleUsage = false;
      // An empty flow has no support evidence to establish compatibility, and
      // a null target represents an empty target set rather than an assessable
      // browser. Neither case can produce a supported result.
      let hasUnresolvedUsage = target === null || usageResults.length === 0;
      usageResults.forEach((usageResult: BrowserFeatureFallbackUsageResult, usageIndex: number) => {
        const primary = usageResult.primary.filter((item) => sameTarget(item.target, target));
        const fallbackPaths = [
          ...usageResult.supportedPaths,
          ...usageResult.incompatiblePaths,
          ...usageResult.unresolvedPaths,
        ].filter((path) => sameTarget(path.target, target));
        const primarySupported =
          tableRevisionMatches && primary.some((item) => item.status === 'supported');
        const supportedFallback = fallbackPaths.some((path) => path.status === 'supported');
        if (primarySupported || supportedFallback) return;

        const primaryUnsupported =
          tableRevisionMatches && primary.some((item) => item.status === 'unsupported');
        const paths = fallbackPaths;
        const allFallbacksIncompatible =
          paths.length > 0 && paths.every((path) => path.status === 'incompatible');
        const incompatible = primaryUnsupported && (paths.length === 0 || allFallbacksIncompatible);
        if (incompatible) hasIncompatibleUsage = true;
        else hasUnresolvedUsage = true;
        blockingUsages.push({ usageIndex, primary, fallbackPaths });
      });

      results.push({
        flowId: flow.id,
        target: target ? { browser: target.browser, version: target.version } : null,
        status: hasIncompatibleUsage
          ? 'incompatible'
          : hasUnresolvedUsage
            ? 'unresolved'
            : 'supported',
        blockingUsages,
      });
    }
  }

  if (!checkedAny && input.table) {
    tableRevision = input.table.revision ?? null;
    tableRevisionMatches =
      input.expectedTableRevision === undefined || tableRevision === input.expectedTableRevision;
  }

  return {
    provenance: {
      validatorVersion: BROWSER_TARGET_INTERSECTION_VERSION,
      fallbackCheckVersion: BROWSER_FEATURE_FALLBACKS_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision,
      tableRevisionMatches,
      evidenceLevel: 'static_tool',
    },
    results,
  };
}

function sameTarget(left: BrowserTarget | null, right: BrowserTarget | null): boolean {
  return left?.browser === right?.browser && left?.version === right?.version;
}

function uniqueTargets(targets: readonly BrowserTarget[]): BrowserTarget[] {
  const seen = new Set<string>();
  return targets.filter((target) => {
    const key = JSON.stringify([target.browser, target.version]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
