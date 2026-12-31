import { type LockOrderObservation } from './lock-order-inversions.js';
import { NormalizationError } from './sarif.js';

const MAX_OBSERVATIONS = 2000;
const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 1024;
const MAX_TRAVERSAL_STEPS = 250_000;

export interface LockCycleLocation {
  readonly path: string;
  readonly line: number;
}

export interface LockCycleEdge {
  readonly heldLock: string;
  readonly nextLock: string;
  readonly actor: string;
  readonly location: LockCycleLocation;
}

export interface LockCycleWitness {
  readonly componentLocks: readonly string[];
  readonly cycleLocks: readonly string[];
  readonly edges: readonly LockCycleEdge[];
  readonly evidenceLevel: 'model_inferred';
}

export interface LockCycleWitnessResult {
  readonly complete: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly LockCycleWitness[];
  readonly truncated: boolean;
  readonly summary: string;
}

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code <= 0x1f || code === 0x7f;
  });
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    !hasControlCharacter(value)
  );
}

function validPath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH_LENGTH ||
    value.startsWith('/') ||
    value.includes('\\') ||
    hasControlCharacter(value)
  ) {
    return false;
  }
  return value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareStringArrays(a: readonly string[], b: readonly string[]): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const cmp = compareText(a[i]!, b[i]!);
    if (cmp !== 0) return cmp;
  }
  return a.length - b.length;
}

function observationKey(item: LockOrderObservation): string {
  return JSON.stringify([
    item.actor,
    item.heldLock,
    item.nextLock,
    item.location.path,
    item.location.line,
  ]);
}

function edgeKey(from: string, to: string): string {
  return JSON.stringify([from, to]);
}

function locationKey(item: LockOrderObservation): string {
  return `${item.location.path}\u0000${String(item.location.line).padStart(12, '0')}\u0000${item.actor}`;
}

function validateObservation(value: unknown): asserts value is LockOrderObservation {
  if (!value || typeof value !== 'object') throw new NormalizationError('invalid_input');
  const item = value as Partial<LockOrderObservation>;
  if (
    !validId(item.actor) ||
    !validId(item.heldLock) ||
    !validId(item.nextLock) ||
    item.heldLock === item.nextLock ||
    !item.location ||
    typeof item.location !== 'object' ||
    !validPath(item.location.path) ||
    !Number.isSafeInteger(item.location.line) ||
    item.location.line! < 1
  ) {
    throw new NormalizationError('invalid_input');
  }
}

/**
 * Iterative Tarjan's strongly connected components algorithm over
 * lexicographically sorted nodes and adjacency lists.
 */
function findStronglyConnectedComponents(
  nodes: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
): string[][] {
  let nextIndex = 0;
  const indices = new Map<string, number>();
  const lowlinks = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const components: string[][] = [];

  const callStack: Array<{ node: string; neighborIndex: number }> = [];

  for (const root of nodes) {
    if (indices.has(root)) continue;

    indices.set(root, nextIndex);
    lowlinks.set(root, nextIndex);
    nextIndex += 1;
    tarjanStack.push(root);
    onStack.add(root);
    callStack.push({ node: root, neighborIndex: 0 });

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1]!;
      const neighbors = adjacency.get(frame.node) ?? [];
      if (frame.neighborIndex < neighbors.length) {
        const neighbor = neighbors[frame.neighborIndex]!;
        frame.neighborIndex += 1;
        if (!indices.has(neighbor)) {
          indices.set(neighbor, nextIndex);
          lowlinks.set(neighbor, nextIndex);
          nextIndex += 1;
          tarjanStack.push(neighbor);
          onStack.add(neighbor);
          callStack.push({ node: neighbor, neighborIndex: 0 });
        } else if (onStack.has(neighbor)) {
          const current = lowlinks.get(frame.node)!;
          const neighborIndex = indices.get(neighbor)!;
          if (neighborIndex < current) lowlinks.set(frame.node, neighborIndex);
        }
      } else {
        callStack.pop();
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1]!.node;
          const parentLow = lowlinks.get(parent)!;
          const childLow = lowlinks.get(frame.node)!;
          if (childLow < parentLow) lowlinks.set(parent, childLow);
        }
        if (lowlinks.get(frame.node) === indices.get(frame.node)) {
          const component: string[] = [];
          while (tarjanStack.length > 0) {
            const member = tarjanStack.pop()!;
            onStack.delete(member);
            component.push(member);
            if (member === frame.node) break;
          }
          component.sort(compareText);
          components.push(component);
        }
      }
    }
  }

  return components;
}

