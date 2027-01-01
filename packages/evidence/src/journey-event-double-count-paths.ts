/** Offline reachability comparison for analytics events that can now fire twice on a completed journey. */
export const JOURNEY_EVENT_DOUBLE_COUNT_PATHS_VERSION = '1.0.0';

export interface JourneyEventDoubleCountStep {
  readonly stateId: string;
  readonly actionId: string;
  readonly nextStateId: string;
}

export interface JourneyEventDoubleCountTransition extends JourneyEventDoubleCountStep {
  /**
   * Caller-confirmed analytics event names emitted on this transition.
   * An empty array means the caller confirmed no events are emitted;
   * omitting this field means the emission inventory is missing.
   */
  readonly emittedEvents?: readonly string[];
}

export interface JourneyEventDoubleCountFlow {
  readonly flowId: string;
  readonly complete: boolean;
  readonly startStateId: string;
  readonly successTerminals: readonly string[];
  /**
   * Caller-supplied analytics event names designated once per completed journey
   * for this flow.
   */
  readonly oncePerJourneyEvents: readonly string[];
  readonly transitions: readonly JourneyEventDoubleCountTransition[];
}

export interface JourneyEventDoubleCountInventory {
  readonly complete: boolean;
  readonly flows: readonly JourneyEventDoubleCountFlow[];
}

export interface JourneyEventDoubleCountPathsInput {
  readonly before: JourneyEventDoubleCountInventory;
  readonly after: JourneyEventDoubleCountInventory;
}

