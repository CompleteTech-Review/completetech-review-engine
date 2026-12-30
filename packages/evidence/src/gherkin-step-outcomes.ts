import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceTargetKind,
} from './requirement-trace-links.js';

export const GHERKIN_STEP_OUTCOMES_VERSION = '1.0.0';

export type GherkinSourceKeyword = 'given' | 'when' | 'then' | 'and' | 'but' | 'star';
export type GherkinResolvedKeyword = 'given' | 'when' | 'then' | 'unknown';

export type GherkinScenarioOutcomeStatus = 'has_outcome' | 'no_outcome' | 'inconclusive';

export type GherkinInconclusiveReason =
  | 'incomplete_parse'
  | 'unknown_dialect'
  | 'dynamic_expansion'
  | 'unresolved_step_keyword'
  | 'ambiguous_link'
  | 'incomplete_inventory';

export interface GherkinScenarioStep {
  readonly line: number;
  readonly keyword: GherkinSourceKeyword;
  readonly resolvedKeyword: GherkinResolvedKeyword;
}

export interface GherkinOutcomeScenario {
  /** Stable caller-normalized scenario identity independent of title or line edits. */
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly references: readonly RequirementTraceReference[];
  readonly steps: readonly GherkinScenarioStep[];
  readonly dynamicExpansion?: boolean;
  readonly parseComplete?: boolean;
  readonly dialectKnown?: boolean;
}

