/** Offline comparison of caller-normalized feature usage and support data. */
export const BROWSER_SUPPORT_CHECK_VERSION = '1.0.0';
const LIMIT = 1000;
const MAX_RESULTS = 10_000;

export interface BrowserSupportSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}
export interface BrowserTarget {
  readonly browser: string;
  readonly version: string;
}
export interface FeatureUsage {
  readonly feature: string;
  readonly source: BrowserSupportSource;
}
export type SupportStatus = 'supported' | 'unsupported' | 'partial' | 'unknown';
export interface SupportEntry extends BrowserTarget {
  readonly feature: string;
  readonly support: SupportStatus;
  readonly flags?: readonly string[];
}
export interface BrowserSupportInput {
  readonly usages: readonly FeatureUsage[];
  readonly targets: readonly BrowserTarget[];
  readonly table?: { readonly revision?: string; readonly entries: readonly SupportEntry[] };
}
type Reason =
  | 'missing-targets'
  | 'missing-table'
  | 'missing-table-revision'
  | 'missing-entry'
  | 'conflicting-entries'
  | 'table-supported'
  | 'table-unsupported'
  | 'table-partial'
  | 'table-unknown'
  | 'support-flags';
export interface BrowserSupportDiagnostic {
  readonly feature: string;
  readonly source: BrowserSupportSource;
  readonly target: BrowserTarget | null;
  readonly status: SupportStatus;
  readonly reason: Reason;
  readonly flags: readonly string[];
}
function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function validTarget(value: unknown): value is BrowserTarget {
  return object(value) && identifier(value.browser) && identifier(value.version);
}
function validSource(value: unknown): value is BrowserSupportSource {
  return (
    object(value) &&
    identifier(value.repository) &&
    identifier(value.revision) &&
    typeof value.path === 'string' &&
    value.path.length > 0 &&
    value.path.length <= 512 &&
    !value.path.startsWith('/') &&
    !/^[A-Za-z]:/.test(value.path) &&
    !value.path.includes('\\') &&
    !/(?:^|\/)\.\.(?:\/|$)/.test(value.path) &&
    !/\p{Cc}/u.test(value.path) &&
    typeof value.line === 'number' &&
    Number.isSafeInteger(value.line) &&
    value.line > 0
  );
}
function key(feature: string, target: BrowserTarget): string {
  return JSON.stringify([feature, target.browser, target.version]);
}
/** Caller must independently bind usages, resolved targets and table to trusted sources. */
export function checkBrowserSupport(input: BrowserSupportInput): {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly BrowserSupportDiagnostic[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (
    !object(input) ||
    !Array.isArray(input.usages) ||
    !Array.isArray(input.targets) ||
    input.usages.length > LIMIT ||
    input.targets.length > LIMIT ||
    input.usages.length * Math.max(1, input.targets.length) > MAX_RESULTS
  )
    return invalid();
  for (const usage of input.usages)
    if (!object(usage) || !identifier(usage.feature) || !validSource(usage.source))
      return invalid();
  for (const target of input.targets) if (!validTarget(target)) return invalid();
  const table = input.table;
  if (
    table !== undefined &&
    (!object(table) ||
      (table.revision !== undefined && !identifier(table.revision)) ||
      !Array.isArray(table.entries) ||
      table.entries.length > LIMIT)
  )
    return invalid();
  const entries = new Map<string, SupportEntry[]>();
  for (const entry of table?.entries ?? []) {
    if (
      !validTarget(entry) ||
      !identifier(entry.feature) ||
      !['supported', 'unsupported', 'partial', 'unknown'].includes(entry.support) ||
      (entry.flags !== undefined &&
        (!Array.isArray(entry.flags) ||
          entry.flags.length > 32 ||
          !Array.from(entry.flags).every(identifier)))
    )
      return invalid();
    const k = key(entry.feature, entry);
    const list = entries.get(k) ?? [];
    list.push(entry);
    entries.set(k, list);
  }
  const diagnostics: BrowserSupportDiagnostic[] = [];
  for (const usage of input.usages) {
    for (const target of input.targets.length ? input.targets : [null]) {
      let status: SupportStatus = 'unknown';
      let reason: Reason;
      let flags: string[] = [];
      if (!target) reason = 'missing-targets';
      else if (!table) reason = 'missing-table';
      else if (!table.revision) reason = 'missing-table-revision';
      else {
        const matches = entries.get(key(usage.feature, target)) ?? [];
        const first = matches[0];
        if (!first) reason = 'missing-entry';
        else {
          const canonicalFlags = (entry: SupportEntry) => [...new Set(entry.flags ?? [])].sort();
          const firstFlags = canonicalFlags(first);
          if (
            matches.some(
              (entry) =>
                entry.support !== first.support ||
                JSON.stringify(canonicalFlags(entry)) !== JSON.stringify(firstFlags),
            )
          )
            reason = 'conflicting-entries';
          else {
            flags = firstFlags;
            status = first.support === 'supported' && flags.length ? 'partial' : first.support;
            reason =
              first.support === 'supported' && flags.length
                ? 'support-flags'
                : `table-${first.support}`;
          }
        }
      }
      const { repository, revision, path, line } = usage.source;
      diagnostics.push({
        feature: usage.feature,
        source: { repository, revision, path, line },
        target: target ? { browser: target.browser, version: target.version } : null,
        status,
        reason,
        flags,
      });
    }
  }
  return {
    provenance: {
      validatorVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision: table?.revision ?? null,
      evidenceLevel: 'static_tool',
    },
    diagnostics,
  };
}
