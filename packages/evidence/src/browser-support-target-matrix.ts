/** Per-target inventory of feature uses without a supported primary or fallback path. */
import {
  checkBrowserFeatureFallbacks,
  type BrowserFeatureFallbackInput,
  type BrowserFeatureFallbackUsageResult,
} from './browser-feature-fallbacks.js';
import type { BrowserSupportDiagnostic, BrowserTarget } from './browser-support-check.js';

export const BROWSER_SUPPORT_TARGET_MATRIX_VERSION = '1.0.0';

export type BrowserSupportTargetMatrixInput = BrowserFeatureFallbackInput;

export interface BrowserSupportTargetUsage {
  readonly feature: string;
  readonly source: BrowserSupportDiagnostic['source'];
  readonly status: 'incompatible' | 'unresolved';
  /** Unknown primary or fallback table observations for this usage and target. */
  readonly unknown: readonly BrowserSupportDiagnostic[];
  /** Known unsupported primary or fallback requirements for this usage and target. */
  readonly incompatible: readonly BrowserSupportDiagnostic[];
}

export interface BrowserSupportTargetRow {
  readonly target: BrowserTarget | null;
  readonly incompatibleUsages: readonly BrowserSupportTargetUsage[];
  readonly unresolvedUsages: readonly BrowserSupportTargetUsage[];
  readonly incompatibleCount: number;
  readonly unresolvedCount: number;
  readonly lackingSupportedPath: boolean;
}

export interface BrowserSupportTargetMatrixResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_SUPPORT_TARGET_MATRIX_VERSION;
    readonly fallbackVersion: string;
    readonly tableRevision: string | null;
    readonly tableRevisionMatches: boolean;
    readonly evidenceLevel: 'static_tool';
  };
  readonly targets: readonly BrowserSupportTargetRow[];
}

function targetKey(target: BrowserTarget | null): string {
  return JSON.stringify(target ? [target.browser, target.version] : [null, null]);
}

function usageKey(feature: string, source: BrowserSupportDiagnostic['source']): string {
  return JSON.stringify([feature, source.repository, source.revision, source.path, source.line]);
}

function diagnosticKey(diagnostic: BrowserSupportDiagnostic): string {
  return JSON.stringify([
    diagnostic.feature,
    diagnostic.source.repository,
    diagnostic.source.revision,
    diagnostic.source.path,
    diagnostic.source.line,
    diagnostic.reason,
    diagnostic.status,
    diagnostic.flags,
  ]);
}

function sortDiagnostics(diagnostics: BrowserSupportDiagnostic[]): BrowserSupportDiagnostic[] {
  return diagnostics.sort((a, b) => diagnosticKey(a).localeCompare(diagnosticKey(b)));
}

/**
 * Rolls primary and alternative fallback checks into one usage result per exact
 * browser/version. It consumes only caller-supplied normalized data and a pinned
 * support table; it performs no extraction, target resolution, downloads or runs.
 */
export function checkBrowserSupportTargetMatrix(
  input: BrowserSupportTargetMatrixInput,
): BrowserSupportTargetMatrixResult {
  const checked = checkBrowserFeatureFallbacks(input);
  const targetResults = new Map<
    string,
    {
      target: BrowserTarget | null;
      incompatible: Map<string, BrowserSupportTargetUsage>;
      unresolved: Map<string, BrowserSupportTargetUsage>;
    }
  >();

  const allTargets = input.targets.length ? input.targets : [null];
  for (const target of allTargets) {
    const normalizedTarget = target ? { browser: target.browser, version: target.version } : null;
    const key = targetKey(normalizedTarget);
    if (!targetResults.has(key)) {
      targetResults.set(key, {
        target: normalizedTarget,
        incompatible: new Map(),
        unresolved: new Map(),
      });
    }
  }

  input.usages.forEach((usage, index) => {
    const outcome: BrowserFeatureFallbackUsageResult = checked.usages[index]!;
    for (const [key, row] of targetResults) {
      const primary = outcome.primary.find((item) => targetKey(item.target) === key);
      const paths = [
        ...outcome.supportedPaths,
        ...outcome.incompatiblePaths,
        ...outcome.unresolvedPaths,
      ].filter((path) => targetKey(path.target) === key);
      const supported =
        primary?.status === 'supported' ||
        outcome.supportedPaths.some((path) => targetKey(path.target) === key);
      if (supported) continue;

      const diagnostics = [
        ...(primary ? [primary] : []),
        ...paths.flatMap((path) => path.diagnostics),
      ];
      const unknown = sortDiagnostics(diagnostics.filter((item) => item.status === 'unknown'));
      const incompatible = sortDiagnostics(
        diagnostics.filter((item) => item.status === 'unsupported'),
      );
      const allCandidatesIncompatible =
        primary?.status === 'unsupported' && paths.every((path) => path.status === 'incompatible');
      const status = allCandidatesIncompatible ? 'incompatible' : 'unresolved';
      const usageResult: BrowserSupportTargetUsage = {
        feature: usage.feature,
        source: { ...usage.source },
        status,
        unknown,
        incompatible,
      };
      const identity = usageKey(usage.feature, usage.source);
      (status === 'incompatible' ? row.incompatible : row.unresolved).set(identity, usageResult);
    }
  });

  const targets = [...targetResults.values()]
    .sort((a, b) => targetKey(a.target).localeCompare(targetKey(b.target)))
    .map(({ target, incompatible, unresolved }) => {
      const incompatibleUsages = [...incompatible.values()].sort((a, b) =>
        usageKey(a.feature, a.source).localeCompare(usageKey(b.feature, b.source)),
      );
      const unresolvedUsages = [...unresolved.values()].sort((a, b) =>
        usageKey(a.feature, a.source).localeCompare(usageKey(b.feature, b.source)),
      );
      return {
        target,
        incompatibleUsages,
        unresolvedUsages,
        incompatibleCount: incompatibleUsages.length,
        unresolvedCount: unresolvedUsages.length,
        lackingSupportedPath: incompatibleUsages.length + unresolvedUsages.length > 0,
      };
    });

  return {
    provenance: {
      validatorVersion: BROWSER_SUPPORT_TARGET_MATRIX_VERSION,
      fallbackVersion: checked.provenance.validatorVersion,
      tableRevision: checked.provenance.tableRevision,
      tableRevisionMatches: checked.provenance.tableRevisionMatches,
      evidenceLevel: 'static_tool',
    },
    targets,
  };
}
