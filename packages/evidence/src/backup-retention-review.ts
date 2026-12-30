/**
 * Offline RecoveryGuard comparison of normalized pgBackRest retention declarations.
 * The result describes supplied configuration only; it does not establish recoverability.
 */
export const BACKUP_RETENTION_REVIEW_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const SOURCE_LIMIT = 10000;

export type RetentionKind = 'full-count' | 'time';
export type RetentionTimeUnit = 'hour' | 'day' | 'week';

export interface RetentionSource {
  readonly file: string;
  readonly line: number;
}

export interface PgBackRestRetentionDeclaration {
  readonly stanza: string;
  readonly repository: string;
  readonly kind: RetentionKind;
  /** A positive decimal integer string; other values are treated as uncertain. */
  readonly quantity: string;
  /** Required for time retention and forbidden for full-count retention. */
  readonly unit?: RetentionTimeUnit;
  readonly source: RetentionSource;
}

export interface RecoveryRetentionRequirement {
  readonly stanza: string;
  readonly repository: string;
  readonly kind: RetentionKind;
  readonly quantity: number;
  readonly unit?: RetentionTimeUnit;
}

export interface BackupRetentionReviewInput {
  readonly inventoryComplete: boolean;
  readonly requirements: readonly RecoveryRetentionRequirement[];
  readonly declarations: readonly PgBackRestRetentionDeclaration[];
}

export type RetentionAssessmentStatus = 'sufficient' | 'shortfall' | 'unknown';
export type RetentionUncertaintyReason =
  | 'incomplete-inventory'
  | 'missing-objective'
  | 'missing-declaration'
  | 'uncertain-quantity'
  | 'uncertain-unit'
  | 'conflicting-declarations';

