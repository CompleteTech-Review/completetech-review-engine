/** Compare retained fallback usage sites across revisions using pinned support data. */
import {
  checkBrowserFeatureFallbacks,
  type BrowserFeatureFallbackInput,
  type BrowserFeatureFallbackUsage,
  type BrowserFeatureFallbackResult,
} from './browser-feature-fallbacks.js';
import type { BrowserSupportDiagnostic, BrowserTarget } from './browser-support-check.js';

export const BROWSER_FALLBACK_REGRESSIONS_VERSION = '1.0.0';

export interface IdentifiedFallbackUsage extends BrowserFeatureFallbackUsage {
  readonly id: string;
}
export interface FallbackUsageSnapshot {
  readonly usages: readonly IdentifiedFallbackUsage[];
}
export interface BrowserFallbackRegressionInput {
  readonly before: FallbackUsageSnapshot;
  readonly after: FallbackUsageSnapshot;
  readonly targets: readonly BrowserTarget[];
  readonly table?: BrowserFeatureFallbackInput['table'];
  readonly beforeTable?: BrowserFeatureFallbackInput['table'];
  readonly afterTable?: BrowserFeatureFallbackInput['table'];
  readonly expectedTableRevision?: string;
}
export type FallbackRegressionChange = 'regression' | 'uncertain';
export interface BrowserFallbackRegressionEntry {
  readonly usageId: string;
  readonly pathId: string;
  readonly target: BrowserTarget;
  readonly change: FallbackRegressionChange;
  readonly before: readonly BrowserSupportDiagnostic[];
  readonly after: readonly BrowserSupportDiagnostic[];
  readonly primaryBefore: BrowserSupportDiagnostic;
  readonly primaryAfter: BrowserSupportDiagnostic;
  readonly supportedAlternativesAfter: readonly string[];
}
export interface BrowserFallbackRegressionResult {
  readonly provenance: BrowserFeatureFallbackResult['provenance'] & {
    readonly comparatorVersion: typeof BROWSER_FALLBACK_REGRESSIONS_VERSION;
  };
  readonly retainedUsageIds: readonly string[];
  readonly regressions: readonly BrowserFallbackRegressionEntry[];
  readonly uncertainPaths: readonly BrowserFallbackRegressionEntry[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function normalizeSnapshot(value: unknown): Map<string, IdentifiedFallbackUsage> {
  if (!object(value) || !Array.isArray(value.usages) || value.usages.length > 1000)
    return invalid();
  const result = new Map<string, IdentifiedFallbackUsage>();
  for (const usage of value.usages) {
    if (!object(usage) || !identifier(usage.id) || result.has(usage.id)) return invalid();
    result.set(usage.id, usage as unknown as IdentifiedFallbackUsage);
  }
  return result;
}

/** Finds losses only for retained usage and path IDs on the same exact targets. */
export function findBrowserFallbackRegressions(
  input: BrowserFallbackRegressionInput,
): BrowserFallbackRegressionResult {
  if (
    !object(input) ||
    !Array.isArray(input.targets) ||
    (input.expectedTableRevision !== undefined && !identifier(input.expectedTableRevision))
  )
    return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const retained = [...after.keys()].filter((id) => before.has(id));
  const beforeUsages = retained.map((id) => before.get(id)!);
  const afterUsages = retained.map((id) => after.get(id)!);
  const common = {
    targets: input.targets,
    ...(input.expectedTableRevision === undefined
      ? {}
      : { expectedTableRevision: input.expectedTableRevision }),
  };
  const beforeTable = input.beforeTable ?? input.table;
  const afterTable = input.afterTable ?? input.table;
  const beforeCheck = checkBrowserFeatureFallbacks({
    ...common,
    usages: beforeUsages,
    ...(beforeTable === undefined ? {} : { table: beforeTable }),
  });
  const afterCheck = checkBrowserFeatureFallbacks({
    ...common,
    usages: afterUsages,
    ...(afterTable === undefined ? {} : { table: afterTable }),
  });
  const samePin =
    beforeCheck.provenance.tableRevision === afterCheck.provenance.tableRevision &&
    beforeCheck.provenance.tableRevisionMatches &&
    afterCheck.provenance.tableRevisionMatches;
  const regressions: BrowserFallbackRegressionEntry[] = [];
  const uncertainPaths: BrowserFallbackRegressionEntry[] = [];

  for (let index = 0; index < retained.length; index += 1) {
    const usageId = retained[index]!;
    const beforeUsage = beforeUsages[index]!;
    const afterUsage = afterUsages[index]!;
    const beforeResult = beforeCheck.usages[index]!;
    const afterResult = afterCheck.usages[index]!;
    for (const oldPath of beforeUsage.fallbackPaths) {
      for (const target of new Set(input.targets.map((t) => `${t.browser}\0${t.version}`))) {
        const [browser, version] = target.split('\0');
        const targetValue = input.targets.find(
          (t) => t.browser === browser && t.version === version,
        )!;
        const oldPathResult = beforeResult.supportedPaths
          .concat(beforeResult.incompatiblePaths, beforeResult.unresolvedPaths)
          .find(
            (path) =>
              path.id === oldPath.id &&
              path.target?.browser === browser &&
              path.target?.version === version,
          );
        const newPathResult = afterResult.supportedPaths
          .concat(afterResult.incompatiblePaths, afterResult.unresolvedPaths)
          .find(
            (path) =>
              path.id === oldPath.id &&
              path.target?.browser === browser &&
              path.target?.version === version,
          );
        const primaryBefore = beforeResult.primary.find(
          (d) => d.target?.browser === browser && d.target?.version === version,
        );
        const primaryAfter = afterResult.primary.find(
          (d) => d.target?.browser === browser && d.target?.version === version,
        );
        if (!oldPathResult || !primaryBefore || !primaryAfter) continue;
        const changedEvidence =
          oldPathResult.status === 'supported' &&
          (!newPathResult ||
            newPathResult.status === 'incompatible' ||
            newPathResult.status === 'unresolved');
        if (!changedEvidence || primaryAfter.status === 'supported') continue;
        const entry: BrowserFallbackRegressionEntry = {
          usageId,
          pathId: oldPath.id,
          target: targetValue,
          change:
            (!newPathResult || newPathResult.status === 'incompatible') &&
            primaryAfter.status === 'unsupported' &&
            samePin
              ? 'regression'
              : 'uncertain',
          before: oldPathResult.diagnostics,
          after: newPathResult?.diagnostics ?? [],
          primaryBefore,
          primaryAfter,
          supportedAlternativesAfter: afterUsage.fallbackPaths
            .filter((path) => path.id !== oldPath.id)
            .filter((path) =>
              afterResult.supportedPaths.some(
                (result) =>
                  result.id === path.id &&
                  result.target?.browser === browser &&
                  result.target?.version === version,
              ),
            )
            .map((path) => path.id),
        };
        if (entry.change === 'regression') regressions.push(entry);
        else uncertainPaths.push(entry);
      }
    }
  }
  return {
    provenance: {
      ...afterCheck.provenance,
      comparatorVersion: BROWSER_FALLBACK_REGRESSIONS_VERSION,
    },
    retainedUsageIds: retained,
    regressions,
    uncertainPaths,
  };
}
