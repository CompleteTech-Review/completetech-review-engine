/**
 * Offline comparison of caller-resolved view-to-base-column dependency edges.
 * Distinct from comparisons of a view's own output columns.
 */
import {
  compareMigrationColumns,
  type ColumnIdentity,
  type MigrationColumnInput,
  type MigrationSource,
} from './migration-column-delta.js';

export interface ViewIdentity {
  readonly schema: string;
  readonly view: string;
}

export interface ViewDependencyEdge {
  readonly view: ViewIdentity;
  readonly dependsOn: ColumnIdentity;
}

export interface ViewDependencyInventory {
  readonly complete: boolean;
  readonly edges: readonly ViewDependencyEdge[];
}

export interface MigrationViewDependencyInput extends MigrationColumnInput {
  readonly beforeDependencies: ViewDependencyInventory;
  readonly afterDependencies: ViewDependencyInventory;
}

export interface MigrationViewDependencyDiagnostic {
  readonly code: 'broken-view-column-dependency';
  readonly view: ViewIdentity;
  readonly column: ColumnIdentity;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationViewDependencyResult {
  readonly provenance: {
    readonly validatorVersion: string;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationViewDependencyDiagnostic[];
}

const LIMIT = 10000;
const MAX_IDENTIFIER_LENGTH = 256;

function validatePart(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    throw new Error('invalid identity');
  }
  return value;
}

function viewIdentity(value: ViewIdentity): ViewIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid identity');
  }
  return {
    schema: validatePart(value.schema),
    view: validatePart(value.view),
  };
}

function columnIdentity(value: ColumnIdentity): ColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid identity');
  }
  return {
    schema: validatePart(value.schema),
    table: validatePart(value.table),
    column: validatePart(value.column),
  };
}

function columnKey(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function edgeKey(value: ViewDependencyEdge): string {
  return JSON.stringify([
    value.view.schema,
    value.view.view,
    value.dependsOn.schema,
    value.dependsOn.table,
    value.dependsOn.column,
  ]);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareDiagnostics(
  a: MigrationViewDependencyDiagnostic,
  b: MigrationViewDependencyDiagnostic,
): number {
  return (
    compareStrings(a.view.schema, b.view.schema) ||
    compareStrings(a.view.view, b.view.view) ||
    compareStrings(a.column.schema, b.column.schema) ||
    compareStrings(a.column.table, b.column.table) ||
    compareStrings(a.column.column, b.column.column)
  );
}

function dependencyInventory(value: ViewDependencyInventory): Map<string, ViewDependencyEdge> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.edges) ||
    value.edges.length > LIMIT
  ) {
    throw new Error('invalid dependency inventory');
  }
  if (!value.complete) {
    throw new Error('incomplete dependency inventory');
  }
  const result = new Map<string, ViewDependencyEdge>();
  for (let i = 0; i < value.edges.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value.edges, i)) {
      throw new Error('invalid dependency edge');
    }
    const entry = value.edges[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('invalid dependency edge');
    }
    const edge: ViewDependencyEdge = {
      view: viewIdentity(entry.view),
      dependsOn: columnIdentity(entry.dependsOn),
    };
    const key = edgeKey(edge);
    if (result.has(key)) {
      throw new Error('conflicting dependency edge');
    }
    result.set(key, edge);
  }
  return result;
}

/**
 * Reports retained view-to-base-column dependencies that resolved in `before`
 * and disappear in `after`. Reuses `compareMigrationColumns` for column
 * identity, completeness, source validation, and explicit rename handling.
 * Performs no database access, SQL parsing, or I/O.
 */
export function compareMigrationViewDependencies(
  input: MigrationViewDependencyInput,
): MigrationViewDependencyResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }

  const columnResult = compareMigrationColumns({
    before: input.before,
    after: input.after,
    renames: input.renames,
    sources: input.sources,
  });

  const beforeEdges = dependencyInventory(input.beforeDependencies);
  const afterEdges = dependencyInventory(input.afterDependencies);

  const removedColumns = new Map<
    string,
    { column: ColumnIdentity; sources: readonly MigrationSource[] }
  >();
  for (const diagnostic of columnResult.diagnostics) {
    if (diagnostic.code === 'removed-column') {
      removedColumns.set(columnKey(diagnostic.column), {
        column: diagnostic.column,
        sources: diagnostic.sources,
      });
    }
  }

  const diagnostics: MigrationViewDependencyDiagnostic[] = [];
  for (const [key, beforeEdge] of beforeEdges) {
    if (!afterEdges.has(key)) {
      continue;
    }
    const removed = removedColumns.get(columnKey(beforeEdge.dependsOn));
    if (!removed) {
      continue;
    }
    diagnostics.push({
      code: 'broken-view-column-dependency',
      view: { ...beforeEdge.view },
      column: { ...removed.column },
      sources: removed.sources.map((source) => ({ ...source })),
    });
  }

  diagnostics.sort(compareDiagnostics);

  return {
    provenance: { ...columnResult.provenance },
    diagnostics,
  };
}
