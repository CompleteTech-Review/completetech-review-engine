/** Offline detection of newly conflicting exclusive outcome events in journey attempts. */
export const JOURNEY_EXCLUSIVE_OUTCOME_EVENTS_VERSION = '1.0.0';

export interface JourneyExclusiveOutcomeStep {
  readonly stateId: string;
  readonly actionId: string;
  readonly nextStateId: string;
}

export interface JourneyExclusiveOutcomeTransition extends JourneyExclusiveOutcomeStep {
  /** Caller-confirmed emitted analytics events. Omission means the inventory is incomplete. */
  readonly emittedEvents?: readonly string[];
  /** An explicit edge that starts a fresh attempt before its events are emitted. */
  readonly attemptBoundary?: boolean;
  /** Unknown conditions cannot support a definite path conclusion. */
  readonly condition?: 'known' | 'unknown';
}

export interface JourneyExclusiveOutcomeFlow {
  readonly flowId: string;
  readonly complete: boolean;
  readonly startStateId: string;
  readonly transitions: readonly JourneyExclusiveOutcomeTransition[];
}

export interface JourneyExclusiveOutcomeInventory {
  readonly complete: boolean;
  readonly flows: readonly JourneyExclusiveOutcomeFlow[];
}

export interface JourneyExclusiveOutcomePair {
  readonly firstEvent: string;
  readonly secondEvent: string;
}

export interface JourneyExclusiveOutcomeEventsInput {
  readonly exclusivePairs: readonly JourneyExclusiveOutcomePair[];
  readonly before: JourneyExclusiveOutcomeInventory;
  readonly after: JourneyExclusiveOutcomeInventory;
}

export type JourneyExclusiveOutcomeEventsDiagnostic =
  | {
      readonly code: 'exclusive-outcomes-on-one-attempt';
      readonly flowId: string;
      readonly events: readonly [string, string];
      readonly witness: readonly JourneyExclusiveOutcomeStep[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason:
        | 'incomplete-inventory'
        | 'incomplete-flow'
        | 'missing-emissions'
        | 'unknown-condition'
        | 'traversal-limit';
      readonly flowId?: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyExclusiveOutcomeEventsResult {
  readonly validatorVersion: typeof JOURNEY_EXCLUSIVE_OUTCOME_EVENTS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyExclusiveOutcomeEventsDiagnostic[];
}

const MAX_FLOWS = 1_000;
const MAX_TRANSITIONS_PER_FLOW = 5_000;
const MAX_TOTAL_TRANSITIONS = 20_000;
const MAX_PAIRS = 1_000;
const MAX_EVENTS_PER_TRANSITION = 1_000;
const MAX_LABEL_LENGTH = 128;
const MAX_PRODUCT_STATES = 10_000;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function label(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_LABEL_LENGTH ||
    value.trim() !== value ||
    [...value].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
  ) {
    throw new Error('invalid journey exclusive outcome input');
  }
  return value;
}

function stepKey(step: JourneyExclusiveOutcomeStep): string {
  return JSON.stringify([step.stateId, step.actionId, step.nextStateId]);
}

interface NormalizedTransition extends JourneyExclusiveOutcomeStep {
  readonly emittedEvents: ReadonlySet<string> | undefined;
  readonly attemptBoundary: boolean;
  readonly condition: 'known' | 'unknown';
}
interface NormalizedFlow {
  readonly flowId: string;
  readonly complete: boolean;
  readonly startStateId: string;
  readonly transitions: readonly NormalizedTransition[];
}

function normalize(value: JourneyExclusiveOutcomeInventory): Map<string, NormalizedFlow> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.flows)
  )
    throw new Error('invalid journey exclusive outcome inventory');
  if (value.flows.length > MAX_FLOWS) throw new Error('invalid or oversized input');
  const flows = new Map<string, NormalizedFlow>();
  let total = 0;
  for (const flow of value.flows) {
    if (
      !flow ||
      typeof flow !== 'object' ||
      Array.isArray(flow) ||
      typeof flow.complete !== 'boolean' ||
      !Array.isArray(flow.transitions)
    )
      throw new Error('invalid journey exclusive outcome flow');
    const flowId = label(flow.flowId);
    if (flows.has(flowId)) throw new Error('duplicate journey exclusive outcome flow');
    const startStateId = label(flow.startStateId);
    total += flow.transitions.length;
    if (flow.transitions.length > MAX_TRANSITIONS_PER_FLOW || total > MAX_TOTAL_TRANSITIONS)
      throw new Error('invalid or oversized input');
    const seen = new Set<string>();
    const transitions: NormalizedTransition[] = [];
    for (const item of flow.transitions) {
      if (
        !item ||
        typeof item !== 'object' ||
        Array.isArray(item) ||
        (item.attemptBoundary !== undefined && typeof item.attemptBoundary !== 'boolean') ||
        (item.condition !== undefined && item.condition !== 'known' && item.condition !== 'unknown')
      )
        throw new Error('invalid journey exclusive outcome transition');
      const step = {
        stateId: label(item.stateId),
        actionId: label(item.actionId),
        nextStateId: label(item.nextStateId),
      };
      const key = stepKey(step);
      if (seen.has(key)) throw new Error('duplicate journey exclusive outcome transition');
      seen.add(key);
      let emittedEvents: Set<string> | undefined;
      if (item.emittedEvents !== undefined) {
        if (
          !Array.isArray(item.emittedEvents) ||
          item.emittedEvents.length > MAX_EVENTS_PER_TRANSITION
        )
          throw new Error('invalid journey exclusive outcome emissions');
        emittedEvents = new Set(item.emittedEvents.map(label));
      }
      transitions.push({
        ...step,
        emittedEvents,
        attemptBoundary: item.attemptBoundary ?? false,
        condition: item.condition ?? 'known',
      });
    }
    transitions.sort(
      (a, b) =>
        compareStrings(a.stateId, b.stateId) ||
        compareStrings(a.actionId, b.actionId) ||
        compareStrings(a.nextStateId, b.nextStateId),
    );
    flows.set(flowId, { flowId, complete: flow.complete, startStateId, transitions });
  }
  return flows;
}

