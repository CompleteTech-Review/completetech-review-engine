/** Offline comparison of caller-normalized UI flows for newly reachable silent error outcomes. */
export const JOURNEY_ERROR_FEEDBACK_GAP_VERSION = '1.0.0';

export interface JourneyErrorFeedbackSource {
  readonly path: string;
  readonly line: number;
}

export interface JourneyErrorFeedbackState {
  readonly flowId: string;
  readonly stateId: string;
  /** Whether users can edit or resubmit directly from this state. */
  readonly editable: boolean;
  /** Explicit error feedback declarations attached to this state. Visibility is never inferred from text. */
  readonly errorFeedback: readonly string[];
  /** Whether the caller knows all declared error feedback for this state. */
  readonly feedbackKnowledge?: 'known' | 'unknown';
  /** Optional source location supplied by the caller for diagnostics. */
  readonly source?: JourneyErrorFeedbackSource;
}

export interface JourneyErrorFeedbackTransition {
  readonly flowId: string;
  readonly from: string;
  readonly to: string;
  readonly actionId: string;
  readonly kind: 'submit' | 'automatic';
  /** Whether this transition represents an error outcome. Defaults to 'other'. */
  readonly outcome?: 'error' | 'other';
  /** Source location of the transition. Required for explicit submit actions. */
  readonly source?: JourneyErrorFeedbackSource;
}

export interface JourneyErrorFeedbackInventory {
  readonly complete: boolean;
  readonly states: readonly JourneyErrorFeedbackState[];
  readonly transitions: readonly JourneyErrorFeedbackTransition[];
}

export interface JourneyErrorFeedbackGapInput {
  readonly before: JourneyErrorFeedbackInventory;
  readonly after: JourneyErrorFeedbackInventory;
}

export type JourneyErrorFeedbackGapDiagnostic =
  | {
      readonly code: 'error-feedback-gap';
      readonly flowId: string;
      readonly actionId: string;
      readonly submitSource: JourneyErrorFeedbackSource;
      readonly witnessPath: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-inventory';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'unknown-feedback';
      readonly flowId: string;
      readonly actionId: string;
      readonly submitSource: JourneyErrorFeedbackSource;
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyErrorFeedbackGapResult {
  readonly validatorVersion: typeof JOURNEY_ERROR_FEEDBACK_GAP_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyErrorFeedbackGapDiagnostic[];
}

const MAX_STATES = 5_000;
const MAX_TRANSITIONS = 10_000;
const MAX_SIGNALS_PER_CATEGORY = 64;
const MAX_LABEL_LENGTH = 128;
const MAX_PATH_LENGTH = 512;

interface NormalizedState {
  readonly flowId: string;
  readonly stateId: string;
  readonly editable: boolean;
  readonly errorFeedback: readonly string[];
  readonly feedbackKnowledge: 'known' | 'unknown';
  readonly source?: JourneyErrorFeedbackSource;
}

interface NormalizedTransition {
  readonly flowId: string;
  readonly from: string;
  readonly to: string;
  readonly actionId: string;
  readonly kind: 'submit' | 'automatic';
  readonly outcome: 'error' | 'other';
  readonly source?: JourneyErrorFeedbackSource;
}

interface NormalizedInventory {
  readonly states: ReadonlyMap<string, NormalizedState>;
  readonly transitions: readonly NormalizedTransition[];
  readonly automaticByState: ReadonlyMap<string, readonly NormalizedTransition[]>;
  readonly errorSubmitsByAction: ReadonlyMap<string, readonly NormalizedTransition[]>;
}

interface ActionSearchOutcome {
  readonly status: 'silent' | 'announced' | 'unknown';
  readonly submitSource?: JourneyErrorFeedbackSource;
  readonly witnessPath?: readonly string[];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePaths(a: readonly string[], b: readonly string[]): number {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) {
    const diff = compareStrings(a[i]!, b[i]!);
    if (diff !== 0) return diff;
  }
  return 0;
}

function compareSources(a: JourneyErrorFeedbackSource, b: JourneyErrorFeedbackSource): number {
  return compareStrings(a.path, b.path) || a.line - b.line;
}

function stateKey(flowId: string, stateId: string): string {
  return JSON.stringify([flowId, stateId]);
}

function actionKey(flowId: string, actionId: string): string {
  return JSON.stringify([flowId, actionId]);
}

function validateLabel(value: unknown, errorMessage: string): string {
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
    throw new Error(errorMessage);
  }
  return value;
}

function validateSource(value: unknown, errorMessage: string): JourneyErrorFeedbackSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(errorMessage);
  }
  const source = value as JourneyErrorFeedbackSource;
  if (
    typeof source.path !== 'string' ||
    source.path.length === 0 ||
    source.path.length > MAX_PATH_LENGTH ||
    !/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) ||
    !Number.isSafeInteger(source.line) ||
    source.line <= 0
  ) {
    throw new Error(errorMessage);
  }
  return { path: source.path, line: source.line };
}

