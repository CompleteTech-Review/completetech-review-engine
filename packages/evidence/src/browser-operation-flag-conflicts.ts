/**
 * Offline detection of incompatible explicit browser flag requirements within
 * compound UI operations. Uses caller-normalized target, usage, and flag
 * name/value pairs; never parses opaque caniuse flag strings into assumptions.
 */
import {
  BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportSource,
  type BrowserTarget,
  type FeatureUsage,
  type SupportStatus,
} from './browser-support-check.js';

export const BROWSER_OPERATION_FLAG_CONFLICTS_VERSION = '1.0.0';

const MAX_ITEMS = 1000;
const MAX_RESULTS = 10_000;
const MAX_FLAGS = 32;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface BrowserFlagRequirement {
  readonly name: string;
  readonly value: boolean | string;
}

export interface BrowserFlagSupportEntry extends BrowserTarget {
  readonly feature: string;
  readonly support: SupportStatus;
  /**
   * Explicit normalized flag name/value pairs required for this feature on this
   * target. Omitted means flag evidence is missing. Pass [] to assert no flag
   * requirements.
   */
  readonly flagRequirements?: readonly BrowserFlagRequirement[];
  /**
   * Opaque caller-supplied flag strings (such as caniuse notes). Never parsed
   * into required flag names or assumed values.
   */
  readonly flags?: readonly string[];
}

export interface BrowserFlagSupportTable {
  readonly revision?: string;
  readonly entries: readonly BrowserFlagSupportEntry[];
}

export interface BrowserOperationConjunction {
  readonly id: string;
  /** Every requirement in this conjunction must hold on the same target. */
  readonly requirements: readonly FeatureUsage[];
}

export interface BrowserFlagConflictOperation {
  readonly id: string;
  /**
   * Alternative conjunctions that can satisfy the operation. Conflicts are
   * checked only within a single conjunction on the same target and table
   * revision, never across separate alternatives.
   */
  readonly conjunctions: readonly BrowserOperationConjunction[];
}

export interface BrowserOperationFlagConflictsInput {
  readonly operations: readonly BrowserFlagConflictOperation[];
  readonly targets: readonly BrowserTarget[];
  readonly table?: BrowserFlagSupportTable;
  /** Optional pinned revision; mismatch yields unknown evidence. */
  readonly expectedTableRevision?: string;
}

export type OperationFlagConflictStatus = 'compatible' | 'conflict' | 'unknown';

export type FlagConflictMissingReason =
  | 'missing-targets'
  | 'missing-table'
  | 'missing-table-revision'
  | 'table-revision-mismatch'
  | 'empty-conjunctions'
  | 'empty-requirements'
  | 'missing-entry'
  | 'conflicting-entries'
  | 'missing-flag-requirements'
  | 'table-unknown'
  | 'table-partial'
  | 'table-unsupported';

export interface BrowserFlagContributor {
  readonly feature: string;
  readonly source: BrowserSupportSource;
  readonly value: boolean | string;
  readonly support: SupportStatus;
}

export interface BrowserFlagConflictDetail {
  readonly flag: string;
  readonly target: BrowserTarget;
  readonly tableRevision: string;
  readonly requiredValues: readonly (boolean | string)[];
  readonly contributors: readonly BrowserFlagContributor[];
}

export interface BrowserFlagMissingEvidence {
  readonly feature: string | null;
  readonly source: BrowserSupportSource | null;
  readonly target: BrowserTarget | null;
  readonly tableRevision: string | null;
  readonly reason: FlagConflictMissingReason;
  readonly opaqueFlags: readonly string[];
}

export interface BrowserConjunctionTargetFlagResult {
  readonly target: BrowserTarget | null;
  readonly status: OperationFlagConflictStatus;
  readonly tableRevision: string | null;
  readonly conflicts: readonly BrowserFlagConflictDetail[];
  readonly missingEvidence: readonly BrowserFlagMissingEvidence[];
}

export interface BrowserConjunctionFlagResult {
  readonly id: string;
  readonly targets: readonly BrowserConjunctionTargetFlagResult[];
}