/**
 * Finds one deterministic directed simple cycle of at least three distinct
 * locks inside a strongly connected component without enumerating all cycles.
 *
 * For each starting edge `start -> next`, runs a single BFS from `next` back
 * to `start` inside the component while disallowing the direct reverse edge
 * `next -> start` as the first hop. Any path found yields a shortest simple
 * cycle beginning with `start -> next` and containing at least three locks.
 * Rejected cycles do not stop the search, but other paths for the same edge
 * are not enumerated.
 */
function findDirectedCycleWitness(
  componentLocks: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
  budget: { remaining: number; truncated: boolean },
  accept: (cycle: string[]) => readonly LockCycleEdge[] | undefined,
): { cycle: string[]; edges: readonly LockCycleEdge[] } | undefined {
  const members = new Set(componentLocks);

  for (const start of componentLocks) {
    const startNeighbors = adjacency.get(start) ?? [];
    for (const next of startNeighbors) {
      if (!members.has(next)) continue;
      if (budget.remaining <= 0) {
        budget.truncated = true;
        return undefined;
      }

      const parent = new Map<string, string>();
      const visited = new Set<string>([next]);
      const queue: string[] = [next];
      let found = false;

      for (let cursor = 0; cursor < queue.length; cursor++) {
        const current = queue[cursor]!;
        const neighbors = adjacency.get(current) ?? [];
        for (const candidate of neighbors) {
          if (!members.has(candidate)) continue;
          if (budget.remaining <= 0) {
            budget.truncated = true;
            return undefined;
          }
          budget.remaining -= 1;

          // Disallow the direct 2-lock reverse edge on the first hop from `next`.
          if (current === next && candidate === start) continue;

          if (candidate === start) {
            parent.set(start, current);
            found = true;
            break;
          }
          if (!visited.has(candidate)) {
            visited.add(candidate);
            parent.set(candidate, current);
            queue.push(candidate);
          }
        }
        if (found) break;
      }

      if (found) {
        const cycle: string[] = [];
        let node = parent.get(start)!;
        while (node !== next) {
          cycle.push(node);
          node = parent.get(node)!;
        }
        cycle.push(next);
        cycle.push(start);
        cycle.reverse();
        const edges = accept(cycle);
        if (edges) return { cycle, edges };
      }
    }
  }

  return undefined;
}

function selectWitnessEdges(
  cycleLocks: readonly string[],
  edgeObservations: ReadonlyMap<string, readonly LockOrderObservation[]>,
): readonly LockCycleEdge[] | undefined {
  const selected: LockOrderObservation[] = [];
  for (let i = 0; i < cycleLocks.length; i++) {
    const heldLock = cycleLocks[i]!;
    const nextLock = cycleLocks[(i + 1) % cycleLocks.length]!;
    const candidates = edgeObservations.get(edgeKey(heldLock, nextLock));
    if (!candidates || candidates.length === 0) return undefined;
    selected.push(candidates[0]!);
  }

  const primaryActor = selected[0]!.actor;
  const hasMultipleActors = selected.some((obs) => obs.actor !== primaryActor);
  if (!hasMultipleActors) {
    // Try to diversify using an alternate actor observation on one of the cycle edges.
    let diversified = false;
    for (let i = 0; i < selected.length; i++) {
      const heldLock = cycleLocks[i]!;
      const nextLock = cycleLocks[(i + 1) % cycleLocks.length]!;
      const candidates = edgeObservations.get(edgeKey(heldLock, nextLock))!;
      const alternate = candidates.find((obs) => obs.actor !== primaryActor);
      if (alternate) {
        selected[i] = alternate;
        diversified = true;
        break;
      }
    }
    if (!diversified) return undefined;
  }

  return Object.freeze(
    selected.map((obs) =>
      Object.freeze({
        heldLock: obs.heldLock,
        nextLock: obs.nextLock,
        actor: obs.actor,
        location: Object.freeze({ path: obs.location.path, line: obs.location.line }),
      }),
    ),
  );
}

