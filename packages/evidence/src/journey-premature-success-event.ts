/** Offline reachability comparison for success analytics events newly emitted before cancellation or failure. */
export const JOURNEY_PREMATURE_SUCCESS_EVENT_VERSION = '1.0.0';

export type JourneyNonSuccessTerminalKind = 'cancelled' | 'failed';

export interface JourneyNonSuccessTerminal {
  readonly stateId: string;
  readonly kind: JourneyNonSuccessTerminalKind;
}

export interface JourneyPrematureSuccessStep {
  readonly stateId: string;
  readonly actionId: string;
  readonly nextStateId: string;
}

export interface JourneyPrematureSuccessTransition extends JourneyPrematureSuccessStep {
  /**
   * Caller-confirmed analytics event names emitted on this transition.
   * An empty array means the caller confirmed no events are emitted;
   * omitting this field means the emission inventory is missing.
   */
  readonly emittedEvents?: readonly string[];
}

export interface JourneyPrematureSuccessWitnessStep extends JourneyPrematureSuccessStep {
  readonly emitsEvent: boolean;
}

export interface JourneyPrematureSuccessFlow {
  readonly flowId: string;
  readonly complete: boolean;
  readonly startStateId: string;
  readonly successTerminals: readonly string[];
  readonly nonSuccessTerminals: readonly JourneyNonSuccessTerminal[];
  readonly transitions: readonly JourneyPrematureSuccessTransition[];
}

export interface JourneyPrematureSuccessInventory {
  readonly complete: boolean;
  readonly flows: readonly JourneyPrematureSuccessFlow[];
}

export interface JourneyPrematureSuccessEventInput {
  readonly event: string;
  readonly before: JourneyPrematureSuccessInventory;
  readonly after: JourneyPrematureSuccessInventory;
}

export type JourneyPrematureSuccessDiagnostic =
  | {
      readonly code: 'premature-success-event';
      readonly flowId: string;
      readonly event: string;
      readonly terminalStateId: string;
      readonly terminalKind: JourneyNonSuccessTerminalKind;
      readonly witnessPath: readonly JourneyPrematureSuccessWitnessStep[];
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

export interface JourneyPrematureSuccessEventResult {
  readonly validatorVersion: typeof JOURNEY_PREMATURE_SUCCESS_EVENT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyPrematureSuccessDiagnostic[];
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
    throw new Error(`invalid journey premature success ${field}`);
  }
  return value;
}

function transitionKey(step: JourneyPrematureSuccessStep): string {
  return JSON.stringify([step.stateId, step.actionId, step.nextStateId]);
}

function compareSteps(a: JourneyPrematureSuccessStep, b: JourneyPrematureSuccessStep): number {
  return (
    compareStrings(a.stateId, b.stateId) ||
    compareStrings(a.actionId, b.actionId) ||
    compareStrings(a.nextStateId, b.nextStateId)
  );
}

function searchKey(stateId: string, emitted: boolean): string {
  return `${emitted ? '1' : '0'}:${stateId}`;
}

interface NormalizedTransition extends JourneyPrematureSuccessStep {
  readonly emittedEvents: ReadonlySet<string> | undefined;
}

interface NormalizedFlow {
  readonly flowId: string;
  readonly complete: boolean;
  readonly startStateId: string;
  readonly successTerminals: ReadonlySet<string>;
  readonly nonSuccessTerminals: ReadonlyMap<string, JourneyNonSuccessTerminalKind>;
  readonly transitions: readonly NormalizedTransition[];
}

