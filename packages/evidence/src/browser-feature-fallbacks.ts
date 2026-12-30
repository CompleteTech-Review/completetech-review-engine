/** Offline compatibility projection for explicitly declared feature fallback paths. */
import {
  checkBrowserSupport,
  type BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserTarget,
  type FeatureUsage,
} from './browser-support-check.js';

export const BROWSER_FEATURE_FALLBACKS_VERSION = '1.0.0';

export interface BrowserFeatureFallbackPath {
  readonly id: string;
  /** Every feature in a path is required; separate paths are alternatives. */
  readonly requirements: readonly FeatureUsage[];
}

export interface BrowserFeatureFallbackUsage extends FeatureUsage {
  readonly fallbackPaths: readonly BrowserFeatureFallbackPath[];
}

export interface BrowserFeatureFallbackInput {
  readonly usages: readonly BrowserFeatureFallbackUsage[];
  readonly targets: readonly BrowserTarget[];
  readonly table?: BrowserSupportInput['table'];
  /** When supplied, a different table revision cannot establish fallback support. */
  readonly expectedTableRevision?: string;
}

export type FallbackPathStatus = 'supported' | 'incompatible' | 'unresolved';
export interface BrowserFeatureFallbackPathResult {
  readonly id: string;
  readonly target: BrowserTarget | null;
  readonly status: FallbackPathStatus;
  readonly diagnostics: readonly BrowserSupportDiagnostic[];
}
export interface BrowserFeatureFallbackUsageResult {
  readonly primary: readonly BrowserSupportDiagnostic[];
  readonly supportedPaths: readonly BrowserFeatureFallbackPathResult[];
  readonly incompatiblePaths: readonly BrowserFeatureFallbackPathResult[];
  readonly unresolvedPaths: readonly BrowserFeatureFallbackPathResult[];
  readonly everyPathIncompatible: boolean;
}
export interface BrowserFeatureFallbackResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_FEATURE_FALLBACKS_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly tableRevisionMatches: boolean;
    readonly evidenceLevel: 'static_tool';
  };
  readonly usages: readonly BrowserFeatureFallbackUsageResult[];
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
 * Checks each primary feature and explicitly declared fallback path against the
 * same exact targets and pinned support table. No code feature detection, data
 * download, or browser execution is performed.
 */
export function checkBrowserFeatureFallbacks(
  input: BrowserFeatureFallbackInput,
): BrowserFeatureFallbackResult {
  if (
    !isObject(input) ||
    !Array.isArray(input.usages) ||
    !Array.isArray(input.targets) ||
    input.usages.length > 1000 ||
    input.targets.length > 1000 ||
    (input.expectedTableRevision !== undefined && !isIdentifier(input.expectedTableRevision))
  )
    return invalid();

  const pathIds = new Set<string>();
  let requirementCount = input.usages.length;
  for (const usage of input.usages) {
    if (
      !isObject(usage) ||
      !Array.isArray(usage.fallbackPaths) ||
      usage.fallbackPaths.length > 1000
    )
      return invalid();
    for (const path of usage.fallbackPaths) {
      if (
        !isObject(path) ||
        !isIdentifier(path.id) ||
        pathIds.has(path.id) ||
        !Array.isArray(path.requirements) ||
        path.requirements.length === 0 ||
        path.requirements.length > 1000
      )
        return invalid();
      pathIds.add(path.id);
      requirementCount += path.requirements.length;
    }
  }
  if (requirementCount * Math.max(1, input.targets.length) > 10000) return invalid();

  const primaryCheck = checkBrowserSupport({
    usages: input.usages,
    targets: uniqueTargets(input.targets),
    ...(input.table === undefined ? {} : { table: input.table }),
  });
  const revisionMatches =
    input.expectedTableRevision === undefined ||
    primaryCheck.provenance.tableRevision === input.expectedTableRevision;

  let primaryOffset = 0;
  const usages = input.usages.map((usage) => {
    const targetCount = Math.max(1, input.targets.length);
    const primary = primaryCheck.diagnostics.slice(primaryOffset, primaryOffset + targetCount);
    primaryOffset += targetCount;
    const paths: BrowserFeatureFallbackPathResult[] = [];

    for (const path of usage.fallbackPaths) {
      const checked = checkBrowserSupport({
        usages: path.requirements,
        targets: uniqueTargets(input.targets),
        ...(input.table === undefined ? {} : { table: input.table }),
      });
      const diagnostics = checked.diagnostics;
      const targets = uniqueTargets(input.targets);
      for (const target of targets.length ? targets : [null]) {
        const targetDiagnostics = diagnostics.filter(
          (item) =>
            item.target?.browser === target?.browser && item.target?.version === target?.version,
        );
        const targetHasUnsupported = targetDiagnostics.some(
          (item) => item.status === 'unsupported',
        );
        const targetAllSupported =
          targetDiagnostics.length > 0 &&
          targetDiagnostics.every((item) => item.status === 'supported');
        const targetStatus: FallbackPathStatus = !revisionMatches
          ? 'unresolved'
          : targetHasUnsupported
            ? 'incompatible'
            : targetAllSupported
              ? 'supported'
              : 'unresolved';
        paths.push({
          id: path.id,
          target: target ? { browser: target.browser, version: target.version } : null,
          status: targetStatus,
          diagnostics: targetDiagnostics,
        });
      }
    }

    const supportedPaths = paths.filter((path) => path.status === 'supported');
    const incompatiblePaths = paths.filter((path) => path.status === 'incompatible');
    const unresolvedPaths = paths.filter((path) => path.status === 'unresolved');
    const pathsByTargetCount = Math.max(1, uniqueTargets(input.targets).length);
    const everyPathIncompatible =
      usage.fallbackPaths.length > 0 &&
      Array.from({ length: usage.fallbackPaths.length }, (_, index) =>
        paths.slice(index * pathsByTargetCount, (index + 1) * pathsByTargetCount),
      ).every(
        (perTarget) =>
          perTarget.length > 0 && perTarget.every((path) => path.status === 'incompatible'),
      );
    return { primary, supportedPaths, incompatiblePaths, unresolvedPaths, everyPathIncompatible };
  });

  return {
    provenance: {
      validatorVersion: BROWSER_FEATURE_FALLBACKS_VERSION,
      checkVersion: primaryCheck.provenance.validatorVersion,
      tableRevision: primaryCheck.provenance.tableRevision,
      tableRevisionMatches: revisionMatches,
      evidenceLevel: 'static_tool',
    },
    usages,
  };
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
