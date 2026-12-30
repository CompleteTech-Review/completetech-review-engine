/**
 * Compares before/after caller-normalized feature usages using checkBrowserSupport
 * against the same resolved browser targets and pinned support table. It does not
 * run Browserslist, download databases, modify sandbox execution, or verify origin.
 */
import {
  checkBrowserSupport,
  type BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserSupportSource,
  type BrowserTarget,
  type FeatureUsage,
  type SupportStatus,
} from './browser-support-check.js';

export const BROWSER_SUPPORT_REGRESSIONS_VERSION = '1.0.0';

export interface IdentifiedFeatureUsage extends FeatureUsage {
  readonly id: string;
}

export interface FeatureUsageSnapshot {
  readonly complete: boolean;
  readonly usages: readonly IdentifiedFeatureUsage[];
}

export interface BrowserSupportRegressionInput {
  readonly before: FeatureUsageSnapshot;
  readonly after: FeatureUsageSnapshot;
  readonly targets: readonly BrowserTarget[];
  readonly table?: BrowserSupportInput['table'];
}

export type RegressionChange = 'new' | 'unchanged' | 'indeterminate';

export interface BrowserSupportRegressionEntry {
  readonly id: string;
  readonly feature: string;
  readonly source: BrowserSupportSource;
  readonly target: BrowserTarget | null;
  readonly status: SupportStatus;
  readonly reason: BrowserSupportDiagnostic['reason'];
  readonly flags: readonly string[];
  readonly change: RegressionChange;
}

export interface BrowserSupportRegressionResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_SUPPORT_REGRESSIONS_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly inventoryComplete: {
    readonly before: boolean;
    readonly after: boolean;
  };
  readonly absenceClaimAllowed: boolean;
  readonly newIncompatibilities: readonly BrowserSupportRegressionEntry[];
  readonly unchangedIncompatibilities: readonly BrowserSupportRegressionEntry[];
  readonly indeterminateIncompatibilities: readonly BrowserSupportRegressionEntry[];
  readonly partial: readonly BrowserSupportRegressionEntry[];
  readonly unknown: readonly BrowserSupportRegressionEntry[];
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

function occurrenceKey(id: string, feature: string, target: BrowserTarget | null): string {
  return JSON.stringify([id, feature, target?.browser ?? null, target?.version ?? null]);
}

function normalizeSnapshot(snapshot: unknown): {
  complete: boolean;
  ids: string[];
  usages: FeatureUsage[];
} {
  if (
    !isObject(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.usages)
  ) {
    return invalid();
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  const usages: FeatureUsage[] = [];
  for (let i = 0; i < snapshot.usages.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(snapshot.usages, i)) return invalid();
    const item = snapshot.usages[i];
    if (!isObject(item) || !isIdentifier(item.id) || seen.has(item.id)) return invalid();
    seen.add(item.id);
    ids.push(item.id);
    usages.push({
      feature: item.feature as string,
      source: item.source as BrowserSupportSource,
    });
  }
  return { complete: snapshot.complete, ids, usages };
}

/**
 * Identifies newly introduced unsupported feature uses under a fixed browser
 * support policy while preserving partial, flagged and unknown diagnostics.
 */
export function findBrowserSupportRegressions(
  input: BrowserSupportRegressionInput,
): BrowserSupportRegressionResult {
  if (!isObject(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const targets = input.targets;
  const table = input.table;

  const beforeCheck = checkBrowserSupport(
    table !== undefined
      ? { usages: before.usages, targets, table }
      : { usages: before.usages, targets },
  );
  const afterCheck = checkBrowserSupport(
    table !== undefined
      ? { usages: after.usages, targets, table }
      : { usages: after.usages, targets },
  );

  const stride = Math.max(1, targets.length);
  const beforeOccurrences = new Set<string>();
  for (let i = 0; i < beforeCheck.diagnostics.length; i += 1) {
    const diag = beforeCheck.diagnostics[i]!;
    const id = before.ids[Math.floor(i / stride)]!;
    beforeOccurrences.add(occurrenceKey(id, diag.feature, diag.target));
  }

  const newIncompatibilities: BrowserSupportRegressionEntry[] = [];
  const unchangedIncompatibilities: BrowserSupportRegressionEntry[] = [];
  const indeterminateIncompatibilities: BrowserSupportRegressionEntry[] = [];
  const partial: BrowserSupportRegressionEntry[] = [];
  const unknown: BrowserSupportRegressionEntry[] = [];

  for (let i = 0; i < afterCheck.diagnostics.length; i += 1) {
    const diag = afterCheck.diagnostics[i]!;
    const id = after.ids[Math.floor(i / stride)]!;
    const matched = beforeOccurrences.has(occurrenceKey(id, diag.feature, diag.target));
    const change: RegressionChange = matched
      ? 'unchanged'
      : before.complete
        ? 'new'
        : 'indeterminate';

    const entry: BrowserSupportRegressionEntry = {
      id,
      feature: diag.feature,
      source: diag.source,
      target: diag.target,
      status: diag.status,
      reason: diag.reason,
      flags: diag.flags,
      change,
    };

    if (diag.status === 'unsupported') {
      if (change === 'unchanged') unchangedIncompatibilities.push(entry);
      else if (change === 'new') newIncompatibilities.push(entry);
      else indeterminateIncompatibilities.push(entry);
    } else if (diag.status === 'partial') {
      partial.push(entry);
    } else if (diag.status === 'unknown') {
      unknown.push(entry);
    }
  }

  const tableRevision = afterCheck.provenance.tableRevision;
  const absenceClaimAllowed =
    before.complete &&
    after.complete &&
    targets.length > 0 &&
    tableRevision !== null &&
    unknown.length === 0;

  return {
    provenance: {
      validatorVersion: BROWSER_SUPPORT_REGRESSIONS_VERSION,
      checkVersion: afterCheck.provenance.validatorVersion,
      tableRevision,
      evidenceLevel: 'static_tool',
    },
    inventoryComplete: {
      before: before.complete,
      after: after.complete,
    },
    absenceClaimAllowed,
    newIncompatibilities,
    unchangedIncompatibilities,
    indeterminateIncompatibilities,
    partial,
    unknown,
  };
}