function normalizeInventory(value: JourneyPrematureSuccessInventory): Map<string, NormalizedFlow> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.flows)
  ) {
    throw new Error('invalid journey premature success inventory');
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
      !Array.isArray(flow.nonSuccessTerminals) ||
      !Array.isArray(flow.transitions)
    ) {
      throw new Error('invalid journey premature success flow');
    }
    const flowId = label(flow.flowId, 'flowId');
    if (flows.has(flowId)) {
      throw new Error('duplicate journey premature success flow');
    }
    const startStateId = label(flow.startStateId, 'startStateId');
    if (flow.successTerminals.length + flow.nonSuccessTerminals.length > MAX_TERMINALS_PER_FLOW) {
      throw new Error('invalid or oversized input');
    }

    const successTerminals = new Set<string>();
    for (const terminal of flow.successTerminals) {
      const terminalId = label(terminal, 'terminalStateId');
      if (successTerminals.has(terminalId)) {
        throw new Error('duplicate journey premature success terminal');
      }
      successTerminals.add(terminalId);
    }

    const nonSuccessTerminals = new Map<string, JourneyNonSuccessTerminalKind>();
    for (const terminal of flow.nonSuccessTerminals) {
      if (!terminal || typeof terminal !== 'object' || Array.isArray(terminal)) {
        throw new Error('invalid journey premature success nonSuccessTerminal');
      }
      const terminalId = label(terminal.stateId, 'terminalStateId');
      if (terminal.kind !== 'cancelled' && terminal.kind !== 'failed') {
        throw new Error('invalid journey premature success terminal kind');
      }
      if (successTerminals.has(terminalId) || nonSuccessTerminals.has(terminalId)) {
        throw new Error('duplicate journey premature success terminal');
      }
      nonSuccessTerminals.set(terminalId, terminal.kind);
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
        throw new Error('invalid journey premature success transition');
      }
      const step: JourneyPrematureSuccessStep = {
        stateId: label(transition.stateId, 'stateId'),
        actionId: label(transition.actionId, 'actionId'),
        nextStateId: label(transition.nextStateId, 'nextStateId'),
      };
      const key = transitionKey(step);
      if (seenTransitions.has(key)) {
        throw new Error('duplicate journey premature success transition');
      }
      seenTransitions.add(key);

      let emittedEvents: ReadonlySet<string> | undefined;
      if (transition.emittedEvents !== undefined) {
        if (!Array.isArray(transition.emittedEvents)) {
          throw new Error('invalid journey premature success emittedEvents');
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
      nonSuccessTerminals,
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

interface SearchParent {
  readonly previousKey: string;
  readonly step: JourneyPrematureSuccessWitnessStep;
}

function searchWithEmissionState(
  flow: NormalizedFlow,
  event: string,
): { readonly visited: Set<string>; readonly parent: Map<string, SearchParent> } {
  const adjacency = buildAdjacency(flow.transitions);
  const startKey = searchKey(flow.startStateId, false);
  const visited = new Set<string>([startKey]);
  const parent = new Map<string, SearchParent>();
  const queue: { readonly stateId: string; readonly emitted: boolean }[] = [
    { stateId: flow.startStateId, emitted: false },
  ];

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index]!;
    if (
      flow.successTerminals.has(current.stateId) ||
      flow.nonSuccessTerminals.has(current.stateId)
    ) {
      continue;
    }
    const currentKey = searchKey(current.stateId, current.emitted);
    for (const transition of adjacency.get(current.stateId) ?? []) {
      const emitsEvent = transition.emittedEvents!.has(event);
      const nextEmitted = current.emitted || emitsEvent;
      const nextKey = searchKey(transition.nextStateId, nextEmitted);
      if (!visited.has(nextKey)) {
        visited.add(nextKey);
        parent.set(nextKey, {
          previousKey: currentKey,
          step: {
            stateId: transition.stateId,
            actionId: transition.actionId,
            nextStateId: transition.nextStateId,
            emitsEvent,
          },
        });
        queue.push({ stateId: transition.nextStateId, emitted: nextEmitted });
      }
    }
  }

  return { visited, parent };
}

function reconstructWitness(
  startStateId: string,
  terminalStateId: string,
  parent: Map<string, SearchParent>,
): JourneyPrematureSuccessWitnessStep[] {
  const startKey = searchKey(startStateId, false);
  const path: JourneyPrematureSuccessWitnessStep[] = [];
  let cursor = searchKey(terminalStateId, true);
  while (cursor !== startKey) {
    const entry = parent.get(cursor);
    if (!entry) break;
    path.push(entry.step);
    cursor = entry.previousKey;
  }
  path.reverse();
  return path;
}

/**
 * Compares scoped journey flows to find cancellation or failure terminal
 * outcomes that can newly be reached after the selected success analytics
 * event has fired.
 */
export function compareJourneyPrematureSuccessEvents(
  input: JourneyPrematureSuccessEventInput,
): JourneyPrematureSuccessEventResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  const event = label(input.event, 'event');
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const base = {
    validatorVersion:
      JOURNEY_PREMATURE_SUCCESS_EVENT_VERSION as typeof JOURNEY_PREMATURE_SUCCESS_EVENT_VERSION,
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

  const diagnostics: JourneyPrematureSuccessDiagnostic[] = [];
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

    const beforeSearch = searchWithEmissionState(previous, event);
    const afterSearch = searchWithEmissionState(current, event);

    const terminalIds = [...current.nonSuccessTerminals.keys()].sort(compareStrings);
    for (const terminalStateId of terminalIds) {
      if (!previous.nonSuccessTerminals.has(terminalStateId)) continue;
      const key = searchKey(terminalStateId, true);
      if (beforeSearch.visited.has(key)) continue;
      if (!afterSearch.visited.has(key)) continue;

      diagnostics.push({
        code: 'premature-success-event',
        flowId,
        event,
        terminalStateId,
        terminalKind: current.nonSuccessTerminals.get(terminalStateId)!,
        witnessPath: reconstructWitness(current.startStateId, terminalStateId, afterSearch.parent),
        evidenceLevel: 'model_inferred',
      });
    }
  }

  return { ...base, status: inconclusive ? 'inconclusive' : 'complete', diagnostics };
}