export interface BrowserOperationTargetFlagSummary {
  readonly target: BrowserTarget | null;
  readonly status: OperationFlagConflictStatus;
  readonly compatibleConjunctionIds: readonly string[];
  readonly conflictingConjunctionIds: readonly string[];
  readonly unknownConjunctionIds: readonly string[];
}

export interface BrowserOperationFlagResult {
  readonly id: string;
  readonly conjunctions: readonly BrowserConjunctionFlagResult[];
  readonly targets: readonly BrowserOperationTargetFlagSummary[];
}

export interface BrowserOperationFlagConflictsResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_OPERATION_FLAG_CONFLICTS_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly operations: readonly BrowserOperationFlagResult[];
}

interface NormalizedEntry {
  readonly support: SupportStatus;
  readonly flagRequirements: readonly BrowserFlagRequirement[] | undefined;
  readonly opaqueFlags: readonly string[];
  readonly internalConflict: boolean;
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

function isDenseArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) return false;
  }
  return true;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function valueKey(value: boolean | string): string {
  return JSON.stringify([typeof value, value]);
}

function compareValues(a: boolean | string, b: boolean | string): number {
  const typeOrder = compareStrings(typeof a, typeof b);
  if (typeOrder !== 0) return typeOrder;
  return compareStrings(String(a), String(b));
}

function validateSource(value: unknown): BrowserSupportSource {
  if (
    !isObject(value) ||
    !isIdentifier(value.repository) ||
    !isIdentifier(value.revision) ||
    typeof value.path !== 'string' ||
    value.path.length === 0 ||
    value.path.length > 512 ||
    value.path.startsWith('/') ||
    /^[A-Za-z]:/.test(value.path) ||
    value.path.includes('\\') ||
    /(?:^|\/)\.\.(?:\/|$)/.test(value.path) ||
    /\p{Cc}/u.test(value.path) ||
    typeof value.line !== 'number' ||
    !Number.isSafeInteger(value.line) ||
    value.line <= 0
  ) {
    return invalid();
  }
  return {
    repository: value.repository,
    revision: value.revision,
    path: value.path,
    line: value.line,
  };
}

function validateTarget(value: unknown): BrowserTarget {
  if (!isObject(value) || !isIdentifier(value.browser) || !isIdentifier(value.version)) {
    return invalid();
  }
  return { browser: value.browser, version: value.version };
}

function validateOpaqueFlags(value: unknown): string[] {
  if (!isDenseArray(value) || value.length > MAX_FLAGS) return invalid();
  const out: string[] = [];
  for (const flag of value) {
    if (!isIdentifier(flag)) return invalid();
    out.push(flag);
  }
  return [...new Set(out)].sort(compareStrings);
}

function validateFlagRequirements(value: unknown): {
  readonly normalized: BrowserFlagRequirement[];
  readonly internalConflict: boolean;
} {
  if (!isDenseArray(value) || value.length > MAX_FLAGS) return invalid();
  const byName = new Map<string, boolean | string>();
  let internalConflict = false;
  for (const item of value) {
    if (!isObject(item) || !isIdentifier(item.name)) return invalid();
    const flagValue = item.value;
    if (typeof flagValue !== 'boolean' && !isIdentifier(flagValue)) return invalid();
    const existing = byName.get(item.name);
    if (existing !== undefined && valueKey(existing) !== valueKey(flagValue)) {
      internalConflict = true;
    } else if (existing === undefined) {
      byName.set(item.name, flagValue);
    }
  }
  const normalized = [...byName.entries()]
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([name, val]) => ({ name, value: val }));
  return { normalized, internalConflict };
}

function tableKey(feature: string, browser: string, version: string): string {
  return JSON.stringify([feature, browser, version]);
}

function canonicalEntrySignature(entry: NormalizedEntry): string {
  return JSON.stringify([
    entry.support,
    entry.internalConflict,
    entry.flagRequirements === undefined
      ? null
      : entry.flagRequirements.map((req) => [req.name, typeof req.value, req.value]),
    entry.opaqueFlags,
  ]);
}

