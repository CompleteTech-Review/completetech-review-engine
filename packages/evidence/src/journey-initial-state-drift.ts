/** Offline comparison of named journey entry points across complete snapshots. */
export const JOURNEY_INITIAL_STATE_DRIFT_VERSION = '1.0.0';

export interface JourneyInitialStateEntry {
  readonly flowId: string;
  readonly name: string;
  readonly stateId: string;
}

export interface JourneyInitialStateTransition {
  readonly flowId: string;
  readonly sourceState: string;
  readonly action: string;
  readonly destinationState: string;
}

export interface JourneyInitialStateSnapshot {
  readonly complete: boolean;
  readonly states: readonly { readonly flowId: string; readonly stateId: string }[];
  readonly entries: readonly JourneyInitialStateEntry[];
  readonly edges: readonly JourneyInitialStateTransition[];
}

export interface JourneyInitialStateDriftInput {
  readonly before: JourneyInitialStateSnapshot;
  readonly after: JourneyInitialStateSnapshot;
}

type Evidence = { readonly evidenceLevel: 'model_inferred' };
export type JourneyInitialStateDriftDiagnostic =
  | ({ readonly code: 'removed-entry' } & JourneyInitialStateEntry & Evidence)
  | {
      readonly code: 'retargeted-entry';
      readonly flowId: string;
      readonly name: string;
      readonly beforeStateId: string;
      readonly afterStateId: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | ({ readonly code: 'missing-destination' } & JourneyInitialStateTransition & Evidence)
  | {
      readonly code: 'newly-unreachable';
      readonly flowId: string;
      readonly entryName: string;
      readonly entryStateId: string;
      readonly stateId: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface JourneyInitialStateDriftResult {
  readonly validatorVersion: typeof JOURNEY_INITIAL_STATE_DRIFT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyInitialStateDriftDiagnostic[];
}

const LIMIT_FLOWS = 1_000;
const LIMIT_STATES = 10_000;
const LIMIT_ENTRIES = 5_000;
const LIMIT_EDGES = 20_000;
const LIMIT_LABEL_LENGTH = 128;
const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function label(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > LIMIT_LABEL_LENGTH ||
    value.trim() !== value ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  )
    throw new Error('invalid journey initial state input');
  return value;
}

interface NormalizedSnapshot {
  readonly states: Map<string, Set<string>>;
  readonly entries: Map<string, JourneyInitialStateEntry>;
  readonly outgoing: Map<string, Map<string, Set<string>>>;
  readonly missingDestinations: JourneyInitialStateTransition[];
}

const entryKey = (flowId: string, name: string) => JSON.stringify([flowId, name]);

function normalize(snapshot: JourneyInitialStateSnapshot): NormalizedSnapshot {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.states) ||
    !Array.isArray(snapshot.entries) ||
    !Array.isArray(snapshot.edges) ||
    snapshot.states.length > LIMIT_STATES ||
    snapshot.entries.length > LIMIT_ENTRIES ||
    snapshot.edges.length > LIMIT_EDGES
  )
    throw new Error('invalid journey initial state input');
  const states = new Map<string, Set<string>>();
  for (const item of snapshot.states) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('invalid journey initial state input');
    const flowId = label(item.flowId);
    const stateId = label(item.stateId);
    let flowStates = states.get(flowId);
    if (!flowStates) states.set(flowId, (flowStates = new Set()));
    if (flowStates.has(stateId)) throw new Error('invalid journey initial state input');
    flowStates.add(stateId);
  }
  if (states.size > LIMIT_FLOWS) throw new Error('invalid journey initial state input');

  const entries = new Map<string, JourneyInitialStateEntry>();
  for (const item of snapshot.entries) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('invalid journey initial state input');
    const entry = {
      flowId: label(item.flowId),
      name: label(item.name),
      stateId: label(item.stateId),
    };
    const key = entryKey(entry.flowId, entry.name);
    if (entries.has(key)) throw new Error('invalid journey initial state input');
    entries.set(key, entry);
  }

  const outgoing = new Map<string, Map<string, Set<string>>>();
  const missingDestinations: JourneyInitialStateTransition[] = [];
  const seenEdges = new Set<string>();
  for (const item of snapshot.edges) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('invalid journey initial state input');
    const edge = {
      flowId: label(item.flowId),
      sourceState: label(item.sourceState),
      action: label(item.action),
      destinationState: label(item.destinationState),
    };
    const dedupeKey = JSON.stringify([
      edge.flowId,
      edge.sourceState,
      edge.action,
      edge.destinationState,
    ]);
    if (seenEdges.has(dedupeKey)) continue;
    seenEdges.add(dedupeKey);
    if (!states.get(edge.flowId)?.has(edge.destinationState)) missingDestinations.push(edge);
    // A missing endpoint cannot establish a path between inventoried states.
    if (
      !states.get(edge.flowId)?.has(edge.sourceState) ||
      !states.get(edge.flowId)?.has(edge.destinationState)
    )
      continue;
    let bySource = outgoing.get(edge.flowId);
    if (!bySource) outgoing.set(edge.flowId, (bySource = new Map()));
    let destinations = bySource.get(edge.sourceState);
    if (!destinations) bySource.set(edge.sourceState, (destinations = new Set()));
    destinations.add(edge.destinationState);
  }
  return { states, entries, outgoing, missingDestinations };
}

