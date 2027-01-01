/** Offline replay for newly unmatched analytics event pairs on complete journeys. */
export const JOURNEY_ANALYTICS_MISSING_PAIRS_VERSION = '1.0.0';

export interface JourneyAnalyticsPair {
  readonly pairId: string;
  readonly startEvent: string;
  readonly finishEvent: string;
}

export interface JourneyAnalyticsTransition {
  readonly stateId: string;
  readonly actionId: string;
  readonly nextStateId: string;
  /** Normalized event IDs in their recorded order on this transition. */
  readonly emittedEvents?: readonly string[];
}

export interface JourneyAnalyticsTerminal {
  readonly stateId: string;
  readonly kind: 'success' | 'cancellation';
  /** Pair IDs explicitly allowed to remain outstanding at this cancellation. */
  readonly exemptPairIds?: readonly string[];
}

export interface JourneyAnalyticsFlow {
  readonly flowId: string;
  readonly complete: boolean;
  readonly startStateId: string;
  readonly terminals: readonly JourneyAnalyticsTerminal[];
  readonly transitions: readonly JourneyAnalyticsTransition[];
}

export interface JourneyAnalyticsInventory {
  readonly complete: boolean;
  readonly eventPairs: readonly JourneyAnalyticsPair[];
  readonly flows: readonly JourneyAnalyticsFlow[];
}

