/** Offline comparison of declared submission outcomes and their UI response transitions. */
export const JOURNEY_SUBMIT_OUTCOME_COVERAGE_VERSION = '1.0.0';

export interface JourneySubmitOutcomeSource {
  readonly path: string;
  readonly line: number;
}

export interface JourneySubmitOutcomeAction {
  readonly flowId: string;
  readonly stateId: string;
  readonly action: string;
  readonly outcomes: readonly string[];
  readonly source?: JourneySubmitOutcomeSource;
  /** Unknown means outcome declarations depend on an unobserved dynamic condition. */
  readonly dynamicOutcomes?: 'known' | 'unknown';
}

export interface JourneySubmitOutcomeResponse {
  readonly flowId: string;
  readonly stateId: string;
  readonly action: string;
  /** `*` is reserved for an explicitly declared catch all response. */
  readonly outcome: string;
  readonly catchAll?: boolean;
  readonly source?: JourneySubmitOutcomeSource;
  /** Unknown means the response may depend on an unobserved dynamic condition. */
  readonly dynamicCondition?: 'known' | 'unknown';
}

export interface JourneySubmitOutcomeInventory {
  readonly complete: boolean;
  readonly actions: readonly JourneySubmitOutcomeAction[];
  readonly responses: readonly JourneySubmitOutcomeResponse[];
}

export interface JourneySubmitOutcomeCoverageInput {
  readonly before: JourneySubmitOutcomeInventory;
  readonly after: JourneySubmitOutcomeInventory;
}

export type JourneySubmitOutcomeCoverageDiagnostic =
  | {
      readonly code: 'unhandled-outcome';
      readonly flowId: string;
      readonly stateId: string;
      readonly action: string;
      readonly outcome: string;
      readonly source?: JourneySubmitOutcomeSource;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'removed-handler';
      readonly flowId: string;
      readonly stateId: string;
      readonly action: string;
      readonly outcome: string;
      readonly source?: JourneySubmitOutcomeSource;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface JourneySubmitOutcomeCoverageResult {
  readonly validatorVersion: typeof JOURNEY_SUBMIT_OUTCOME_COVERAGE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneySubmitOutcomeCoverageDiagnostic[];
}

const MAX_ACTIONS = 5_000;
const MAX_RESPONSES = 20_000;
const MAX_OUTCOMES = 64;
const MAX_FINDINGS = 10_000;
const MAX_LABEL_LENGTH = 128;
const MAX_PATH_LENGTH = 512;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const actionKey = (value: Pick<JourneySubmitOutcomeAction, 'flowId' | 'stateId' | 'action'>) =>
  JSON.stringify([value.flowId, value.stateId, value.action]);
const responseKey = (
  value: Pick<JourneySubmitOutcomeResponse, 'flowId' | 'stateId' | 'action' | 'outcome'>,
) => JSON.stringify([value.flowId, value.stateId, value.action, value.outcome]);

function label(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_LABEL_LENGTH ||
    value.trim() !== value ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  )
    throw new Error('invalid journey submit outcome declaration');
  return value;
}

function source(value: unknown): JourneySubmitOutcomeSource {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid journey submit outcome source');
  const item = value as JourneySubmitOutcomeSource;
  if (
    typeof item.path !== 'string' ||
    item.path.length === 0 ||
    item.path.length > MAX_PATH_LENGTH ||
    !/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(item.path) ||
    !Number.isSafeInteger(item.line) ||
    item.line <= 0
  )
    throw new Error('invalid journey submit outcome source');
  return { path: item.path, line: item.line };
}

interface NormalizedAction extends JourneySubmitOutcomeAction {
  readonly outcomes: readonly string[];
}
interface NormalizedInventory {
  readonly actions: Map<string, NormalizedAction>;
  readonly responses: Map<string, JourneySubmitOutcomeResponse>;
  readonly unresolved: boolean;
}

