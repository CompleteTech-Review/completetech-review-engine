/** Offline reachability comparison for newly bypassable analytics events on journey flows. */
export const JOURNEY_EVENT_PATH_COVERAGE_VERSION = '1.0.0';

export interface JourneyEventPathStep {
  readonly stateId: string;
  readonly actionId: string;
  readonly nextStateId: string;
}

export interface JourneyEventPathTransition extends JourneyEventPathStep {
  /**
   * Caller-confirmed analytics event names emitted on this transition.
   * An empty array means the caller confirmed no events are emitted;
   * omitting this field means the emission inventory is missing.
   */
  readonly emittedEvents?: readonly string[];
}

export interface JourneyEventPathFlow {
  readonly flowId: string;
  readonly complete: boolean;
  readonly startStateId: string;
  readonly successTerminals: readonly string[];
  readonly transitions: readonly JourneyEventPathTransition[];
}

export interface JourneyEventPathInventory {
  readonly complete: boolean;
  readonly flows: readonly JourneyEventPathFlow[];
}

export interface JourneyEventPathCoverageInput {
  readonly event: string;
  readonly before: JourneyEventPathInventory;
  readonly after: JourneyEventPathInventory;
}

export type JourneyEventPathDiagnostic =
  | {
      readonly code: 'event-bypassable';
      readonly flowId: string;
      readonly event: string;
      readonly terminalStateId: string;
      readonly bypassPath: readonly JourneyEventPathStep[];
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

export interface JourneyEventPathCoverageResult {
  readonly validatorVersion: typeof JOURNEY_EVENT_PATH_COVERAGE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyEventPathDiagnostic[];
}

const MAX_FLOWS = 1_000;
const MAX_TERMINALS_PER_FLOW = 1_000;
const MAX_TRANSITIONS_PER_FLOW = 5_000;
const MAX_TOTAL_TRANSITIONS = 20_000;
const MAX_EVENTS_PER_TRANSITION = 1_000;
const MAX_LABEL_LENGTH = 128;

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
    throw new Error(`invalid journey event path ${field}`);
  }
  return value;
}

function transitionKey(step: JourneyEventPathStep): string {
  return JSON.stringify([step.stateId, step.actionId, step.nextStateId]);
}

function compareSteps(a: JourneyEventPathStep, b: JourneyEventPathStep): number {
  return (
    compareStrings(a.stateId, b.stateId) ||
    compareStrings(a.actionId, b.actionId) ||
    compareStrings(a.nextStateId, b.nextStateId)
  );
}

interface NormalizedTransition extends JourneyEventPathStep {
  readonly emittedEvents: ReadonlySet<string> | undefined;
}

interface NormalizedFlow {
  readonly flowId: string;
  readonly complete: boolean;
  readonly startStateId: string;
  readonly successTerminals: ReadonlySet<string>;
  readonly transitions: readonly NormalizedTransition[];
}

function normalizeInventory(value: JourneyEventPathInventory): Map<string, NormalizedFlow> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.flows)
  ) {
    throw new Error('invalid journey event path inventory');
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
      !Array.isArray(flow.transitions)
    ) {
      throw new Error('invalid journey event path flow');
    }
    const flowId = label(flow.flowId, 'flowId');
    if (flows.has(flowId)) {
      throw new Error('duplicate journey event path flow');
    }
    const startStateId = label(flow.startStateId, 'startStateId');
    if (flow.successTerminals.length > MAX_TERMINALS_PER_FLOW) {
      throw new Error('invalid or oversized input');
    }
    const successTerminals = new Set<string>();
    for (const terminal of flow.successTerminals) {
      const terminalId = label(terminal, 'terminalStateId');
      if (successTerminals.has(terminalId)) {
        throw new Error('duplicate journey event path terminal');
      }
      successTerminals.add(terminalId);
    }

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
        throw new Error('invalid journey event path transition');
      }
      const step: JourneyEventPathStep = {
        stateId: label(transition.stateId, 'stateId'),
        actionId: label(transition.actionId, 'actionId'),
        nextStateId: label(transition.nextStateId, 'nextStateId'),
      };
      const key = transitionKey(step);
      if (seenTransitions.has(key)) {
        throw new Error('duplicate journey event path transition');
      }
      seenTransitions.add(key);

      let emittedEvents: ReadonlySet<string> | undefined;
      if (transition.emittedEvents !== undefined) {
        if (!Array.isArray(transition.emittedEvents)) {
          throw new Error('invalid journey event path emittedEvents');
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
      transitions,
    });
  }

  return flows;
}

