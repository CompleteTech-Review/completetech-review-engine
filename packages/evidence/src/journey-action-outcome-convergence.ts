/** Offline comparison of caller-normalized declared action outcome maps for newly merged destinations. */
export const JOURNEY_ACTION_OUTCOME_CONVERGENCE_VERSION = '1.0.0';

export interface JourneyActionSourceLocation {
  readonly path: string;
  readonly line: number;
}

export type JourneyOutcomeDestination =
  | {
      readonly kind: 'state';
      readonly stateId: string;
    }
  | {
      readonly kind: 'ambiguous';
    };

export interface JourneyActionOutcomeDeclaration {
  readonly flowId: string;
  readonly stateId: string;
  readonly actionId: string;
  /** Optional caller-supplied source location for diagnostics. */
  readonly source?: JourneyActionSourceLocation;
  /** Explicit outcome-to-destination map declared for this action. */
  readonly outcomes: Readonly<Record<string, JourneyOutcomeDestination>>;
}

export interface JourneyActionOutcomeSnapshot {
  readonly complete: boolean;
  readonly actions: readonly JourneyActionOutcomeDeclaration[];
}

export interface JourneyActionOutcomeConvergenceInput {
  readonly before: JourneyActionOutcomeSnapshot;
  readonly after: JourneyActionOutcomeSnapshot;
}

export type JourneyActionOutcomeConvergenceDiagnostic =
  | {
      readonly code: 'outcome-convergence';
      readonly flowId: string;
      readonly stateId: string;
      readonly actionId: string;
      readonly outcomes: readonly [string, string];
      readonly beforeDestinations: readonly [string, string];
      readonly afterDestination: string;
      readonly source?: JourneyActionSourceLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-snapshot';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'ambiguous-destination';
      readonly flowId: string;
      readonly stateId: string;
      readonly actionId: string;
      readonly outcome: string;
      readonly source?: JourneyActionSourceLocation;
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyActionOutcomeConvergenceResult {
  readonly validatorVersion: typeof JOURNEY_ACTION_OUTCOME_CONVERGENCE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyActionOutcomeConvergenceDiagnostic[];
}

const MAX_ACTIONS = 5_000;
const MAX_OUTCOMES_PER_ACTION = 64;
const MAX_LABEL_LENGTH = 128;
const MAX_PATH_LENGTH = 512;

interface NormalizedActionDeclaration {
  readonly flowId: string;
  readonly stateId: string;
  readonly actionId: string;
  readonly source?: JourneyActionSourceLocation;
  readonly outcomes: ReadonlyMap<string, JourneyOutcomeDestination>;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateLabel(value: unknown): string {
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
    throw new Error('invalid journey action outcome declaration');
  }
  return value;
}

function validateSource(value: unknown): JourneyActionSourceLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid journey action outcome declaration');
  }
  const source = value as JourneyActionSourceLocation;
  if (
    typeof source.path !== 'string' ||
    source.path.length === 0 ||
    source.path.length > MAX_PATH_LENGTH ||
    !/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) ||
    !Number.isSafeInteger(source.line) ||
    source.line <= 0
  ) {
    throw new Error('invalid journey action outcome declaration');
  }
  return { path: source.path, line: source.line };
}

function validateDestination(value: unknown): JourneyOutcomeDestination {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid journey action outcome declaration');
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === 'ambiguous') {
    return { kind: 'ambiguous' };
  }
  if (candidate.kind === 'state') {
    return { kind: 'state', stateId: validateLabel(candidate.stateId) };
  }
  throw new Error('invalid journey action outcome declaration');
}

function validateOutcomes(value: unknown): Map<string, JourneyOutcomeDestination> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid journey action outcome declaration');
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_OUTCOMES_PER_ACTION) {
    throw new Error('invalid or oversized input');
  }
  const map = new Map<string, JourneyOutcomeDestination>();
  for (const [outcome, destination] of entries) {
    map.set(validateLabel(outcome), validateDestination(destination));
  }
  return map;
}