function normalizeSignals(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    throw new Error('invalid journey error feedback state');
  }
  if (value.length > MAX_SIGNALS_PER_CATEGORY) {
    throw new Error('invalid or oversized input');
  }
  const unique = new Set<string>();
  for (const item of value) {
    unique.add(validateLabel(item, 'invalid journey error feedback state'));
  }
  return [...unique].sort(compareStrings);
}

function normalizeInventory(value: JourneyErrorFeedbackInventory): NormalizedInventory {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.states) ||
    !Array.isArray(value.transitions)
  ) {
    throw new Error('invalid journey error feedback inventory');
  }
  if (value.states.length > MAX_STATES || value.transitions.length > MAX_TRANSITIONS) {
    throw new Error('invalid or oversized input');
  }

  const states = new Map<string, NormalizedState>();
  for (const item of value.states) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('invalid journey error feedback state');
    }
    const flowId = validateLabel(item.flowId, 'invalid journey error feedback state');
    const stateId = validateLabel(item.stateId, 'invalid journey error feedback state');
    const key = stateKey(flowId, stateId);
    if (states.has(key) || typeof item.editable !== 'boolean') {
      throw new Error('invalid journey error feedback state');
    }
    if (
      item.feedbackKnowledge !== undefined &&
      item.feedbackKnowledge !== 'known' &&
      item.feedbackKnowledge !== 'unknown'
    ) {
      throw new Error('invalid journey error feedback state');
    }
    const source =
      item.source === undefined
        ? undefined
        : validateSource(item.source, 'invalid journey error feedback state');
    states.set(key, {
      flowId,
      stateId,
      editable: item.editable,
      errorFeedback: normalizeSignals(item.errorFeedback),
      feedbackKnowledge: item.feedbackKnowledge ?? 'known',
      ...(source ? { source } : {}),
    });
  }

  const transitions: NormalizedTransition[] = [];
  const seenTransitions = new Set<string>();
  const automaticByState = new Map<string, NormalizedTransition[]>();
  const errorSubmitsByAction = new Map<string, NormalizedTransition[]>();

  for (const item of value.transitions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('invalid journey error feedback transition');
    }
    const flowId = validateLabel(item.flowId, 'invalid journey error feedback transition');
    const from = validateLabel(item.from, 'invalid journey error feedback transition');
    const to = validateLabel(item.to, 'invalid journey error feedback transition');
    const actionId = validateLabel(item.actionId, 'invalid journey error feedback transition');
    if (item.kind !== 'submit' && item.kind !== 'automatic') {
      throw new Error('invalid journey error feedback transition');
    }
    const outcome = item.outcome ?? 'other';
    if (outcome !== 'error' && outcome !== 'other') {
      throw new Error('invalid journey error feedback transition');
    }
    if (!states.has(stateKey(flowId, from)) || !states.has(stateKey(flowId, to))) {
      throw new Error('invalid journey error feedback transition');
    }
    if (item.kind === 'submit' && item.source === undefined) {
      throw new Error('invalid journey error feedback transition');
    }
    const source =
      item.source === undefined
        ? undefined
        : validateSource(item.source, 'invalid journey error feedback transition');

    const dedupeKey = JSON.stringify([flowId, from, to, actionId, item.kind, outcome]);
    if (seenTransitions.has(dedupeKey)) {
      throw new Error('invalid journey error feedback transition');
    }
    seenTransitions.add(dedupeKey);

    const normalized: NormalizedTransition = {
      flowId,
      from,
      to,
      actionId,
      kind: item.kind,
      outcome,
      ...(source ? { source } : {}),
    };
    transitions.push(normalized);

    if (normalized.kind === 'automatic') {
      const key = stateKey(flowId, from);
      const list = automaticByState.get(key) ?? [];
      list.push(normalized);
      automaticByState.set(key, list);
    } else if (normalized.outcome === 'error') {
      const key = actionKey(flowId, actionId);
      const list = errorSubmitsByAction.get(key) ?? [];
      list.push(normalized);
      errorSubmitsByAction.set(key, list);
    }
  }

  for (const list of automaticByState.values()) {
    list.sort((a, b) => compareStrings(a.to, b.to) || compareStrings(a.actionId, b.actionId));
  }
  for (const list of errorSubmitsByAction.values()) {
    list.sort(
      (a, b) =>
        compareStrings(a.from, b.from) ||
        compareStrings(a.to, b.to) ||
        compareSources(a.source!, b.source!),
    );
  }

  return { states, transitions, automaticByState, errorSubmitsByAction };
}

