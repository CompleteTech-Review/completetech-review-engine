/**
 * Bridges resolved browser version targets to normalized caniuse-lite version
 * range entries before delegating to checkBrowserSupport. It does not fetch
 * compatibility data or evaluate Browserslist queries.
 */
import {
  checkBrowserSupport,
  type BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserTarget,
  type FeatureUsage,
  type SupportEntry,
  type SupportStatus,
} from './browser-support-check.js';

export const BROWSER_SUPPORT_RANGE_RESOLUTION_VERSION = '1.0.0';

const LIMIT = 1000;
const MAX_RESULTS = 10_000;
const MAX_FLAGS = 32;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const NUMERIC_VERSION_PATTERN = /^\d+(?:\.\d+)*$/;
const SUPPORT_STATUSES: readonly SupportStatus[] = [
  'supported',
  'unsupported',
  'partial',
  'unknown',
];

export interface SupportRangeEntry {
  readonly feature: string;
  readonly browser: string;
  readonly versionRange: string;
  readonly support: SupportStatus;
  readonly flags?: readonly string[];
}

export interface BrowserSupportRangeResolutionInput {
  readonly usages: readonly FeatureUsage[];
  readonly targets: readonly BrowserTarget[];
  readonly table?: {
    readonly revision?: string;
    readonly entries: readonly SupportRangeEntry[];
  };
}

export interface BrowserSupportRangeResolutionResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_SUPPORT_RANGE_RESOLUTION_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly BrowserSupportDiagnostic[];
}

type ParsedVersionRange =
  | { readonly kind: 'exact'; readonly version: readonly number[] }
  | { readonly kind: 'range'; readonly start: readonly number[]; readonly end: readonly number[] }
  | { readonly kind: 'preview'; readonly label: string };

interface IndexedRangeEntry {
  readonly entry: SupportRangeEntry;
  readonly parsed: ParsedVersionRange;
  readonly signature: string;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER_PATTERN.test(value);
}

function parseNumericVersion(value: string): readonly number[] | null {
  if (!NUMERIC_VERSION_PATTERN.test(value)) return null;
  const parts = value.split('.');
  const numbers: number[] = [];
  for (const part of parts) {
    const parsed = Number(part);
    if (!Number.isSafeInteger(parsed)) return null;
    numbers.push(parsed);
  }
  return numbers;
}

function compareNumericVersions(a: readonly number[], b: readonly number[]): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av < bv ? -1 : 1;
  }
  return 0;
}

function parseVersionRange(value: string): ParsedVersionRange {
  if (!value.includes('-')) {
    const exact = parseNumericVersion(value);
    return exact ? { kind: 'exact', version: exact } : { kind: 'preview', label: value };
  }
  const parts = value.split('-');
  if (parts.length === 2 && parts[0] !== undefined && parts[1] !== undefined) {
    const start = parseNumericVersion(parts[0]);
    const end = parseNumericVersion(parts[1]);
    if (start && end) {
      if (compareNumericVersions(start, end) > 0) return invalid();
      return { kind: 'range', start, end };
    }
  }
  return { kind: 'preview', label: value };
}

function rangeContainsVersion(parsed: ParsedVersionRange, target: readonly number[]): boolean {
  if (parsed.kind === 'exact') return compareNumericVersions(parsed.version, target) === 0;
  if (parsed.kind === 'range') {
    return (
      compareNumericVersions(parsed.start, target) <= 0 &&
      compareNumericVersions(target, parsed.end) <= 0
    );
  }
  return false;
}

function canonicalFlags(flags: readonly string[] | undefined): readonly string[] {
  return [...new Set(flags ?? [])].sort();
}

function entrySignature(support: SupportStatus, flags: readonly string[] | undefined): string {
  return JSON.stringify([support, canonicalFlags(flags)]);
}

function featureBrowserKey(feature: string, browser: string): string {
  return JSON.stringify([feature, browser]);
}

function targetTupleKey(feature: string, browser: string, version: string): string {
  return JSON.stringify([feature, browser, version]);
}

function validTarget(value: unknown): value is BrowserTarget {
  return isObject(value) && isIdentifier(value.browser) && isIdentifier(value.version);
}

function validFlags(value: unknown): value is readonly string[] | undefined {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > MAX_FLAGS) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i) || !isIdentifier(value[i])) return false;
  }
  return true;
}

/**
 * Resolves explicit numeric dotted target versions against exact numeric rows
 * and inclusive numeric ranges under the same canonical browser identity, then
 * delegates support checking and static_tool provenance to checkBrowserSupport.
 */