export type JourneyAnalyticsMissingPairDiagnostic =
  | {
      readonly code: 'unmatched-event-pair';
      readonly flowId: string;
      readonly pairId: string;
      readonly startEvent: string;
      readonly finishEvent: string;
      readonly terminalStateId: string;
      readonly terminalKind: 'success' | 'cancellation';
      readonly witness: readonly {
        readonly stateId: string;
        readonly actionId: string;
        readonly nextStateId: string;
      }[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'uncertain';
      readonly flowId?: string;
      readonly terminalStateId?: string;
      readonly reason:
        'incomplete-inventory' | 'incomplete-flow' | 'missing-emissions' | 'overlapping-starts';
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyAnalyticsMissingPairsResult {
  readonly validatorVersion: typeof JOURNEY_ANALYTICS_MISSING_PAIRS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyAnalyticsMissingPairDiagnostic[];
}

const MAX_FLOWS = 500;
const MAX_PAIRS = 16;
const MAX_TERMINALS = 500;
const MAX_TRANSITIONS = 5_000;
const MAX_TOTAL_TRANSITIONS = 20_000;
const MAX_EVENTS = 100;
const MAX_LABEL = 128;

type Step = Pick<JourneyAnalyticsTransition, 'stateId' | 'actionId' | 'nextStateId'>;
type Flow = Omit<JourneyAnalyticsFlow, 'terminals' | 'transitions'> & {
  readonly terminals: readonly JourneyAnalyticsTerminal[];
  readonly transitions: readonly (Step & {
    readonly emittedEvents: readonly string[] | undefined;
  })[];
};
type Inventory = {
  readonly complete: boolean;
  readonly eventPairs: readonly JourneyAnalyticsPair[];
  readonly flows: ReadonlyMap<string, Flow>;
};

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function label(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.length ||
    value.length > MAX_LABEL ||
    value.trim() !== value ||
    [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error('invalid journey analytics label');
  return value;
}
function normalize(input: JourneyAnalyticsInventory): Inventory {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.eventPairs) ||
    !Array.isArray(input.flows)
  )
    throw new Error('invalid journey analytics inventory');
  if (input.eventPairs.length > MAX_PAIRS || input.flows.length > MAX_FLOWS)
    throw new Error('invalid or oversized input');
  const pairIds = new Set<string>();
  const eventPairs = input.eventPairs
    .map((pair: JourneyAnalyticsPair) => {
      const normalized = {
        pairId: label(pair?.pairId),
        startEvent: label(pair?.startEvent),
        finishEvent: label(pair?.finishEvent),
      };
      if (pairIds.has(normalized.pairId) || normalized.startEvent === normalized.finishEvent)
        throw new Error('invalid or duplicate journey analytics pair');
      pairIds.add(normalized.pairId);
      return normalized;
    })
    .sort((a, b) => cmp(a.pairId, b.pairId));
  let total = 0;
  const flows = new Map<string, Flow>();
  for (const flow of input.flows) {
    if (
      !flow ||
      typeof flow.complete !== 'boolean' ||
      !Array.isArray(flow.terminals) ||
      !Array.isArray(flow.transitions)
    )
      throw new Error('invalid journey analytics flow');
    const flowId = label(flow.flowId);
    if (flows.has(flowId)) throw new Error('duplicate journey analytics flow');
    const startStateId = label(flow.startStateId);
    if (
      flow.terminals.length > MAX_TERMINALS ||
      flow.transitions.length > MAX_TRANSITIONS ||
      (total += flow.transitions.length) > MAX_TOTAL_TRANSITIONS
    )
      throw new Error('invalid or oversized input');
    const terminalIds = new Set<string>();
    const terminals = flow.terminals
      .map((terminal: JourneyAnalyticsTerminal) => {
        const stateId = label(terminal?.stateId);
        if (terminal.kind !== 'success' && terminal.kind !== 'cancellation')
          throw new Error('invalid journey analytics terminal');
        if (terminalIds.has(stateId)) throw new Error('duplicate journey analytics terminal');
        terminalIds.add(stateId);
        const exemptPairIds = terminal.exemptPairIds ?? [];
        if (!Array.isArray(exemptPairIds)) throw new Error('invalid terminal exemptions');
        const seen = new Set<string>();
        const exemptions = exemptPairIds
          .map((id: string) => {
            const pairId = label(id);
            if (!pairIds.has(pairId) || seen.has(pairId))
              throw new Error('invalid terminal exemption');
            seen.add(pairId);
            return pairId;
          })
          .sort(cmp);
        if (terminal.kind !== 'cancellation' && exemptions.length)
          throw new Error('only cancellation terminals allow exemptions');
        return {
          stateId,
          kind: terminal.kind,
          ...(exemptions.length ? { exemptPairIds: exemptions } : {}),
        };
      })
      .sort((a: { stateId: string }, b: { stateId: string }) => cmp(a.stateId, b.stateId));
    const seenSteps = new Set<string>();
    const transitions = flow.transitions
      .map((transition: JourneyAnalyticsTransition) => {
        const step = {
          stateId: label(transition?.stateId),
          actionId: label(transition?.actionId),
          nextStateId: label(transition?.nextStateId),
        };
        const key = JSON.stringify([step.stateId, step.actionId, step.nextStateId]);
        if (seenSteps.has(key)) throw new Error('duplicate journey analytics transition');
        seenSteps.add(key);
        let emittedEvents: readonly string[] | undefined;
        if (transition.emittedEvents !== undefined) {
          if (
            !Array.isArray(transition.emittedEvents) ||
            transition.emittedEvents.length > MAX_EVENTS
          )
            throw new Error('invalid or oversized event emissions');
          emittedEvents = transition.emittedEvents.map(label);
        }
        return { ...step, emittedEvents };
      })
      .sort(
        (
          a: { stateId: string; actionId: string; nextStateId: string },
          b: { stateId: string; actionId: string; nextStateId: string },
        ) =>
          cmp(a.stateId, b.stateId) ||
          cmp(a.actionId, b.actionId) ||
          cmp(a.nextStateId, b.nextStateId),
      );
    flows.set(flowId, { flowId, complete: flow.complete, startStateId, terminals, transitions });
  }
  return { complete: input.complete, eventPairs, flows };
}

interface Replay {
  readonly findings: Map<
    string,
    {
      readonly pair: JourneyAnalyticsPair;
      readonly terminal: JourneyAnalyticsTerminal;
      readonly witness: readonly Step[];
    }
  >;
  readonly uncertainties: readonly JourneyAnalyticsMissingPairDiagnostic[];
}
function replay(flow: Flow, pairs: readonly JourneyAnalyticsPair[]): Replay {
  const findings = new Map<
    string,
    { pair: JourneyAnalyticsPair; terminal: JourneyAnalyticsTerminal; witness: readonly Step[] }
  >();
  const uncertainties: JourneyAnalyticsMissingPairDiagnostic[] = [];
  if (!flow.complete)
    return {
      findings,
      uncertainties: [
        {
          code: 'uncertain',
          flowId: flow.flowId,
          reason: 'incomplete-flow',
          evidenceLevel: 'model_inferred',
        },
      ],
    };
  const missing = flow.transitions.some((transition) => transition.emittedEvents === undefined);
  if (missing)
    return {
      findings,
      uncertainties: [
        {
          code: 'uncertain',
          flowId: flow.flowId,
          reason: 'missing-emissions',
          evidenceLevel: 'model_inferred',
        },
      ],
    };
  const byState = new Map<string, (typeof flow.transitions)[number][]>();
  for (const transition of flow.transitions) {
    const edges = byState.get(transition.stateId) ?? [];
    edges.push(transition);
    byState.set(transition.stateId, edges);
  }
  type Node = { state: string; open: number; path: readonly Step[] };
  const queue: Node[] = [{ state: flow.startStateId, open: 0, path: [] }];
  const visited = new Set<string>();
  const terminalByState = new Map(flow.terminals.map((terminal) => [terminal.stateId, terminal]));
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const node = queue[cursor]!;
    const terminal = terminalByState.get(node.state);
    const stateKey = `${node.state}\0${node.open}`;
    if (visited.has(stateKey)) continue;
    visited.add(stateKey);
    if (terminal) {
      const exempt = new Set(terminal.exemptPairIds ?? []);
      for (let i = 0; i < pairs.length; i++)
        if (node.open & (1 << i) && !exempt.has(pairs[i]!.pairId)) {
          const pair = pairs[i]!;
          const key = JSON.stringify([pair.pairId, terminal.stateId]);
          if (!findings.has(key)) findings.set(key, { pair, terminal, witness: node.path });
        }
      continue;
    }
    for (const edge of byState.get(node.state) ?? []) {
      let open = node.open;
      for (const event of edge.emittedEvents!) {
        for (let i = 0; i < pairs.length; i++) {
          const pair = pairs[i]!;
          if (pair.startEvent === event) {
            if (open & (1 << i)) {
              uncertainties.push({
                code: 'uncertain',
                flowId: flow.flowId,
                reason: 'overlapping-starts',
                evidenceLevel: 'model_inferred',
              });
            } else open |= 1 << i;
          }
          if (pair.finishEvent === event && open & (1 << i)) open &= ~(1 << i);
        }
      }
      queue.push({
        state: edge.nextStateId,
        open,
        path: [
          ...node.path,
          { stateId: edge.stateId, actionId: edge.actionId, nextStateId: edge.nextStateId },
        ],
      });
    }
  }
  return { findings, uncertainties: uncertainties.length ? [uncertainties[0]!] : [] };
}

