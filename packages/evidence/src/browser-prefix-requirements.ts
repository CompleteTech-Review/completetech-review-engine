/** Offline check of explicit vendor-prefix requirements in normalized CSS groups. */
export const BROWSER_PREFIX_REQUIREMENTS_VERSION = '1.0.0';
const LIMIT = 1000;
const MAX_RESULTS = 10_000;

export interface BrowserPrefixSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}
export interface BrowserPrefixTarget {
  readonly browser: string;
  readonly version: string;
}
export interface NormalizedCssDeclaration {
  readonly property: string;
  readonly value: string;
}
export interface NormalizedCssDeclarationGroup {
  readonly source: BrowserPrefixSource;
  readonly scope: string;
  readonly declarations: readonly NormalizedCssDeclaration[];
}
export type PrefixRequirement = 'required' | 'not-required' | 'partial' | 'conditional' | 'unknown';
export interface BrowserPrefixSupportEntry extends BrowserPrefixTarget {
  readonly property: string;
  readonly requirement: PrefixRequirement;
  readonly requiredVariant?: string;
}
export interface BrowserPrefixRequirementsInput {
  readonly groups: readonly NormalizedCssDeclarationGroup[];
  readonly targets: readonly BrowserPrefixTarget[];
  readonly table?: {
    readonly revision?: string;
    readonly entries: readonly BrowserPrefixSupportEntry[];
  };
}
export type PrefixDiagnosticStatus = 'missing-variant' | 'satisfied' | 'unknown';
export type PrefixDiagnosticReason =
  | 'required-variant-absent'
  | 'matching-variant-present'
  | 'not-required'
  | 'inconclusive-support'
  | 'missing-entry'
  | 'missing-table'
  | 'missing-table-revision'
  | 'conflicting-entries';
export interface BrowserPrefixDiagnostic {
  readonly property: string;
  readonly value: string;
  readonly requiredVariant: string | null;
  readonly source: BrowserPrefixSource;
  readonly scope: string;
  readonly target: BrowserPrefixTarget;
  readonly status: PrefixDiagnosticStatus;
  readonly reason: PrefixDiagnosticReason;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}
function target(value: unknown): value is BrowserPrefixTarget {
  return object(value) && identifier(value.browser) && identifier(value.version);
}
function source(value: unknown): value is BrowserPrefixSource {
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
function cssToken(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 2048 && !/\p{Cc}/u.test(value)
  );
}
function entryKey(entry: BrowserPrefixSupportEntry): string {
  return JSON.stringify([entry.property, entry.browser, entry.version]);
}

/** Caller binds normalized groups and the pinned table to trusted source revisions. */
export function checkBrowserPrefixRequirements(input: BrowserPrefixRequirementsInput): {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_PREFIX_REQUIREMENTS_VERSION;
    readonly tableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly BrowserPrefixDiagnostic[];
} {
  if (
    !object(input) ||
    !Array.isArray(input.groups) ||
    !Array.isArray(input.targets) ||
    input.groups.length > LIMIT ||
    input.targets.length > LIMIT ||
    input.groups.length * Math.max(1, input.targets.length) > MAX_RESULTS
  )
    return invalid();
  let declarationCount = 0;
  for (const group of input.groups) {
    if (
      !object(group) ||
      !source(group.source) ||
      !cssToken(group.scope) ||
      !Array.isArray(group.declarations) ||
      group.declarations.length > LIMIT
    )
      return invalid();
    declarationCount += group.declarations.length;
    if (
      declarationCount > LIMIT ||
      declarationCount * Math.max(1, input.targets.length) > MAX_RESULTS
    )
      return invalid();
    for (const declaration of group.declarations) {
      if (!object(declaration) || !cssToken(declaration.property) || !cssToken(declaration.value))
        return invalid();
    }
  }
  for (const item of input.targets) if (!target(item)) return invalid();
  const table = input.table;
  if (
    table !== undefined &&
    (!object(table) ||
      (table.revision !== undefined && !identifier(table.revision)) ||
      !Array.isArray(table.entries) ||
      table.entries.length > LIMIT)
  )
    return invalid();
  const byKey = new Map<string, BrowserPrefixSupportEntry[]>();
  for (const entry of table?.entries ?? []) {
    if (
      !target(entry) ||
      !cssToken(entry.property) ||
      !['required', 'not-required', 'partial', 'conditional', 'unknown'].includes(
        entry.requirement,
      ) ||
      (entry.requiredVariant !== undefined && !cssToken(entry.requiredVariant))
    )
      return invalid();
    const key = entryKey(entry);
    byKey.set(key, [...(byKey.get(key) ?? []), entry]);
  }
  const diagnostics: BrowserPrefixDiagnostic[] = [];
  for (const group of input.groups) {
    const uniqueDeclarations = new Map<string, NormalizedCssDeclaration>();
    for (const declaration of group.declarations)
      uniqueDeclarations.set(
        JSON.stringify([declaration.property, declaration.value]),
        declaration,
      );
    for (const declaration of uniqueDeclarations.values()) {
      for (const selectedTarget of input.targets) {
        let status: PrefixDiagnosticStatus = 'unknown';
        let reason: PrefixDiagnosticReason;
        let requiredVariant: string | null = null;
        if (!table) reason = 'missing-table';
        else if (!table.revision) reason = 'missing-table-revision';
        else {
          const matches =
            byKey.get(
              entryKey({
                ...selectedTarget,
                property: declaration.property,
                requirement: 'unknown',
              }),
            ) ?? [];
          if (matches.length === 0) reason = 'missing-entry';
          else {
            const first = matches[0]!;
            const signature = (item: BrowserPrefixSupportEntry) =>
              JSON.stringify([item.requirement, item.requiredVariant ?? null]);
            if (matches.some((item) => signature(item) !== signature(first)))
              reason = 'conflicting-entries';
            else if (
              first.requiredVariant !== undefined &&
              first.requirement !== 'unknown' &&
              first.requirement !== 'not-required'
            ) {
              requiredVariant = first.requiredVariant;
              const present = group.declarations.some(
                (candidate: NormalizedCssDeclaration) =>
                  candidate.property === first.requiredVariant &&
                  candidate.value === declaration.value,
              );
              status = present ? 'satisfied' : 'missing-variant';
              reason = present ? 'matching-variant-present' : 'required-variant-absent';
            } else if (first.requirement === 'not-required') {
              status = 'satisfied';
              reason = 'not-required';
            } else reason = 'inconclusive-support';
          }
        }
        const { repository, revision, path, line } = group.source;
        diagnostics.push({
          property: declaration.property,
          value: declaration.value,
          requiredVariant,
          source: { repository, revision, path, line },
          scope: group.scope,
          target: { browser: selectedTarget.browser, version: selectedTarget.version },
          status,
          reason,
        });
      }
    }
  }
  return {
    provenance: {
      validatorVersion: BROWSER_PREFIX_REQUIREMENTS_VERSION,
      tableRevision: table?.revision ?? null,
      evidenceLevel: 'static_tool',
    },
    diagnostics,
  };
}
