/** Offline comparison of retained reversible actions whose explicit undo transition returns to a different originating state. */
export const JOURNEY_UNDO_TARGET_CONTINUITY_VERSION = '1.0.0';

/** Explicit input and output bounds enforced on every invocation. */
export const JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS = {
  maxFlows: 1_000,
  maxStatesPerFlow: 5_000,
  maxTotalStates: 10_000,
  maxEdgesPerFlow: 10_000,
  maxTotalEdges: 20_000,
  maxPairsPerFlow: 5_000,
  maxTotalPairs: 10_000,
  maxFindings: 1_000,
  maxInconclusive: 1_000,
  maxWitnessCandidates: 8,
  maxIdLength: 128,
  maxPathLength: 512,
} as const;

export interface JourneyUndoTargetSourceLocation {
  readonly path: string;
  readonly line: number;
}

export interface JourneyUndoState {
  readonly id: string;
  /** Optional caller metadata; never inspected to infer intent or data restoration. */
  readonly label?: string;
  readonly source?: JourneyUndoTargetSourceLocation;
}

export type JourneyUndoTransitionRole = 'forward' | 'undo' | 'other';
export type JourneyUndoTransitionOutcome = 'definite' | 'conditional' | 'ambiguous';

export interface JourneyUndoTransitionEdge {
  readonly from: string;
  readonly to: string;
  readonly actionId: string;
  /** Explicit transition role. Only 'forward' and 'undo' participate in undo continuity checks. */
  readonly role: JourneyUndoTransitionRole;
  /** Transition certainty; defaults to 'definite' when omitted. */
  readonly outcome?: JourneyUndoTransitionOutcome;
  readonly source?: JourneyUndoTargetSourceLocation;
}

/** Independently declared association between a reversible forward action and its explicit undo action. */
export interface JourneyUndoActionPair {
  /** Originating state before the forward action executes. */
  readonly sourceStateId: string;
  /** Forward reversible action identifier. */
  readonly actionId: string;
  /** Explicit undo action identifier declared for (flow, actionId, sourceStateId). */
  readonly undoActionId: string;
  readonly source?: JourneyUndoTargetSourceLocation;
}

export interface JourneyUndoFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly states: readonly JourneyUndoState[];
  readonly edges: readonly JourneyUndoTransitionEdge[];
  /** Independently declared reversible action -> undo action associations. */
  readonly undoPairs: readonly JourneyUndoActionPair[];
}

export interface JourneyUndoSnapshot {
  readonly complete: boolean;
  readonly flows: readonly JourneyUndoFlow[];
}

export interface JourneyUndoTargetContinuityInput {
  readonly before: JourneyUndoSnapshot;
  readonly after: JourneyUndoSnapshot;
}

export interface JourneyUndoEdgeWitness {
  readonly from: string;
  readonly to: string;
  readonly actionId: string;
  readonly role: 'forward' | 'undo';
  readonly outcome: JourneyUndoTransitionOutcome;
  readonly source?: JourneyUndoTargetSourceLocation;
}

export interface JourneyUndoTransitionWitness {
  readonly forward: JourneyUndoEdgeWitness;
  readonly undo?: JourneyUndoEdgeWitness;
  readonly undoCandidates?: readonly JourneyUndoEdgeWitness[];
}

export type JourneyUndoFindingCode = 'wrong-undo-target' | 'missing-undo';

export interface JourneyUndoTargetFinding {
  readonly code: JourneyUndoFindingCode;
  readonly flowId: string;
  readonly actionId: string;
  readonly undoActionId: string;
  readonly sourceStateId: string;
  readonly expectedStateId: string;
  readonly beforeTargetStateId: string;
  readonly afterTargetStateId?: string;
  readonly before: JourneyUndoTransitionWitness;
  readonly after: JourneyUndoTransitionWitness;
  readonly evidenceLevel: 'model_inferred';
}

export type JourneyUndoInconclusiveReason =
  | 'incomplete-snapshot'
  | 'missing-flow'
  | 'incomplete-flow'
  | 'incomparable-undo-pair'
  | 'incomplete-transition'
  | 'ambiguous-outcome';

