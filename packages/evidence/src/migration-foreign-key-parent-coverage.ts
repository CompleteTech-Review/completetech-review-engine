/**
 * Offline structural comparison detecting retained foreign keys that lose their
 * last eligible unique target on the referenced parent table.
 *
 * Distinct from child lookup index coverage: an index on the child table never
 * satisfies parent unique-target eligibility. Performs no SQL execution, row
 * inspection, or database access.
 */
import type { MigrationSource } from './migration-column-delta.js';

export interface QualifiedTable {
  readonly schema: string;
  readonly table: string;
}

export interface ForeignKeyColumnPair {
  readonly child: string;
  readonly parent: string;
}

export interface ForeignKeyParentCoverageConstraint {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly parent: QualifiedTable;
  /** Caller-normalized ordered child and parent column pairs. */
  readonly columnPairs: readonly ForeignKeyColumnPair[];
}

export type ParentKeyKind = 'primary-key' | 'unique-constraint' | 'unique-index';
export type ParentKeyValidity = 'valid' | 'invalid' | 'unknown';
export type ParentKeyUniqueness = 'immediate' | 'deferrable' | 'unknown';
export type ParentKeyTriState = boolean | 'unknown';

export interface ParentUniqueKeyDefinition {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly kind: ParentKeyKind;
  /** Ordered unique key columns. */
  readonly keyColumns: readonly string[];
  /** Non-key INCLUDE columns, which do not affect uniqueness target matching. */
  readonly includedColumns?: readonly string[];
  readonly valid: ParentKeyValidity;
  readonly uniqueness: ParentKeyUniqueness;
  readonly partial: ParentKeyTriState;
  readonly expression: ParentKeyTriState;
}

export interface ForeignKeyParentCoverageInventory {
  readonly complete: boolean;
  readonly foreignKeys: readonly ForeignKeyParentCoverageConstraint[];
  readonly parentKeys: readonly ParentUniqueKeyDefinition[];
}

export interface MigrationForeignKeyParentCoverageInput {
  readonly before: ForeignKeyParentCoverageInventory;
  readonly after: ForeignKeyParentCoverageInventory;
  readonly sources: readonly MigrationSource[];
}

export type ParentKeyIneligibilityReason = 'invalid' | 'deferrable' | 'partial' | 'expression';
export type ParentKeyUnknownReason =
  'validity-unknown' | 'uniqueness-unknown' | 'partial-unknown' | 'expression-unknown';

export interface ParentKeyReferenceSummary {
  readonly name: string;
  readonly kind: ParentKeyKind;
  readonly keyColumns: readonly string[];
  readonly includedColumns: readonly string[];
}

export interface IneligibleParentKeySummary extends ParentKeyReferenceSummary {
  readonly reasons: readonly ParentKeyIneligibilityReason[];
}

export interface UnknownParentKeySummary extends ParentKeyReferenceSummary {
  readonly reasons: readonly ParentKeyUnknownReason[];
}

export type MigrationForeignKeyParentCoverageDiagnostic =
  | {
      readonly code: 'foreign-key-parent-coverage-lost';
      readonly foreignKey: ForeignKeyParentCoverageConstraint;
      readonly beforeEligibleKeys: readonly ParentKeyReferenceSummary[];
      readonly afterIneligibleKeys: readonly IneligibleParentKeySummary[];
      readonly explanation: string;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'foreign-key-parent-coverage-unknown';
      readonly side: 'before' | 'after' | 'both';
      readonly foreignKey: ForeignKeyParentCoverageConstraint;
      readonly unknownKeys: readonly UnknownParentKeySummary[];
      readonly explanation: string;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'foreign-key-parent-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly explanation: string;
      readonly sources: readonly MigrationSource[];
    };

export interface MigrationForeignKeyParentCoverageResult {
  readonly conclusive: boolean;
  readonly truncated: boolean;
  readonly totalDiagnostics: number;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationForeignKeyParentCoverageDiagnostic[];
}

const MAX_INVENTORY_ENTRIES = 10_000;
const MAX_COLUMNS = 128;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const MAX_OUTPUT_DIAGNOSTICS = 1_000;
const MAX_KEY_SUMMARIES_PER_DIAGNOSTIC = 10;
const VERSION = '1.0.0';

