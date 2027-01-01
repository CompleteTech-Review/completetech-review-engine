/** Offline comparison of retained cancel action destinations in normalized journey graphs. */
export const JOURNEY_CANCEL_DESTINATION_DRIFT_VERSION = '1.0.0';

const MAX_JOURNEYS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;

export interface JourneyCancelSource {
  readonly path: string;
  readonly line: number;
}

export interface JourneyCancelState {
  readonly id: string;
  /** Optional caller metadata; never inspected to infer intent. */
  readonly label?: string;
  readonly source?: JourneyCancelSource;
}

export interface JourneyCancelEdge {
  /** Optional edge identifier; never used as the comparison key. */
  readonly id?: string;
  readonly from: string;
  readonly to: string;
  /** Stable caller-supplied action identity scoped to the source state. */
  readonly actionId: string;
  /** Explicit caller-supplied cancellation semantic; only true is treated as a cancel action. */
  readonly cancel?: boolean;
  /** Conditional edges yield ambiguous targets rather than definite changes. */
  readonly conditional?: boolean;
  /** Optional UI label metadata (for example translated text); never inspected. */
  readonly label?: string;
  readonly source?: JourneyCancelSource;
}

export interface JourneyCancelJourney {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly states: readonly JourneyCancelState[];
  readonly edges: readonly JourneyCancelEdge[];
}

export interface JourneyCancelRevision {
  readonly journeys: readonly JourneyCancelJourney[];
}

export interface JourneyCancelFinding {
  readonly journeyId: string;
  readonly sourceStateId: string;
  readonly actionId: string;
  /** Neutral observation; determining whether the new target is incorrect requires a product decision. */
  readonly kind: 'destination-changed';
  readonly reachability: 'definite';
  readonly beforeTargetStateId: string;
  readonly afterTargetStateId: string;
  readonly beforeSources: readonly JourneyCancelSource[];
  readonly afterSources: readonly JourneyCancelSource[];
  readonly evidenceLevel: 'model_inferred';
}

export type JourneyCancelInconclusiveReason =
  | 'missing-journey'
  | 'incomplete-journey'
  | 'removed-action'
  | 'unresolved-state'
  | 'ambiguous-target';