function uniqueTargets(targets: readonly BrowserTarget[]): BrowserTarget[] {
  const seen = new Set<string>();
  const out: BrowserTarget[] = [];
  for (const target of targets) {
    const k = JSON.stringify([target.browser, target.version]);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(target);
  }
  return out;
}

function uniqueRequirements(requirements: readonly FeatureUsage[]): FeatureUsage[] {
  const seen = new Set<string>();
  const out: FeatureUsage[] = [];
  for (const usage of requirements) {
    const k = JSON.stringify([
      usage.feature,
      usage.source.repository,
      usage.source.revision,
      usage.source.path,
      usage.source.line,
    ]);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(usage);
  }
  return out;
}

/**
 * Checks whether any required conjunction inside each declared operation has
 * individual features requiring incompatible values for the same browser flag
 * on the same exact target and pinned table revision.
 *
 * It operates strictly offline on caller-supplied normalized inputs and never
 * parses opaque caniuse flag strings or infers runtime browser behavior.
 */
export function checkBrowserOperationFlagConflicts(
  input: BrowserOperationFlagConflictsInput,
): BrowserOperationFlagConflictsResult {
  if (
    !isObject(input) ||
    !isDenseArray(input.operations) ||
    !isDenseArray(input.targets) ||
    input.operations.length > MAX_ITEMS ||
    input.targets.length > MAX_ITEMS ||
    (input.expectedTableRevision !== undefined && !isIdentifier(input.expectedTableRevision))
  ) {
    return invalid();
  }

  const rawTargets = input.targets.map(validateTarget);
  const targets = uniqueTargets(rawTargets);

  const seenOperationIds = new Set<string>();
  let totalConjunctions = 0;
  let totalRequirements = 0;

  const normalizedOperations: {
    readonly id: string;
    readonly conjunctions: {
      readonly id: string;
      readonly requirements: readonly FeatureUsage[];
    }[];
  }[] = [];

  for (const rawOp of input.operations) {
    if (
      !isObject(rawOp) ||
      !isIdentifier(rawOp.id) ||
      seenOperationIds.has(rawOp.id) ||
      !isDenseArray(rawOp.conjunctions)
    ) {
      return invalid();
    }
    seenOperationIds.add(rawOp.id);
    totalConjunctions += rawOp.conjunctions.length;
    if (totalConjunctions > MAX_ITEMS) return invalid();

    const seenConjunctionIds = new Set<string>();
    const conjunctions: {
      readonly id: string;
      readonly requirements: readonly FeatureUsage[];
    }[] = [];

    for (const rawConj of rawOp.conjunctions) {
      if (
        !isObject(rawConj) ||
        !isIdentifier(rawConj.id) ||
        seenConjunctionIds.has(rawConj.id) ||
        !isDenseArray(rawConj.requirements) ||
        rawConj.requirements.length > MAX_ITEMS
      ) {
        return invalid();
      }
      seenConjunctionIds.add(rawConj.id);
      totalRequirements += rawConj.requirements.length;
      if (totalRequirements * Math.max(1, rawTargets.length) > MAX_RESULTS) return invalid();

      const validatedReqs: FeatureUsage[] = [];
      for (const rawUsage of rawConj.requirements) {
        if (!isObject(rawUsage) || !isIdentifier(rawUsage.feature)) return invalid();
        validatedReqs.push({
          feature: rawUsage.feature,
          source: validateSource(rawUsage.source),
        });
      }
      conjunctions.push({
        id: rawConj.id,
        requirements: uniqueRequirements(validatedReqs),
      });
    }

    normalizedOperations.push({ id: rawOp.id, conjunctions });
  }

  const rawTable = input.table;
  let tableRevision: string | null = null;
  const entries = new Map<string, NormalizedEntry[]>();

  if (rawTable !== undefined) {
    if (
      !isObject(rawTable) ||
      (rawTable.revision !== undefined && !isIdentifier(rawTable.revision)) ||
      !isDenseArray(rawTable.entries) ||
      rawTable.entries.length > MAX_ITEMS
    ) {
      return invalid();
    }
    tableRevision = rawTable.revision ?? null;

    for (const rawEntry of rawTable.entries) {
      if (
        !isObject(rawEntry) ||
        !isIdentifier(rawEntry.feature) ||
        !isIdentifier(rawEntry.browser) ||
        !isIdentifier(rawEntry.version) ||
        !['supported', 'unsupported', 'partial', 'unknown'].includes(String(rawEntry.support))
      ) {
        return invalid();
      }
      const opaqueFlags = rawEntry.flags === undefined ? [] : validateOpaqueFlags(rawEntry.flags);
      const parsedReqs =
        rawEntry.flagRequirements === undefined
          ? undefined
          : validateFlagRequirements(rawEntry.flagRequirements);

      const entry: NormalizedEntry = {
        support: rawEntry.support as SupportStatus,
        flagRequirements: parsedReqs?.normalized,
        opaqueFlags,
        internalConflict: parsedReqs?.internalConflict ?? false,
      };
      const k = tableKey(rawEntry.feature, rawEntry.browser, rawEntry.version);
      const list = entries.get(k) ?? [];
      list.push(entry);
      entries.set(k, list);
    }
  }

  const expectedRevision = input.expectedTableRevision;
  const perTargetList: readonly (BrowserTarget | null)[] = targets.length > 0 ? targets : [null];

  const operations: BrowserOperationFlagResult[] = normalizedOperations.map((operation) => {
    const conjunctionResults: BrowserConjunctionFlagResult[] = operation.conjunctions.map(
      (conjunction) => ({
        id: conjunction.id,
        targets: perTargetList.map((target) => {
          const clonedTarget = target ? { browser: target.browser, version: target.version } : null;
          const missingEvidence: BrowserFlagMissingEvidence[] = [];
          const flagValues = new Map<string, BrowserFlagContributor[]>();

          if (conjunction.requirements.length === 0) {
            missingEvidence.push({
              feature: null,
              source: null,
              target: clonedTarget,
              tableRevision,
              reason: 'empty-requirements',
              opaqueFlags: [],
            });
          } else if (!clonedTarget) {
            missingEvidence.push({
              feature: null,
              source: null,
              target: null,
              tableRevision,
              reason: 'missing-targets',
              opaqueFlags: [],
            });
          } else if (rawTable === undefined) {
            missingEvidence.push({
              feature: null,
              source: null,
              target: clonedTarget,
              tableRevision: null,
              reason: 'missing-table',
              opaqueFlags: [],
            });
          } else if (tableRevision === null) {
            missingEvidence.push({
              feature: null,
              source: null,
              target: clonedTarget,
              tableRevision: null,
              reason: 'missing-table-revision',
              opaqueFlags: [],
            });
          } else if (expectedRevision !== undefined && tableRevision !== expectedRevision) {
            missingEvidence.push({
              feature: null,
              source: null,
              target: clonedTarget,
              tableRevision,
              reason: 'table-revision-mismatch',
              opaqueFlags: [],
            });
          } else {
            for (const usage of conjunction.requirements) {
              const matches =
                entries.get(tableKey(usage.feature, clonedTarget.browser, clonedTarget.version)) ??
                [];
              const first = matches[0];
              if (!first) {
                missingEvidence.push({
                  feature: usage.feature,
                  source: { ...usage.source },
                  target: { ...clonedTarget },
                  tableRevision,
                  reason: 'missing-entry',
                  opaqueFlags: [],
                });
                continue;
              }

              const firstSig = canonicalEntrySignature(first);
              const hasConflict =
                first.internalConflict ||
                matches.some((candidate) => canonicalEntrySignature(candidate) !== firstSig);

              if (hasConflict) {
                missingEvidence.push({
                  feature: usage.feature,
                  source: { ...usage.source },
                  target: { ...clonedTarget },
                  tableRevision,
                  reason: 'conflicting-entries',
                  opaqueFlags: [...first.opaqueFlags],
                });
                continue;
              }

              if (first.support !== 'supported') {
                missingEvidence.push({
                  feature: usage.feature,
                  source: { ...usage.source },
                  target: { ...clonedTarget },
                  tableRevision,
                  reason: `table-${first.support}`,
                  opaqueFlags: [...first.opaqueFlags],
                });
              }

              if (first.flagRequirements === undefined) {
                missingEvidence.push({
                  feature: usage.feature,
                  source: { ...usage.source },
                  target: { ...clonedTarget },
                  tableRevision,
                  reason: 'missing-flag-requirements',
                  opaqueFlags: [...first.opaqueFlags],
                });
                continue;
              }

              for (const req of first.flagRequirements) {
                const contributors = flagValues.get(req.name) ?? [];
                contributors.push({
                  feature: usage.feature,
                  source: { ...usage.source },
                  value: req.value,
                  support: first.support,
                });
                flagValues.set(req.name, contributors);
              }
            }
          }

          const conflicts: BrowserFlagConflictDetail[] = [];
          if (clonedTarget && tableRevision !== null) {
            const sortedFlagNames = [...flagValues.keys()].sort(compareStrings);
            for (const flag of sortedFlagNames) {
              const contributors = flagValues.get(flag)!;
              const distinctValues = new Map<string, boolean | string>();
              for (const contributor of contributors) {
                distinctValues.set(valueKey(contributor.value), contributor.value);
              }
              if (distinctValues.size > 1) {
                const sortedContributors = [...contributors].sort(
                  (a, b) =>
                    compareStrings(a.feature, b.feature) ||
                    compareStrings(a.source.repository, b.source.repository) ||
                    compareStrings(a.source.revision, b.source.revision) ||
                    compareStrings(a.source.path, b.source.path) ||
                    a.source.line - b.source.line ||
                    compareValues(a.value, b.value),
                );
                conflicts.push({
                  flag,
                  target: { ...clonedTarget },
                  tableRevision,
                  requiredValues: [...distinctValues.values()].sort(compareValues),
                  contributors: sortedContributors,
                });
              }
            }
          }

          const status: OperationFlagConflictStatus =
            conflicts.length > 0
              ? 'conflict'
              : missingEvidence.length > 0
                ? 'unknown'
                : 'compatible';

          return {
            target: clonedTarget,
            status,
            tableRevision,
            conflicts,
            missingEvidence,
          };
        }),
      }),
    );

    const summaries: BrowserOperationTargetFlagSummary[] = perTargetList.map(
      (target, targetIndex) => {
        const clonedTarget = target ? { browser: target.browser, version: target.version } : null;
        const compatibleConjunctionIds: string[] = [];
        const conflictingConjunctionIds: string[] = [];
        const unknownConjunctionIds: string[] = [];

        for (const conj of conjunctionResults) {
          const conjStatus = conj.targets[targetIndex]!.status;
          if (conjStatus === 'compatible') compatibleConjunctionIds.push(conj.id);
          else if (conjStatus === 'conflict') conflictingConjunctionIds.push(conj.id);
          else unknownConjunctionIds.push(conj.id);
        }

        const status: OperationFlagConflictStatus =
          conjunctionResults.length === 0
            ? 'unknown'
            : compatibleConjunctionIds.length > 0
              ? 'compatible'
              : unknownConjunctionIds.length > 0
                ? 'unknown'
                : 'conflict';

        return {
          target: clonedTarget,
          status,
          compatibleConjunctionIds,
          conflictingConjunctionIds,
          unknownConjunctionIds,
        };
      },
    );

    return {
      id: operation.id,
      conjunctions: conjunctionResults,
      targets: summaries,
    };
  });

  return {
    provenance: {
      validatorVersion: BROWSER_OPERATION_FLAG_CONFLICTS_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision,
      evidenceLevel: 'static_tool',
    },
    operations,
  };
}
