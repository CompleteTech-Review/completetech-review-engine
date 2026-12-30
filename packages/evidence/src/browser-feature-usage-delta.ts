/**
 * Offline comparison of feature usage at explicitly paired source sites against
 * a fixed browser target roster and one pinned support table. Reuses
 * checkBrowserSupport for per-target status without executing Browserslist,
 * fetching compatibility data, or inferring runtime behavior.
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

export const BROWSER_FEATURE_USAGE_DELTA_VERSION = '1.0.0';
const LIMIT = 1000;
const MAX_RESULTS = 10_000;

export interface SiteCorrespondence {
  readonly siteId: string;
  readonly before: FeatureUsage | null;
  readonly after: FeatureUsage | null;
}

export interface BrowserFeatureUsageDeltaInput {
  readonly sites: readonly SiteCorrespondence[];
  readonly targets: readonly BrowserTarget[];
  readonly beforeTable?: BrowserSupportInput['table'];
  readonly afterTable?: BrowserSupportInput['table'];
}

export type SiteKind = 'added' | 'removed' | 'moved' | 'modified' | 'retained';

export type DeltaChange =
  | 'regressed'
  | 'introduced'
  | 'unchanged'
  | 'improved'
  | 'removed'
  | 'supported'
  | 'unknown'
  | 'attribution-blocked';

export type DeltaReason =
  | 'switched-to-unsupported'
  | 'switched-to-partial'
  | 'switched-from-unsupported-to-partial'
  | 'switched-to-supported'
  | 'new-site-unsupported'
  | 'new-site-partial'
  | 'new-site-flagged'
  | 'new-site-supported'
  | 'unchanged-unsupported'
  | 'unchanged-partial'
  | 'unchanged-supported'
  | 'remains-unsupported'
  | 'remains-partial'
  | 'remains-supported'
  | 'site-removed'
  | 'missing-before-status'
  | 'table-changed'
  | BrowserSupportDiagnostic['reason'];

export interface BrowserFeatureUsageSide {
  readonly feature: string;
  readonly source: BrowserSupportSource;
  readonly status: SupportStatus;
  readonly reason: BrowserSupportDiagnostic['reason'];
  readonly flags: readonly string[];
}

export interface BrowserFeatureUsageDeltaDiagnostic {
  readonly siteId: string;
  readonly siteKind: SiteKind;
  readonly moved: boolean;
  readonly target: BrowserTarget | null;
  readonly before: BrowserFeatureUsageSide | null;
  readonly after: BrowserFeatureUsageSide | null;
  readonly change: DeltaChange;
  readonly reason: DeltaReason;
  readonly affected: boolean;
}

export interface BrowserFeatureUsageDeltaResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_FEATURE_USAGE_DELTA_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly beforeTableRevision: string | null;
    readonly afterTableRevision: string | null;
    readonly tableChanged: boolean;
    readonly evidenceLevel: 'static_tool';
  };
  readonly attributionAllowed: boolean;
  readonly affectedTargets: readonly BrowserTarget[];
  readonly diagnostics: readonly BrowserFeatureUsageDeltaDiagnostic[];
  readonly regressed: readonly BrowserFeatureUsageDeltaDiagnostic[];
  readonly introduced: readonly BrowserFeatureUsageDeltaDiagnostic[];
  readonly unchanged: readonly BrowserFeatureUsageDeltaDiagnostic[];
  readonly removed: readonly BrowserFeatureUsageDeltaDiagnostic[];
  readonly unknown: readonly BrowserFeatureUsageDeltaDiagnostic[];
  readonly attributionBlocked: readonly BrowserFeatureUsageDeltaDiagnostic[];
}

interface NormalizedSite {
  readonly siteId: string;
  readonly before: FeatureUsage | null;
  readonly after: FeatureUsage | null;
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

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function targetKey(target: BrowserTarget | null): string {
  return JSON.stringify([target?.browser ?? null, target?.version ?? null]);
}

function canonicalTableDigest(table: BrowserSupportInput['table']): string {
  if (table === undefined) return 'missing-table';
  const revision = table.revision ?? null;
  const rows = [
    ...new Set(
      table.entries.map((entry) => {
        const flags = [...new Set(entry.flags ?? [])].sort();
        return JSON.stringify([entry.feature, entry.browser, entry.version, entry.support, flags]);
      }),
    ),
  ].sort();
  return JSON.stringify({ revision, rows });
}

function sideFromDiagnostic(diag: BrowserSupportDiagnostic): BrowserFeatureUsageSide {
  return {
    feature: diag.feature,
    source: diag.source,
    status: diag.status,
    reason: diag.reason,
    flags: diag.flags,
  };
}

function normalizeSites(raw: unknown): NormalizedSite[] {
  if (!Array.isArray(raw) || raw.length > LIMIT) return invalid();
  const seen = new Set<string>();
  const sites: NormalizedSite[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) return invalid();
    const item = raw[i];
    if (!isObject(item) || !isIdentifier(item.siteId) || seen.has(item.siteId)) return invalid();
    const before = item.before;
    const after = item.after;
    if (before !== null && !isObject(before)) return invalid();
    if (after !== null && !isObject(after)) return invalid();
    if (before === null && after === null) return invalid();
    seen.add(item.siteId);
    sites.push({
      siteId: item.siteId,
      before: before === null ? null : (before as unknown as FeatureUsage),
      after: after === null ? null : (after as unknown as FeatureUsage),
    });
  }
  return sites;
}

function runCheck(
  usages: readonly FeatureUsage[],
  targets: readonly BrowserTarget[],
  table: BrowserSupportInput['table'],
) {
  return checkBrowserSupport(
    table !== undefined ? { usages, targets, table } : { usages, targets },
  );
}

/**
 * Compares feature usage across explicitly paired source sites against a fixed
 * browser target roster and one pinned support table.
 */
