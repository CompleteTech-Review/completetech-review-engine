/** Offline comparison of caller-normalized nested journey return paths. */
export const JOURNEY_HISTORY_RETURN_DRIFT_VERSION = '1.0.0';

export interface JourneyHistoryTransition {
  readonly flowId: string;
  readonly sourceState: string;
  readonly action: string;
  readonly destinationState: string;
}

export interface JourneyHistoryGraph {
  readonly complete: boolean;
  readonly transitions: readonly JourneyHistoryTransition[];
}

export interface JourneyHistoryReturnPath {
  readonly flowId: string;
  /** Caller supplied identity for this particular origin path. */
  readonly entryId: string;
  readonly entryState: string;
  readonly childState: string;
  readonly backAction: string;
}

export interface JourneyHistoryReturnDriftInput {
  readonly before: JourneyHistoryGraph;
  readonly after: JourneyHistoryGraph;
  readonly paths: readonly JourneyHistoryReturnPath[];
  readonly pathsComplete: boolean;
}

export type JourneyHistoryReturnDriftDiagnostic =
  | {
      readonly code: 'lost-return-round-trip';
      readonly flowId: string;
      readonly entryId: string;
      readonly entryState: string;
      readonly childState: string;
      readonly backAction: string;
      readonly afterDestination: string | null;
      readonly witness: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface JourneyHistoryReturnDriftResult {
  readonly validatorVersion: typeof JOURNEY_HISTORY_RETURN_DRIFT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyHistoryReturnDriftDiagnostic[];
}

const MAX_TRANSITIONS = 20_000;
const MAX_PATHS = 5_000;
const MAX_LABEL_LENGTH = 128;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function label(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_LABEL_LENGTH ||
    value.trim() !== value ||
    [...value].some(
      (character) => character.charCodeAt(0) < 0x20 || character.charCodeAt(0) === 0x7f,
    )
  )
    throw new Error('invalid journey history identity');
  return value;
}

function pathKey(path: JourneyHistoryReturnPath): string {
  return JSON.stringify([
    path.flowId,
    path.entryId,
    path.entryState,
    path.childState,
    path.backAction,
  ]);
}

function readGraph(value: JourneyHistoryGraph): Map<string, Set<string>> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.transitions)
  )
    throw new Error('invalid journey history graph');
  if (value.transitions.length > MAX_TRANSITIONS) throw new Error('invalid or oversized input');
  const destinations = new Map<string, Set<string>>();
  for (const item of value.transitions) {
    if (!item || typeof item !== 'object') throw new Error('invalid journey history transition');
    const transition = {
      flowId: label(item.flowId),
      sourceState: label(item.sourceState),
      action: label(item.action),
      destinationState: label(item.destinationState),
    };
    const key = JSON.stringify([transition.flowId, transition.sourceState, transition.action]);
    const targets = destinations.get(key) ?? new Set<string>();
    targets.add(transition.destinationState);
    destinations.set(key, targets);
  }
  return destinations;
}

function readPaths(values: readonly JourneyHistoryReturnPath[]): JourneyHistoryReturnPath[] {
  if (!Array.isArray(values) || values.length > MAX_PATHS)
    throw new Error('invalid or oversized input');
  const seen = new Set<string>();
  const result = values.map((item) => {
    if (!item || typeof item !== 'object') throw new Error('invalid journey history path');
    const path = {
      flowId: label(item.flowId),
      entryId: label(item.entryId),
      entryState: label(item.entryState),
      childState: label(item.childState),
      backAction: label(item.backAction),
    };
    const key = pathKey(path);
    if (seen.has(key)) throw new Error('duplicate journey history path');
    seen.add(key);
    return path;
  });
  return result.sort((a, b) => compare(pathKey(a), pathKey(b)));
}

/** Reports only previously supported origin-specific returns that disappear after a change. */
export function compareJourneyHistoryReturnDrift(
  input: JourneyHistoryReturnDriftInput,
): JourneyHistoryReturnDriftResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  // Parse both inventories before completeness checks so malformed data is never hidden.
  const before = readGraph(input.before);
  const after = readGraph(input.after);
  const paths = readPaths(input.paths);
  const base = {
    validatorVersion:
      JOURNEY_HISTORY_RETURN_DRIFT_VERSION as typeof JOURNEY_HISTORY_RETURN_DRIFT_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };
  if (
    !input.before.complete ||
    !input.after.complete ||
    typeof input.pathsComplete !== 'boolean' ||
    !input.pathsComplete
  ) {
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    };
  }

  const diagnostics: JourneyHistoryReturnDriftDiagnostic[] = [];
  for (const path of paths) {
    const transitionKey = JSON.stringify([path.flowId, path.childState, path.backAction]);
    const expected = before.get(transitionKey);
    if (!expected?.has(path.entryState)) continue;
    const current = after.get(transitionKey);
    if (current?.has(path.entryState)) continue;
    const witness = [path.flowId, path.entryId, path.childState, path.backAction]
      .map(encodeURIComponent)
      .join('/');
    diagnostics.push({
      code: 'lost-return-round-trip',
      flowId: path.flowId,
      entryId: path.entryId,
      entryState: path.entryState,
      childState: path.childState,
      backAction: path.backAction,
      afterDestination: current ? [...current].sort(compare)[0]! : null,
      witness,
      evidenceLevel: 'model_inferred',
    });
  }
  return { ...base, status: 'complete', diagnostics };
}