export interface RetentionSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface RetentionAssessment {
  readonly stanza: string;
  readonly repository: string;
  readonly kind: RetentionKind;
  readonly status: RetentionAssessmentStatus;
  readonly declaredQuantity?: number;
  readonly requiredQuantity?: number;
  readonly unit?: RetentionTimeUnit;
  readonly sources: readonly RetentionSourceRef[];
  readonly uncertaintyReasons: readonly RetentionUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface BackupRetentionReviewReport {
  readonly checkerVersion: typeof BACKUP_RETENTION_REVIEW_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly assessments: readonly RetentionAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Declared pgBackRest retention does not demonstrate backup success, recoverability, or RPO compliance.',
  'Requirements are independently supplied; no objectives or product defaults are inferred.',
  'No backup is executed and no connection details or configuration text are returned.',
  'All outputs are model_inferred configuration observations only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function isKind(value: unknown): value is RetentionKind {
  return value === 'full-count' || value === 'time';
}

function isUnit(value: unknown): value is RetentionTimeUnit {
  return value === 'hour' || value === 'day' || value === 'week';
}

function scopeKey(stanza: string, repository: string, kind: RetentionKind): string {
  return JSON.stringify([stanza, repository, kind]);
}

function scale(unit: RetentionTimeUnit | undefined, kind: RetentionKind): number | undefined {
  if (kind === 'full-count') return unit === undefined ? 1 : undefined;
  if (unit === 'hour') return 1;
  if (unit === 'day') return 24;
  if (unit === 'week') return 168;
  return undefined;
}

function parseQuantity(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,8}$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

interface Declaration {
  readonly stanza: string;
  readonly repository: string;
  readonly kind: RetentionKind;
  readonly source: RetentionSourceRef;
  readonly quantity: number | undefined;
  readonly unit: RetentionTimeUnit | undefined;
}

/** Compare normalized declarations only against explicit requirements in matching scope. */
export function reviewBackupRetention(
  input: BackupRetentionReviewInput,
): BackupRetentionReviewReport {
  if (!isRecord(input) || typeof input.inventoryComplete !== 'boolean') fail();
  if (!isDenseArray(input.requirements) || !isDenseArray(input.declarations)) fail();
  if (input.requirements.length > ITEM_LIMIT || input.declarations.length > ITEM_LIMIT) fail();

  const requirements = new Map<string, RecoveryRetentionRequirement>();
  for (const item of input.requirements) {
    if (!isRecord(item) || !isId(item.stanza) || !isId(item.repository) || !isKind(item.kind))
      fail();
    if (!Number.isSafeInteger(item.quantity) || (item.quantity as number) < 1) fail();
    if (item.kind === 'time' ? !isUnit(item.unit) : item.unit !== undefined) fail();
    const key = scopeKey(item.stanza, item.repository, item.kind);
    if (requirements.has(key)) fail();
    requirements.set(key, item as unknown as RecoveryRetentionRequirement);
  }

  let sourceCount = 0;
  const declarations = new Map<string, Declaration[]>();
  for (const item of input.declarations) {
    if (!isRecord(item) || !isId(item.stanza) || !isId(item.repository) || !isKind(item.kind))
      fail();
    if (
      !isRecord(item.source) ||
      typeof item.source.file !== 'string' ||
      !/^[A-Za-z0-9_./-]{1,256}$/.test(item.source.file) ||
      !Number.isSafeInteger(item.source.line) ||
      (item.source.line as number) < 1
    )
      fail();
    sourceCount += 1;
    if (sourceCount > SOURCE_LIMIT) fail();
    const unit = item.unit;
    const validUnit = item.kind === 'time' ? isUnit(unit) : unit === undefined;
    const key = scopeKey(item.stanza, item.repository, item.kind);
    const entry: Declaration = {
      stanza: item.stanza,
      repository: item.repository,
      kind: item.kind,
      source: { file: item.source.file, line: item.source.line as number },
      quantity: validUnit ? parseQuantity(item.quantity) : undefined,
      unit: isUnit(unit) ? unit : undefined,
    };
    const list = declarations.get(key);
    if (list) list.push(entry);
    else declarations.set(key, [entry]);
  }

  const allKeys = new Set([...requirements.keys(), ...declarations.keys()]);
  const assessments: RetentionAssessment[] = [...allKeys].sort(compareText).map((key) => {
    const requirement = requirements.get(key);
    const entries = declarations.get(key) ?? [];
    const first = entries[0];
    const kind = requirement?.kind ?? first!.kind;
    const stanza = requirement?.stanza ?? first!.stanza;
    const repository = requirement?.repository ?? first!.repository;
    const reasons = new Set<RetentionUncertaintyReason>();
    if (!input.inventoryComplete) reasons.add('incomplete-inventory');
    if (!requirement) reasons.add('missing-objective');
    if (entries.length === 0) reasons.add('missing-declaration');
    const validEntries = entries.filter(
      (entry) => entry.quantity !== undefined && scale(entry.unit, kind) !== undefined,
    );
    if (entries.some((entry) => entry.quantity === undefined)) reasons.add('uncertain-quantity');
    if (entries.some((entry) => scale(entry.unit, kind) === undefined))
      reasons.add('uncertain-unit');
    const values = new Set(
      validEntries.map((entry) => `${entry.quantity! * scale(entry.unit, kind)!}`),
    );
    if (values.size > 1) reasons.add('conflicting-declarations');
    const sources = entries
      .map((entry) => entry.source)
      .sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
    const declared = values.size === 1 ? Number([...values][0]) : undefined;
    const required = requirement
      ? requirement.quantity * scale(requirement.unit, requirement.kind)!
      : undefined;
    const sortedReasons = [...reasons].sort(compareText);
    const status: RetentionAssessmentStatus =
      sortedReasons.length > 0 || declared === undefined
        ? 'unknown'
        : declared < required!
          ? 'shortfall'
          : 'sufficient';
    return {
      stanza,
      repository,
      kind,
      status,
      ...(declared === undefined ? {} : { declaredQuantity: declared }),
      ...(required === undefined ? {} : { requiredQuantity: required }),
      ...(kind === 'time' ? { unit: 'hour' as const } : {}),
      sources,
      uncertaintyReasons: sortedReasons,
      evidenceLevel: 'model_inferred' as const,
    };
  });

  return {
    checkerVersion: BACKUP_RETENTION_REVIEW_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    inventoryComplete: input.inventoryComplete,
    assessments,
    limitations: [...LIMITATIONS],
  };
}
