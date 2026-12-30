/** Detects removed declared columns and changed declared data types on enforced dbt models. */
export const DBT_COLUMN_CONTRACT_LOSS_VERSION = '1.0.0';

const MODEL_LIMIT = 5000;
const COLUMNS_PER_MODEL_LIMIT = 2000;
const TOTAL_COLUMN_LIMIT = 50000;
const FINDING_LIMIT = 5000;
const DIAGNOSTIC_LIMIT = 5000;
const ID_LENGTH_LIMIT = 512;
const NAME_LENGTH_LIMIT = 256;
const TYPE_LENGTH_LIMIT = 256;
const PATH_LENGTH_LIMIT = 512;

export interface DbtColumnSourceLocation {
  readonly path: string;
  readonly line: number;
}

export interface DbtContractColumn {
  /** Caller-normalized canonical column identity within the model. */
  readonly name: string;
  /** Caller-normalized declared data type string, or null/undefined when unknown. */
  readonly data_type?: string | null;
  readonly source: DbtColumnSourceLocation;
}

export interface DbtContractModelNode {
  readonly unique_id: string;
  readonly resource_type: string;
  /** Resolved dbt enabled configuration. */
  readonly enabled: boolean;
  /** Whether contract enforcement is enabled on this model revision. */
  readonly contract_enforced: boolean;
  /** Whether the caller supplied the complete column inventory for this model revision. */
  readonly columns_complete: boolean;
  readonly columns?: readonly DbtContractColumn[];
  readonly source?: DbtColumnSourceLocation;
}

export interface DbtColumnContractInventory {
  readonly project_id: string;
  readonly target_id: string;
  readonly nodes: readonly DbtContractModelNode[];
}

export type DbtColumnContractFinding =
  | {
      readonly code: 'removed-column';
      readonly model_id: string;
      readonly column_name: string;
      readonly previous_type: string | null;
      readonly base_source: DbtColumnSourceLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'changed-column-type';
      readonly model_id: string;
      readonly column_name: string;
      readonly previous_type: string;
      readonly next_type: string;
      readonly base_source: DbtColumnSourceLocation;
      readonly head_source: DbtColumnSourceLocation;
      readonly evidenceLevel: 'model_inferred';
    };

export type DbtColumnContractDiagnostic =
  | {
      readonly code: 'incomplete-column-metadata';
      readonly model_id: string;
      readonly side: 'base' | 'head';
      readonly source?: DbtColumnSourceLocation;
    }
  | {
      readonly code: 'unknown-column-type';
      readonly model_id: string;
      readonly column_name: string;
      readonly side: 'base' | 'head' | 'both';
      readonly base_source: DbtColumnSourceLocation;
      readonly head_source: DbtColumnSourceLocation;
    };

export interface DbtColumnContractComparison {
  readonly validatorVersion: typeof DBT_COLUMN_CONTRACT_LOSS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtColumnContractFinding[];
  readonly diagnostics: readonly DbtColumnContractDiagnostic[];
  readonly totalFindings: number;
  readonly totalDiagnostics: number;
  readonly truncated: boolean;
  readonly diagnosticsTruncated: boolean;
}

interface NormalizedColumn {
  readonly name: string;
  readonly dataType: string | null;
  readonly source: DbtColumnSourceLocation;
}

interface NormalizedModel {
  readonly uniqueId: string;
  readonly resourceType: string;
  readonly enabled: boolean;
  readonly contractEnforced: boolean;
  readonly columnsComplete: boolean;
  readonly columns: ReadonlyMap<string, NormalizedColumn> | null;
  readonly source: DbtColumnSourceLocation | undefined;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function invalid(): Error {
  return new Error('invalid dbt column-contract input');
}

function isId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LENGTH_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}

function isNormalizedToken(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value === value.trim() &&
    !hasControlChars(value)
  );
}

function parseSource(value: unknown): DbtColumnSourceLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const candidate = value as { readonly path?: unknown; readonly line?: unknown };
  if (
    typeof candidate.path !== 'string' ||
    candidate.path.length === 0 ||
    candidate.path.length > PATH_LENGTH_LIMIT ||
    !/^[A-Za-z0-9_./-]+$/.test(candidate.path) ||
    candidate.path.split('/').some((part) => part.length === 0 || part === '.' || part === '..') ||
    !Number.isSafeInteger(candidate.line) ||
    (candidate.line as number) < 1
  ) {
    throw invalid();
  }
  return { path: candidate.path, line: candidate.line as number };
}