export interface JourneyUndoTargetInconclusive {
  readonly reason: JourneyUndoInconclusiveReason;
  readonly flowId?: string;
  readonly actionId?: string;
  readonly undoActionId?: string;
  readonly sourceStateId?: string;
  readonly before?: JourneyUndoTransitionWitness;
  readonly after?: JourneyUndoTransitionWitness;
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyUndoTargetContinuityResult {
  readonly version: typeof JOURNEY_UNDO_TARGET_CONTINUITY_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly JourneyUndoTargetFinding[];
  readonly inconclusive: readonly JourneyUndoTargetInconclusive[];
  readonly findingsTruncated: boolean;
  readonly inconclusiveTruncated: boolean;
}

interface NormalizedFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly states: ReadonlySet<string>;
  readonly forwardByKey: ReadonlyMap<string, readonly JourneyUndoTransitionEdge[]>;
  readonly undoByKey: ReadonlyMap<string, readonly JourneyUndoTransitionEdge[]>;
  readonly pairsByKey: ReadonlyMap<string, JourneyUndoActionPair>;
}

const VALID_ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const VALID_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/;
const VALID_STATUS = new Set(['complete', 'incomplete', 'ambiguous']);
const VALID_ROLE = new Set(['forward', 'undo', 'other']);
const VALID_OUTCOME = new Set(['definite', 'conditional', 'ambiguous']);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const pairKey = (actionId: string, sourceStateId: string): string =>
  JSON.stringify([actionId, sourceStateId]);
const edgeLookupKey = (from: string, actionId: string): string => JSON.stringify([from, actionId]);
const edgeIdentityKey = (
  from: string,
  to: string,
  actionId: string,
  role: JourneyUndoTransitionRole,
  outcome: JourneyUndoTransitionOutcome,
): string => JSON.stringify([from, to, actionId, role, outcome]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxIdLength &&
    VALID_ID.test(value)
  );
}