const VALID_KINDS = new Set<ParentKeyKind>(['primary-key', 'unique-constraint', 'unique-index']);
const VALID_VALIDITY = new Set<ParentKeyValidity>(['valid', 'invalid', 'unknown']);
const VALID_UNIQUENESS = new Set<ParentKeyUniqueness>(['immediate', 'deferrable', 'unknown']);

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSafeText(value: unknown, maxLength = MAX_IDENTIFIER_LENGTH): value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    return false;
  }
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) {
      return false;
    }
  }
  return true;
}

function requireText(value: unknown, message: string, maxLength = MAX_IDENTIFIER_LENGTH): string {
  if (!isSafeText(value, maxLength)) {
    throw new Error(message);
  }
  return value;
}

function readSources(value: unknown): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES) {
    throw new Error('invalid sources');
  }
  const normalized: MigrationSource[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) {
      throw new Error('invalid source');
    }
    const raw = value[i];
    if (!isPlainObject(raw)) {
      throw new Error('invalid source');
    }
    const path = requireText(raw.path, 'invalid source', MAX_SOURCE_PATH_LENGTH);
    if (
      !/^[A-Za-z0-9_./-]+$/.test(path) ||
      path.split('/').some((segment) => !segment || segment === '.' || segment === '..') ||
      !Number.isSafeInteger(raw.line) ||
      (raw.line as number) < 1
    ) {
      throw new Error('invalid source');
    }
    normalized.push({ path, line: raw.line as number });
  }
  normalized.sort((a, b) => compareText(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < normalized.length; i++) {
    if (
      normalized[i]!.path === normalized[i - 1]!.path &&
      normalized[i]!.line === normalized[i - 1]!.line
    ) {
      throw new Error('duplicate source');
    }
  }
  return normalized;
}

function readTable(value: unknown, message: string): QualifiedTable {
  if (!isPlainObject(value)) {
    throw new Error(message);
  }
  return {
    schema: requireText(value.schema, message),
    table: requireText(value.table, message),
  };
}

function readForeignKey(value: unknown): ForeignKeyParentCoverageConstraint {
  if (!isPlainObject(value)) {
    throw new Error('invalid foreign key');
  }
  const schema = requireText(value.schema, 'invalid foreign key');
  const table = requireText(value.table, 'invalid foreign key');
  const name = requireText(value.name, 'invalid foreign key');
  const parent = readTable(value.parent, 'invalid foreign key');

  if (
    !Array.isArray(value.columnPairs) ||
    value.columnPairs.length === 0 ||
    value.columnPairs.length > MAX_COLUMNS
  ) {
    throw new Error('invalid foreign key columns');
  }

  const seenChild = new Set<string>();
  const seenParent = new Set<string>();
  const columnPairs: ForeignKeyColumnPair[] = [];

  for (let i = 0; i < value.columnPairs.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value.columnPairs, i)) {
      throw new Error('invalid foreign key columns');
    }
    const rawPair = value.columnPairs[i];
    if (!isPlainObject(rawPair)) {
      throw new Error('invalid foreign key columns');
    }
    const child = requireText(rawPair.child, 'invalid foreign key columns');
    const parentCol = requireText(rawPair.parent, 'invalid foreign key columns');
    if (seenChild.has(child) || seenParent.has(parentCol)) {
      throw new Error('duplicate foreign key column');
    }
    seenChild.add(child);
    seenParent.add(parentCol);
    columnPairs.push({ child, parent: parentCol });
  }

  return { schema, table, name, parent, columnPairs };
}

function readTriState(value: unknown, message: string): ParentKeyTriState {
  if (typeof value === 'boolean' || value === 'unknown') {
    return value;
  }
  throw new Error(message);
}

function readColumnArray(value: unknown, allowEmpty: boolean, message: string): readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_COLUMNS) {
    throw new Error(message);
  }
  if (!allowEmpty && value.length === 0) {
    throw new Error(message);
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) {
      throw new Error(message);
    }
    const col = requireText(value[i], message);
    if (seen.has(col)) {
      throw new Error('duplicate key column');
    }
    seen.add(col);
    result.push(col);
  }
  return result;
}