export type JourneyEventDoubleCountDiagnostic =
  | {
      readonly code: 'event-double-counted';
      readonly flowId: string;
      readonly event: string;
      readonly terminalStateId: string;
      readonly path: readonly JourneyEventDoubleCountStep[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-inventory' | 'incomplete-flow' | 'missing-emissions';
      readonly flowId?: string;
      readonly stateId?: string;
      readonly actionId?: string;
      readonly nextStateId?: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyEventDoubleCountPathsResult {
  readonly validatorVersion: typeof JOURNEY_EVENT_DOUBLE_COUNT_PATHS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyEventDoubleCountDiagnostic[];
}

const MAX_FLOWS = 1_000;
const MAX_TERMINALS_PER_FLOW = 1_000;
const MAX_ONCE_EVENTS_PER_FLOW = 1_000;
const MAX_TRANSITIONS_PER_FLOW = 5_000;
const MAX_TOTAL_TRANSITIONS = 20_000;
const MAX_EVENTS_PER_TRANSITION = 1_000;
const MAX_LABEL_LENGTH = 128;
const MAX_OCCURRENCE_COUNT = 2;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function label(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_LABEL_LENGTH ||
    value.trim() !== value ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  ) {
    throw new Error(`invalid journey event double-count ${field}`);
  }
  return value;
}

function transitionKey(step: JourneyEventDoubleCountStep): string {
  return JSON.stringify([step.stateId, step.actionId, step.nextStateId]);
}

function nodeKey(stateId: string, count: number): string {
  return JSON.stringify([stateId, count]);
}

function compareSteps(a: JourneyEventDoubleCountStep, b: JourneyEventDoubleCountStep): number {
  return (
    compareStrings(a.stateId, b.stateId) ||
    compareStrings(a.actionId, b.actionId) ||
    compareStrings(a.nextStateId, b.nextStateId)
  );
}

interface NormalizedTransition extends JourneyEventDoubleCountStep {
  readonly emittedEvents: ReadonlySet<string> | undefined;
}

interface NormalizedFlow {
  readonly flowId: string;
  readonly complete: boolean;
  readonly startStateId: string;
  readonly successTerminals: ReadonlySet<string>;
  readonly oncePerJourneyEvents: readonly string[];
  readonly transitions: readonly NormalizedTransition[];
}

function normalizeInventory(value: JourneyEventDoubleCountInventory): Map<string, NormalizedFlow> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.flows)
  ) {
    throw new Error('invalid journey event double-count inventory');
  }
  if (value.flows.length > MAX_FLOWS) {
    throw new Error('invalid or oversized input');
  }
  const flows = new Map<string, NormalizedFlow>();
  let totalTransitions = 0;

  for (const flow of value.flows) {
    if (
      !flow ||
      typeof flow !== 'object' ||
      Array.isArray(flow) ||
      typeof flow.complete !== 'boolean' ||
      !Array.isArray(flow.successTerminals) ||
      !Array.isArray(flow.oncePerJourneyEvents) ||
      !Array.isArray(flow.transitions)
    ) {
      throw new Error('invalid journey event double-count flow');
    }
    const flowId = label(flow.flowId, 'flowId');
    if (flows.has(flowId)) {
      throw new Error('duplicate journey event double-count flow');
    }
    const startStateId = label(flow.startStateId, 'startStateId');
    if (
      flow.successTerminals.length > MAX_TERMINALS_PER_FLOW ||
      flow.oncePerJourneyEvents.length > MAX_ONCE_EVENTS_PER_FLOW
    ) {
      throw new Error('invalid or oversized input');
    }

    const successTerminals = new Set<string>();
    for (const terminal of flow.successTerminals) {
      const terminalId = label(terminal, 'terminalStateId');
      if (successTerminals.has(terminalId)) {
        throw new Error('duplicate journey event double-count terminal');
      }
      successTerminals.add(terminalId);
    }

    const seenOnceEvents = new Set<string>();
    for (const eventName of flow.oncePerJourneyEvents) {
      const normalizedEvent = label(eventName, 'event');
      if (seenOnceEvents.has(normalizedEvent)) {
        throw new Error('duplicate journey event double-count oncePerJourneyEvent');
      }
      seenOnceEvents.add(normalizedEvent);
    }
    const oncePerJourneyEvents = [...seenOnceEvents].sort(compareStrings);

    totalTransitions += flow.transitions.length;
    if (
      flow.transitions.length > MAX_TRANSITIONS_PER_FLOW ||
      totalTransitions > MAX_TOTAL_TRANSITIONS
    ) {
      throw new Error('invalid or oversized input');
    }

    const seenTransitions = new Set<string>();
    const transitions: NormalizedTransition[] = [];
    for (const transition of flow.transitions) {
      if (!transition || typeof transition !== 'object' || Array.isArray(transition)) {
        throw new Error('invalid journey event double-count transition');
      }
      const step: JourneyEventDoubleCountStep = {
        stateId: label(transition.stateId, 'stateId'),
        actionId: label(transition.actionId, 'actionId'),
        nextStateId: label(transition.nextStateId, 'nextStateId'),
      };
      const key = transitionKey(step);
      if (seenTransitions.has(key)) {
        throw new Error('duplicate journey event double-count transition');
      }
      seenTransitions.add(key);

      let emittedEvents: ReadonlySet<string> | undefined;
      if (transition.emittedEvents !== undefined) {
        if (!Array.isArray(transition.emittedEvents)) {
          throw new Error('invalid journey event double-count emittedEvents');
        }
        if (transition.emittedEvents.length > MAX_EVENTS_PER_TRANSITION) {
          throw new Error('invalid or oversized input');
        }
        const events = new Set<string>();
        for (const eventName of transition.emittedEvents) {
          events.add(label(eventName, 'event'));
        }
        emittedEvents = events;
      }

      transitions.push({ ...step, emittedEvents });
    }

    transitions.sort(compareSteps);
    flows.set(flowId, {
      flowId,
      complete: flow.complete,
      startStateId,
      successTerminals,
      oncePerJourneyEvents,
      transitions,
    });
  }

  return flows;
}

function buildAdjacency(
  transitions: readonly NormalizedTransition[],
): Map<string, NormalizedTransition[]> {
  const adjacency = new Map<string, NormalizedTransition[]>();
  for (const transition of transitions) {
    const list = adjacency.get(transition.stateId);
    if (list) list.push(transition);
    else adjacency.set(transition.stateId, [transition]);
  }
  return adjacency;
}

interface ParentEntry {
  readonly prevKey: string;
  readonly step: JourneyEventDoubleCountStep;
}

