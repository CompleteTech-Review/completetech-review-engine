export const DBT_INCREMENTAL_WATERMARK_VERSION = '1.0.0';

const MODEL_LIMIT = 5_000;
const COLUMN_LIMIT = 20_000;
const REFERENCE_LIMIT = 20_000;
const NAME_LIMIT = 512;
const FILE_LIMIT = 1_024;

export interface DbtWatermarkReference {
  readonly columnName: string;
  /** Exact normalized model ID resolved by the caller for this reference. */
  readonly resolvedModelId: string;
  /** A source-side relation is distinct from reading the existing target table. */
  readonly relation: 'source' | 'existing_target';
  readonly trust: 'trusted-normalized';
  readonly location: { readonly file: string; readonly line: number; readonly column: number };
}

export interface DbtIncrementalWatermarkModel {
  readonly uniqueId: string;
  readonly materialization: string;
  readonly columnsComplete: boolean;
  readonly projectedColumns: readonly string[];
  readonly watermarkReferencesComplete: boolean;
  readonly watermarkReferences: readonly DbtWatermarkReference[];
}

export interface DbtIncrementalWatermarkInventory {
  readonly complete: boolean;
  readonly models: readonly DbtIncrementalWatermarkModel[];
}

export interface DbtIncrementalWatermarkFinding {
  readonly modelId: string;
  readonly columnName: string;
  readonly location: DbtWatermarkReference['location'];
  readonly loss: 'projected-column-removed';
  readonly evidenceLevel: 'model_inferred';
}

export type DbtIncrementalWatermarkDiagnostic =
  | { readonly code: 'incomplete-inventory'; readonly side: 'before' | 'after' }
  | {
      readonly code: 'incomplete-column-inventory' | 'incomplete-watermark-references';
      readonly modelId: string;
      readonly side: 'before' | 'after';
    }
  | {
      readonly code: 'untrusted-watermark-reference';
      readonly modelId: string;
      readonly side: 'before' | 'after';
    };

/** Compare bounded, caller-decoded dbt metadata without parsing SQL or running dbt. */
export function compareDbtIncrementalWatermark(input: {
  readonly before: DbtIncrementalWatermarkInventory;
  readonly after: DbtIncrementalWatermarkInventory;
}): {
  readonly validatorVersion: typeof DBT_INCREMENTAL_WATERMARK_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtIncrementalWatermarkFinding[];
  readonly diagnostics: readonly DbtIncrementalWatermarkDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt incremental watermark input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const columnOk = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= NAME_LIMIT;
  if (!input || typeof input !== 'object') throw invalid();
  let columnsSeen = 0;
  let referencesSeen = 0;
  const normalize = (inventory: DbtIncrementalWatermarkInventory) => {
    if (
      !inventory ||
      typeof inventory !== 'object' ||
      typeof inventory.complete !== 'boolean' ||
      !Array.isArray(inventory.models) ||
      inventory.models.length > MODEL_LIMIT
    )
      throw invalid();
    const models = new Map<string, DbtIncrementalWatermarkModel>();
    for (const model of inventory.models) {
      if (
        !model ||
        typeof model !== 'object' ||
        Array.isArray(model) ||
        !idOk(model.uniqueId) ||
        models.has(model.uniqueId) ||
        typeof model.materialization !== 'string' ||
        model.materialization.length === 0 ||
        model.materialization.length > 128 ||
        typeof model.columnsComplete !== 'boolean' ||
        !Array.isArray(model.projectedColumns) ||
        typeof model.watermarkReferencesComplete !== 'boolean' ||
        !Array.isArray(model.watermarkReferences)
      )
        throw invalid();
      const names = new Set<string>();
      for (const name of model.projectedColumns) {
        if (!columnOk(name) || names.has(name) || ++columnsSeen > COLUMN_LIMIT) throw invalid();
        names.add(name);
      }
      for (const reference of model.watermarkReferences) {
        if (
          !reference ||
          typeof reference !== 'object' ||
          Array.isArray(reference) ||
          !columnOk(reference.columnName) ||
          !idOk(reference.resolvedModelId) ||
          !['source', 'existing_target'].includes(reference.relation) ||
          !['trusted-normalized', 'untrusted'].includes(reference.trust as string) ||
          !reference.location ||
          typeof reference.location !== 'object' ||
          typeof reference.location.file !== 'string' ||
          reference.location.file.length === 0 ||
          reference.location.file.length > FILE_LIMIT ||
          !Number.isSafeInteger(reference.location.line) ||
          reference.location.line < 1 ||
          !Number.isSafeInteger(reference.location.column) ||
          reference.location.column < 1 ||
          ++referencesSeen > REFERENCE_LIMIT
        )
          throw invalid();
      }
      models.set(model.uniqueId, model);
    }
    return models;
  };
  const before = normalize(input.before);
  const after = normalize(input.after);
  const diagnostics: DbtIncrementalWatermarkDiagnostic[] = [];
  if (!input.before.complete) diagnostics.push({ code: 'incomplete-inventory', side: 'before' });
  if (!input.after.complete) diagnostics.push({ code: 'incomplete-inventory', side: 'after' });
  if (diagnostics.length) return result([], diagnostics);

  const findings: DbtIncrementalWatermarkFinding[] = [];
  for (const [modelId, oldModel] of [...before].sort(([a], [b]) => a.localeCompare(b))) {
    const current = after.get(modelId);
    if (
      !current ||
      oldModel.materialization !== 'incremental' ||
      current.materialization !== 'incremental'
    )
      continue;
    let eligible = true;
    for (const [side, record] of [
      ['before', oldModel],
      ['after', current],
    ] as const) {
      if (!record.columnsComplete) {
        diagnostics.push({ code: 'incomplete-column-inventory', modelId, side });
        eligible = false;
      }
      if (!record.watermarkReferencesComplete) {
        diagnostics.push({ code: 'incomplete-watermark-references', modelId, side });
        eligible = false;
      }
      if (
        record.watermarkReferences.some((reference) => reference.trust !== 'trusted-normalized')
      ) {
        diagnostics.push({ code: 'untrusted-watermark-reference', modelId, side });
        eligible = false;
      }
    }
    if (!eligible) continue;
    const oldColumns = new Set(oldModel.projectedColumns);
    const currentColumns = new Set(current.projectedColumns);
    for (const reference of oldModel.watermarkReferences) {
      if (
        reference.relation !== 'source' ||
        reference.resolvedModelId !== modelId ||
        !oldColumns.has(reference.columnName) ||
        currentColumns.has(reference.columnName)
      )
        continue;
      findings.push({
        modelId,
        columnName: reference.columnName,
        location: reference.location,
        loss: 'projected-column-removed',
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort(
    (a, b) =>
      a.modelId.localeCompare(b.modelId) ||
      a.columnName.localeCompare(b.columnName) ||
      a.location.file.localeCompare(b.location.file) ||
      a.location.line - b.location.line ||
      a.location.column - b.location.column,
  );
  diagnostics.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return result(findings, diagnostics);

  function result(
    resultFindings: readonly DbtIncrementalWatermarkFinding[],
    resultDiagnostics: readonly DbtIncrementalWatermarkDiagnostic[],
  ) {
    return {
      validatorVersion:
        DBT_INCREMENTAL_WATERMARK_VERSION as typeof DBT_INCREMENTAL_WATERMARK_VERSION,
      evidenceLevel: 'model_inferred' as const,
      findings: resultFindings,
      diagnostics: resultDiagnostics,
    };
  }
}