/**
 * Identifies strongly connected components with at least three distinct locks
 * from caller-normalized held-lock and next-lock observations, returning one
 * deterministic directed cycle witness per qualifying multi-actor component.
 *
 * This is an internal, bounded, advisory Tier 0 check. It does not inspect
 * source code, execute external tools, enumerate all simple cycles, or prove
 * that a deadlock was reproduced.
 */
export function findLockCycleWitnesses(snapshot: {
  readonly complete: boolean;
  readonly observations: readonly LockOrderObservation[];
}): LockCycleWitnessResult {
  if (
    !snapshot ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.observations) ||
    snapshot.observations.length > MAX_OBSERVATIONS
  ) {
    throw new NormalizationError('invalid_input');
  }

  const unique = new Map<string, LockOrderObservation>();
  for (const item of snapshot.observations) {
    validateObservation(item);
    unique.set(observationKey(item), item);
  }

  const nodeSet = new Set<string>();
  const adjacencySets = new Map<string, Set<string>>();
  const edgeObservations = new Map<string, LockOrderObservation[]>();

  for (const item of unique.values()) {
    nodeSet.add(item.heldLock);
    nodeSet.add(item.nextLock);
    let neighbors = adjacencySets.get(item.heldLock);
    if (!neighbors) {
      neighbors = new Set<string>();
      adjacencySets.set(item.heldLock, neighbors);
    }
    neighbors.add(item.nextLock);

    const key = edgeKey(item.heldLock, item.nextLock);
    let list = edgeObservations.get(key);
    if (!list) {
      list = [];
      edgeObservations.set(key, list);
    }
    list.push(item);
  }

  const nodes = [...nodeSet].sort(compareText);
  const adjacency = new Map<string, readonly string[]>();
  for (const node of nodes) {
    const neighbors = adjacencySets.get(node);
    if (neighbors) adjacency.set(node, [...neighbors].sort(compareText));
  }
  for (const list of edgeObservations.values()) {
    list.sort((a, b) => compareText(locationKey(a), locationKey(b)));
  }

  const components = findStronglyConnectedComponents(nodes, adjacency);
  const qualifyingComponents = components
    .filter((component) => component.length >= 3)
    .sort(compareStringArrays);

  const budget = { remaining: MAX_TRAVERSAL_STEPS, truncated: false };
  const findings: LockCycleWitness[] = [];
  let inconclusiveSearch = false;

  for (const componentLocks of qualifyingComponents) {
    const memberSet = new Set(componentLocks);
    const componentActors = new Set<string>();
    for (const from of componentLocks) {
      for (const to of adjacency.get(from) ?? []) {
        if (!memberSet.has(to)) continue;
        for (const obs of edgeObservations.get(edgeKey(from, to)) ?? []) {
          componentActors.add(obs.actor);
          if (componentActors.size >= 2) break;
        }
        if (componentActors.size >= 2) break;
      }
      if (componentActors.size >= 2) break;
    }
    if (componentActors.size < 2) continue;

    let rejectedCycle = false;
    const witness = findDirectedCycleWitness(componentLocks, adjacency, budget, (cycle) => {
      const edges = selectWitnessEdges(cycle, edgeObservations);
      if (!edges) rejectedCycle = true;
      return edges;
    });
    if (!witness) {
      if (budget.truncated) break;
      if (rejectedCycle) inconclusiveSearch = true;
      continue;
    }

    findings.push(
      Object.freeze({
        componentLocks: Object.freeze([...componentLocks]),
        cycleLocks: Object.freeze(witness.cycle),
        edges: witness.edges,
        evidenceLevel: 'model_inferred',
      }),
    );
  }

  const summary = !snapshot.complete
    ? 'Lock cycle inventory is incomplete; no conclusion can be drawn from missing observations.'
    : budget.truncated
      ? 'Lock cycle traversal reached its step budget; partial candidate witnesses may omit qualifying components.'
      : inconclusiveSearch
        ? 'Lock cycle search did not enumerate all paths; qualifying multi-actor cycles may have been missed.'
        : findings.length === 0
          ? 'Complete lock cycle inventory contains no observed multi-actor cycle of at least three locks.'
          : `Observed ${findings.length} possible multi-lock cycle witness${findings.length === 1 ? '' : 'es'} across distinct actors.`;

  return Object.freeze({
    complete: snapshot.complete,
    evidenceLevel: 'model_inferred',
    findings: Object.freeze(findings),
    truncated: budget.truncated,
    summary,
  });
}