function readParentKey(value: unknown): ParentUniqueKeyDefinition {
  if (!isPlainObject(value)) {
    throw new Error('invalid parent key');
  }
  const schema = requireText(value.schema, 'invalid parent key');
  const table = requireText(value.table, 'invalid parent key');
  const name = requireText(value.name, 'invalid parent key');

  if (typeof value.kind !== 'string' || !VALID_KINDS.has(value.kind as ParentKeyKind)) {
    throw new Error('invalid parent key');
  }
  const keyColumns = readColumnArray(value.keyColumns, false, 'invalid parent key columns');
  const includedColumns =
    value.includedColumns === undefined
      ? []
      : readColumnArray(value.includedColumns, true, 'invalid parent key columns');

  if (
    typeof value.valid !== 'string' ||
    !VALID_VALIDITY.has(value.valid as ParentKeyValidity) ||
    typeof value.uniqueness !== 'string' ||
    !VALID_UNIQUENESS.has(value.uniqueness as ParentKeyUniqueness)
  ) {
    throw new Error('invalid parent key');
  }

  const partial = readTriState(value.partial, 'invalid parent key');
  const expression = readTriState(value.expression, 'invalid parent key');

  return {
    schema,
    table,
    name,
    kind: value.kind as ParentKeyKind,
    keyColumns,
    includedColumns,
    valid: value.valid as ParentKeyValidity,
    uniqueness: value.uniqueness as ParentKeyUniqueness,
    partial,
    expression,
  };
}

function fkIdentityKey(fk: ForeignKeyParentCoverageConstraint): string {
  return JSON.stringify([fk.schema, fk.table, fk.name]);
}

function fkBindingKey(fk: ForeignKeyParentCoverageConstraint): string {
  return JSON.stringify([
    fk.parent.schema,
    fk.parent.table,
    fk.columnPairs.map((pair) => [pair.child, pair.parent]),
  ]);
}

function parentKeyIdentityKey(key: ParentUniqueKeyDefinition): string {
  return JSON.stringify([key.schema, key.table, key.name]);
}

function parentTableColumnSetKey(
  schema: string,
  table: string,
  columns: readonly string[],
): string {
  return JSON.stringify([schema, table, [...columns].sort(compareText)]);
}

function summarizeKey(key: ParentUniqueKeyDefinition): ParentKeyReferenceSummary {
  return {
    name: key.name,
    kind: key.kind,
    keyColumns: [...key.keyColumns],
    includedColumns: [...(key.includedColumns ?? [])],
  };
}

interface NormalizedInventory {
  readonly complete: boolean;
  readonly foreignKeys: Map<string, ForeignKeyParentCoverageConstraint>;
  readonly parentKeysByColumnSet: Map<string, ParentUniqueKeyDefinition[]>;
}

function readInventory(value: unknown): NormalizedInventory {
  if (!isPlainObject(value) || typeof value.complete !== 'boolean') {
    throw new Error('invalid inventory');
  }
  if (
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > MAX_INVENTORY_ENTRIES ||
    !Array.isArray(value.parentKeys) ||
    value.parentKeys.length > MAX_INVENTORY_ENTRIES
  ) {
    throw new Error('invalid inventory');
  }

  const foreignKeys = new Map<string, ForeignKeyParentCoverageConstraint>();
  for (let i = 0; i < value.foreignKeys.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value.foreignKeys, i)) {
      throw new Error('invalid foreign key');
    }
    const fk = readForeignKey(value.foreignKeys[i]);
    const id = fkIdentityKey(fk);
    if (foreignKeys.has(id)) {
      throw new Error('duplicate foreign key identity');
    }
    foreignKeys.set(id, fk);
  }

  const seenParentKeys = new Set<string>();
  const parentKeysByColumnSet = new Map<string, ParentUniqueKeyDefinition[]>();
  for (let i = 0; i < value.parentKeys.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value.parentKeys, i)) {
      throw new Error('invalid parent key');
    }
    const parentKey = readParentKey(value.parentKeys[i]);
    const id = parentKeyIdentityKey(parentKey);
    if (seenParentKeys.has(id)) {
      throw new Error('duplicate parent key identity');
    }
    seenParentKeys.add(id);

    const bucketKey = parentTableColumnSetKey(
      parentKey.schema,
      parentKey.table,
      parentKey.keyColumns,
    );
    let bucket = parentKeysByColumnSet.get(bucketKey);
    if (!bucket) {
      bucket = [];
      parentKeysByColumnSet.set(bucketKey, bucket);
    }
    bucket.push(parentKey);
  }

  for (const bucket of parentKeysByColumnSet.values()) {
    bucket.sort((a, b) => compareText(a.name, b.name) || compareText(a.kind, b.kind));
  }

  return { complete: value.complete, foreignKeys, parentKeysByColumnSet };
}

