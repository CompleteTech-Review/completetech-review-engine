/** Offline reverse-graph impact tracing for broken base-column view dependencies. */
import {
  compareMigrationViewDependencies,
  type MigrationViewDependencyInput,
  type MigrationViewDependencyDiagnostic,
  type ViewIdentity,
} from './migration-view-dependencies.js';
import type { MigrationSource } from './migration-column-delta.js';
export type { ViewDependencyEdge, ViewIdentity } from './migration-view-dependencies.js';

export interface ViewToViewDependencyEdge {
  /** The dependent view. */
  readonly view: ViewIdentity;
  /** The view this definition reads from. */
  readonly dependsOn: ViewIdentity;
}

export interface ViewToViewDependencyInventory {
  readonly complete: boolean;
  readonly edges: readonly ViewToViewDependencyEdge[];
}

export interface MigrationTransitiveViewImpactInput extends MigrationViewDependencyInput {
  readonly beforeViewDependencies: ViewToViewDependencyInventory;
  readonly afterViewDependencies: ViewToViewDependencyInventory;
}

export interface PotentiallyAffectedView {
  readonly code: 'potentially-affected-view';
  readonly root: {
    readonly view: ViewIdentity;
    readonly column: MigrationViewDependencyDiagnostic['column'];
    readonly sources: readonly MigrationSource[];
  };
  readonly view: ViewIdentity;
  /** Shortest path from the directly broken view to this dependent view. */
  readonly witness: readonly ViewIdentity[];
}

export interface MigrationTransitiveViewImpactResult {
  readonly provenance: {
    readonly validatorVersion: string;
    readonly maxEvidenceLevel: 'static_tool';
  };
  /** Existing direct diagnostics, unchanged. */
  readonly diagnostics: readonly MigrationViewDependencyDiagnostic[];
  readonly impacts: readonly PotentiallyAffectedView[];
  /** False when either caller-supplied view graph inventory was incomplete. */
  readonly traversalComplete: boolean;
}

const LIMIT = 10000;
const MAX_IDENTIFIER_LENGTH = 256;

function part(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    throw new Error('invalid identity');
  return value;
}

function identity(value: ViewIdentity): ViewIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  return { schema: part(value.schema), view: part(value.view) };
}

function key(view: ViewIdentity): string {
  return JSON.stringify([view.schema, view.view]);
}

function edgeKey(edge: ViewToViewDependencyEdge): string {
  return JSON.stringify([
    edge.view.schema,
    edge.view.view,
    edge.dependsOn.schema,
    edge.dependsOn.view,
  ]);
}

function inventory(value: ViewToViewDependencyInventory): Map<string, ViewToViewDependencyEdge> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.edges) ||
    value.edges.length > LIMIT
  )
    throw new Error('invalid view dependency inventory');
  const result = new Map<string, ViewToViewDependencyEdge>();
  for (let index = 0; index < value.edges.length; index++) {
    if (!Object.prototype.hasOwnProperty.call(value.edges, index))
      throw new Error('invalid view dependency edge');
    const entry = value.edges[index];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid view dependency edge');
    const edge = { view: identity(entry.view), dependsOn: identity(entry.dependsOn) };
    const edgeId = edgeKey(edge);
    if (result.has(edgeId)) throw new Error('conflicting view dependency edge');
    result.set(edgeId, edge);
  }
  return result;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareIdentity(a: ViewIdentity, b: ViewIdentity): number {
  return a.schema < b.schema
    ? -1
    : a.schema > b.schema
      ? 1
      : a.view < b.view
        ? -1
        : a.view > b.view
          ? 1
          : 0;
}

function compareImpact(a: PotentiallyAffectedView, b: PotentiallyAffectedView): number {
  return (
    compareIdentity(a.root.view, b.root.view) ||
    compareText(a.root.column.schema, b.root.column.schema) ||
    compareText(a.root.column.table, b.root.column.table) ||
    compareText(a.root.column.column, b.root.column.column) ||
    compareIdentity(a.view, b.view)
  );
}

/**
 * Traces retained caller-resolved view-to-view dependencies from directly
 * broken views. It performs no SQL parsing, database access, or I/O.
 */
export function compareMigrationTransitiveViewImpact(
  input: MigrationTransitiveViewImpactInput,
): MigrationTransitiveViewImpactResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const direct = compareMigrationViewDependencies(input);
  const before = inventory(input.beforeViewDependencies);
  const after = inventory(input.afterViewDependencies);
  const reverse = new Map<string, ViewIdentity[]>();
  for (const [edgeId, edge] of before) {
    if (!after.has(edgeId)) continue;
    const dependencyKey = key(edge.dependsOn);
    const dependents = reverse.get(dependencyKey) ?? [];
    dependents.push(edge.view);
    reverse.set(dependencyKey, dependents);
  }
  for (const dependents of reverse.values()) dependents.sort(compareIdentity);

  const impacts: PotentiallyAffectedView[] = [];
  let traversalComplete =
    input.beforeViewDependencies.complete && input.afterViewDependencies.complete;
  let remainingWork = LIMIT;
  roots: for (const root of direct.diagnostics) {
    const rootKey = key(root.view);
    const visited = new Set([rootKey]);
    const queue: { view: ViewIdentity; witness: ViewIdentity[] }[] = [
      { view: root.view, witness: [root.view] },
    ];
    let cursor = 0;
    while (cursor < queue.length) {
      if (remainingWork-- <= 0) {
        traversalComplete = false;
        break roots;
      }
      const current = queue[cursor++]!;
      for (const dependent of reverse.get(key(current.view)) ?? []) {
        if (remainingWork-- <= 0) {
          traversalComplete = false;
          break roots;
        }
        const dependentKey = key(dependent);
        if (visited.has(dependentKey)) continue;
        if (visited.size >= LIMIT) {
          traversalComplete = false;
          continue;
        }
        visited.add(dependentKey);
        const witness = [...current.witness, dependent];
        impacts.push({
          code: 'potentially-affected-view',
          root: {
            view: { ...root.view },
            column: { ...root.column },
            sources: root.sources.map((source) => ({ ...source })),
          },
          view: { ...dependent },
          witness: witness.map((part) => ({ ...part })),
        });
        queue.push({ view: dependent, witness });
      }
    }
  }
  impacts.sort(compareImpact);
  return {
    provenance: { ...direct.provenance },
    diagnostics: direct.diagnostics,
    impacts,
    traversalComplete,
  };
}
