/** Offline comparison of fixed uses and targets across two pinned support tables. */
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

export const BROWSER_SUPPORT_TABLE_DRIFT_VERSION = '1.0.0';

export interface BrowserSupportTableDriftInput {
  readonly usages: readonly FeatureUsage[];
  readonly targets: readonly BrowserTarget[];
  readonly before?: BrowserSupportInput['table'];
  readonly after?: BrowserSupportInput['table'];
}

export type BrowserSupportTableDriftKind =
  | 'unchanged'
  | 'supported-to-unsupported'
  | 'supported-to-partial'
  | 'missing-after-entry'
  | 'record-added-after'
  | 'data-unavailable'
  | 'changed';

export interface BrowserSupportTableSide {
  readonly status: SupportStatus;
  readonly reason: BrowserSupportDiagnostic['reason'];
  readonly flags: readonly string[];
}

export interface BrowserSupportTableDriftChange {
  readonly feature: string;
  readonly source: BrowserSupportSource;
  readonly target: BrowserTarget | null;
  readonly before: BrowserSupportTableSide;
  readonly after: BrowserSupportTableSide;
  readonly kind: BrowserSupportTableDriftKind;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function classify(
  before: BrowserSupportTableSide,
  after: BrowserSupportTableSide,
): BrowserSupportTableDriftKind {
  if (
    before.status === after.status &&
    before.reason === after.reason &&
    JSON.stringify(before.flags) === JSON.stringify(after.flags)
  )
    return 'unchanged';
  if (before.status === 'supported' && after.status === 'unsupported')
    return 'supported-to-unsupported';
  if (before.status === 'supported' && after.status === 'partial') return 'supported-to-partial';
  if (after.reason === 'missing-entry') return 'missing-after-entry';
  if (before.reason === 'missing-entry') return 'record-added-after';
  if (
    before.reason === 'missing-table' ||
    before.reason === 'missing-table-revision' ||
    after.reason === 'missing-table' ||
    after.reason === 'missing-table-revision'
  )
    return 'data-unavailable';
  return 'changed';
}

/** Runs the same normalized uses and exact targets against each supplied table. */
export function compareBrowserSupportTables(input: BrowserSupportTableDriftInput): {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_SUPPORT_TABLE_DRIFT_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly beforeTableRevision: string | null;
    readonly afterTableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly changes: readonly BrowserSupportTableDriftChange[];
} {
  if (
    !isObject(input) ||
    Object.keys(input).some((key) => !['usages', 'targets', 'before', 'after'].includes(key))
  )
    return invalid();

  const check = (table: BrowserSupportInput['table']) =>
    checkBrowserSupport(
      table === undefined
        ? { usages: input.usages, targets: input.targets }
        : { usages: input.usages, targets: input.targets, table },
    );
  const before = check(input.before);
  const after = check(input.after);
  if (before.diagnostics.length !== after.diagnostics.length) return invalid();

  const changes = before.diagnostics.map((beforeDiagnostic, index) => {
    const afterDiagnostic = after.diagnostics[index]!;
    const beforeSide: BrowserSupportTableSide = {
      status: beforeDiagnostic.status,
      reason: beforeDiagnostic.reason,
      flags: beforeDiagnostic.flags,
    };
    const afterSide: BrowserSupportTableSide = {
      status: afterDiagnostic.status,
      reason: afterDiagnostic.reason,
      flags: afterDiagnostic.flags,
    };
    return {
      feature: beforeDiagnostic.feature,
      source: beforeDiagnostic.source,
      target: beforeDiagnostic.target,
      before: beforeSide,
      after: afterSide,
      kind: classify(beforeSide, afterSide),
    };
  });

  return {
    provenance: {
      validatorVersion: BROWSER_SUPPORT_TABLE_DRIFT_VERSION,
      checkVersion: before.provenance.validatorVersion,
      beforeTableRevision: before.provenance.tableRevision,
      afterTableRevision: after.provenance.tableRevision,
      evidenceLevel: 'static_tool',
    },
    changes,
  };
}
