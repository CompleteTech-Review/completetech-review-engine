/** Per-target gaps in explicitly declared browser feature fallback coverage. */
import {
  checkBrowserFeatureFallbacks,
  type BrowserFeatureFallbackInput,
  type FallbackPathStatus,
} from './browser-feature-fallbacks.js';
import type { BrowserSupportDiagnostic, BrowserTarget } from './browser-support-check.js';

export const BROWSER_FALLBACK_TARGET_GAPS_VERSION = '1.0.0';

export type BrowserFallbackTargetGapInput = BrowserFeatureFallbackInput;

export interface BrowserFallbackTargetResult {
  readonly target: BrowserTarget;
  readonly primaryStatus: BrowserSupportDiagnostic['status'];
  readonly status: 'covered' | 'incompatible' | 'unresolved';
  readonly source: BrowserSupportDiagnostic['source'];
  /** Paths that provide support for this exact target. */
  readonly workingFallbackPathIds: readonly string[];
  /** Paths that failed or could not be resolved for this exact target. */
  readonly fallbackPathIds: readonly string[];
}

export interface BrowserFallbackTargetGap {
  readonly target: BrowserTarget;
  readonly status: 'incompatible' | 'unresolved';
  readonly primaryStatus: BrowserSupportDiagnostic['status'];
  readonly source: BrowserSupportDiagnostic['source'];
  readonly fallbackPathIds: readonly string[];
}

export interface BrowserFallbackTargetGapResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_FALLBACK_TARGET_GAPS_VERSION;
    readonly fallbackCheckVersion: string;
    readonly tableRevision: string | null;
    readonly expectedTableRevision: string | null;
    readonly tableRevisionMatches: boolean;
    readonly evidenceLevel: 'static_tool';
  };
  readonly usages: readonly {
    readonly targets: readonly BrowserFallbackTargetResult[];
    readonly gaps: readonly BrowserFallbackTargetGap[];
  }[];
}

/**
 * Joins primary and fallback evidence by exact browser/version. It consumes only
 * caller-normalized usages and the supplied pinned table; it performs no fetch
 * or browser execution.
 */
export function findBrowserFallbackTargetGaps(
  input: BrowserFallbackTargetGapInput,
): BrowserFallbackTargetGapResult {
  const checked = checkBrowserFeatureFallbacks(input);
  const expectedTableRevision = input.expectedTableRevision ?? null;
  const tableRevisionMatches = checked.provenance.tableRevisionMatches;

  const usages = checked.usages.map((usage) => {
    const fallbackByTarget = new Map<string, { id: string; status: FallbackPathStatus }[]>();
    for (const path of [
      ...usage.supportedPaths,
      ...usage.incompatiblePaths,
      ...usage.unresolvedPaths,
    ]) {
      if (path.target === null) continue;
      const key = targetKey(path.target);
      const matches = fallbackByTarget.get(key) ?? [];
      matches.push({ id: path.id, status: path.status });
      fallbackByTarget.set(key, matches);
    }

    const targets: BrowserFallbackTargetResult[] = [];
    const gaps: BrowserFallbackTargetGap[] = [];
    for (const primary of usage.primary) {
      const target = primary.target;
      if (target === null) continue;
      const fallbackPaths = fallbackByTarget.get(targetKey(target)) ?? [];
      const workingFallbackPathIds = fallbackPaths
        .filter((path) => path.status === 'supported')
        .map((path) => path.id);
      const fallbackPathIds = fallbackPaths
        .filter((path) => path.status !== 'supported')
        .map((path) => path.id);
      let status: BrowserFallbackTargetResult['status'];
      if (!tableRevisionMatches) status = 'unresolved';
      else if (primary.status === 'supported' || workingFallbackPathIds.length > 0)
        status = 'covered';
      else if (
        primary.status === 'unsupported' &&
        fallbackPaths.every((path) => path.status === 'incompatible')
      )
        status = 'incompatible';
      else status = 'unresolved';

      const row: BrowserFallbackTargetResult = {
        target,
        primaryStatus: primary.status,
        status,
        source: primary.source,
        workingFallbackPathIds,
        fallbackPathIds,
      };
      targets.push(row);
      if (status !== 'covered') {
        gaps.push({
          target,
          status,
          primaryStatus: primary.status,
          source: primary.source,
          fallbackPathIds,
        });
      }
    }
    return { targets, gaps };
  });

  return {
    provenance: {
      validatorVersion: BROWSER_FALLBACK_TARGET_GAPS_VERSION,
      fallbackCheckVersion: checked.provenance.validatorVersion,
      tableRevision: checked.provenance.tableRevision,
      expectedTableRevision,
      tableRevisionMatches,
      evidenceLevel: 'static_tool',
    },
    usages,
  };
}

function targetKey(target: BrowserTarget): string {
  return JSON.stringify([target.browser, target.version]);
}