function traverseWithBoundedCount(
  startStateId: string,
  adjacency: Map<string, NormalizedTransition[]>,
  event: string,
): { readonly visited: Set<string>; readonly parent: Map<string, ParentEntry> } {
  const startKey = nodeKey(startStateId, 0);
  const visited = new Set<string>([startKey]);
  const parent = new Map<string, ParentEntry>();
  const queue: Array<{ readonly stateId: string; readonly count: number; readonly key: string }> = [
    { stateId: startStateId, count: 0, key: startKey },
  ];

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index]!;
    for (const transition of adjacency.get(current.stateId) ?? []) {
      const emits = transition.emittedEvents?.has(event) ?? false;
      const nextCount = Math.min(MAX_OCCURRENCE_COUNT, current.count + (emits ? 1 : 0));
      const nextKey = nodeKey(transition.nextStateId, nextCount);
      if (visited.has(nextKey)) continue;
      visited.add(nextKey);
      parent.set(nextKey, {
        prevKey: current.key,
        step: {
          stateId: transition.stateId,
          actionId: transition.actionId,
          nextStateId: transition.nextStateId,
        },
      });
      queue.push({ stateId: transition.nextStateId, count: nextCount, key: nextKey });
    }
  }

  return { visited, parent };
}

function reconstructPath(
  startKey: string,
  targetKey: string,
  parent: Map<string, ParentEntry>,
): JourneyEventDoubleCountStep[] {
  const path: JourneyEventDoubleCountStep[] = [];
  let cursor = targetKey;
  while (cursor !== startKey) {
    const entry = parent.get(cursor);
    if (!entry) break;
    path.push(entry.step);
    cursor = entry.prevKey;
  }
  path.reverse();
  return path;
}

/**
 * Compares scoped journey flows to find caller-designated once-per-journey
 * analytics events that can now fire at least twice along a path from entry
 * to a successful terminal outcome, even when each transition emits the event
 * at most once.
 */
export function compareJourneyEventDoubleCountPaths(
  input: JourneyEventDoubleCountPathsInput,
): JourneyEventDoubleCountPathsResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const base = {
    validatorVersion:
      JOURNEY_EVENT_DOUBLE_COUNT_PATHS_VERSION as typeof JOURNEY_EVENT_DOUBLE_COUNT_PATHS_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };

  if (!input.before.complete || !input.after.complete) {
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [
        { code: 'inconclusive', reason: 'incomplete-inventory', evidenceLevel: 'model_inferred' },
      ],
    };
  }

  const diagnostics: JourneyEventDoubleCountDiagnostic[] = [];
  let inconclusive = false;
  const flowIds = [...before.keys()].filter((flowId) => after.has(flowId)).sort(compareStrings);

  for (const flowId of flowIds) {
    const previous = before.get(flowId)!;
    const current = after.get(flowId)!;

    if (!previous.complete || !current.complete) {
      inconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        reason: 'incomplete-flow',
        flowId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const missingEmissions = [
      ...previous.transitions.filter((transition) => transition.emittedEvents === undefined),
      ...current.transitions.filter((transition) => transition.emittedEvents === undefined),
    ];
    if (missingEmissions.length > 0) {
      inconclusive = true;
      const seenMissing = new Set<string>();
      for (const transition of missingEmissions.sort(compareSteps)) {
        const key = transitionKey(transition);
        if (seenMissing.has(key)) continue;
        seenMissing.add(key);
        diagnostics.push({
          code: 'inconclusive',
          reason: 'missing-emissions',
          flowId,
          stateId: transition.stateId,
          actionId: transition.actionId,
          nextStateId: transition.nextStateId,
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }

    const beforeAdjacency = buildAdjacency(previous.transitions);
    const afterAdjacency = buildAdjacency(current.transitions);
    const afterStartKey = nodeKey(current.startStateId, 0);
    const terminals = [...current.successTerminals].sort(compareStrings);

    for (const event of current.oncePerJourneyEvents) {
      const beforeTraversal = traverseWithBoundedCount(
        previous.startStateId,
        beforeAdjacency,
        event,
      );
      const afterTraversal = traverseWithBoundedCount(current.startStateId, afterAdjacency, event);

      for (const terminalStateId of terminals) {
        const targetKey = nodeKey(terminalStateId, MAX_OCCURRENCE_COUNT);
        if (!afterTraversal.visited.has(targetKey)) continue;
        if (
          previous.successTerminals.has(terminalStateId) &&
          beforeTraversal.visited.has(targetKey)
        ) {
          continue;
        }

        diagnostics.push({
          code: 'event-double-counted',
          flowId,
          event,
          terminalStateId,
          path: reconstructPath(afterStartKey, targetKey, afterTraversal.parent),
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  return { ...base, status: inconclusive ? 'inconclusive' : 'complete', diagnostics };
}