export function compareBrowserFeatureUsageDelta(
  input: BrowserFeatureUsageDeltaInput,
): BrowserFeatureUsageDeltaResult {
  if (!isObject(input) || !Array.isArray(input.targets)) return invalid();
  const sites = normalizeSites(input.sites);
  const targets = input.targets;
  if (targets.length > LIMIT || sites.length * Math.max(1, targets.length) > MAX_RESULTS) {
    return invalid();
  }

  const beforeTable = input.beforeTable;
  const afterTable = Object.prototype.hasOwnProperty.call(input, 'afterTable')
    ? input.afterTable
    : beforeTable;

  const beforeUsages: FeatureUsage[] = [];
  const beforeSiteIndex = new Map<string, number>();
  const afterUsages: FeatureUsage[] = [];
  const afterSiteIndex = new Map<string, number>();

  for (const site of sites) {
    if (site.before !== null) {
      beforeSiteIndex.set(site.siteId, beforeUsages.length);
      beforeUsages.push(site.before);
    }
    if (site.after !== null) {
      afterSiteIndex.set(site.siteId, afterUsages.length);
      afterUsages.push(site.after);
    }
  }

  const beforeCheck = runCheck(beforeUsages, targets, beforeTable);
  const afterCheck = runCheck(afterUsages, targets, afterTable);

  const beforeTableRevision = beforeCheck.provenance.tableRevision;
  const afterTableRevision = afterCheck.provenance.tableRevision;
  const tableChanged = canonicalTableDigest(beforeTable) !== canonicalTableDigest(afterTable);
  const tableRevision = tableChanged ? null : afterTableRevision;
  const stride = Math.max(1, targets.length);
  const effectiveTargets: readonly (BrowserTarget | null)[] = targets.length
    ? targets.map((t) => ({ browser: t.browser, version: t.version }))
    : [null];

  const diagnostics: BrowserFeatureUsageDeltaDiagnostic[] = [];
  for (const site of sites) {
    const bIdx = beforeSiteIndex.get(site.siteId);
    const aIdx = afterSiteIndex.get(site.siteId);
    const moved =
      site.before !== null &&
      site.after !== null &&
      (site.before.source.path !== site.after.source.path ||
        site.before.source.line !== site.after.source.line);
    const siteKind: SiteKind =
      site.before === null
        ? 'added'
        : site.after === null
          ? 'removed'
          : site.before.feature !== site.after.feature
            ? 'modified'
            : moved
              ? 'moved'
              : 'retained';

    for (let t = 0; t < effectiveTargets.length; t += 1) {
      const target = effectiveTargets[t]!;
      const beforeDiag = bIdx !== undefined ? beforeCheck.diagnostics[bIdx * stride + t]! : null;
      const afterDiag = aIdx !== undefined ? afterCheck.diagnostics[aIdx * stride + t]! : null;
      const beforeSide = beforeDiag ? sideFromDiagnostic(beforeDiag) : null;
      const afterSide = afterDiag ? sideFromDiagnostic(afterDiag) : null;

      let change: DeltaChange;
      let reason: DeltaReason;
      let affected = false;

      if (tableChanged) {
        change = 'attribution-blocked';
        reason = 'table-changed';
      } else if (afterSide === null) {
        change = 'removed';
        reason = 'site-removed';
      } else if (afterSide.status === 'unknown') {
        change = 'unknown';
        reason = afterSide.reason;
      } else if (beforeSide === null) {
        if (afterSide.status === 'unsupported') {
          change = 'introduced';
          reason = 'new-site-unsupported';
          affected = true;
        } else if (afterSide.status === 'partial') {
          change = 'introduced';
          reason = afterSide.reason === 'support-flags' ? 'new-site-flagged' : 'new-site-partial';
          affected = true;
        } else {
          change = 'supported';
          reason = 'new-site-supported';
        }
      } else if (beforeSide.status === 'unknown') {
        change = 'unknown';
        reason = 'missing-before-status';
      } else if (beforeSide.feature === afterSide.feature) {
        change = 'unchanged';
        reason =
          afterSide.status === 'unsupported'
            ? 'unchanged-unsupported'
            : afterSide.status === 'partial'
              ? 'unchanged-partial'
              : 'unchanged-supported';
      } else if (afterSide.status === 'unsupported') {
        if (beforeSide.status === 'unsupported') {
          change = 'unchanged';
          reason = 'remains-unsupported';
        } else {
          change = 'regressed';
          reason = 'switched-to-unsupported';
          affected = true;
        }
      } else if (afterSide.status === 'partial') {
        if (beforeSide.status === 'supported') {
          change = 'regressed';
          reason = 'switched-to-partial';
          affected = true;
        } else if (beforeSide.status === 'partial') {
          change = 'unchanged';
          reason = 'remains-partial';
        } else {
          change = 'improved';
          reason = 'switched-from-unsupported-to-partial';
        }
      } else if (beforeSide.status === 'supported') {
        change = 'unchanged';
        reason = 'remains-supported';
      } else {
        change = 'improved';
        reason = 'switched-to-supported';
      }

      diagnostics.push({
        siteId: site.siteId,
        siteKind,
        moved,
        target,
        before: beforeSide,
        after: afterSide,
        change,
        reason,
        affected,
      });
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareText(a.siteId, b.siteId) ||
      compareText(a.target?.browser ?? '', b.target?.browser ?? '') ||
      compareText(a.target?.version ?? '', b.target?.version ?? ''),
  );

  const affectedMap = new Map<string, BrowserTarget>();
  const regressed: BrowserFeatureUsageDeltaDiagnostic[] = [];
  const introduced: BrowserFeatureUsageDeltaDiagnostic[] = [];
  const unchanged: BrowserFeatureUsageDeltaDiagnostic[] = [];
  const removed: BrowserFeatureUsageDeltaDiagnostic[] = [];
  const unknown: BrowserFeatureUsageDeltaDiagnostic[] = [];
  const attributionBlocked: BrowserFeatureUsageDeltaDiagnostic[] = [];

  for (const diag of diagnostics) {
    if (diag.affected && diag.target !== null) {
      affectedMap.set(targetKey(diag.target), diag.target);
    }
    if (diag.change === 'regressed') regressed.push(diag);
    else if (diag.change === 'introduced') introduced.push(diag);
    else if (diag.change === 'unchanged') unchanged.push(diag);
    else if (diag.change === 'removed') removed.push(diag);
    else if (diag.change === 'unknown') unknown.push(diag);
    else if (diag.change === 'attribution-blocked') attributionBlocked.push(diag);
  }

  const affectedTargets = [...affectedMap.values()].sort(
    (a, b) => compareText(a.browser, b.browser) || compareText(a.version, b.version),
  );

  return {
    provenance: {
      validatorVersion: BROWSER_FEATURE_USAGE_DELTA_VERSION,
      checkVersion: afterCheck.provenance.validatorVersion,
      tableRevision,
      beforeTableRevision,
      afterTableRevision,
      tableChanged,
      evidenceLevel: 'static_tool',
    },
    attributionAllowed: !tableChanged && targets.length > 0 && tableRevision !== null,
    affectedTargets,
    diagnostics,
    regressed,
    introduced,
    unchanged,
    removed,
    unknown,
    attributionBlocked,
  };
}