function findWitness(
  flow: NormalizedFlow,
  first: string,
  second: string,
): { readonly witness?: JourneyExclusiveOutcomeStep[]; readonly exhausted: boolean } {
  type Node = {
    stateId: string;
    seen: 0 | 1 | 2;
    parent?: number;
    step?: JourneyExclusiveOutcomeStep;
  };
  const nodes: Node[] = [{ stateId: flow.startStateId, seen: 0 }];
  const visited = new Set([JSON.stringify([flow.startStateId, 0])]);
  const adjacency = new Map<string, NormalizedTransition[]>();
  for (const t of flow.transitions)
    adjacency.set(t.stateId, [...(adjacency.get(t.stateId) ?? []), t]);
  for (let cursor = 0; cursor < nodes.length; cursor++) {
    const node = nodes[cursor]!;
    for (const transition of adjacency.get(node.stateId) ?? []) {
      const prior = transition.attemptBoundary ? 0 : node.seen;
      const seen = (prior |
        (transition.emittedEvents?.has(first) ? 1 : 0) |
        (transition.emittedEvents?.has(second) ? 2 : 0)) as 0 | 1 | 2 | 3;
      if (seen === 3) {
        const path: JourneyExclusiveOutcomeStep[] = [
          {
            stateId: transition.stateId,
            actionId: transition.actionId,
            nextStateId: transition.nextStateId,
          },
        ];
        let parent = cursor;
        while (nodes[parent]!.parent !== undefined) {
          path.push(nodes[parent]!.step!);
          parent = nodes[parent]!.parent!;
        }
        return { witness: path.reverse(), exhausted: false };
      }
      const key = JSON.stringify([transition.nextStateId, seen]);
      if (visited.has(key)) continue;
      if (nodes.length >= MAX_PRODUCT_STATES) return { exhausted: true };
      visited.add(key);
      nodes.push({
        stateId: transition.nextStateId,
        seen: seen as 0 | 1 | 2,
        parent: cursor,
        step: {
          stateId: transition.stateId,
          actionId: transition.actionId,
          nextStateId: transition.nextStateId,
        },
      });
    }
  }
  return { exhausted: false };
}

/** Reports newly reachable pairs of caller-declared exclusive events within one attempt. */
export function compareJourneyExclusiveOutcomeEvents(
  input: JourneyExclusiveOutcomeEventsInput,
): JourneyExclusiveOutcomeEventsResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.exclusivePairs) ||
    input.exclusivePairs.length > MAX_PAIRS
  )
    throw new Error('invalid input');
  const before = normalize(input.before);
  const after = normalize(input.after);
  const pairs = input.exclusivePairs
    .map((pair) => {
      if (!pair || typeof pair !== 'object' || Array.isArray(pair))
        throw new Error('invalid exclusive outcome pair');
      const firstEvent = label(pair.firstEvent);
      const secondEvent = label(pair.secondEvent);
      if (firstEvent === secondEvent) throw new Error('invalid exclusive outcome pair');
      return [firstEvent, secondEvent].sort(compareStrings) as [string, string];
    })
    .sort((a, b) => compareStrings(a[0], b[0]) || compareStrings(a[1], b[1]));
  if (!input.before.complete || !input.after.complete)
    return {
      validatorVersion: JOURNEY_EXCLUSIVE_OUTCOME_EVENTS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        { code: 'inconclusive', reason: 'incomplete-inventory', evidenceLevel: 'model_inferred' },
      ],
    };
  const diagnostics: JourneyExclusiveOutcomeEventsDiagnostic[] = [];
  let inconclusive = false;
  for (const flowId of [...before.keys()].filter((id) => after.has(id)).sort(compareStrings)) {
    const oldFlow = before.get(flowId)!;
    const newFlow = after.get(flowId)!;
    if (!oldFlow.complete || !newFlow.complete) {
      inconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        reason: 'incomplete-flow',
        flowId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (
      [...oldFlow.transitions, ...newFlow.transitions].some((t) => t.emittedEvents === undefined)
    ) {
      inconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        reason: 'missing-emissions',
        flowId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if ([...oldFlow.transitions, ...newFlow.transitions].some((t) => t.condition === 'unknown')) {
      inconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        reason: 'unknown-condition',
        flowId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    for (const [first, second] of pairs) {
      const oldResult = findWitness(oldFlow, first, second);
      if (oldResult.exhausted) {
        inconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'traversal-limit',
          flowId,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (oldResult.witness) continue;
      const currentResult = findWitness(newFlow, first, second);
      if (currentResult.exhausted) {
        inconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'traversal-limit',
          flowId,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (currentResult.witness)
        diagnostics.push({
          code: 'exclusive-outcomes-on-one-attempt',
          flowId,
          events: [first, second],
          witness: currentResult.witness,
          evidenceLevel: 'model_inferred',
        });
    }
  }
  return {
    validatorVersion: JOURNEY_EXCLUSIVE_OUTCOME_EVENTS_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
