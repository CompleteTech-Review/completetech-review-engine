import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceTargetKind,
} from './requirement-trace-links.js';

export const GHERKIN_STEP_ORDER_DELTA_VERSION = '1.0.0';

export const GHERKIN_STEP_ORDER_DELTA_LIMITS = {
  maxScenarios: 1000,
  maxTargets: 1000,
  maxStepsPerScenario: 500,
  maxTotalSteps: 10000,
  maxTotalReferences: 10000,
  maxOutputInversions: 1000,
  maxOutputUnassessed: 1000,
} as const;

export type GherkinOrderSourceKeyword = 'given' | 'when' | 'then' | 'and' | 'but' | 'star';
export type GherkinOrderResolvedKeyword = 'given' | 'when' | 'then' | 'unknown';

export type GherkinStepOrderUnassessedReason =
  | 'ambiguous_scenario_match'
  | 'ambiguous_step_match'
  | 'partial_step_inventory'
  | 'incomplete_parse'
  | 'ambiguous_link'
  | 'incomplete_inventory';

export interface GherkinOrderedStep {
  /** Caller-supplied stable step identity independent of line edits. */
  readonly id: string;
  readonly line: number;
  readonly keyword?: GherkinOrderSourceKeyword;
  readonly resolvedKeyword?: GherkinOrderResolvedKeyword;
}

export interface GherkinOrderedScenario {
  /** Caller-supplied stable scenario identity independent of title or line edits. */
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly references: readonly RequirementTraceReference[];
  readonly steps: readonly GherkinOrderedStep[];
  /** Whether this scenario's step inventory is complete (defaults to true). */
  readonly stepInventoryComplete?: boolean;
  /** Whether this scenario parsed completely (defaults to true). */
  readonly parseComplete?: boolean;
}