export function resolveBrowserSupportRanges(
  input: BrowserSupportRangeResolutionInput,
): BrowserSupportRangeResolutionResult {
  if (
    !isObject(input) ||
    !Array.isArray(input.usages) ||
    !Array.isArray(input.targets) ||
    input.usages.length > LIMIT ||
    input.targets.length > LIMIT ||
    input.usages.length * Math.max(1, input.targets.length) > MAX_RESULTS
  ) {
    return invalid();
  }

  for (let i = 0; i < input.targets.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(input.targets, i) || !validTarget(input.targets[i])) {
      return invalid();
    }
  }

  const table = input.table;
  if (
    table !== undefined &&
    (!isObject(table) ||
      (table.revision !== undefined && !isIdentifier(table.revision)) ||
      !Array.isArray(table.entries) ||
      table.entries.length > LIMIT)
  ) {
    return invalid();
  }

  const indexedByFeatureBrowser = new Map<string, IndexedRangeEntry[]>();
  if (table !== undefined) {
    for (let i = 0; i < table.entries.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(table.entries, i)) return invalid();
      const entry = table.entries[i];
      if (
        !isObject(entry) ||
        !isIdentifier(entry.feature) ||
        !isIdentifier(entry.browser) ||
        !isIdentifier(entry.versionRange) ||
        !SUPPORT_STATUSES.includes(entry.support as SupportStatus) ||
        !validFlags(entry.flags)
      ) {
        return invalid();
      }
      const typedEntry = entry as unknown as SupportRangeEntry;
      const parsed = parseVersionRange(typedEntry.versionRange);
      const fbKey = featureBrowserKey(typedEntry.feature, typedEntry.browser);
      const bucket = indexedByFeatureBrowser.get(fbKey) ?? [];
      bucket.push({
        entry: typedEntry,
        parsed,
        signature: entrySignature(typedEntry.support, typedEntry.flags),
      });
      indexedByFeatureBrowser.set(fbKey, bucket);
    }
  }

  const normalizedEntries: SupportEntry[] = [];
  if (table !== undefined && table.revision !== undefined) {
    const uniqueFeatures = new Set<string>();
    for (let i = 0; i < input.usages.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(input.usages, i)) return invalid();
      const usage = input.usages[i];
      if (!isObject(usage) || !isIdentifier(usage.feature)) return invalid();
      uniqueFeatures.add(usage.feature);
    }

    const parsedTargets = new Map<string, readonly number[] | null>();
    const uniqueTargets = new Map<string, BrowserTarget>();
    for (const target of input.targets) {
      const tKey = JSON.stringify([target.browser, target.version]);
      if (!uniqueTargets.has(tKey)) {
        uniqueTargets.set(tKey, target);
        parsedTargets.set(tKey, parseNumericVersion(target.version));
      }
    }

    const seenTupleSignatures = new Map<string, Set<string>>();
    for (const feature of uniqueFeatures) {
      for (const [tKey, target] of uniqueTargets) {
        const numericTarget = parsedTargets.get(tKey);
        if (!numericTarget) continue;
        const candidates = indexedByFeatureBrowser.get(featureBrowserKey(feature, target.browser));
        if (!candidates) continue;

        const tupleKey = targetTupleKey(feature, target.browser, target.version);
        let emitted = seenTupleSignatures.get(tupleKey);
        for (const candidate of candidates) {
          if (!rangeContainsVersion(candidate.parsed, numericTarget)) continue;
          if (!emitted) {
            emitted = new Set<string>();
            seenTupleSignatures.set(tupleKey, emitted);
          }
          if (emitted.has(candidate.signature)) continue;
          emitted.add(candidate.signature);
          const normalized: SupportEntry = {
            feature,
            browser: target.browser,
            version: target.version,
            support: candidate.entry.support,
            ...(candidate.entry.flags !== undefined ? { flags: [...candidate.entry.flags] } : {}),
          };
          normalizedEntries.push(normalized);
          if (emitted.size >= 2) break;
        }
      }
    }
  }

  const checked = checkBrowserSupport({
    usages: input.usages,
    targets: input.targets,
    ...(table === undefined
      ? {}
      : {
          table: {
            ...(table.revision === undefined ? {} : { revision: table.revision }),
            entries: normalizedEntries,
          },
        }),
  });

  return {
    provenance: {
      validatorVersion: BROWSER_SUPPORT_RANGE_RESOLUTION_VERSION,
      checkVersion: checked.provenance.validatorVersion,
      tableRevision: checked.provenance.tableRevision,
      evidenceLevel: 'static_tool',
    },
    diagnostics: checked.diagnostics,
  };
}