function validSource(value: unknown): value is JourneyUndoTargetSourceLocation {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.path === 'string' &&
    value.path.length > 0 &&
    value.path.length <= JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxPathLength &&
    VALID_PATH.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

function compareEdges(a: JourneyUndoTransitionEdge, b: JourneyUndoTransitionEdge): number {
  return (
    compare(a.from, b.from) ||
    compare(a.to, b.to) ||
    compare(a.actionId, b.actionId) ||
    compare(a.role, b.role) ||
    compare(a.outcome ?? 'definite', b.outcome ?? 'definite')
  );
}

function toEdgeWitness(
  edge: JourneyUndoTransitionEdge,
  role: 'forward' | 'undo',
): JourneyUndoEdgeWitness {
  return {
    from: edge.from,
    to: edge.to,
    actionId: edge.actionId,
    role,
    outcome: edge.outcome ?? 'definite',
    ...(edge.source ? { source: { path: edge.source.path, line: edge.source.line } } : {}),
  };
}

function buildWitness(
  forward: JourneyUndoTransitionEdge,
  undoEdges: readonly JourneyUndoTransitionEdge[],
): JourneyUndoTransitionWitness {
  const forwardWitness = toEdgeWitness(forward, 'forward');
  if (undoEdges.length === 0) {
    return { forward: forwardWitness };
  }
  if (undoEdges.length === 1) {
    return {
      forward: forwardWitness,
      undo: toEdgeWitness(undoEdges[0]!, 'undo'),
    };
  }
  const sorted = [...undoEdges].sort(compareEdges);
  return {
    forward: forwardWitness,
    undoCandidates: sorted
      .slice(0, JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxWitnessCandidates)
      .map((edge) => toEdgeWitness(edge, 'undo')),
  };
}

function validateAndNormalizeSnapshot(snapshot: unknown): {
  complete: boolean;
  flows: Map<string, NormalizedFlow>;
} {
  if (
    !isPlainObject(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.flows)
  ) {
    throw new Error('invalid normalized input');
  }
  if (snapshot.flows.length > JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxFlows) {
    throw new Error('invalid normalized input');
  }

  const flows = new Map<string, NormalizedFlow>();
  let totalStates = 0;
  let totalEdges = 0;
  let totalPairs = 0;

  for (const rawFlow of snapshot.flows) {
    if (
      !isPlainObject(rawFlow) ||
      !validId(rawFlow.id) ||
      flows.has(rawFlow.id) ||
      typeof rawFlow.status !== 'string' ||
      !VALID_STATUS.has(rawFlow.status) ||
      !Array.isArray(rawFlow.states) ||
      !Array.isArray(rawFlow.edges) ||
      !Array.isArray(rawFlow.undoPairs)
    ) {
      throw new Error('invalid normalized input');
    }

    if (
      rawFlow.states.length > JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxStatesPerFlow ||
      rawFlow.edges.length > JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxEdgesPerFlow ||
      rawFlow.undoPairs.length > JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxPairsPerFlow
    ) {
      throw new Error('invalid normalized input');
    }
    totalStates += rawFlow.states.length;
    totalEdges += rawFlow.edges.length;
    totalPairs += rawFlow.undoPairs.length;
    if (
      totalStates > JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxTotalStates ||
      totalEdges > JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxTotalEdges ||
      totalPairs > JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxTotalPairs
    ) {
      throw new Error('invalid normalized input');
    }

    const states = new Set<string>();
    for (const rawState of rawFlow.states) {
      if (
        !isPlainObject(rawState) ||
        !validId(rawState.id) ||
        states.has(rawState.id) ||
        (rawState.label !== undefined && typeof rawState.label !== 'string') ||
        (rawState.source !== undefined && !validSource(rawState.source))
      ) {
        throw new Error('invalid normalized input');
      }
      states.add(rawState.id);
    }

    const seenEdges = new Set<string>();
    const forwardByKey = new Map<string, JourneyUndoTransitionEdge[]>();
    const undoByKey = new Map<string, JourneyUndoTransitionEdge[]>();
    for (const rawEdge of rawFlow.edges) {
      if (
        !isPlainObject(rawEdge) ||
        !validId(rawEdge.from) ||
        !validId(rawEdge.to) ||
        !validId(rawEdge.actionId) ||
        typeof rawEdge.role !== 'string' ||
        !VALID_ROLE.has(rawEdge.role) ||
        (rawEdge.outcome !== undefined &&
          (typeof rawEdge.outcome !== 'string' || !VALID_OUTCOME.has(rawEdge.outcome))) ||
        (rawEdge.source !== undefined && !validSource(rawEdge.source))
      ) {
        throw new Error('invalid normalized input');
      }
      const role = rawEdge.role as JourneyUndoTransitionRole;
      const outcome = (rawEdge.outcome ?? 'definite') as JourneyUndoTransitionOutcome;
      const identity = edgeIdentityKey(rawEdge.from, rawEdge.to, rawEdge.actionId, role, outcome);
      if (seenEdges.has(identity)) {
        throw new Error('invalid normalized input');
      }
      seenEdges.add(identity);

      const normalizedEdge: JourneyUndoTransitionEdge = {
        from: rawEdge.from,
        to: rawEdge.to,
        actionId: rawEdge.actionId,
        role,
        outcome,
        ...(rawEdge.source
          ? {
              source: {
                path: (rawEdge.source as JourneyUndoTargetSourceLocation).path,
                line: (rawEdge.source as JourneyUndoTargetSourceLocation).line,
              },
            }
          : {}),
      };

      if (role === 'forward') {
        const key = edgeLookupKey(normalizedEdge.from, normalizedEdge.actionId);
        const list = forwardByKey.get(key);
        if (list) list.push(normalizedEdge);
        else forwardByKey.set(key, [normalizedEdge]);
      } else if (role === 'undo') {
        const key = edgeLookupKey(normalizedEdge.from, normalizedEdge.actionId);
        const list = undoByKey.get(key);
        if (list) list.push(normalizedEdge);
        else undoByKey.set(key, [normalizedEdge]);
      }
    }

    const pairsByKey = new Map<string, JourneyUndoActionPair>();
    for (const rawPair of rawFlow.undoPairs) {
      if (
        !isPlainObject(rawPair) ||
        !validId(rawPair.sourceStateId) ||
        !validId(rawPair.actionId) ||
        !validId(rawPair.undoActionId) ||
        (rawPair.source !== undefined && !validSource(rawPair.source))
      ) {
        throw new Error('invalid normalized input');
      }
      const key = pairKey(rawPair.actionId, rawPair.sourceStateId);
      if (pairsByKey.has(key)) {
        throw new Error('invalid normalized input');
      }
      pairsByKey.set(key, {
        sourceStateId: rawPair.sourceStateId,
        actionId: rawPair.actionId,
        undoActionId: rawPair.undoActionId,
        ...(rawPair.source
          ? {
              source: {
                path: (rawPair.source as JourneyUndoTargetSourceLocation).path,
                line: (rawPair.source as JourneyUndoTargetSourceLocation).line,
              },
            }
          : {}),
      });
    }

    for (const list of forwardByKey.values()) list.sort(compareEdges);
    for (const list of undoByKey.values()) list.sort(compareEdges);

    flows.set(rawFlow.id, {
      id: rawFlow.id,
      status: rawFlow.status as 'complete' | 'incomplete' | 'ambiguous',
      states,
      forwardByKey,
      undoByKey,
      pairsByKey,
    });
  }

  return { complete: snapshot.complete, flows };
}

type ResolvedTransition =
  | { readonly kind: 'removed' }
  | { readonly kind: 'incomplete'; readonly witness?: JourneyUndoTransitionWitness }
  | { readonly kind: 'ambiguous'; readonly witness?: JourneyUndoTransitionWitness }
  | {
      readonly kind: 'missing-undo';
      readonly forward: JourneyUndoTransitionEdge;
      readonly witness: JourneyUndoTransitionWitness;
    }
  | {
      readonly kind: 'resolved';
      readonly forward: JourneyUndoTransitionEdge;
      readonly undo: JourneyUndoTransitionEdge;
      readonly witness: JourneyUndoTransitionWitness;
    };

function resolvePairTransition(
  flow: NormalizedFlow,
  pair: JourneyUndoActionPair,
): ResolvedTransition {
  if (!flow.states.has(pair.sourceStateId)) {
    return { kind: 'incomplete' };
  }

  const forwardEdges =
    flow.forwardByKey.get(edgeLookupKey(pair.sourceStateId, pair.actionId)) ?? [];
  if (forwardEdges.length === 0) {
    return { kind: 'removed' };
  }
  if (forwardEdges.length > 1) {
    return {
      kind: 'ambiguous',
      witness: { forward: toEdgeWitness(forwardEdges[0]!, 'forward') },
    };
  }
  const forward = forwardEdges[0]!;
  if (!flow.states.has(forward.to)) {
    return {
      kind: 'incomplete',
      witness: { forward: toEdgeWitness(forward, 'forward') },
    };
  }
  if ((forward.outcome ?? 'definite') !== 'definite') {
    return {
      kind: 'ambiguous',
      witness: { forward: toEdgeWitness(forward, 'forward') },
    };
  }

  const undoEdges = flow.undoByKey.get(edgeLookupKey(forward.to, pair.undoActionId)) ?? [];
  if (undoEdges.length === 0) {
    return {
      kind: 'missing-undo',
      forward,
      witness: buildWitness(forward, undoEdges),
    };
  }
  if (undoEdges.length > 1) {
    return {
      kind: 'ambiguous',
      witness: buildWitness(forward, undoEdges),
    };
  }
  const undo = undoEdges[0]!;
  if (!flow.states.has(undo.to)) {
    return {
      kind: 'incomplete',
      witness: buildWitness(forward, undoEdges),
    };
  }
  if ((undo.outcome ?? 'definite') !== 'definite') {
    return {
      kind: 'ambiguous',
      witness: buildWitness(forward, undoEdges),
    };
  }

  return {
    kind: 'resolved',
    forward,
    undo,
    witness: buildWitness(forward, undoEdges),
  };
}

/**
 * Checks retained, explicitly paired reversible actions across two bounded,
 * caller-normalized journey graph snapshots to detect when an explicit undo
 * transition is missing or now returns to a different originating state.
 *
 * Results are strictly capped at `model_inferred` with no runtime claims.
 */
export function checkJourneyUndoTargetContinuity(
  input: JourneyUndoTargetContinuityInput,
): JourneyUndoTargetContinuityResult {
  if (!isPlainObject(input)) {
    throw new Error('invalid normalized input');
  }

  // Always validate both snapshots even when marked incomplete.
  const before = validateAndNormalizeSnapshot(input.before);
  const after = validateAndNormalizeSnapshot(input.after);

  if (!before.complete || !after.complete) {
    return {
      version: JOURNEY_UNDO_TARGET_CONTINUITY_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [],
      inconclusive: [
        {
          reason: 'incomplete-snapshot',
          evidenceLevel: 'model_inferred',
        },
      ],
      findingsTruncated: false,
      inconclusiveTruncated: false,
    };
  }

  const findings: JourneyUndoTargetFinding[] = [];
  const inconclusive: JourneyUndoTargetInconclusive[] = [];

  const allFlowIds = new Set<string>([...before.flows.keys(), ...after.flows.keys()]);
  for (const flowId of [...allFlowIds].sort(compare)) {
    const beforeFlow = before.flows.get(flowId);
    const afterFlow = after.flows.get(flowId);

    if (!beforeFlow || !afterFlow) {
      const present = beforeFlow ?? afterFlow!;
      if (present.pairsByKey.size > 0) {
        inconclusive.push({
          reason: 'missing-flow',
          flowId,
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }

    if (beforeFlow.status !== 'complete' || afterFlow.status !== 'complete') {
      inconclusive.push({
        reason: 'incomplete-flow',
        flowId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    for (const key of [...beforeFlow.pairsByKey.keys()].sort(compare)) {
      const beforePair = beforeFlow.pairsByKey.get(key)!;
      const afterPair = afterFlow.pairsByKey.get(key);
      // Removed action pair: not retained, so skip without reporting a regression.
      if (!afterPair) continue;

      if (beforePair.undoActionId !== afterPair.undoActionId) {
        inconclusive.push({
          reason: 'incomparable-undo-pair',
          flowId,
          actionId: beforePair.actionId,
          undoActionId: afterPair.undoActionId,
          sourceStateId: beforePair.sourceStateId,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const beforeResolved = resolvePairTransition(beforeFlow, beforePair);
      const afterResolved = resolvePairTransition(afterFlow, afterPair);

      if (beforeResolved.kind === 'removed' || afterResolved.kind === 'removed') {
        continue;
      }

      if (beforeResolved.kind === 'incomplete' || afterResolved.kind === 'incomplete') {
        inconclusive.push({
          reason: 'incomplete-transition',
          flowId,
          actionId: beforePair.actionId,
          undoActionId: beforePair.undoActionId,
          sourceStateId: beforePair.sourceStateId,
          ...(beforeResolved.witness ? { before: beforeResolved.witness } : {}),
          ...(afterResolved.witness ? { after: afterResolved.witness } : {}),
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (beforeResolved.kind === 'ambiguous' || afterResolved.kind === 'ambiguous') {
        inconclusive.push({
          reason: 'ambiguous-outcome',
          flowId,
          actionId: beforePair.actionId,
          undoActionId: beforePair.undoActionId,
          sourceStateId: beforePair.sourceStateId,
          ...(beforeResolved.witness ? { before: beforeResolved.witness } : {}),
          ...(afterResolved.witness ? { after: afterResolved.witness } : {}),
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      // Only report regressions where `before` returned cleanly to the declared originating state.
      if (
        beforeResolved.kind !== 'resolved' ||
        beforeResolved.undo.to !== beforePair.sourceStateId
      ) {
        continue;
      }

      if (afterResolved.kind === 'missing-undo') {
        findings.push({
          code: 'missing-undo',
          flowId,
          actionId: beforePair.actionId,
          undoActionId: beforePair.undoActionId,
          sourceStateId: beforePair.sourceStateId,
          expectedStateId: beforePair.sourceStateId,
          beforeTargetStateId: beforeResolved.undo.to,
          before: beforeResolved.witness,
          after: afterResolved.witness,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (afterResolved.undo.to !== afterPair.sourceStateId) {
        findings.push({
          code: 'wrong-undo-target',
          flowId,
          actionId: beforePair.actionId,
          undoActionId: beforePair.undoActionId,
          sourceStateId: beforePair.sourceStateId,
          expectedStateId: beforePair.sourceStateId,
          beforeTargetStateId: beforeResolved.undo.to,
          afterTargetStateId: afterResolved.undo.to,
          before: beforeResolved.witness,
          after: afterResolved.witness,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.actionId, b.actionId) ||
      compare(a.sourceStateId, b.sourceStateId) ||
      compare(a.code, b.code),
  );
  inconclusive.sort(
    (a, b) =>
      compare(a.flowId ?? '', b.flowId ?? '') ||
      compare(a.actionId ?? '', b.actionId ?? '') ||
      compare(a.sourceStateId ?? '', b.sourceStateId ?? '') ||
      compare(a.reason, b.reason),
  );

  const findingsTruncated = findings.length > JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxFindings;
  const inconclusiveTruncated =
    inconclusive.length > JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxInconclusive;

  return {
    version: JOURNEY_UNDO_TARGET_CONTINUITY_VERSION,
    evidenceLevel: 'model_inferred',
    findings: findingsTruncated
      ? findings.slice(0, JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxFindings)
      : findings,
    inconclusive: inconclusiveTruncated
      ? inconclusive.slice(0, JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxInconclusive)
      : inconclusive,
    findingsTruncated,
    inconclusiveTruncated,
  };
}
