/** Compares caller-normalized field projections; it does not inspect or execute code. */
export const LOOP_PROJECTION_WIDTH_VERSION = '1.0.0';
export const MAX_ADDED_FIELDS_OUTPUT = 50;

export type ProjectionMultiplicity = 'unknown' | 'single' | 'repeated';

export type FieldSelection =
  | {
      readonly kind: 'explicit';
      readonly fields: readonly string[];
    }
  | {
      readonly kind: 'wildcard';
    }
  | {
      readonly kind: 'dynamic';
    };

export interface LoopProjectionSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this access site within its function. */
  readonly siteIdentity: string;
  /** Stable identity of the queried data source across revisions. */
  readonly dataSourceIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: ProjectionMultiplicity;
  readonly selection: FieldSelection;
}

export interface LoopProjectionSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopProjectionSite[];
}

export interface DataSourceFieldInventory {
  /** Stable identity of the data source matching access sites. */
  readonly dataSourceIdentity: string;
  /** True only when the caller supplies the complete set of field names. */
  readonly complete: boolean;
  /** Field names only; never record values. */
  readonly fields: readonly string[];
}

export interface LoopProjectionWidthInput {
  readonly before: LoopProjectionSnapshot;
  readonly after: LoopProjectionSnapshot;
  readonly fieldInventories: readonly DataSourceFieldInventory[];
}

export type LoopProjectionInconclusiveReason =
  | 'incomplete-snapshot'
  | 'missing-schema'
  | 'incomplete-schema'
  | 'unknown-dynamic-select'
  | 'unmatched-prior-field';

export type LoopProjectionWidthDiagnostic =
  | {
      readonly code: 'projection-widened';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly dataSourceIdentity: string;
      readonly functionName: string;
      readonly before: {
        readonly file: string;
        readonly line: number;
        readonly fieldCount: number;
      };
      readonly after: {
        readonly file: string;
        readonly line: number;
        readonly selectionKind: 'wildcard';
      };
      readonly addedFields: readonly string[];
      readonly addedFieldCount: number;
      readonly addedFieldsTruncated: boolean;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: LoopProjectionInconclusiveReason;
      readonly functionIdentity?: string;
      readonly siteIdentity?: string;
      readonly dataSourceIdentity?: string;
    };