/** Finds regressions where a complete head journey reaches a terminal with an unmatched declared pair. */
export function compareJourneyAnalyticsMissingPairs(input: {
  readonly before: JourneyAnalyticsInventory;
  readonly after: JourneyAnalyticsInventory;
}): JourneyAnalyticsMissingPairsResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const before = normalize(input.before);
  const after = normalize(input.after);
  const base = {
    validatorVersion:
      JOURNEY_ANALYTICS_MISSING_PAIRS_VERSION as typeof JOURNEY_ANALYTICS_MISSING_PAIRS_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };
  if (!before.complete || !after.complete)
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [
        { code: 'uncertain', reason: 'incomplete-inventory', evidenceLevel: 'model_inferred' },
      ],
    };
  const diagnostics: JourneyAnalyticsMissingPairDiagnostic[] = [];
  let inconclusive = false;
  for (const [flowId, headFlow] of [...after.flows].sort(([a], [b]) => cmp(a, b))) {
    const prior = before.flows.get(flowId);
    if (!prior) continue;
    const beforePairs = new Map(before.eventPairs.map((pair) => [pair.pairId, pair]));
    const pairs = after.eventPairs.filter((pair) => {
      const old = beforePairs.get(pair.pairId);
      return old?.startEvent === pair.startEvent && old.finishEvent === pair.finishEvent;
    });
    const oldReplay = replay(prior, pairs);
    const newReplay = replay(headFlow, pairs);
    if (oldReplay.uncertainties.length || newReplay.uncertainties.length) {
      inconclusive = true;
      diagnostics.push(...newReplay.uncertainties);
      continue;
    }
    for (const [key, item] of [...newReplay.findings].sort(([a], [b]) => cmp(a, b))) {
      if (oldReplay.findings.has(key)) continue;
      diagnostics.push({
        code: 'unmatched-event-pair',
        flowId,
        pairId: item.pair.pairId,
        startEvent: item.pair.startEvent,
        finishEvent: item.pair.finishEvent,
        terminalStateId: item.terminal.stateId,
        terminalKind: item.terminal.kind,
        witness: item.witness,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return { ...base, status: inconclusive ? 'inconclusive' : 'complete', diagnostics };
}