function buildAdjacency(
  transitions: readonly NormalizedTransition[],
  excludedEvent?: string,
): Map<string, JourneyEventPathStep[]> {
  const adjacency = new Map<string, JourneyEventPathStep[]>();
  for (const transition of transitions) {
    if (excludedEvent !== undefined && transition.emittedEvents?.has(excludedEvent)) {
      continue;
    }
    const step: JourneyEventPathStep = {
      stateId: transition.stateId,
      actionId: transition.actionId,
      nextStateId: transition.nextStateId,
    };
    const list = adjacency.get(step.stateId);
    if (list) list.push(step);
    else adjacency.set(step.stateId, [step]);
  }
  return adjacency;
}

function reachableWithParents(
  startStateId: string,
  adjacency: Map<string, JourneyEventPathStep[]>,
): { readonly visited: Set<string>; readonly parent: Map<string, JourneyEventPathStep> } {
  const visited = new Set<string>([startStateId]);
  const parent = new Map<string, JourneyEventPathStep>();
  const queue: string[] = [startStateId];
  for (let index = 0; index < queue.length; index += 1) {
    const stateId = queue[index]!;
    for (const step of adjacency.get(stateId) ?? []) {
      if (!visited.has(step.nextStateId)) {
        visited.add(step.nextStateId);
        parent.set(step.nextStateId, step);
        queue.push(step.nextStateId);
      }
    }
  }
  return { visited, parent };
}

function reconstructPath(
  startStateId: string,
  terminalStateId: string,
  parent: Map<string, JourneyEventPathStep>,
): JourneyEventPathStep[] {
  const path: JourneyEventPathStep[] = [];
  let cursor = terminalStateId;
  while (cursor !== startStateId) {
    const step = parent.get(cursor);
    if (!step) break;
    path.push(step);
    cursor = step.stateId;
  }
  path.reverse();
  return path;
}

/**
 * Compares scoped journey flows to find successful terminal outcomes that were
 * reachable before, required the selected event before, and can now be reached
 * along a path that avoids emitting that event.
 */
export function compareJourneyEventPathCoverage(
  input: JourneyEventPathCoverageInput,
): JourneyEventPathCoverageResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  const event = label(input.event, 'event');
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const base = {
    validatorVersion:
      JOURNEY_EVENT_PATH_COVERAGE_VERSION as typeof JOURNEY_EVENT_PATH_COVERAGE_VERSION,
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

  const diagnostics: JourneyEventPathDiagnostic[] = [];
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

    const beforeAll = reachableWithParents(
      previous.startStateId,
      buildAdjacency(previous.transitions),
    ).visited;
    const beforeWithoutEvent = reachableWithParents(
      previous.startStateId,
      buildAdjacency(previous.transitions, event),
    ).visited;
    const afterWithoutEvent = reachableWithParents(
      current.startStateId,
      buildAdjacency(current.transitions, event),
    );

    const terminals = [...current.successTerminals].sort(compareStrings);
    for (const terminalStateId of terminals) {
      if (!previous.successTerminals.has(terminalStateId)) continue;
      if (!beforeAll.has(terminalStateId)) continue;
      if (beforeWithoutEvent.has(terminalStateId)) continue;
      if (!afterWithoutEvent.visited.has(terminalStateId)) continue;

      diagnostics.push({
        code: 'event-bypassable',
        flowId,
        event,
        terminalStateId,
        bypassPath: reconstructPath(
          current.startStateId,
          terminalStateId,
          afterWithoutEvent.parent,
        ),
        evidenceLevel: 'model_inferred',
      });
    }
  }

  return { ...base, status: inconclusive ? 'inconclusive' : 'complete', diagnostics };
}