export interface JourneyCancelInconclusive {
  readonly journeyId: string;
  readonly sourceStateId?: string;
  readonly actionId?: string;
  readonly reason: JourneyCancelInconclusiveReason;
  readonly beforeTargetStateIds?: readonly string[];
  readonly afterTargetStateIds?: readonly string[];
  readonly beforeSources?: readonly JourneyCancelSource[];
  readonly afterSources?: readonly JourneyCancelSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyCancelDestinationDriftResult {
  readonly version: typeof JOURNEY_CANCEL_DESTINATION_DRIFT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly JourneyCancelFinding[];
  readonly inconclusive: readonly JourneyCancelInconclusive[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validSource(value: unknown): value is JourneyCancelSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyCancelSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validateRevision(revision: JourneyCancelRevision): void {
  if (
    !revision ||
    typeof revision !== 'object' ||
    Array.isArray(revision) ||
    !Array.isArray(revision.journeys) ||
    revision.journeys.length > MAX_JOURNEYS
  ) {
    throw new Error('invalid normalized input');
  }
  const journeyIds = new Set<string>();
  let totalStates = 0;
  let totalEdges = 0;
  for (const journey of revision.journeys) {
    if (
      !journey ||
      typeof journey !== 'object' ||
      Array.isArray(journey) ||
      !validId(journey.id) ||
      journeyIds.has(journey.id) ||
      !['complete', 'incomplete', 'ambiguous'].includes(journey.status) ||
      !Array.isArray(journey.states) ||
      !Array.isArray(journey.edges)
    ) {
      throw new Error('invalid normalized input');
    }
    journeyIds.add(journey.id);
    totalStates += journey.states.length;
    totalEdges += journey.edges.length;
    if (totalStates > MAX_STATES || totalEdges > MAX_EDGES) {
      throw new Error('invalid normalized input');
    }
    const stateIds = new Set<string>();
    for (const state of journey.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        stateIds.has(state.id) ||
        (state.label !== undefined && typeof state.label !== 'string') ||
        (state.source !== undefined && !validSource(state.source))
      ) {
        throw new Error('invalid normalized input');
      }
      stateIds.add(state.id);
    }
    const edgeIds = new Set<string>();
    for (const edge of journey.edges) {
      if (
        !edge ||
        typeof edge !== 'object' ||
        Array.isArray(edge) ||
        (edge.id !== undefined && (!validId(edge.id) || edgeIds.has(edge.id))) ||
        !validId(edge.from) ||
        !validId(edge.to) ||
        !validId(edge.actionId) ||
        (edge.cancel !== undefined && typeof edge.cancel !== 'boolean') ||
        (edge.conditional !== undefined && typeof edge.conditional !== 'boolean') ||
        (edge.label !== undefined && typeof edge.label !== 'string') ||
        (edge.source !== undefined && !validSource(edge.source))
      ) {
        throw new Error('invalid normalized input');
      }
      if (edge.id !== undefined) {
        edgeIds.add(edge.id);
      }
    }
  }
}

interface ActionGroup {
  readonly sourceStateId: string;
  readonly actionId: string;
  readonly edges: JourneyCancelEdge[];
  readonly targets: Set<string>;
  hasConditional: boolean;
}

const actionKey = (sourceStateId: string, actionId: string): string =>
  `${sourceStateId}\0${actionId}`;

function groupCancelEdges(journey: JourneyCancelJourney): Map<string, ActionGroup> {
  const groups = new Map<string, ActionGroup>();
  for (const edge of journey.edges) {
    if (edge.cancel !== true) continue;
    const key = actionKey(edge.from, edge.actionId);
    let group = groups.get(key);
    if (!group) {
      group = {
        sourceStateId: edge.from,
        actionId: edge.actionId,
        edges: [],
        targets: new Set<string>(),
        hasConditional: false,
      };
      groups.set(key, group);
    }
    group.edges.push(edge);
    group.targets.add(edge.to);
    if (edge.conditional === true) {
      group.hasConditional = true;
    }
  }
  return groups;
}

function collectSources(
  edges: readonly JourneyCancelEdge[],
  fallbackState?: JourneyCancelState,
): readonly JourneyCancelSource[] {
  const seen = new Set<string>();
  const sources: JourneyCancelSource[] = [];
  const add = (source?: JourneyCancelSource) => {
    if (!source) return;
    const key = `${source.path}:${source.line}`;
    if (seen.has(key)) return;
    seen.add(key);
    sources.push({ path: source.path, line: source.line });
  };
  for (const edge of edges) {
    add(edge.source);
  }
  if (sources.length === 0) {
    add(fallbackState?.source);
  }
  sources.sort((a, b) => compare(a.path, b.path) || a.line - b.line);
  return sources;
}

function hasUnresolvedState(
  group: ActionGroup,
  states: ReadonlyMap<string, JourneyCancelState>,
): boolean {
  if (!states.has(group.sourceStateId)) return true;
  for (const targetId of group.targets) {
    if (!states.has(targetId)) return true;
  }
  return false;
}

/**
 * Compare retained cancel actions across two bounded, caller-normalized journey
 * snapshots by journey, source state, and stable action identity.
 * Reports definite target changes as neutral `model_inferred` observations and
 * separates removed actions, unresolved states, and ambiguous conditional targets
 * into `inconclusive`.
 */
export function compareJourneyCancelDestinationDrift(input: {
  readonly previous: JourneyCancelRevision;
  readonly head: JourneyCancelRevision;
}): JourneyCancelDestinationDriftResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !input.previous ||
    !input.head
  ) {
    throw new Error('invalid normalized input');
  }
  validateRevision(input.previous);
  validateRevision(input.head);