export interface GherkinStepOrderRevisionInput {
  readonly scenarios: readonly GherkinOrderedScenario[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  readonly parseComplete?: boolean;
}

export interface GherkinOrderScenarioLocation {
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
}

export interface GherkinOrderRequirementRef {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly source?: string;
}

export interface GherkinStepOrderInversion {
  readonly scenarioId: string;
  readonly earlierStepId: string;
  readonly laterStepId: string;
  readonly beforeLines: {
    readonly earlierStep: number;
    readonly laterStep: number;
  };
  readonly afterLines: {
    readonly earlierStep: number;
    readonly laterStep: number;
  };
  readonly previousLocation: GherkinOrderScenarioLocation;
  readonly headLocation: GherkinOrderScenarioLocation;
  readonly affectedRequirements: readonly GherkinOrderRequirementRef[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinStepOrderUnassessed {
  readonly scenarioId: string;
  readonly reason: GherkinStepOrderUnassessedReason;
  readonly stage: 'previous' | 'head';
  readonly location: GherkinOrderScenarioLocation;
  readonly stepId?: string;
  readonly kind?: RequirementTraceTargetKind;
  readonly identifier?: string;
}

export interface GherkinStepOrderDeltaResult {
  readonly version: typeof GHERKIN_STEP_ORDER_DELTA_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly representsTestExecution: false;
  readonly assessedScenarioIds: readonly string[];
  readonly inversions: readonly GherkinStepOrderInversion[];
  readonly unassessed: readonly GherkinStepOrderUnassessed[];
  readonly totalInversions: number;
  readonly totalUnassessed: number;
  readonly truncated: boolean;
}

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

function isSourceKeyword(value: unknown): value is GherkinOrderSourceKeyword {
  return (
    value === 'given' ||
    value === 'when' ||
    value === 'then' ||
    value === 'and' ||
    value === 'but' ||
    value === 'star'
  );
}

function isResolvedKeyword(value: unknown): value is GherkinOrderResolvedKeyword {
  return value === 'given' || value === 'when' || value === 'then' || value === 'unknown';
}

function isPrimaryKeyword(
  keyword: GherkinOrderSourceKeyword,
): keyword is 'given' | 'when' | 'then' {
  return keyword === 'given' || keyword === 'when' || keyword === 'then';
}

interface AnalyzedScenario {
  readonly location: GherkinOrderScenarioLocation;
  readonly orderedSteps: readonly { readonly id: string; readonly line: number }[];
  readonly stepIndexById: Map<string, { readonly index: number; readonly line: number }>;
  readonly reasons: readonly GherkinStepOrderUnassessedReason[];
  readonly duplicateStepIds: readonly string[];
}

interface AnalyzedRevision {
  readonly byId: Map<string, AnalyzedScenario>;
  readonly ambiguousIdEntries: readonly {
    readonly scenarioId: string;
    readonly location: GherkinOrderScenarioLocation;
  }[];
  readonly ambiguousLocationIds: Set<string>;
  readonly resolvedByScenarioId: Map<string, Map<string, GherkinOrderRequirementRef>>;
  readonly ambiguousByScenarioId: Map<
    string,
    Map<string, { readonly kind: RequirementTraceTargetKind; readonly identifier: string }>
  >;
  readonly incompleteInventoryRefEntries: readonly {
    readonly scenarioId: string;
    readonly location: GherkinOrderScenarioLocation;
    readonly kind: RequirementTraceTargetKind;
    readonly identifier: string;
  }[];
}

function validateStep(step: GherkinOrderedStep): void {
  if (
    !step ||
    typeof step !== 'object' ||
    !text(step.id, 256) ||
    !Number.isSafeInteger(step.line) ||
    step.line < 1 ||
    (step.keyword !== undefined && !isSourceKeyword(step.keyword)) ||
    (step.resolvedKeyword !== undefined && !isResolvedKeyword(step.resolvedKeyword))
  ) {
    throw new Error('Invalid gherkin step order delta input');
  }
  if (
    step.keyword !== undefined &&
    step.resolvedKeyword !== undefined &&
    isPrimaryKeyword(step.keyword) &&
    step.resolvedKeyword !== step.keyword
  ) {
    throw new Error('Invalid gherkin step order delta input');
  }
}

function analyzeRevision(input: GherkinStepOrderRevisionInput): AnalyzedRevision {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.scenarios) ||
    !Array.isArray(input.authorizedTargets) ||
    input.scenarios.length > GHERKIN_STEP_ORDER_DELTA_LIMITS.maxScenarios ||
    input.authorizedTargets.length > GHERKIN_STEP_ORDER_DELTA_LIMITS.maxTargets ||
    typeof input.inventoryComplete !== 'boolean' ||
    (input.parseComplete !== undefined && typeof input.parseComplete !== 'boolean')
  ) {
    throw new Error('Invalid gherkin step order delta input');
  }

  let totalSteps = 0;
  let totalReferences = 0;
  const idCounts = new Map<string, number>();
  const locationCounts = new Map<string, number>();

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
      (scenario.stepInventoryComplete !== undefined &&
        typeof scenario.stepInventoryComplete !== 'boolean') ||
      (scenario.parseComplete !== undefined && typeof scenario.parseComplete !== 'boolean') ||
      scenario.steps.length > GHERKIN_STEP_ORDER_DELTA_LIMITS.maxStepsPerScenario ||
      (totalSteps += scenario.steps.length) > GHERKIN_STEP_ORDER_DELTA_LIMITS.maxTotalSteps ||
      (totalReferences += scenario.references.length) >
        GHERKIN_STEP_ORDER_DELTA_LIMITS.maxTotalReferences
    ) {
      throw new Error('Invalid gherkin step order delta input');
    }
    for (const step of scenario.steps) {
      validateStep(step);
    }

