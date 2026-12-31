import { NormalizationError } from './sarif.js';

const MAX_OBSERVATIONS = 2000;
const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 1024;
const MAX_SEARCH_STEPS = 50_000;
const MAX_FINDINGS = 100;

export interface LockOrderCycleObservation {
  readonly actor: string;
  /** Canonical lock identities are supplied by the caller and compared as-is. */
  readonly heldLock: string;
  readonly nextLock: string;
  readonly location: { readonly path: string; readonly line: number };
}

export interface LockOrderMultihopCycle {
  /** A closed sequence: the first lock is repeated at the end. */
  readonly locks: readonly string[];
  /** Edge i records the observation from locks[i] to locks[i + 1]. */
  readonly edges: readonly LockOrderCycleObservation[];
  readonly evidenceLevel: 'model_inferred';
}

export interface LockOrderMultihopCycleResult {
  readonly complete: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly searchTruncated: boolean;
  readonly findings: readonly LockOrderMultihopCycle[];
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
  )
    return false;
  return value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function observationKey(item: LockOrderCycleObservation): string {
  return JSON.stringify([
    item.actor,
    item.heldLock,
    item.nextLock,
    item.location.path,
    item.location.line,
  ]);
}

function compareObservation(a: LockOrderCycleObservation, b: LockOrderCycleObservation): number {
  return (
    compareText(a.nextLock, b.nextLock) ||
    compareText(a.actor, b.actor) ||
    compareText(a.location.path, b.location.path) ||
    a.location.line - b.location.line
  );
}

function validateObservation(value: unknown): asserts value is LockOrderCycleObservation {
  if (!value || typeof value !== 'object') throw new NormalizationError('invalid_input');
  const item = value as Partial<LockOrderCycleObservation>;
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
 * Finds at most one deterministic, multi-actor cycle of three or more locks
 * per cyclic component. This is offline advisory evidence over caller-normalized
 * observations; it does not establish scheduling or that a deadlock occurred.
 */
export function findLockOrderMultihopCycles(snapshot: {
  readonly complete: boolean;
  readonly observations: readonly LockOrderCycleObservation[];
}): LockOrderMultihopCycleResult {
  if (
    !snapshot ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.observations) ||
    snapshot.observations.length > MAX_OBSERVATIONS
  ) {
    throw new NormalizationError('invalid_input');
  }

  const unique = new Map<string, LockOrderCycleObservation>();
  for (const item of snapshot.observations) {
    validateObservation(item);
    unique.set(observationKey(item), item);
  }
  const adjacency = new Map<string, LockOrderCycleObservation[]>();
  for (const item of unique.values()) {
    const edges = adjacency.get(item.heldLock) ?? [];
    edges.push(item);
    adjacency.set(item.heldLock, edges);
    if (!adjacency.has(item.nextLock)) adjacency.set(item.nextLock, []);
  }
  for (const edges of adjacency.values()) edges.sort(compareObservation);

  // Tarjan SCCs keep cycle search scoped to graph regions that can contain cycles.
  let nextIndex = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];
  const visit = (node: string): void => {
    index.set(node, nextIndex);
    low.set(node, nextIndex++);
    stack.push(node);
    onStack.add(node);
    for (const edge of adjacency.get(node) ?? []) {
      const target = edge.nextLock;
      if (!index.has(target)) {
        visit(target);
        low.set(node, Math.min(low.get(node)!, low.get(target)!));
      } else if (onStack.has(target)) {
        low.set(node, Math.min(low.get(node)!, index.get(target)!));
      }
    }
    if (low.get(node) === index.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      component.sort(compareText);
      components.push(component);
    }
  };
  for (const node of [...adjacency.keys()].sort(compareText)) if (!index.has(node)) visit(node);
  components.sort((a, b) => compareText(a[0]!, b[0]!));

  const findings: LockOrderMultihopCycle[] = [];
  let steps = 0;
  let searchTruncated = false;
  for (const component of components) {
    if (component.length < 3) continue;
    const members = new Set(component);
    let found: LockOrderCycleObservation[] | undefined;
    for (const start of component) {
      const pathLocks = [start];
      const pathEdges: LockOrderCycleObservation[] = [];
      const used = new Set([start]);
      const actors = new Set<string>();
      const search = (node: string): boolean => {
        for (const edge of adjacency.get(node) ?? []) {
          if (!members.has(edge.nextLock)) continue;
          if (++steps > MAX_SEARCH_STEPS) {
            searchTruncated = true;
            return false;
          }
          if (edge.nextLock === start) {
            if (
              pathEdges.length + 1 >= 3 &&
              (actors.size > 1 || (actors.size === 1 && !actors.has(edge.actor)))
            ) {
              found = [...pathEdges, edge];
              return true;
            }
            continue;
          }
          if (used.has(edge.nextLock)) continue;
          used.add(edge.nextLock);
          pathLocks.push(edge.nextLock);
          pathEdges.push(edge);
          const hadActor = actors.has(edge.actor);
          actors.add(edge.actor);
          if (search(edge.nextLock)) return true;
          if (!hadActor) actors.delete(edge.actor);
          pathEdges.pop();
          pathLocks.pop();
          used.delete(edge.nextLock);
          if (searchTruncated) return false;
        }
        return false;
      };
      if (search(start)) break;
      if (searchTruncated) break;
    }
    if (found) {
      const startLock = found[0]!.heldLock;
      findings.push(
        Object.freeze({
          locks: Object.freeze([startLock, ...found.map((edge) => edge.nextLock)]),
          edges: Object.freeze(
            found.map((edge) =>
              Object.freeze({ ...edge, location: Object.freeze({ ...edge.location }) }),
            ),
          ),
          evidenceLevel: 'model_inferred' as const,
        }),
      );
      if (findings.length >= MAX_FINDINGS) {
        searchTruncated = components.indexOf(component) < components.length - 1;
        break;
      }
    }
    if (searchTruncated) break;
  }
  findings.sort((a, b) => compareText(a.locks[0]!, b.locks[0]!));
  const summary = searchTruncated
    ? `${snapshot.complete ? 'Lock order cycle search' : 'Incomplete lock order inventory; cycle search'} reached its bound; ${findings.length} possible multi-hop cycle${findings.length === 1 ? '' : 's'} reported, with further cycles possibly omitted.`
    : findings.length === 0
      ? snapshot.complete
        ? 'No observed multi-hop lock-order cycle across distinct actors was found.'
        : 'Lock order inventory is incomplete; no conclusion can be drawn from missing observations.'
      : `${snapshot.complete ? 'Observed' : 'Incomplete lock order inventory; observed'} ${findings.length} possible multi-hop lock-order cycle${findings.length === 1 ? '' : 's'} across distinct actors.`;
  return Object.freeze({
    complete: snapshot.complete,
    evidenceLevel: 'model_inferred',
    searchTruncated,
    findings: Object.freeze(findings),
    summary,
  });
}