function indexInventory(inventory: unknown): {
  readonly projectId: string;
  readonly targetId: string;
  readonly nodes: Map<string, NormalizedModel>;
} {
  if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory)) throw invalid();
  const record = inventory as DbtColumnContractInventory;
  if (
    !isId(record.project_id) ||
    !isId(record.target_id) ||
    !Array.isArray(record.nodes) ||
    record.nodes.length > MODEL_LIMIT
  ) {
    throw invalid();
  }

  const nodes = new Map<string, NormalizedModel>();
  let totalColumns = 0;

  for (const node of record.nodes) {
    if (
      !node ||
      typeof node !== 'object' ||
      Array.isArray(node) ||
      !isId(node.unique_id) ||
      typeof node.resource_type !== 'string' ||
      node.resource_type.length === 0 ||
      typeof node.enabled !== 'boolean' ||
      typeof node.contract_enforced !== 'boolean' ||
      typeof node.columns_complete !== 'boolean' ||
      nodes.has(node.unique_id)
    ) {
      throw invalid();
    }

    const source = node.source === undefined ? undefined : parseSource(node.source);
    let columns: Map<string, NormalizedColumn> | null = null;

    if (node.columns !== undefined) {
      if (!Array.isArray(node.columns) || node.columns.length > COLUMNS_PER_MODEL_LIMIT) {
        throw invalid();
      }
      columns = new Map<string, NormalizedColumn>();
      for (const entry of node.columns) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalid();
        if (!isNormalizedToken(entry.name, NAME_LENGTH_LIMIT) || columns.has(entry.name)) {
          throw invalid();
        }
        let dataType: string | null;
        if (entry.data_type === undefined || entry.data_type === null) {
          dataType = null;
        } else if (isNormalizedToken(entry.data_type, TYPE_LENGTH_LIMIT)) {
          dataType = entry.data_type;
        } else {
          throw invalid();
        }
        totalColumns += 1;
        if (totalColumns > TOTAL_COLUMN_LIMIT) throw invalid();
        columns.set(entry.name, {
          name: entry.name,
          dataType,
          source: parseSource(entry.source),
        });
      }
    } else if (node.columns_complete) {
      throw invalid();
    }

    nodes.set(node.unique_id, {
      uniqueId: node.unique_id,
      resourceType: node.resource_type,
      enabled: node.enabled,
      contractEnforced: node.contract_enforced,
      columnsComplete: node.columns_complete,
      columns,
      source,
    });
  }

  return { projectId: record.project_id, targetId: record.target_id, nodes };
}

/**
 * Compares caller-normalized complete declared column inventories on retained dbt models
 * with enforced contracts on both revisions. Does not run dbt, parse SQL, infer equivalence
 * between adapter-specific types, or treat a type change as proof of data loss.
 */
export function compareDbtColumnContracts(input: {
  readonly base: DbtColumnContractInventory;
  readonly head: DbtColumnContractInventory;
}): DbtColumnContractComparison {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();

  const base = indexInventory(input.base);
  const head = indexInventory(input.head);
  if (base.projectId !== head.projectId || base.targetId !== head.targetId) {
    throw new Error('dbt inventories must share project and target context');
  }

  const findings: DbtColumnContractFinding[] = [];
  const diagnostics: DbtColumnContractDiagnostic[] = [];

  for (const [modelId, before] of base.nodes) {
    const after = head.nodes.get(modelId);
    if (!after) continue;
    if (before.resourceType !== after.resourceType) throw invalid();
    if (before.resourceType !== 'model') continue;
    if (!before.enabled || !after.enabled) continue;
    if (!before.contractEnforced || !after.contractEnforced) continue;

    if (!before.columnsComplete || before.columns === null) {
      diagnostics.push({
        code: 'incomplete-column-metadata',
        model_id: modelId,
        side: 'base',
        ...(before.source === undefined ? {} : { source: before.source }),
      });
    }
    if (!after.columnsComplete || after.columns === null) {
      diagnostics.push({
        code: 'incomplete-column-metadata',
        model_id: modelId,
        side: 'head',
        ...(after.source === undefined ? {} : { source: after.source }),
      });
    }
    if (
      !before.columnsComplete ||
      before.columns === null ||
      !after.columnsComplete ||
      after.columns === null
    ) {
      continue;
    }

    for (const [columnName, beforeColumn] of before.columns) {
      const afterColumn = after.columns.get(columnName);
      if (!afterColumn) {
        findings.push({
          code: 'removed-column',
          model_id: modelId,
          column_name: columnName,
          previous_type: beforeColumn.dataType,
          base_source: beforeColumn.source,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (beforeColumn.dataType === null || afterColumn.dataType === null) {
        const side =
          beforeColumn.dataType === null && afterColumn.dataType === null
            ? 'both'
            : beforeColumn.dataType === null
              ? 'base'
              : 'head';
        diagnostics.push({
          code: 'unknown-column-type',
          model_id: modelId,
          column_name: columnName,
          side,
          base_source: beforeColumn.source,
          head_source: afterColumn.source,
        });
        continue;
      }

      if (beforeColumn.dataType !== afterColumn.dataType) {
        findings.push({
          code: 'changed-column-type',
          model_id: modelId,
          column_name: columnName,
          previous_type: beforeColumn.dataType,
          next_type: afterColumn.dataType,
          base_source: beforeColumn.source,
          head_source: afterColumn.source,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  findings.sort(
    (a, b) =>
      compareText(a.model_id, b.model_id) ||
      compareText(a.column_name, b.column_name) ||
      compareText(a.code, b.code),
  );
  diagnostics.sort(
    (a, b) =>
      compareText(a.model_id, b.model_id) ||
      compareText(
        a.code === 'unknown-column-type' ? a.column_name : '',
        b.code === 'unknown-column-type' ? b.column_name : '',
      ) ||
      compareText(a.code, b.code) ||
      compareText(a.side, b.side),
  );

  const totalFindings = findings.length;
  const totalDiagnostics = diagnostics.length;

  return {
    validatorVersion: DBT_COLUMN_CONTRACT_LOSS_VERSION,
    evidenceLevel: 'model_inferred',
    findings: findings.slice(0, FINDING_LIMIT),
    diagnostics: diagnostics.slice(0, DIAGNOSTIC_LIMIT),
    totalFindings,
    totalDiagnostics,
    truncated: totalFindings > FINDING_LIMIT,
    diagnosticsTruncated: totalDiagnostics > DIAGNOSTIC_LIMIT,
  };
}