function readInventory(value: JourneySubmitOutcomeInventory): NormalizedInventory {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.actions) ||
    !Array.isArray(value.responses)
  )
    throw new Error('invalid journey submit outcome inventory');
  if (value.actions.length > MAX_ACTIONS || value.responses.length > MAX_RESPONSES)
    throw new Error('invalid or oversized input');
  const actions = new Map<string, NormalizedAction>();
  for (const item of value.actions) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !Array.isArray(item.outcomes) ||
      item.outcomes.length > MAX_OUTCOMES
    )
      throw new Error('invalid journey submit outcome declaration');
    if (
      item.dynamicOutcomes !== undefined &&
      item.dynamicOutcomes !== 'known' &&
      item.dynamicOutcomes !== 'unknown'
    )
      throw new Error('invalid journey submit outcome declaration');
    const normalized: NormalizedAction = {
      flowId: label(item.flowId),
      stateId: label(item.stateId),
      action: label(item.action),
      outcomes: [...new Set<string>(item.outcomes.map((outcome: unknown) => label(outcome)))].sort(
        compare,
      ),
      ...(item.source === undefined ? {} : { source: source(item.source) }),
      dynamicOutcomes: item.dynamicOutcomes ?? 'known',
    };
    const key = actionKey(normalized);
    if (actions.has(key)) throw new Error('duplicate journey submit action');
    actions.set(key, normalized);
  }

  const responses = new Map<string, JourneySubmitOutcomeResponse>();
  let unresolved = false;
  for (const item of value.responses) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      (item.catchAll !== undefined && typeof item.catchAll !== 'boolean') ||
      (item.dynamicCondition !== undefined &&
        item.dynamicCondition !== 'known' &&
        item.dynamicCondition !== 'unknown')
    )
      throw new Error('invalid journey submit response');
    const normalized: JourneySubmitOutcomeResponse = {
      flowId: label(item.flowId),
      stateId: label(item.stateId),
      action: label(item.action),
      outcome: label(item.outcome),
      ...(item.catchAll === undefined ? {} : { catchAll: item.catchAll }),
      ...(item.source === undefined ? {} : { source: source(item.source) }),
      dynamicCondition: item.dynamicCondition ?? 'known',
    };
    if ((normalized.catchAll ?? false) !== (normalized.outcome === '*'))
      throw new Error('invalid journey submit catch all response');
    const key = responseKey(normalized);
    const actionIdentity = actionKey(normalized);
    if (!actions.has(actionIdentity)) unresolved = true;
    const existing = responses.get(key);
    if (
      existing &&
      (existing.catchAll !== normalized.catchAll ||
        existing.dynamicCondition !== normalized.dynamicCondition)
    )
      throw new Error('conflicting journey submit response');
    if (!existing) responses.set(key, normalized);
  }
  return { actions, responses, unresolved };
}

function hasHandler(
  responses: Map<string, JourneySubmitOutcomeResponse>,
  action: NormalizedAction,
  outcome: string,
): boolean {
  return (
    responses.has(responseKey({ ...action, outcome })) ||
    responses.has(responseKey({ ...action, outcome: '*' }))
  );
}

function handlerSource(
  responses: Map<string, JourneySubmitOutcomeResponse>,
  action: NormalizedAction,
  outcome: string,
): JourneySubmitOutcomeSource | undefined {
  return (
    responses.get(responseKey({ ...action, outcome }))?.source ??
    responses.get(responseKey({ ...action, outcome: '*' }))?.source
  );
}

/** Compares response coverage only for submission actions retained by exact identity. */
export function compareJourneySubmitOutcomeCoverage(
  input: JourneySubmitOutcomeCoverageInput,
): JourneySubmitOutcomeCoverageResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const before = readInventory(input.before);
  const after = readInventory(input.after);
  const base = {
    validatorVersion:
      JOURNEY_SUBMIT_OUTCOME_COVERAGE_VERSION as typeof JOURNEY_SUBMIT_OUTCOME_COVERAGE_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };
  if (!input.before.complete || !input.after.complete || before.unresolved || after.unresolved) {
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    };
  }

  const diagnostics: JourneySubmitOutcomeCoverageDiagnostic[] = [];
  let inconclusive = false;
  for (const key of [...before.actions.keys()]
    .filter((item) => after.actions.has(item))
    .sort(compare)) {
    const previous = before.actions.get(key)!;
    const current = after.actions.get(key)!;
    const previousOutcomes = new Set(previous.outcomes);
    const outcomes = new Set([...previous.outcomes, ...current.outcomes]);
    const conditional =
      previous.dynamicOutcomes === 'unknown' ||
      current.dynamicOutcomes === 'unknown' ||
      [...before.responses.values(), ...after.responses.values()].some(
        (item) => actionKey(item) === key && item.dynamicCondition === 'unknown',
      );
    if (conditional) {
      inconclusive = true;
      continue;
    }
    for (const outcome of [...outcomes].sort(compare)) {
      const wasDeclared = previousOutcomes.has(outcome);
      const isDeclared = current.outcomes.includes(outcome);
      if (!isDeclared) continue;
      const wasHandled = hasHandler(before.responses, previous, outcome);
      const isHandled = hasHandler(after.responses, current, outcome);
      if (!isHandled) {
        const previousSource = handlerSource(before.responses, previous, outcome);
        if (wasDeclared && wasHandled) {
          diagnostics.push({
            code: 'removed-handler',
            flowId: current.flowId,
            stateId: current.stateId,
            action: current.action,
            outcome,
            ...(previousSource ? { source: previousSource } : {}),
            evidenceLevel: 'model_inferred',
          });
        } else {
          diagnostics.push({
            code: 'unhandled-outcome',
            flowId: current.flowId,
            stateId: current.stateId,
            action: current.action,
            outcome,
            ...(current.source ? { source: current.source } : {}),
            evidenceLevel: 'model_inferred',
          });
        }
        if (diagnostics.length > MAX_FINDINGS) {
          return {
            ...base,
            status: 'inconclusive',
            diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
          };
        }
      }
    }
  }
  if (inconclusive)
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    };
  diagnostics.sort((a, b) =>
    a.code === 'inconclusive' || b.code === 'inconclusive'
      ? 0
      : compare(a.flowId, b.flowId) ||
        compare(a.stateId, b.stateId) ||
        compare(a.action, b.action) ||
        compare(a.outcome, b.outcome) ||
        compare(a.code, b.code),
  );
  return { ...base, status: 'complete', diagnostics };
}
