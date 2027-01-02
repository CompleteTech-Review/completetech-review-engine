/** Offline lower bounds on sequential query rounds imposed by batch dependencies. */
export const LOOP_QUERY_CRITICAL_PATH_VERSION = '1.0.0';

export interface LoopQueryBatch {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  /** Sequential rounds required by this batch alone, or null if unknown. */
  readonly rounds: number | null;
  /** Prerequisite site identities in this function. An empty list means independent. */
  readonly dependsOn: readonly string[] | null;
}

export interface LoopQueryCriticalPathSnapshot {
  readonly complete: boolean;
  readonly batches: readonly LoopQueryBatch[];
}

export interface LoopQueryCriticalPathInput {
  readonly before: LoopQueryCriticalPathSnapshot;
  readonly after: LoopQueryCriticalPathSnapshot;
}

interface CriticalPath {
  readonly minimumRounds: number;
  readonly path: readonly string[];
}

export type LoopQueryCriticalPathDiagnostic =
  | {
      readonly code: 'critical-path-rounds-increased';
      readonly functionIdentity: string;
      readonly before: CriticalPath;
      readonly after: CriticalPath;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const BATCH_LIMIT = 10_000;
const DEPENDENCY_LIMIT = 10_000;

function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    value.trim() === value &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function normalizeSnapshot(snapshot: LoopQueryCriticalPathSnapshot) {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.batches)
  )
    throw new Error('invalid loop query critical path inventory');
  if (snapshot.batches.length > BATCH_LIMIT)
    throw new Error('oversized loop query critical path inventory');

  const functions = new Map<string, Map<string, LoopQueryBatch>>();
  let dependencies = 0;
  for (const batch of snapshot.batches) {
    if (
      !batch ||
      typeof batch !== 'object' ||
      Array.isArray(batch) ||
      !validIdentity(batch.functionIdentity) ||
      !validIdentity(batch.siteIdentity) ||
      (batch.rounds !== null && (!Number.isSafeInteger(batch.rounds) || batch.rounds < 0)) ||
      (batch.dependsOn !== null && !Array.isArray(batch.dependsOn))
    )
      throw new Error('invalid loop query batch');

    if (batch.dependsOn !== null) {
      dependencies += batch.dependsOn.length;
      if (dependencies > DEPENDENCY_LIMIT)
        throw new Error('oversized loop query dependency inventory');
      const seen = new Set<string>();
      for (const identity of batch.dependsOn) {
        if (!validIdentity(identity)) throw new Error('invalid loop query dependency');
        if (seen.has(identity)) throw new Error('duplicate loop query dependency');
        seen.add(identity);
      }
    }

    const sites = functions.get(batch.functionIdentity) ?? new Map<string, LoopQueryBatch>();
    if (sites.has(batch.siteIdentity)) throw new Error('duplicate loop query batch');
    sites.set(batch.siteIdentity, batch);
    functions.set(batch.functionIdentity, sites);
  }
  return functions;
}

interface PathNode {
  readonly siteIdentity: string;
  readonly dependsOn: readonly string[];
  pendingDependents: number;
  minimumRounds: number;
  next?: PathNode;
}

// Distinct choices differ at their first site, so ties need no full path copies.
function preferred(candidate: PathNode, current: PathNode | undefined): boolean {
  return (
    !current ||
    candidate.minimumRounds > current.minimumRounds ||
    (candidate.minimumRounds === current.minimumRounds &&
      candidate.siteIdentity < current.siteIdentity)
  );
}

function criticalPath(batches: ReadonlyMap<string, LoopQueryBatch>): CriticalPath | null {
  const nodes = new Map<string, PathNode>();
  for (const { siteIdentity, dependsOn, rounds } of batches.values()) {
    if (rounds === null || dependsOn === null) return null;
    nodes.set(siteIdentity, {
      siteIdentity,
      dependsOn,
      pendingDependents: 0,
      minimumRounds: rounds,
    });
  }
  for (const node of nodes.values()) {
    for (const identity of node.dependsOn) {
      const prerequisite = nodes.get(identity);
      if (!prerequisite) return null;
      prerequisite.pendingDependents++;
    }
  }

  // Walk from leaves to roots. Once all dependents finish, only the longest
  // suffix contributes to this batch's path, even across a fork and join.
  const ready = [...nodes.values()].filter((node) => node.pendingDependents === 0);
  let root: PathNode | undefined;
  for (const node of ready) {
    if (node.next) {
      if (node.minimumRounds > Number.MAX_SAFE_INTEGER - node.next.minimumRounds) return null;
      node.minimumRounds += node.next.minimumRounds;
    }
    if (node.dependsOn.length === 0 && preferred(node, root)) root = node;
    for (const identity of node.dependsOn) {
      const prerequisite = nodes.get(identity)!;
      if (preferred(node, prerequisite.next)) prerequisite.next = node;
      prerequisite.pendingDependents--;
      if (prerequisite.pendingDependents === 0) ready.push(prerequisite);
    }
  }
  // Any nodes left out of the traversal imply a cycle, even in a separate component.
  if (ready.length !== nodes.size || !root) return null;
  const path: string[] = [];
  for (let step: PathNode | undefined = root; step; step = step.next) path.push(step.siteIdentity);
  return { minimumRounds: root.minimumRounds, path };
}

const metadata = {
  validatorVersion: LOOP_QUERY_CRITICAL_PATH_VERSION,
  evidenceLevel: 'model_inferred',
} as const;

/** The caller establishes complete, comparable loop inventories and stable identities. */
export function compareLoopQueryCriticalPath(input: LoopQueryCriticalPathInput): {
  readonly validatorVersion: typeof LOOP_QUERY_CRITICAL_PATH_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryCriticalPathDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query critical path input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = {
    ...metadata,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  } as const;
  if (!input.before.complete || !input.after.complete) return inconclusive;

  const diagnostics: LoopQueryCriticalPathDiagnostic[] = [];
  const identities = [...new Set([...before.keys(), ...after.keys()])].sort();
  for (const functionIdentity of identities) {
    const previous = before.get(functionIdentity);
    const current = after.get(functionIdentity);
    const oldPath = previous && criticalPath(previous);
    const newPath = current && criticalPath(current);
    if (oldPath === null || newPath === null) return inconclusive;
    if (!oldPath || !newPath || newPath.minimumRounds <= oldPath.minimumRounds) continue;
    diagnostics.push({
      code: 'critical-path-rounds-increased',
      functionIdentity,
      before: oldPath,
      after: newPath,
      evidenceLevel: 'model_inferred',
    });
  }
  return { ...metadata, status: 'complete', diagnostics };
}