    idCounts.set(scenario.id, (idCounts.get(scenario.id) ?? 0) + 1);
    const locKey = locationJoinKey(scenario);
    locationCounts.set(locKey, (locationCounts.get(locKey) ?? 0) + 1);
  }

  const byId = new Map<string, AnalyzedScenario>();
  const ambiguousIdEntries: {
    readonly scenarioId: string;
    readonly location: GherkinOrderScenarioLocation;
  }[] = [];
  const ambiguousLocationIds = new Set<string>();
  const idByUniqueLocation = new Map<string, string>();
  const correlationScenarios = [];

  for (const scenario of input.scenarios) {
    const location: GherkinOrderScenarioLocation = {
      id: scenario.id,
      path: scenario.path,
      line: scenario.line,
      name: scenario.name,
    };
    const isDuplicateId = (idCounts.get(scenario.id) ?? 0) > 1;
    const locKey = locationJoinKey(scenario);
    const isDuplicateLocation = (locationCounts.get(locKey) ?? 0) > 1;

    if (isDuplicateId) {
      ambiguousIdEntries.push({ scenarioId: scenario.id, location });
      continue;
    }

    if (isDuplicateLocation) {
      ambiguousLocationIds.add(scenario.id);
    } else {
      idByUniqueLocation.set(locKey, scenario.id);
      correlationScenarios.push({
        path: scenario.path,
        line: scenario.line,
        name: scenario.name,
        references: scenario.references,
      });
    }

    const stepIdCounts = new Map<string, number>();
    for (const step of scenario.steps) {
      stepIdCounts.set(step.id, (stepIdCounts.get(step.id) ?? 0) + 1);
    }
    const duplicateStepIds = [...stepIdCounts.entries()]
      .filter(([, count]) => count > 1)
      .map(([id]) => id)
      .sort(compare);

    const reasons: GherkinStepOrderUnassessedReason[] = [];
    if (isDuplicateLocation) {
      reasons.push('ambiguous_scenario_match');
    }
    if (duplicateStepIds.length > 0) {
      reasons.push('ambiguous_step_match');
    }
    if (scenario.stepInventoryComplete === false) {
      reasons.push('partial_step_inventory');
    }
    if (input.parseComplete === false || scenario.parseComplete === false) {
      reasons.push('incomplete_parse');
    }

    const orderedSteps = [...scenario.steps]
      .map((step) => ({ id: step.id, line: step.line }))
      .sort((a, b) => a.line - b.line || compare(a.id, b.id));
    const stepIndexById = new Map<string, { readonly index: number; readonly line: number }>();
    if (duplicateStepIds.length === 0) {
      for (let index = 0; index < orderedSteps.length; index += 1) {
        const entry = orderedSteps[index]!;
        stepIndexById.set(entry.id, { index, line: entry.line });
      }
    }

    byId.set(scenario.id, {
      location,
      orderedSteps,
      stepIndexById,
      reasons,
      duplicateStepIds,
    });
  }

  let correlation: ReturnType<typeof correlateRequirementTraceLinks>;
  try {
    correlation = correlateRequirementTraceLinks({
      scenarios: correlationScenarios,
      linkedTargets: input.authorizedTargets,
      inventoryComplete: input.inventoryComplete,
    });
  } catch {
    throw new Error('Invalid gherkin step order delta input');
  }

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

  const resolvedByScenarioId = new Map<string, Map<string, GherkinOrderRequirementRef>>();
  for (const row of correlation.resolved) {
    const scenarioId = idByUniqueLocation.get(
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
    const scenarioId = idByUniqueLocation.get(
      locationJoinKey({ path: row.path, line: row.line, name: row.scenario }),
    );
    if (!scenarioId) continue;
    const refs = ambiguousByScenarioId.get(scenarioId) ?? new Map();
    refs.set(refKey(row), { kind: row.kind, identifier: row.identifier });
    ambiguousByScenarioId.set(scenarioId, refs);
  }

  const incompleteInventoryRefEntries: {
    readonly scenarioId: string;
    readonly location: GherkinOrderScenarioLocation;
    readonly kind: RequirementTraceTargetKind;
    readonly identifier: string;
  }[] = [];
  if (!input.inventoryComplete) {
    for (const scenario of correlationScenarios) {
      const scenarioId = idByUniqueLocation.get(locationJoinKey(scenario));
      if (!scenarioId) continue;
      const analyzedScenario = byId.get(scenarioId);
      if (!analyzedScenario) continue;
      for (const ref of scenario.references) {
        incompleteInventoryRefEntries.push({
          scenarioId,
          location: analyzedScenario.location,
          kind: ref.kind,
          identifier: ref.identifier,
        });
      }
    }
  }

  return {
    byId,
    ambiguousIdEntries,
    ambiguousLocationIds,
    resolvedByScenarioId,
    ambiguousByScenarioId,
    incompleteInventoryRefEntries,
  };
}