export interface GherkinStepOutcomesRevisionInput {
  readonly scenarios: readonly GherkinOutcomeScenario[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  readonly parseComplete: boolean;
  readonly dialectKnown: boolean;
}

export interface GherkinScenarioLocation {
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
}

export interface GherkinRetainedOutcomeReference {
  readonly scenarioId: string;
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly source?: string;
  readonly previousLocation: GherkinScenarioLocation;
  readonly headLocation: GherkinScenarioLocation;
  readonly previousOutcomeStepCount: number;
  readonly headOutcomeStepCount: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinOutcomeLoss {
  readonly scenarioId: string;
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly source?: string;
  readonly reason: 'all-outcome-steps-lost';
  readonly previousLocation: GherkinScenarioLocation;
  readonly headLocation: GherkinScenarioLocation;
  readonly previousOutcomeStepCount: number;
  readonly headOutcomeStepCount: number;
  readonly requirementHasOtherOutcome: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinInconclusiveOutcome {
  readonly scenarioId: string;
  readonly kind?: RequirementTraceTargetKind;
  readonly identifier?: string;
  readonly reason: GherkinInconclusiveReason;
  readonly stage: 'previous' | 'head';
  readonly location: GherkinScenarioLocation;
}

export interface GherkinStepOutcomesRevisionSummary {
  readonly scenarioStatuses: readonly {
    readonly id: string;
    readonly path: string;
    readonly line: number;
    readonly name: string;
    readonly status: GherkinScenarioOutcomeStatus;
    readonly outcomeStepCount: number;
    readonly unresolvedStepCount: number;
    readonly reasons: readonly GherkinInconclusiveReason[];
  }[];
  readonly correlation: ReturnType<typeof correlateRequirementTraceLinks>;
}

export interface GherkinStepOutcomesComparison {
  readonly version: typeof GHERKIN_STEP_OUTCOMES_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly representsTestExecution: false;
  readonly previous: GherkinStepOutcomesRevisionSummary;
  readonly head: GherkinStepOutcomesRevisionSummary;
  readonly retainedWithOutcome: readonly GherkinRetainedOutcomeReference[];
  readonly losses: readonly GherkinOutcomeLoss[];
  readonly inconclusive: readonly GherkinInconclusiveOutcome[];
}

const LIMIT = 10000;
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: { readonly kind: RequirementTraceTargetKind; readonly identifier: string }) =>
  JSON.stringify([ref.kind, ref.identifier]);
const locationJoinKey = (loc: {
  readonly path: string;
  readonly line: number;
  readonly name: string;
}) => JSON.stringify([loc.path, loc.line, loc.name]);
const targetIdentity = (target: AuthorizedRequirementTraceTarget) =>
  JSON.stringify([target.kind, target.identifier, target.source ?? null]);

function isSourceKeyword(value: unknown): value is GherkinSourceKeyword {
  return (
    value === 'given' ||
    value === 'when' ||
    value === 'then' ||
    value === 'and' ||
    value === 'but' ||
    value === 'star'
  );
}

function isResolvedKeyword(value: unknown): value is GherkinResolvedKeyword {
  return value === 'given' || value === 'when' || value === 'then' || value === 'unknown';
}

function isPrimaryKeyword(keyword: GherkinSourceKeyword): keyword is 'given' | 'when' | 'then' {
  return keyword === 'given' || keyword === 'when' || keyword === 'then';
}

function classifyScenario(
  scenario: GherkinOutcomeScenario,
  revision: GherkinStepOutcomesRevisionInput,
) {
  const reasons: GherkinInconclusiveReason[] = [];
  if (!revision.parseComplete || scenario.parseComplete === false) {
    reasons.push('incomplete_parse');
  }
  if (!revision.dialectKnown || scenario.dialectKnown === false) {
    reasons.push('unknown_dialect');
  }
  if (scenario.dynamicExpansion === true) {
    reasons.push('dynamic_expansion');
  }

  let outcomeStepCount = 0;
  let unresolvedStepCount = 0;
  for (const step of scenario.steps) {
    if (
      !step ||
      typeof step !== 'object' ||
      !Number.isSafeInteger(step.line) ||
      step.line < 1 ||
      !isSourceKeyword(step.keyword) ||
      !isResolvedKeyword(step.resolvedKeyword)
    ) {
      throw new Error('Invalid gherkin step outcome input');
    }
    if (isPrimaryKeyword(step.keyword) && step.resolvedKeyword !== step.keyword) {
      throw new Error('Invalid gherkin step outcome input');
    }
    if (step.resolvedKeyword === 'then') {
      outcomeStepCount += 1;
    } else if (step.resolvedKeyword === 'unknown') {
      unresolvedStepCount += 1;
    }
  }

  if (reasons.length > 0) {
    return { status: 'inconclusive' as const, outcomeStepCount, unresolvedStepCount, reasons };
  }
  if (outcomeStepCount > 0) {
    return { status: 'has_outcome' as const, outcomeStepCount, unresolvedStepCount, reasons };
  }
  if (unresolvedStepCount > 0) {
    reasons.push('unresolved_step_keyword');
    return { status: 'inconclusive' as const, outcomeStepCount, unresolvedStepCount, reasons };
  }
  return { status: 'no_outcome' as const, outcomeStepCount, unresolvedStepCount, reasons };
}

interface AnalyzedRevision {
  readonly summary: GherkinStepOutcomesRevisionSummary;
  readonly byId: Map<
    string,
    {
      readonly location: GherkinScenarioLocation;
      readonly status: GherkinScenarioOutcomeStatus;
      readonly outcomeStepCount: number;
      readonly unresolvedStepCount: number;
      readonly reasons: readonly GherkinInconclusiveReason[];
    }
  >;
  readonly resolvedByScenarioId: Map<
    string,
    Map<
      string,
      {
        readonly kind: RequirementTraceTargetKind;
        readonly identifier: string;
        readonly source?: string;
      }
    >
  >;
  readonly ambiguousByScenarioId: Map<
    string,
    Map<string, { readonly kind: RequirementTraceTargetKind; readonly identifier: string }>
  >;
}

function analyzeRevision(input: GherkinStepOutcomesRevisionInput): AnalyzedRevision {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.scenarios) ||
    !Array.isArray(input.authorizedTargets) ||
    input.scenarios.length > LIMIT ||
    input.authorizedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean' ||
    typeof input.parseComplete !== 'boolean' ||
    typeof input.dialectKnown !== 'boolean'
  ) {
    throw new Error('Invalid gherkin step outcome input');
  }