function reachable(snapshot: NormalizedSnapshot, entry: JourneyInitialStateEntry): Set<string> {
  const states = snapshot.states.get(entry.flowId);
  if (!states?.has(entry.stateId)) return new Set();
  const visited = new Set([entry.stateId]);
  const queue = [entry.stateId];
  const edges = snapshot.outgoing.get(entry.flowId);
  for (let index = 0; index < queue.length; index++) {
    for (const next of edges?.get(queue[index]!) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

/** Compares caller-bound complete snapshots; it does not infer product intent. */
export function compareJourneyInitialStateDrift(
  input: JourneyInitialStateDriftInput,
): JourneyInitialStateDriftResult {
  if (!input || typeof input !== 'object') throw new Error('invalid journey initial state input');
  const before = normalize(input.before);
  const after = normalize(input.after);
  const base = {
    validatorVersion:
      JOURNEY_INITIAL_STATE_DRIFT_VERSION as typeof JOURNEY_INITIAL_STATE_DRIFT_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };
  if (!input.before.complete || !input.after.complete) {
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    };
  }

  const diagnostics: JourneyInitialStateDriftDiagnostic[] = [];
  for (const edge of after.missingDestinations.sort(
    (a, b) =>
      compareStrings(a.flowId, b.flowId) ||
      compareStrings(a.sourceState, b.sourceState) ||
      compareStrings(a.action, b.action) ||
      compareStrings(a.destinationState, b.destinationState),
  ))
    diagnostics.push({ code: 'missing-destination', ...edge, evidenceLevel: 'model_inferred' });

  for (const key of [...before.entries.keys()].sort(compareStrings)) {
    const oldEntry = before.entries.get(key)!;
    const newEntry = after.entries.get(key);
    if (!newEntry) {
      diagnostics.push({ code: 'removed-entry', ...oldEntry, evidenceLevel: 'model_inferred' });
      continue;
    }
    if (oldEntry.stateId !== newEntry.stateId) {
      diagnostics.push({
        code: 'retargeted-entry',
        flowId: oldEntry.flowId,
        name: oldEntry.name,
        beforeStateId: oldEntry.stateId,
        afterStateId: newEntry.stateId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    const oldReachable = reachable(before, oldEntry);
    const newReachable = reachable(after, newEntry);
    for (const stateId of [...oldReachable].sort(compareStrings)) {
      if (!newReachable.has(stateId))
        diagnostics.push({
          code: 'newly-unreachable',
          flowId: oldEntry.flowId,
          entryName: oldEntry.name,
          entryStateId: oldEntry.stateId,
          stateId,
          evidenceLevel: 'model_inferred',
        });
    }
  }
  return { ...base, status: 'complete', diagnostics };
}