const SITE_LIMIT = 10_000;
const SOURCE_LIMIT = 10_000;
const FIELD_LIMIT = 1_000;

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function siteKey(
  functionIdentity: string,
  siteIdentity: string,
  dataSourceIdentity: string,
): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity.length}:${siteIdentity}${dataSourceIdentity}`;
}

function normalizeFieldList(value: unknown, allowEmpty: boolean, label: string): readonly string[] {
  if (!Array.isArray(value) || value.length > FIELD_LIMIT || (!allowEmpty && value.length === 0))
    throw new Error(`invalid ${label}`);

  const seen = new Set<string>();
  const fields: string[] = [];
  for (const field of value) {
    if (!validText(field, 256)) throw new Error(`invalid ${label} entry`);
    if (seen.has(field)) throw new Error(`duplicate ${label} entry`);
    seen.add(field);
    fields.push(field);
  }
  return fields.sort();
}

function normalizeSelection(value: unknown): FieldSelection {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid loop projection selection');

  const candidate = value as Record<string, unknown>;
  if (candidate.kind === 'explicit') {
    return {
      kind: 'explicit',
      fields: normalizeFieldList(candidate.fields, false, 'explicit field selection'),
    };
  }
  if (candidate.kind === 'wildcard' || candidate.kind === 'dynamic') {
    if ('fields' in candidate && candidate.fields !== undefined)
      throw new Error('unexpected fields on non-explicit selection');
    return { kind: candidate.kind };
  }
  throw new Error('invalid loop projection selection kind');
}

function normalizeSnapshot(value: LoopProjectionSnapshot): Map<string, LoopProjectionSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop projection inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop projection inventory');

  const sites = new Map<string, LoopProjectionSite>();
  const functionNames = new Map<string, string>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity, 512) ||
      !validText(site.siteIdentity, 512) ||
      !validText(site.dataSourceIdentity, 512) ||
      !validText(site.functionName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !['unknown', 'single', 'repeated'].includes(site.multiplicity)
    )
      throw new Error('invalid loop projection site');

    const key = siteKey(site.functionIdentity, site.siteIdentity, site.dataSourceIdentity);
    if (sites.has(key)) throw new Error('duplicate loop projection site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop projection function identity');
    functionNames.set(site.functionIdentity, site.functionName);

    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      dataSourceIdentity: site.dataSourceIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      selection: normalizeSelection(site.selection),
    });
  }
  return sites;
}

function normalizeInventories(value: readonly DataSourceFieldInventory[]): Map<
  string,
  {
    readonly complete: boolean;
    readonly fields: ReadonlySet<string>;
    readonly sortedFields: readonly string[];
  }
> {
  if (!Array.isArray(value) || value.length > SOURCE_LIMIT)
    throw new Error('invalid or oversized data source field inventories');

  const inventories = new Map<
    string,
    {
      readonly complete: boolean;
      readonly fields: ReadonlySet<string>;
      readonly sortedFields: readonly string[];
    }
  >();
  for (const entry of value) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !validText(entry.dataSourceIdentity, 512) ||
      typeof entry.complete !== 'boolean'
    )
      throw new Error('invalid data source field inventory');
    if (inventories.has(entry.dataSourceIdentity))
      throw new Error('duplicate data source field inventory');

    const sortedFields = normalizeFieldList(entry.fields, true, 'data source field inventory');
    inventories.set(entry.dataSourceIdentity, {
      complete: entry.complete,
      fields: new Set(sortedFields),
      sortedFields,
    });
  }
  return inventories;
}

/**
 * Caller establishes identity stability, snapshot completeness and schema inventory completeness.
 * Conclusions remain model_inferred and make no runtime performance claim.
 */
export function compareLoopProjectionWidth(input: LoopProjectionWidthInput): {
  readonly validatorVersion: typeof LOOP_PROJECTION_WIDTH_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopProjectionWidthDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop projection width input');

  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inventories = normalizeInventories(input.fieldInventories);

  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: LOOP_PROJECTION_WIDTH_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-snapshot' }],
    };
  }

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopProjectionWidthDiagnostic[] = [];

  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (!previous || !current) continue;
    if (previous.multiplicity !== 'repeated' || current.multiplicity !== 'repeated') continue;
    if (previous.selection.kind === 'dynamic' && current.selection.kind === 'wildcard') {
      diagnostics.push({
        code: 'inconclusive',
        reason: 'unknown-dynamic-select',
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        dataSourceIdentity: current.dataSourceIdentity,
      });
      continue;
    }
    if (previous.selection.kind !== 'explicit') continue;

    if (current.selection.kind === 'dynamic') {
      diagnostics.push({
        code: 'inconclusive',
        reason: 'unknown-dynamic-select',
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        dataSourceIdentity: current.dataSourceIdentity,
      });
      continue;
    }
    if (current.selection.kind !== 'wildcard') continue;

    const inventory = inventories.get(current.dataSourceIdentity);
    if (!inventory) {
      diagnostics.push({
        code: 'inconclusive',
        reason: 'missing-schema',
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        dataSourceIdentity: current.dataSourceIdentity,
      });
      continue;
    }
    if (!inventory.complete) {
      diagnostics.push({
        code: 'inconclusive',
        reason: 'incomplete-schema',
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        dataSourceIdentity: current.dataSourceIdentity,
      });
      continue;
    }

    const priorFields = new Set(previous.selection.fields);
    const hasUnmatchedPriorField = previous.selection.fields.some(
      (field) => !inventory.fields.has(field),
    );
    if (hasUnmatchedPriorField) {
      diagnostics.push({
        code: 'inconclusive',
        reason: 'unmatched-prior-field',
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        dataSourceIdentity: current.dataSourceIdentity,
      });
      continue;
    }

    const addedFields = inventory.sortedFields.filter((field) => !priorFields.has(field));
    if (addedFields.length === 0) continue;

    diagnostics.push({
      code: 'projection-widened',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      dataSourceIdentity: current.dataSourceIdentity,
      functionName: current.functionName,
      before: {
        file: previous.file,
        line: previous.line,
        fieldCount: previous.selection.fields.length,
      },
      after: {
        file: current.file,
        line: current.line,
        selectionKind: 'wildcard',
      },
      addedFields: addedFields.slice(0, MAX_ADDED_FIELDS_OUTPUT),
      addedFieldCount: addedFields.length,
      addedFieldsTruncated: addedFields.length > MAX_ADDED_FIELDS_OUTPUT,
      evidenceLevel: 'model_inferred',
    });
  }

  const hasInconclusive = diagnostics.some((item) => item.code === 'inconclusive');
  return {
    validatorVersion: LOOP_PROJECTION_WIDTH_VERSION,
    status: hasInconclusive ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