interface CandidateClassification {
  readonly eligible: ParentKeyReferenceSummary[];
  readonly ineligible: IneligibleParentKeySummary[];
  readonly unknown: UnknownParentKeySummary[];
}

function classifyCandidates(
  candidates: readonly ParentUniqueKeyDefinition[],
): CandidateClassification {
  const eligible: ParentKeyReferenceSummary[] = [];
  const ineligible: IneligibleParentKeySummary[] = [];
  const unknown: UnknownParentKeySummary[] = [];

  for (const candidate of candidates) {
    const ineligibilityReasons: ParentKeyIneligibilityReason[] = [];
    if (candidate.valid === 'invalid') ineligibilityReasons.push('invalid');
    if (candidate.uniqueness === 'deferrable') ineligibilityReasons.push('deferrable');
    if (candidate.partial === true) ineligibilityReasons.push('partial');
    if (candidate.expression === true) ineligibilityReasons.push('expression');

    if (ineligibilityReasons.length > 0) {
      ineligible.push({
        ...summarizeKey(candidate),
        reasons: ineligibilityReasons,
      });
      continue;
    }

    const unknownReasons: ParentKeyUnknownReason[] = [];
    if (candidate.valid === 'unknown') unknownReasons.push('validity-unknown');
    if (candidate.uniqueness === 'unknown') unknownReasons.push('uniqueness-unknown');
    if (candidate.partial === 'unknown') unknownReasons.push('partial-unknown');
    if (candidate.expression === 'unknown') unknownReasons.push('expression-unknown');

    if (unknownReasons.length > 0) {
      unknown.push({
        ...summarizeKey(candidate),
        reasons: unknownReasons,
      });
      continue;
    }

    eligible.push(summarizeKey(candidate));
  }

  return { eligible, ineligible, unknown };
}

function formatForeignKey(fk: ForeignKeyParentCoverageConstraint): string {
  const childCols = fk.columnPairs.map((pair) => pair.child).join(', ');
  const parentCols = fk.columnPairs.map((pair) => pair.parent).join(', ');
  return `${fk.schema}.${fk.table}.${fk.name} (${childCols}) -> ${fk.parent.schema}.${fk.parent.table} (${parentCols})`;
}

function formatSources(sources: readonly MigrationSource[]): string {
  return sources.map((source) => `${source.path}:${source.line}`).join(', ');
}

function diagnosticSortKey(diagnostic: MigrationForeignKeyParentCoverageDiagnostic): string {
  if (diagnostic.code === 'foreign-key-parent-inventory-incomplete') {
    return JSON.stringify([0, diagnostic.side]);
  }
  const fk = diagnostic.foreignKey;
  return JSON.stringify([
    diagnostic.code === 'foreign-key-parent-coverage-lost' ? 1 : 2,
    fk.schema,
    fk.table,
    fk.name,
  ]);
}

/**
 * Compares before and after caller-normalized foreign key and candidate parent
 * unique key inventories to detect retained foreign keys that lose their last
 * eligible parent unique target.
 *
 * Does not execute SQL, inspect row data, or predict data violations.
 */
