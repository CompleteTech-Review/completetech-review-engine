/** Compares source usage, resolved target and pinned table changes offline. */
import {
  checkBrowserSupport,
  type BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserSupportSource,
  type BrowserTarget,
  type SupportStatus,
} from './browser-support-check.js';

export const BROWSER_SUPPORT_REMOVAL_IMPACT_VERSION = '1.0.0';

export interface IdentifiedBrowserFeatureUsage {
  readonly id: string;
  readonly feature: string;
  readonly source: BrowserSupportSource;
}
export interface BrowserUsageSnapshot {
  readonly complete: boolean;
  readonly usages: readonly IdentifiedBrowserFeatureUsage[];
}
export interface BrowserSupportRemovalImpactInput {
  readonly before: BrowserUsageSnapshot;
  readonly after: BrowserUsageSnapshot;
  readonly beforeTargets: readonly BrowserTarget[];
  readonly afterTargets: readonly BrowserTarget[];
  readonly beforeTable?: BrowserSupportInput['table'];
  readonly afterTable?: BrowserSupportInput['table'];
}
export type RemovalCause = 'new-target' | 'table-revision';
export interface BrowserSupportRemovalImpactEntry {
  readonly id: string;
  readonly feature: string;
  readonly source: BrowserSupportSource;
  readonly target: BrowserTarget | null;
  readonly status: SupportStatus;
  readonly reason: BrowserSupportDiagnostic['reason'];
  readonly flags: readonly string[];
  readonly cause?: RemovalCause;
}
export interface BrowserSupportRemovalImpactResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_SUPPORT_REMOVAL_IMPACT_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly beforeTableRevision: string | null;
    readonly afterTableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly inventoryComplete: { readonly before: boolean; readonly after: boolean };
  readonly newTargets: readonly BrowserTarget[];
  readonly newlyLostSupport: readonly BrowserSupportRemovalImpactEntry[];
  readonly partial: readonly BrowserSupportRemovalImpactEntry[];
  readonly unknown: readonly BrowserSupportRemovalImpactEntry[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(v);
const targetKey = (t: BrowserTarget) => JSON.stringify([t.browser, t.version]);
const usageKey = (id: string, feature: string, target: BrowserTarget) =>
  JSON.stringify([id, feature, target.browser, target.version]);

function snapshot(value: unknown): BrowserUsageSnapshot {
  if (
    !isObject(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.usages) ||
    value.usages.length > 1000
  )
    return invalid();
  const ids = new Set<string>();
  for (let i = 0; i < value.usages.length; i += 1) {
    if (!Object.hasOwn(value.usages, i)) return invalid();
    const item = value.usages[i];
    if (!isObject(item) || !identifier(item.id) || ids.has(item.id)) return invalid();
    ids.add(item.id);
  }
  return value as unknown as BrowserUsageSnapshot;
}
function uniqueTargets(value: unknown): BrowserTarget[] {
  if (!Array.isArray(value) || value.length > 1000) return invalid();
  const found = new Set<string>();
  const out: BrowserTarget[] = [];
  for (const target of value) {
    if (!isObject(target) || !identifier(target.browser) || !identifier(target.version))
      return invalid();
    const key = targetKey(target as unknown as BrowserTarget);
    if (!found.has(key)) {
      found.add(key);
      out.push({ browser: target.browser, version: target.version });
    }
  }
  return out;
}

/** Reports after-state losses attributable to a newly added target or revised table. */
export function findBrowserSupportRemovalImpact(
  input: BrowserSupportRemovalImpactInput,
): BrowserSupportRemovalImpactResult {
  if (!isObject(input)) return invalid();
  const before = snapshot(input.before);
  const after = snapshot(input.after);
  const beforeTargets = uniqueTargets(input.beforeTargets);
  const afterTargets = uniqueTargets(input.afterTargets);
  const beforeTargetKeys = new Set(beforeTargets.map(targetKey));
  const newTargets = afterTargets.filter((target) => !beforeTargetKeys.has(targetKey(target)));
  const sharedTargets = afterTargets.filter((target) => beforeTargetKeys.has(targetKey(target)));
  const usages = after.usages.map(({ feature, source }) => ({ feature, source }));
  const run = (targets: BrowserTarget[], table: BrowserSupportInput['table']) =>
    checkBrowserSupport({ usages, targets, ...(table === undefined ? {} : { table }) });
  const afterCheck = run(afterTargets, input.afterTable);
  const beforeUsages = before.usages.map(({ feature, source }) => ({ feature, source }));
  const beforeShared = checkBrowserSupport({
    usages: beforeUsages,
    targets: sharedTargets,
    ...(input.beforeTable === undefined ? {} : { table: input.beforeTable }),
  });
  const priorCells = new Map<string, BrowserSupportDiagnostic>();
  const stride = Math.max(1, sharedTargets.length);
  beforeShared.diagnostics.forEach((diagnostic, i) => {
    const usage = before.usages[Math.floor(i / stride)]!;
    if (diagnostic.target)
      priorCells.set(usageKey(usage.id, usage.feature, diagnostic.target), diagnostic);
  });
  const entries: BrowserSupportRemovalImpactEntry[] = [];
  const partial: BrowserSupportRemovalImpactEntry[] = [];
  const unknown: BrowserSupportRemovalImpactEntry[] = [];
  const afterStride = Math.max(1, afterTargets.length);
  afterCheck.diagnostics.forEach((diagnostic, i) => {
    const usage = after.usages[Math.floor(i / afterStride)];
    if (!usage) return;
    const base = {
      id: usage.id,
      feature: diagnostic.feature,
      source: diagnostic.source,
      target: diagnostic.target,
      status: diagnostic.status,
      reason: diagnostic.reason,
      flags: diagnostic.flags,
    };
    if (diagnostic.status === 'partial') {
      partial.push(base);
      return;
    }
    if (diagnostic.status === 'unknown') {
      unknown.push(base);
      return;
    }
    if (!diagnostic.target) return;
    if (diagnostic.status !== 'unsupported') return;
    if (!beforeTargetKeys.has(targetKey(diagnostic.target))) {
      entries.push({ ...base, cause: 'new-target' });
      return;
    }
    const prior = priorCells.get(usageKey(usage.id, usage.feature, diagnostic.target));
    if (prior && prior.status !== 'unsupported') entries.push({ ...base, cause: 'table-revision' });
    else if (!prior || prior.status === 'unknown')
      unknown.push({ ...base, status: 'unknown', reason: prior?.reason ?? 'missing-entry' });
  });
  return {
    provenance: {
      validatorVersion: BROWSER_SUPPORT_REMOVAL_IMPACT_VERSION,
      checkVersion: afterCheck.provenance.validatorVersion,
      beforeTableRevision: input.beforeTable?.revision ?? null,
      afterTableRevision: input.afterTable?.revision ?? null,
      evidenceLevel: 'static_tool',
    },
    inventoryComplete: { before: before.complete, after: after.complete },
    newTargets,
    newlyLostSupport: entries,
    partial,
    unknown,
  };
}