  let stepCount = 0;
  const byId = new Map<
    string,
    {
      readonly location: GherkinScenarioLocation;
      readonly status: GherkinScenarioOutcomeStatus;
      readonly outcomeStepCount: number;
      readonly unresolvedStepCount: number;
      readonly reasons: readonly GherkinInconclusiveReason[];
    }
  >();
  const idByLocation = new Map<string, string>();
  const correlationScenarios = [];

  for (const scenario of input.scenarios) {
    if (
      !scenario ||
      typeof scenario !== 'object' ||
      !text(scenario.id, 256) ||
      !pathValid(scenario.path) ||
      !Number.isSafeInteger(scenario.line) ||
      scenario.line < 1 ||
      !text(scenario.name, 256) ||
      !Array.isArray(scenario.references) ||
      !Array.isArray(scenario.steps) ||
      (scenario.dynamicExpansion !== undefined && typeof scenario.dynamicExpansion !== 'boolean') ||
      (scenario.parseComplete !== undefined && typeof scenario.parseComplete !== 'boolean') ||
      (scenario.dialectKnown !== undefined && typeof scenario.dialectKnown !== 'boolean') ||
      (stepCount += scenario.steps.length) > LIMIT
    ) {
      throw new Error('Invalid gherkin step outcome input');
    }

    const joinKey = locationJoinKey(scenario);
    if (byId.has(scenario.id) || idByLocation.has(joinKey)) {
      throw new Error('Invalid gherkin step outcome input');
    }
    const classification = classifyScenario(scenario, input);
    const location: GherkinScenarioLocation = {
      id: scenario.id,
      path: scenario.path,
      line: scenario.line,
      name: scenario.name,
    };
    byId.set(scenario.id, { location, ...classification });
    idByLocation.set(joinKey, scenario.id);
    correlationScenarios.push({
      path: scenario.path,
      line: scenario.line,
      name: scenario.name,
      references: scenario.references,
    });
  }

