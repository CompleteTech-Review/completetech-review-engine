/** Compares resolved browser targets against one pinned table and complete usage inventory. */
import {
  checkBrowserSupport,
  type BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserTarget,
  type FeatureUsage,
} from './browser-support-check.js';

export const BROWSER_TARGET_EXPANSION_VERSION = '1.0.0';

export interface BrowserTargetExpansionInput {
  readonly usages: readonly FeatureUsage[];
  readonly usageInventoryComplete: true;
  readonly beforeTargets: readonly BrowserTarget[];
  readonly afterTargets: readonly BrowserTarget[];
  readonly table?: BrowserSupportInput['table'];
}

export interface BrowserTargetExpansionResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_TARGET_EXPANSION_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly newTargets: readonly BrowserTarget[];
  readonly newlyUnsupported: readonly BrowserSupportDiagnostic[];
  readonly partial: readonly BrowserSupportDiagnostic[];
  readonly unknown: readonly BrowserSupportDiagnostic[];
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

function validTarget(value: unknown): value is BrowserTarget {
  return isObject(value) && isIdentifier(value.browser) && isIdentifier(value.version);
}

function targetKey(target: BrowserTarget): string {
  return JSON.stringify([target.browser, target.version]);
}

/**
 * Reports support results for exact browser/version tuples newly present after a
 * target change. It consumes caller-resolved targets, one pinned table and a
 * complete usage inventory; it does not resolve queries or verify their origin.
 */
export function findBrowserTargetExpansion(
  input: BrowserTargetExpansionInput,
): BrowserTargetExpansionResult {
  if (
    !isObject(input) ||
    input.usageInventoryComplete !== true ||
    !Array.isArray(input.beforeTargets) ||
    !Array.isArray(input.afterTargets) ||
    input.beforeTargets.length > 1000 ||
    input.afterTargets.length > 1000
  )
    return invalid();

  const before = new Set<string>();
  for (const target of input.beforeTargets) {
    if (!validTarget(target)) return invalid();
    before.add(targetKey(target));
  }

  const seenAfter = new Set<string>();
  const newTargets: BrowserTarget[] = [];
  for (const target of input.afterTargets) {
    if (!validTarget(target)) return invalid();
    const key = targetKey(target);
    if (seenAfter.has(key)) continue;
    seenAfter.add(key);
    if (!before.has(key)) newTargets.push({ browser: target.browser, version: target.version });
  }

  const checked = checkBrowserSupport({
    usages: input.usages,
    targets: newTargets,
    ...(input.table === undefined ? {} : { table: input.table }),
  });
  const diagnostics = newTargets.length === 0 ? [] : checked.diagnostics;
  return {
    provenance: {
      validatorVersion: BROWSER_TARGET_EXPANSION_VERSION,
      checkVersion: checked.provenance.validatorVersion,
      tableRevision: checked.provenance.tableRevision,
      evidenceLevel: 'static_tool',
    },
    newTargets,
    newlyUnsupported: diagnostics.filter((diagnostic) => diagnostic.status === 'unsupported'),
    partial: diagnostics.filter((diagnostic) => diagnostic.status === 'partial'),
    unknown: diagnostics.filter((diagnostic) => diagnostic.status === 'unknown'),
  };
}