  const previousById = new Map(input.previous.journeys.map((journey) => [journey.id, journey]));
  const headById = new Map(input.head.journeys.map((journey) => [journey.id, journey]));
  const allJourneyIds = new Set<string>([...previousById.keys(), ...headById.keys()]);

  const findings: JourneyCancelFinding[] = [];
  const inconclusive: JourneyCancelInconclusive[] = [];

  for (const journeyId of [...allJourneyIds].sort(compare)) {
    const previousJourney = previousById.get(journeyId);
    const headJourney = headById.get(journeyId);
    if (!previousJourney || !headJourney) {
      inconclusive.push({
        journeyId,
        reason: 'missing-journey',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (previousJourney.status !== 'complete' || headJourney.status !== 'complete') {
      inconclusive.push({
        journeyId,
        reason: 'incomplete-journey',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const previousStates = new Map(previousJourney.states.map((state) => [state.id, state]));
    const headStates = new Map(headJourney.states.map((state) => [state.id, state]));
    const previousGroups = groupCancelEdges(previousJourney);
    const headGroups = groupCancelEdges(headJourney);

    const allActionKeys = [...new Set([...previousGroups.keys(), ...headGroups.keys()])].sort(
      (a, b) => {
        const [aState = '', aAction = ''] = a.split('\0');
        const [bState = '', bAction = ''] = b.split('\0');
        return compare(aState, bState) || compare(aAction, bAction);
      },
    );

    for (const key of allActionKeys) {
      const before = previousGroups.get(key);
      const after = headGroups.get(key);
      if (!before) {
        // Newly added cancel actions are not retained actions whose destination changed.
        continue;
      }
      const { sourceStateId, actionId } = before;
      const beforeTargets = [...before.targets].sort(compare);
      const beforeSources = collectSources(before.edges, previousStates.get(sourceStateId));

      if (!after) {
        inconclusive.push({
          journeyId,
          sourceStateId,
          actionId,
          reason: 'removed-action',
          beforeTargetStateIds: beforeTargets,
          beforeSources,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const afterTargets = [...after.targets].sort(compare);
      const afterSources = collectSources(after.edges, headStates.get(sourceStateId));

      if (hasUnresolvedState(before, previousStates) || hasUnresolvedState(after, headStates)) {
        inconclusive.push({
          journeyId,
          sourceStateId,
          actionId,
          reason: 'unresolved-state',
          beforeTargetStateIds: beforeTargets,
          afterTargetStateIds: afterTargets,
          beforeSources,
          afterSources,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (
        before.hasConditional ||
        after.hasConditional ||
        beforeTargets.length !== 1 ||
        afterTargets.length !== 1
      ) {
        inconclusive.push({
          journeyId,
          sourceStateId,
          actionId,
          reason: 'ambiguous-target',
          beforeTargetStateIds: beforeTargets,
          afterTargetStateIds: afterTargets,
          beforeSources,
          afterSources,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const beforeTargetStateId = beforeTargets[0]!;
      const afterTargetStateId = afterTargets[0]!;
      if (beforeTargetStateId === afterTargetStateId) {
        continue;
      }

      findings.push({
        journeyId,
        sourceStateId,
        actionId,
        kind: 'destination-changed',
        reachability: 'definite',
        beforeTargetStateId,
        afterTargetStateId,
        beforeSources,
        afterSources,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  findings.sort(
    (a, b) =>
      compare(a.journeyId, b.journeyId) ||
      compare(a.sourceStateId, b.sourceStateId) ||
      compare(a.actionId, b.actionId),
  );
  inconclusive.sort(
    (a, b) =>
      compare(a.journeyId, b.journeyId) ||
      compare(a.sourceStateId ?? '', b.sourceStateId ?? '') ||
      compare(a.actionId ?? '', b.actionId ?? '') ||
      compare(a.reason, b.reason),
  );

  return {
    version: JOURNEY_CANCEL_DESTINATION_DRIFT_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    inconclusive,
  };
}
