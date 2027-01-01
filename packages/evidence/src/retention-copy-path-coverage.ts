import {
  assessRetentionPathCoverage,
  type ClassifiedDeletionAsset,
  type DeletionPathObservation,
  type RetentionAssetIdentity,
  type RetentionDeclarationObservation,
} from './retention-path-coverage.js';

export const RETENTION_COPY_PATH_COVERAGE_VERSION = '1.0.0';
const RECORD_LIMIT = 10_000;
const invalid = () => new Error('Invalid retention copy path coverage input');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const key = (value: RetentionAssetIdentity) =>
  JSON.stringify([value.repository, value.revision, value.asset]);

export interface RetentionCopyEdge {
  readonly from: RetentionAssetIdentity;
  readonly to: RetentionAssetIdentity;
}
export interface RetentionCopyCoverageInput {
  readonly root: RetentionAssetIdentity;
  readonly inventory: readonly ClassifiedDeletionAsset[];
  readonly retentionDeclarations: readonly RetentionDeclarationObservation[];
  readonly deletionPaths: readonly DeletionPathObservation[];
  readonly copyEdges: readonly RetentionCopyEdge[];
  readonly inventoryComplete: boolean;
  readonly copyInventoryComplete: boolean;
}
export interface RetentionCopyCoverageNode extends RetentionAssetIdentity {
  readonly retentionDeclaration: 'observed' | 'missing' | 'unknown';
  readonly deletionPath: 'observed' | 'missing' | 'unknown';
  readonly copyInventory: 'observed' | 'unknown';
  readonly path: readonly RetentionAssetIdentity[];
}
export interface RetentionCopyPathCoverage {
  readonly version: typeof RETENTION_COPY_PATH_COVERAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly status: 'covered' | 'gap' | 'unknown';
  readonly reachable: readonly RetentionCopyCoverageNode[];
  readonly witnesses: readonly RetentionCopyCoverageNode[];
  readonly unknowns: readonly RetentionCopyCoverageNode[];
}

/** Reviews only the caller supplied copy graph. A source's deletion never implies a copy's deletion. */
export function assessRetentionCopyPathCoverage(
  input: RetentionCopyCoverageInput,
): RetentionCopyPathCoverage {
  if (
    !input ||
    !input.root ||
    !Array.isArray(input.inventory) ||
    !Array.isArray(input.retentionDeclarations) ||
    !Array.isArray(input.deletionPaths) ||
    !Array.isArray(input.copyEdges) ||
    typeof input.inventoryComplete !== 'boolean' ||
    typeof input.copyInventoryComplete !== 'boolean' ||
    input.inventory.length +
      input.retentionDeclarations.length +
      input.deletionPaths.length +
      input.copyEdges.length >
      RECORD_LIMIT
  )
    throw invalid();

  const identityValid = (x: unknown): x is RetentionAssetIdentity => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
    const item = x as RetentionAssetIdentity;
    const valid = (s: unknown) =>
      typeof s === 'string' &&
      s.length > 0 &&
      s.length <= 512 &&
      /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(s) &&
      s.split(/[/:]/).every((part) => part && part !== '.' && part !== '..');
    return valid(item.repository) && valid(item.revision) && valid(item.asset);
  };
  if (!identityValid(input.root)) throw invalid();
  const edges: RetentionCopyEdge[] = input.copyEdges.map((edge) => {
    if (!edge || !identityValid(edge.from) || !identityValid(edge.to)) throw invalid();
    return { from: { ...edge.from }, to: { ...edge.to } };
  });
  const root = { ...input.root };
  const recorded = new Set<string>();
  for (const item of input.inventory) {
    if (!identityValid(item)) throw invalid();
    recorded.add(key(item));
  }
  const adjacency = new Map<string, RetentionAssetIdentity[]>();
  const crossRevision = new Set<string>();
  for (const edge of edges) {
    if (edge.from.repository !== root.repository || edge.from.revision !== root.revision) continue;
    if (edge.to.repository !== root.repository || edge.to.revision !== root.revision) {
      crossRevision.add(key(edge.from));
      continue;
    }
    const targets = adjacency.get(key(edge.from)) ?? [];
    targets.push(edge.to);
    adjacency.set(key(edge.from), targets);
  }
  for (const targets of adjacency.values()) targets.sort((a, b) => compare(key(a), key(b)));

  const paths = new Map<string, RetentionAssetIdentity[]>();
  paths.set(key(root), [root]);
  const queue = [root];
  while (queue.length) {
    const current = queue.shift()!;
    for (const target of adjacency.get(key(current)) ?? []) {
      if (paths.has(key(target))) continue;
      paths.set(key(target), [...paths.get(key(current))!, target]);
      queue.push(target);
    }
  }
  const identities = [...paths.values()].map((path) => path[path.length - 1]!);
  const assessed = assessRetentionPathCoverage({
    inventory: identities,
    retentionDeclarations: input.retentionDeclarations,
    deletionPaths: input.deletionPaths,
    inventoryComplete: input.inventoryComplete && input.copyInventoryComplete,
  });
  const byKey = new Map(assessed.results.map((row) => [key(row), row]));
  const reachable = identities
    .map((identity) => {
      const row = byKey.get(key(identity))!;
      const unknown =
        crossRevision.has(key(identity)) ||
        !input.copyInventoryComplete ||
        !recorded.has(key(identity));
      return {
        ...identity,
        retentionDeclaration:
          unknown && row.retentionDeclaration.status === 'missing'
            ? ('unknown' as const)
            : row.retentionDeclaration.status,
        deletionPath:
          unknown && row.deletionPath.status === 'missing'
            ? ('unknown' as const)
            : row.deletionPath.status,
        copyInventory: unknown ? ('unknown' as const) : ('observed' as const),
        path: paths.get(key(identity))!,
      };
    })
    .sort((a, b) => compare(key(a), key(b)));
  const witnesses = reachable.filter(
    (node) =>
      node !== undefined &&
      (node.retentionDeclaration === 'missing' || node.deletionPath === 'missing'),
  );
  const unknowns = reachable.filter(
    (node) =>
      node.copyInventory === 'unknown' ||
      node.retentionDeclaration === 'unknown' ||
      node.deletionPath === 'unknown',
  );
  return {
    version: RETENTION_COPY_PATH_COVERAGE_VERSION,
    evidenceLevel: 'model_inferred',
    status: witnesses.length ? 'gap' : unknowns.length ? 'unknown' : 'covered',
    reachable,
    witnesses,
    unknowns,
  };
}
