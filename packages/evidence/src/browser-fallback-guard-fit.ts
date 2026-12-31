/** Offline fit check for caller-resolved browser feature guard branches. */
import {
  checkBrowserFeatureFallbacks,
  type BrowserFeatureFallbackInput,
  type BrowserFeatureFallbackUsage,
  type FallbackPathStatus,
} from './browser-feature-fallbacks.js';
import {
  type BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserTarget,
} from './browser-support-check.js';

export const BROWSER_FALLBACK_GUARD_FIT_VERSION = '1.0.0';

export interface BrowserFallbackGuardUsage extends BrowserFeatureFallbackUsage {
  readonly id: string;
}

export interface BrowserFallbackGuardSelection {
  readonly usageId: string;
  readonly target: BrowserTarget;
  /** `primary` selects the guarded primary feature; otherwise this is a fallback path ID. */
  readonly branchId: string;
  readonly tableRevision: string;
}

export interface BrowserFallbackGuardFitInput extends Omit<BrowserFeatureFallbackInput, 'usages'> {
  readonly usages: readonly BrowserFallbackGuardUsage[];
  readonly tableRevision: string;
  readonly selections: readonly BrowserFallbackGuardSelection[];
}

export interface BrowserFallbackGuardSelectionResult {
  readonly target: BrowserTarget;
  readonly branchId: string;
  readonly status: FallbackPathStatus;
  readonly diagnostics: readonly BrowserSupportDiagnostic[];
  readonly supportedAlternatives: readonly {
    readonly branchId: string;
    readonly status: 'supported';
    readonly diagnostics: readonly BrowserSupportDiagnostic[];
  }[];
}

export interface BrowserFallbackGuardFitResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_FALLBACK_GUARD_FIT_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly tableRevisionMatches: boolean;
    readonly evidenceLevel: 'static_tool';
  };
  readonly usages: readonly {
    readonly id: string;
    readonly selections: readonly BrowserFallbackGuardSelectionResult[];
  }[];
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

function targetKey(target: BrowserTarget): string {
  return JSON.stringify([target.browser, target.version]);
}

/**
 * Checks caller-normalized, per-target guard selections against the same usage
 * and pinned support table. It does not execute feature probes or resolve
 * Browserslist queries.
 */
export function checkBrowserFallbackGuardFit(
  input: BrowserFallbackGuardFitInput,
): BrowserFallbackGuardFitResult {
  if (
    !isObject(input) ||
    !Array.isArray(input.usages) ||
    !Array.isArray(input.targets) ||
    !Array.isArray(input.selections) ||
    input.usages.length > 1000 ||
    input.targets.length > 1000 ||
    input.selections.length > 10_000 ||
    !isIdentifier(input.tableRevision)
  )
    return invalid();

  const usageById = new Map<string, BrowserFallbackGuardUsage>();
  for (const usage of input.usages) {
    if (!isObject(usage) || !isIdentifier(usage.id) || usageById.has(usage.id)) return invalid();
    usageById.set(usage.id, usage);
  }
  const targetKeys = new Set(input.targets.map(targetKey));
  const selectionKeys = new Set<string>();
  for (const selection of input.selections) {
    if (
      !isObject(selection) ||
      !isIdentifier(selection.usageId) ||
      !isObject(selection.target) ||
      !isIdentifier(selection.target.browser) ||
      !isIdentifier(selection.target.version) ||
      !isIdentifier(selection.branchId) ||
      !isIdentifier(selection.tableRevision) ||
      selection.tableRevision !== input.tableRevision ||
      !usageById.has(selection.usageId) ||
      !targetKeys.has(targetKey(selection.target as BrowserTarget))
    )
      return invalid();
    const usage = usageById.get(selection.usageId)!;
    if (
      selection.branchId !== 'primary' &&
      !usage.fallbackPaths.some((path) => path.id === selection.branchId)
    )
      return invalid();
    const key = JSON.stringify([selection.usageId, targetKey(selection.target as BrowserTarget)]);
    if (selectionKeys.has(key)) return invalid();
    selectionKeys.add(key);
  }

  const fallbackInput = {
    usages: input.usages,
    targets: input.targets,
    ...(input.table === undefined ? {} : { table: input.table }),
    expectedTableRevision: input.tableRevision,
  } satisfies BrowserFeatureFallbackInput;
  const checked = checkBrowserFeatureFallbacks(fallbackInput);
  const tableRevisionMatches = checked.provenance.tableRevision === input.tableRevision;
  const selectionsByUsage = new Map<string, BrowserFallbackGuardSelection[]>();
  for (const selection of input.selections) {
    const list = selectionsByUsage.get(selection.usageId) ?? [];
    list.push(selection);
    selectionsByUsage.set(selection.usageId, list);
  }

  const usages = input.usages.map((usage, usageIndex) => {
    const fallbackResult = checked.usages[usageIndex]!;
    const primary = fallbackResult.primary;
    const selections = (selectionsByUsage.get(usage.id) ?? []).map((selection) => {
      const diagnostics =
        selection.branchId === 'primary'
          ? primary.filter(
              (diagnostic) =>
                diagnostic.target && targetKey(diagnostic.target) === targetKey(selection.target),
            )
          : ([
              ...fallbackResult.supportedPaths,
              ...fallbackResult.incompatiblePaths,
              ...fallbackResult.unresolvedPaths,
            ].find(
              (path) =>
                path.id === selection.branchId &&
                path.target &&
                targetKey(path.target) === targetKey(selection.target),
            )?.diagnostics ?? []);
      const branchStatus: FallbackPathStatus = !tableRevisionMatches
        ? 'unresolved'
        : diagnostics.some((diagnostic) => diagnostic.status === 'unsupported')
          ? 'incompatible'
          : diagnostics.length > 0 &&
              diagnostics.every((diagnostic) => diagnostic.status === 'supported')
            ? 'supported'
            : 'unresolved';
      const supportedAlternatives =
        branchStatus === 'incompatible'
          ? [...fallbackResult.supportedPaths]
              .filter(
                (path) =>
                  path.target &&
                  targetKey(path.target) === targetKey(selection.target) &&
                  path.id !== selection.branchId,
              )
              .map((path) => ({
                branchId: path.id,
                status: 'supported' as const,
                diagnostics: path.diagnostics,
              }))
          : [];
      return {
        target: { browser: selection.target.browser, version: selection.target.version },
        branchId: selection.branchId,
        status: branchStatus,
        diagnostics,
        supportedAlternatives,
      };
    });
    return { id: usage.id, selections };
  });

  return {
    provenance: {
      validatorVersion: BROWSER_FALLBACK_GUARD_FIT_VERSION,
      checkVersion: checked.provenance.checkVersion,
      tableRevision: checked.provenance.tableRevision,
      tableRevisionMatches,
      evidenceLevel: 'static_tool',
    },
    usages,
  };
}