function actionKey(flowId: string, stateId: string, actionId: string): string {
  return JSON.stringify([flowId, stateId, actionId]);
}

function normalizeSnapshot(
  value: JourneyActionOutcomeSnapshot,
): Map<string, NormalizedActionDeclaration> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.actions)
  ) {
    throw new Error('invalid journey action outcome snapshot');
  }
  if (value.actions.length > MAX_ACTIONS) {
    throw new Error('invalid or oversized input');
  }
  const byKey = new Map<string, NormalizedActionDeclaration>();
  for (const item of value.actions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('invalid journey action outcome declaration');
    }
    const flowId = validateLabel(item.flowId);
    const stateId = validateLabel(item.stateId);
    const actionId = validateLabel(item.actionId);
    const key = actionKey(flowId, stateId, actionId);
    if (byKey.has(key)) {
      throw new Error('invalid journey action outcome declaration');
    }
    const source = item.source === undefined ? undefined : validateSource(item.source);
    byKey.set(key, {
      flowId,
      stateId,
      actionId,
      ...(source ? { source } : {}),
      outcomes: validateOutcomes(item.outcomes),
    });
  }
  return byKey;
}

/** Compares retained actions by stable flow, state and action identity for newly merged outcomes. */
export function compareJourneyActionOutcomeConvergence(
  input: JourneyActionOutcomeConvergenceInput,
): JourneyActionOutcomeConvergenceResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  // Validate both snapshots even when incomplete so malformed inputs fail consistently.
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const baseResult = {
    validatorVersion:
      JOURNEY_ACTION_OUTCOME_CONVERGENCE_VERSION as typeof JOURNEY_ACTION_OUTCOME_CONVERGENCE_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };

  if (!input.before.complete || !input.after.complete) {
    return {
      ...baseResult,
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-snapshot',
          evidenceLevel: 'model_inferred',
        },
      ],
    };
  }

  const diagnostics: JourneyActionOutcomeConvergenceDiagnostic[] = [];
  let hasInconclusive = false;

  for (const key of [...before.keys()].sort(compareStrings)) {
    const previous = before.get(key)!;
    const current = after.get(key);
    if (!current) continue;

    const source = current.source ?? previous.source;
    const sharedOutcomes = [...previous.outcomes.keys()]
      .filter((outcome) => current.outcomes.has(outcome))
      .sort(compareStrings);

    const comparable: Array<{
      readonly outcome: string;
      readonly beforeState: string;
      readonly afterState: string;
    }> = [];

    for (const outcome of sharedOutcomes) {
      const oldDest = previous.outcomes.get(outcome)!;
      const newDest = current.outcomes.get(outcome)!;
      if (oldDest.kind === 'ambiguous' || newDest.kind === 'ambiguous') {
        hasInconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'ambiguous-destination',
          flowId: current.flowId,
          stateId: current.stateId,
          actionId: current.actionId,
          outcome,
          ...(source ? { source: { ...source } } : {}),
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      comparable.push({
        outcome,
        beforeState: oldDest.stateId,
        afterState: newDest.stateId,
      });
    }

    for (let i = 0; i < comparable.length; i++) {
      for (let j = i + 1; j < comparable.length; j++) {
        const first = comparable[i]!;
        const second = comparable[j]!;
        if (first.beforeState !== second.beforeState && first.afterState === second.afterState) {
          diagnostics.push({
            code: 'outcome-convergence',
            flowId: current.flowId,
            stateId: current.stateId,
            actionId: current.actionId,
            outcomes: [first.outcome, second.outcome],
            beforeDestinations: [first.beforeState, second.beforeState],
            afterDestination: first.afterState,
            ...(source ? { source: { ...source } } : {}),
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }
  }

  return {
    ...baseResult,
    status: hasInconclusive ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