export function compareMigrationForeignKeyParentCoverage(
  input: MigrationForeignKeyParentCoverageInput,
): MigrationForeignKeyParentCoverageResult {
  if (!isPlainObject(input)) {
    throw new Error('invalid input');
  }

  const sources = readSources(input.sources);
  const before = readInventory(input.before);
  const after = readInventory(input.after);

  if (!before.complete || !after.complete) {
    const side: 'before' | 'after' | 'both' =
      !before.complete && !after.complete ? 'both' : !before.complete ? 'before' : 'after';
    return {
      conclusive: false,
      truncated: false,
      totalDiagnostics: 1,
      provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'foreign-key-parent-inventory-incomplete',
          side,
          explanation: `Parent unique target coverage is inconclusive because the ${side} inventory is incomplete (${formatSources(sources)}). No data violation is predicted and no SQL was executed.`,
          sources,
        },
      ],
    };
  }

  const diagnostics: MigrationForeignKeyParentCoverageDiagnostic[] = [];
  let hasUnknown = false;

  const sortedBeforeKeys = [...before.foreignKeys.keys()].sort(compareText);
  for (const id of sortedBeforeKeys) {
    const beforeFk = before.foreignKeys.get(id)!;
    const afterFk = after.foreignKeys.get(id);
    if (!afterFk || fkBindingKey(beforeFk) !== fkBindingKey(afterFk)) {
      continue;
    }

    const parentCols = beforeFk.columnPairs.map((pair) => pair.parent);
    const bucketKey = parentTableColumnSetKey(
      beforeFk.parent.schema,
      beforeFk.parent.table,
      parentCols,
    );

    const beforeStatus = classifyCandidates(before.parentKeysByColumnSet.get(bucketKey) ?? []);
    const afterStatus = classifyCandidates(after.parentKeysByColumnSet.get(bucketKey) ?? []);

    if (beforeStatus.eligible.length > 0) {
      if (afterStatus.eligible.length > 0) {
        continue;
      }

      if (afterStatus.unknown.length > 0) {
        hasUnknown = true;
        const unknownKeys = afterStatus.unknown.slice(0, MAX_KEY_SUMMARIES_PER_DIAGNOSTIC);
        diagnostics.push({
          code: 'foreign-key-parent-coverage-unknown',
          side: 'after',
          foreignKey: beforeFk,
          unknownKeys,
          explanation: `Retained foreign key ${formatForeignKey(beforeFk)} lost all confirmed eligible parent unique keys in after, but ${afterStatus.unknown.length} matching candidate key(s) have unknown eligibility (${formatSources(sources)}). No data violation is predicted and no SQL was executed.`,
          sources,
        });
        continue;
      }

      const beforeEligibleKeys = beforeStatus.eligible.slice(0, MAX_KEY_SUMMARIES_PER_DIAGNOSTIC);
      const afterIneligibleKeys = afterStatus.ineligible.slice(0, MAX_KEY_SUMMARIES_PER_DIAGNOSTIC);
      const detail =
        afterStatus.ineligible.length > 0
          ? ` Remaining matching candidate keys are ineligible: ${afterIneligibleKeys
              .map((key) => `${key.name} (${key.reasons.join(', ')})`)
              .join(', ')}.`
          : ' No matching candidate parent unique key remains.';

      diagnostics.push({
        code: 'foreign-key-parent-coverage-lost',
        foreignKey: beforeFk,
        beforeEligibleKeys,
        afterIneligibleKeys,
        explanation: `Retained foreign key ${formatForeignKey(beforeFk)} has no eligible unique target on the referenced parent table in after (previously covered by ${beforeEligibleKeys.map((key) => key.name).join(', ')}).${detail} Child lookup indexes do not satisfy parent uniqueness. Reported from migration sources (${formatSources(sources)}) without predicting data violations or executing SQL.`,
        sources,
      });
    } else if (beforeStatus.unknown.length > 0 && afterStatus.eligible.length === 0) {
      hasUnknown = true;
      const side: 'before' | 'after' | 'both' = afterStatus.unknown.length > 0 ? 'both' : 'before';
      const unknownKeys = [...beforeStatus.unknown, ...afterStatus.unknown].slice(
        0,
        MAX_KEY_SUMMARIES_PER_DIAGNOSTIC,
      );
      diagnostics.push({
        code: 'foreign-key-parent-coverage-unknown',
        side,
        foreignKey: beforeFk,
        unknownKeys,
        explanation: `Retained foreign key ${formatForeignKey(beforeFk)} has indeterminate parent unique target eligibility (${formatSources(sources)}). No data violation is predicted and no SQL was executed.`,
        sources,
      });
    }
  }

  diagnostics.sort((a, b) => compareText(diagnosticSortKey(a), diagnosticSortKey(b)));
  const totalDiagnostics = diagnostics.length;
  const truncated = totalDiagnostics > MAX_OUTPUT_DIAGNOSTICS;
  const boundedDiagnostics = truncated ? diagnostics.slice(0, MAX_OUTPUT_DIAGNOSTICS) : diagnostics;

  return {
    conclusive: !hasUnknown,
    truncated,
    totalDiagnostics,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics: boundedDiagnostics,
  };
}