function searchSubmitOutcome(
  inventory: NormalizedInventory,
  submit: NormalizedTransition,
): ActionSearchOutcome {
  const queue: { stateId: string; path: string[] }[] = [
    { stateId: submit.to, path: [submit.from, submit.to] },
  ];
  const visited = new Set<string>([submit.to]);
  let unknownEncountered = false;

  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    const state = inventory.states.get(stateKey(submit.flowId, current.stateId))!;

    if (state.feedbackKnowledge === 'unknown') {
      unknownEncountered = true;
      continue;
    }

    if (state.errorFeedback.length > 0) {
      continue;
    }

    if (state.editable) {
      return {
        status: 'silent',
        submitSource: { ...submit.source! },
        witnessPath: current.path,
      };
    }

    for (const next of inventory.automaticByState.get(stateKey(submit.flowId, current.stateId)) ??
      []) {
      if (visited.has(next.to)) continue;
      visited.add(next.to);
      queue.push({ stateId: next.to, path: [...current.path, next.to] });
    }
  }

  return unknownEncountered
    ? { status: 'unknown', submitSource: { ...submit.source! } }
    : { status: 'announced' };
}

function evaluateAction(
  inventory: NormalizedInventory,
  submits: readonly NormalizedTransition[],
): ActionSearchOutcome {
  let bestSilent:
    { submitSource: JourneyErrorFeedbackSource; witnessPath: readonly string[] } | undefined;
  let firstUnknown: JourneyErrorFeedbackSource | undefined;

  for (const submit of submits) {
    const outcome = searchSubmitOutcome(inventory, submit);
    if (outcome.status === 'silent' && outcome.witnessPath && outcome.submitSource) {
      if (
        !bestSilent ||
        comparePaths(outcome.witnessPath, bestSilent.witnessPath) < 0 ||
        (comparePaths(outcome.witnessPath, bestSilent.witnessPath) === 0 &&
          compareSources(outcome.submitSource, bestSilent.submitSource) < 0)
      ) {
        bestSilent = {
          submitSource: outcome.submitSource,
          witnessPath: outcome.witnessPath,
        };
      }
    } else if (outcome.status === 'unknown' && outcome.submitSource) {
      if (!firstUnknown || compareSources(outcome.submitSource, firstUnknown) < 0) {
        firstUnknown = outcome.submitSource;
      }
    }
  }

  if (bestSilent) {
    return {
      status: 'silent',
      submitSource: bestSilent.submitSource,
      witnessPath: bestSilent.witnessPath,
    };
  }
  if (firstUnknown) {
    return { status: 'unknown', submitSource: firstUnknown };
  }
  return { status: 'announced' };
}

/**
 * Compares two caller-normalized UI flow inventories and reports newly reachable error outcomes
 * from explicit submit actions where users can return to editing without encountering any declared
 * error feedback.
 */
export function compareJourneyErrorFeedbackGaps(
  input: JourneyErrorFeedbackGapInput,
): JourneyErrorFeedbackGapResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  // Validate both inventories even when incomplete so malformed inputs fail consistently.
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const baseResult = {
    validatorVersion:
      JOURNEY_ERROR_FEEDBACK_GAP_VERSION as typeof JOURNEY_ERROR_FEEDBACK_GAP_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };

  if (!input.before.complete || !input.after.complete) {
    return {
      ...baseResult,
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-inventory',
          evidenceLevel: 'model_inferred',
        },
      ],
    };
  }

  const diagnostics: JourneyErrorFeedbackGapDiagnostic[] = [];
  let inconclusive = false;

  for (const key of [...after.errorSubmitsByAction.keys()].sort(compareStrings)) {
    const afterSubmits = after.errorSubmitsByAction.get(key)!;
    const afterOutcome = evaluateAction(after, afterSubmits);

    if (afterOutcome.status === 'announced') {
      continue;
    }

    const beforeSubmits = before.errorSubmitsByAction.get(key) ?? [];
    const beforeOutcome = evaluateAction(before, beforeSubmits);

    if (beforeOutcome.status === 'silent') {
      // Gap already existed before; not newly reachable.
      continue;
    }

    const firstAfter = afterSubmits[0]!;
    if (afterOutcome.status === 'unknown' || beforeOutcome.status === 'unknown') {
      inconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        reason: 'unknown-feedback',
        flowId: firstAfter.flowId,
        actionId: firstAfter.actionId,
        submitSource: afterOutcome.submitSource ?? { ...firstAfter.source! },
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    diagnostics.push({
      code: 'error-feedback-gap',
      flowId: firstAfter.flowId,
      actionId: firstAfter.actionId,
      submitSource: { ...afterOutcome.submitSource! },
      witnessPath: [...afterOutcome.witnessPath!],
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    ...baseResult,
    status: inconclusive ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