/**
 * Compares ordered steps of retained requirement-linked Gherkin scenarios
 * across two caller-supplied revisions (`previous` and `head`).
 *
 * Scenarios and steps are matched strictly by caller-supplied stable
 * identities. Requirement references are authorized exclusively through
 * `correlateRequirementTraceLinks`. This module never parses feature files,
 * judges step semantics, or implies test execution (`model_inferred`).
 */
export function compareGherkinStepOrderDelta(input: {
  readonly previous: GherkinStepOrderRevisionInput;
  readonly head: GherkinStepOrderRevisionInput;
}): GherkinStepOrderDeltaResult {
  if (!input || typeof input !== 'object' || !input.previous || !input.head) {
    throw new Error('Invalid gherkin step order delta input');
  }

  const previous = analyzeRevision(input.previous);
  const head = analyzeRevision(input.head);

  const allUnassessed: GherkinStepOrderUnassessed[] = [];
  const seenUnassessed = new Set<string>();
  const pushUnassessed = (entry: GherkinStepOrderUnassessed) => {
    const key = JSON.stringify([
      entry.stage,
      entry.scenarioId,
      entry.reason,
      entry.stepId ?? null,
      entry.kind ?? null,
      entry.identifier ?? null,
      entry.location.path,
      entry.location.line,
      entry.location.name,
    ]);
    if (seenUnassessed.has(key)) return;
    seenUnassessed.add(key);
    allUnassessed.push(entry);
  };

  for (const entry of previous.ambiguousIdEntries) {
    pushUnassessed({
      scenarioId: entry.scenarioId,
      reason: 'ambiguous_scenario_match',
      stage: 'previous',
      location: entry.location,
    });
  }
  for (const entry of head.ambiguousIdEntries) {
    pushUnassessed({
      scenarioId: entry.scenarioId,
      reason: 'ambiguous_scenario_match',
      stage: 'head',
      location: entry.location,
    });
  }

  for (const [stage, analyzed] of [['previous', previous] as const, ['head', head] as const]) {
    for (const [scenarioId, scenario] of analyzed.byId) {
      for (const reason of scenario.reasons) {
        if (reason === 'ambiguous_step_match') {
          for (const stepId of scenario.duplicateStepIds) {
            pushUnassessed({
              scenarioId,
              reason,
              stage,
              location: scenario.location,
              stepId,
            });
          }
        } else {
          pushUnassessed({
            scenarioId,
            reason,
            stage,
            location: scenario.location,
          });
        }
      }
      const ambiguousRefs = analyzed.ambiguousByScenarioId.get(scenarioId);
      if (ambiguousRefs) {
        for (const ref of ambiguousRefs.values()) {
          pushUnassessed({
            scenarioId,
            reason: 'ambiguous_link',
            stage,
            location: scenario.location,
            kind: ref.kind,
            identifier: ref.identifier,
          });
        }
      }
    }
    for (const row of analyzed.incompleteInventoryRefEntries) {
      pushUnassessed({
        scenarioId: row.scenarioId,
        reason: 'incomplete_inventory',
        stage,
        location: row.location,
        kind: row.kind,
        identifier: row.identifier,
      });
    }
  }

  const assessedScenarioIds: string[] = [];
  const inversions: GherkinStepOrderInversion[] = [];
  let totalInversions = 0;
  const incompleteInventoryScenarioIds = new Set(
    [...previous.incompleteInventoryRefEntries, ...head.incompleteInventoryRefEntries].map(
      (row) => row.scenarioId,
    ),
  );

  const sharedScenarioIds = [...previous.byId.keys()]
    .filter((id) => head.byId.has(id))
    .sort(compare);

  for (const scenarioId of sharedScenarioIds) {
    const prevScenario = previous.byId.get(scenarioId)!;
    const headScenario = head.byId.get(scenarioId)!;

    if (prevScenario.reasons.length > 0 || headScenario.reasons.length > 0) {
      continue;
    }

    const prevAmbiguous = previous.ambiguousByScenarioId.get(scenarioId);
    const headAmbiguous = head.ambiguousByScenarioId.get(scenarioId);
    const prevRefs = previous.resolvedByScenarioId.get(scenarioId);
    const headRefs = head.resolvedByScenarioId.get(scenarioId);

    const affectedRequirements: GherkinOrderRequirementRef[] = [];
    if (prevRefs && headRefs) {
      for (const [key, prevRef] of prevRefs) {
        const headRef = headRefs.get(key);
        if (!headRef || prevRef.source !== headRef.source) continue;
        affectedRequirements.push(prevRef);
      }
    }
    affectedRequirements.sort(
      (a, b) =>
        compare(a.kind, b.kind) ||
        compare(a.identifier, b.identifier) ||
        compare(a.source ?? '', b.source ?? ''),
    );

    if (
      prevAmbiguous?.size ||
      headAmbiguous?.size ||
      incompleteInventoryScenarioIds.has(scenarioId)
    ) {
      continue;
    }

    assessedScenarioIds.push(scenarioId);

    if (affectedRequirements.length === 0) {
      continue;
    }

    const commonSteps: {
      readonly id: string;
      readonly prevIndex: number;
      readonly prevLine: number;
      readonly headIndex: number;
      readonly headLine: number;
    }[] = [];
    for (const [stepId, prevStep] of prevScenario.stepIndexById) {
      const headStep = headScenario.stepIndexById.get(stepId);
      if (!headStep) continue;
      commonSteps.push({
        id: stepId,
        prevIndex: prevStep.index,
        prevLine: prevStep.line,
        headIndex: headStep.index,
        headLine: headStep.line,
      });
    }
    commonSteps.sort((a, b) => compare(a.id, b.id));

    for (let i = 0; i < commonSteps.length; i += 1) {
      const first = commonSteps[i]!;
      for (let j = i + 1; j < commonSteps.length; j += 1) {
        const second = commonSteps[j]!;
        let earlier: typeof first;
        let later: typeof second;
        if (first.prevIndex < second.prevIndex && first.headIndex > second.headIndex) {
          earlier = first;
          later = second;
        } else if (second.prevIndex < first.prevIndex && second.headIndex > first.headIndex) {
          earlier = second;
          later = first;
        } else {
          continue;
        }

        totalInversions += 1;
        if (inversions.length < GHERKIN_STEP_ORDER_DELTA_LIMITS.maxOutputInversions) {
          inversions.push({
            scenarioId,
            earlierStepId: earlier.id,
            laterStepId: later.id,
            beforeLines: { earlierStep: earlier.prevLine, laterStep: later.prevLine },
            afterLines: { earlierStep: earlier.headLine, laterStep: later.headLine },
            previousLocation: prevScenario.location,
            headLocation: headScenario.location,
            affectedRequirements,
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }
  }

  inversions.sort(
    (a, b) =>
      compare(a.scenarioId, b.scenarioId) ||
      compare(a.earlierStepId, b.earlierStepId) ||
      compare(a.laterStepId, b.laterStepId),
  );

  allUnassessed.sort(
    (a, b) =>
      compare(a.stage, b.stage) ||
      compare(a.scenarioId, b.scenarioId) ||
      compare(a.reason, b.reason) ||
      compare(a.stepId ?? '', b.stepId ?? '') ||
      compare(a.kind ?? '', b.kind ?? '') ||
      compare(a.identifier ?? '', b.identifier ?? '') ||
      compare(a.location.path, b.location.path) ||
      a.location.line - b.location.line ||
      compare(a.location.name, b.location.name),
  );

  const totalUnassessed = allUnassessed.length;
  const unassessed = allUnassessed.slice(0, GHERKIN_STEP_ORDER_DELTA_LIMITS.maxOutputUnassessed);
  const truncated = totalInversions > inversions.length || totalUnassessed > unassessed.length;

  return {
    version: GHERKIN_STEP_ORDER_DELTA_VERSION,
    evidenceLevel: 'model_inferred',
    representsTestExecution: false,
    assessedScenarioIds,
    inversions,
    unassessed,
    totalInversions,
    totalUnassessed,
    truncated,
  };
}