  const correlation = correlateRequirementTraceLinks({
    scenarios: correlationScenarios,
    linkedTargets: input.authorizedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  // Track unique authorized target source per (kind, identifier) for safe cross-revision matching.
  const targetsByRef = new Map<string, Map<string, AuthorizedRequirementTraceTarget>>();
  for (const target of input.authorizedTargets) {
    const key = refKey(target);
    const matches = targetsByRef.get(key) ?? new Map();
    matches.set(targetIdentity(target), {
      kind: target.kind,
      identifier: target.identifier,
      ...(target.source === undefined ? {} : { source: target.source }),
    });
    targetsByRef.set(key, matches);
  }
  const uniqueTargetByRef = new Map<string, AuthorizedRequirementTraceTarget>();
  for (const [key, matches] of targetsByRef) {
    if (matches.size === 1) {
      const [only] = matches.values();
      if (only) uniqueTargetByRef.set(key, only);
    }
  }

  const resolvedByScenarioId = new Map<
    string,
    Map<
      string,
      {
        readonly kind: RequirementTraceTargetKind;
        readonly identifier: string;
        readonly source?: string;
      }
    >
  >();
  for (const row of correlation.resolved) {
    const scenarioId = idByLocation.get(
      locationJoinKey({ path: row.path, line: row.line, name: row.scenario }),
    );
    if (!scenarioId) continue;
    const key = refKey(row);
    const authorized = uniqueTargetByRef.get(key);
    if (!authorized) continue;
    const refs = resolvedByScenarioId.get(scenarioId) ?? new Map();
    refs.set(key, {
      kind: row.kind,
      identifier: row.identifier,
      ...(authorized.source === undefined ? {} : { source: authorized.source }),
    });
    resolvedByScenarioId.set(scenarioId, refs);
  }

  const ambiguousByScenarioId = new Map<
    string,
    Map<string, { readonly kind: RequirementTraceTargetKind; readonly identifier: string }>
  >();
  for (const row of correlation.ambiguous) {
    const scenarioId = idByLocation.get(
      locationJoinKey({ path: row.path, line: row.line, name: row.scenario }),
    );
    if (!scenarioId) continue;
    const refs = ambiguousByScenarioId.get(scenarioId) ?? new Map();
    refs.set(refKey(row), { kind: row.kind, identifier: row.identifier });
    ambiguousByScenarioId.set(scenarioId, refs);
  }

  const scenarioStatuses = [...byId.values()]
    .map((entry) => ({
      id: entry.location.id,
      path: entry.location.path,
      line: entry.location.line,
      name: entry.location.name,
      status: entry.status,
      outcomeStepCount: entry.outcomeStepCount,
      unresolvedStepCount: entry.unresolvedStepCount,
      reasons: [...entry.reasons].sort(compare),
    }))
    .sort((a, b) => compare(a.id, b.id));

  return {
    summary: { scenarioStatuses, correlation },
    byId,
    resolvedByScenarioId,
    ambiguousByScenarioId,
  };
}

/**
 * Compares caller-normalized Gherkin scenario step outcomes across two revisions
 * and joins only uniquely authorized requirement references via
 * `correlateRequirementTraceLinks`.
 *
 * The caller must authenticate and authorize target sets, resolve inherited step
 * keywords (And/But/*), and bind both revisions to their respective snapshots.
 * Scenario text and step keywords are static specification evidence
 * (`model_inferred`) and never represent test execution.
 */
export function compareGherkinStepOutcomes(input: {
  readonly previous: GherkinStepOutcomesRevisionInput;
  readonly head: GherkinStepOutcomesRevisionInput;
}): GherkinStepOutcomesComparison {
  if (!input || typeof input !== 'object' || !input.previous || !input.head) {
    throw new Error('Invalid gherkin step outcome input');
  }

  const previous = analyzeRevision(input.previous);
  const head = analyzeRevision(input.head);

  // Track which uniquely authorized requirements still have at least one scenario
  // with a confirmed outcome in head (distinguishes surviving alternative scenarios).
  const headRequirementsWithOutcome = new Set<string>();
  for (const [scenarioId, refs] of head.resolvedByScenarioId) {
    const scenario = head.byId.get(scenarioId);
    if (scenario?.status !== 'has_outcome') continue;
    for (const ref of refs.values()) {
      headRequirementsWithOutcome.add(targetIdentity(ref));
    }
  }

  const retainedWithOutcome: GherkinRetainedOutcomeReference[] = [];
  const losses: GherkinOutcomeLoss[] = [];
  const inconclusive: GherkinInconclusiveOutcome[] = [];
  const seenInconclusive = new Set<string>();

  const pushInconclusive = (entry: GherkinInconclusiveOutcome) => {
    const key = JSON.stringify([
      entry.stage,
      entry.scenarioId,
      entry.kind ?? null,
      entry.identifier ?? null,
      entry.reason,
    ]);
    if (seenInconclusive.has(key)) return;
    seenInconclusive.add(key);
    inconclusive.push(entry);
  };

  for (const [scenarioId, previousScenario] of previous.byId) {
    const headScenario = head.byId.get(scenarioId);
    if (!headScenario) continue;

    for (const reason of previousScenario.reasons) {
      pushInconclusive({
        scenarioId,
        reason,
        stage: 'previous',
        location: previousScenario.location,
      });
    }
    for (const reason of headScenario.reasons) {
      pushInconclusive({
        scenarioId,
        reason,
        stage: 'head',
        location: headScenario.location,
      });
    }

    const previousAmbiguous = previous.ambiguousByScenarioId.get(scenarioId);
    if (previousAmbiguous) {
      for (const ref of previousAmbiguous.values()) {
        pushInconclusive({
          scenarioId,
          kind: ref.kind,
          identifier: ref.identifier,
          reason: 'ambiguous_link',
          stage: 'previous',
          location: previousScenario.location,
        });
      }
    }
    const headAmbiguous = head.ambiguousByScenarioId.get(scenarioId);
    if (headAmbiguous) {
      for (const ref of headAmbiguous.values()) {
        pushInconclusive({
          scenarioId,
          kind: ref.kind,
          identifier: ref.identifier,
          reason: 'ambiguous_link',
          stage: 'head',
          location: headScenario.location,
        });
      }
    }

    const previousRefs = previous.resolvedByScenarioId.get(scenarioId);
    const headRefs = head.resolvedByScenarioId.get(scenarioId);
    if (!previousRefs || !headRefs) continue;

    for (const [key, previousRef] of previousRefs) {
      const headRef = headRefs.get(key);
      if (!headRef) continue;
      if (previousRef.source !== headRef.source) continue;

      if (previousScenario.status === 'inconclusive' || headScenario.status === 'inconclusive') {
        continue;
      }

      if (headScenario.status === 'has_outcome') {
        retainedWithOutcome.push({
          scenarioId,
          kind: previousRef.kind,
          identifier: previousRef.identifier,
          ...(previousRef.source === undefined ? {} : { source: previousRef.source }),
          previousLocation: previousScenario.location,
          headLocation: headScenario.location,
          previousOutcomeStepCount: previousScenario.outcomeStepCount,
          headOutcomeStepCount: headScenario.outcomeStepCount,
          evidenceLevel: 'model_inferred',
        });
      } else if (
        previousScenario.status === 'has_outcome' &&
        headScenario.status === 'no_outcome'
      ) {
        losses.push({
          scenarioId,
          kind: previousRef.kind,
          identifier: previousRef.identifier,
          ...(previousRef.source === undefined ? {} : { source: previousRef.source }),
          reason: 'all-outcome-steps-lost',
          previousLocation: previousScenario.location,
          headLocation: headScenario.location,
          previousOutcomeStepCount: previousScenario.outcomeStepCount,
          headOutcomeStepCount: headScenario.outcomeStepCount,
          requirementHasOtherOutcome: headRequirementsWithOutcome.has(targetIdentity(previousRef)),
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  for (const stage of ['previous', 'head'] as const) {
    const revInput = input[stage];
    const revAnalyzed = stage === 'previous' ? previous : head;
    if (!revInput.inventoryComplete) {
      for (const row of revAnalyzed.summary.correlation.missing) {
        if (row.status !== 'unknown') continue;
        const scenario = revInput.scenarios.find(
          (item) => item.path === row.path && item.line === row.line && item.name === row.scenario,
        );
        if (!scenario) continue;
        const analyzedScenario = revAnalyzed.byId.get(scenario.id);
        if (!analyzedScenario) continue;
        pushInconclusive({
          scenarioId: scenario.id,
          kind: row.kind,
          identifier: row.identifier,
          reason: 'incomplete_inventory',
          stage,
          location: analyzedScenario.location,
        });
      }
    }
  }

  const sortOutcomeRef = (
    a: { scenarioId: string; kind: string; identifier: string; source?: string },
    b: typeof a,
  ) =>
    compare(a.scenarioId, b.scenarioId) ||
    compare(a.kind, b.kind) ||
    compare(a.identifier, b.identifier) ||
    compare(a.source ?? '', b.source ?? '');

  retainedWithOutcome.sort(sortOutcomeRef);
  losses.sort(sortOutcomeRef);
  inconclusive.sort(
    (a, b) =>
      compare(a.stage, b.stage) ||
      compare(a.scenarioId, b.scenarioId) ||
      compare(a.kind ?? '', b.kind ?? '') ||
      compare(a.identifier ?? '', b.identifier ?? '') ||
      compare(a.reason, b.reason),
  );

  return {
    version: GHERKIN_STEP_OUTCOMES_VERSION,
    evidenceLevel: 'model_inferred',
    representsTestExecution: false,
    previous: previous.summary,
    head: head.summary,
    retainedWithOutcome,
    losses,
    inconclusive,
  };
}
