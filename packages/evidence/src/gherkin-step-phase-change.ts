import {
  GHERKIN_STEP_ORDER_DELTA_LIMITS as orderLimits,
  type GherkinOrderedScenario,
  type GherkinOrderedStep,
  type GherkinOrderScenarioLocation,
  type GherkinOrderSourceKeyword,
  type GherkinStepOrderRevisionInput,
  type GherkinStepOrderUnassessedReason,
} from './gherkin-step-order-delta.js';
import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
} from './requirement-trace-links.js';

export const GHERKIN_STEP_PHASE_CHANGE_VERSION = '1.0.0';
export const GHERKIN_STEP_PHASE_CHANGE_LIMITS = {
  maxScenarios: orderLimits.maxScenarios,
  maxTargets: orderLimits.maxTargets,
  maxStepsPerScenario: orderLimits.maxStepsPerScenario,
  maxTotalSteps: orderLimits.maxTotalSteps,
  maxTotalReferences: orderLimits.maxTotalReferences,
  maxOutputChanges: 1000,
  maxOutputUnassessed: orderLimits.maxOutputUnassessed,
} as const;

export interface GherkinPhaseStep extends GherkinOrderedStep {
  readonly keyword: GherkinOrderSourceKeyword;
}

/** A single Scenario or Scenario Outline definition, before Examples expansion. */
export interface GherkinPhaseScenario extends GherkinOrderedScenario {
  readonly steps: readonly GherkinPhaseStep[];
}

export interface GherkinStepPhaseRevisionInput extends GherkinStepOrderRevisionInput {
  readonly scenarios: readonly GherkinPhaseScenario[];
}

type Phase = 'given' | 'when' | 'then';
interface StepPhase {
  readonly line: number;
  readonly keyword: GherkinOrderSourceKeyword;
  readonly phase: Phase;
  readonly source: { readonly stepId: string; readonly line: number; readonly keyword: Phase };
}

export interface GherkinStepPhaseChange {
  readonly scenarioId: string;
  readonly stepId: string;
  readonly previousLocation: GherkinOrderScenarioLocation;
  readonly headLocation: GherkinOrderScenarioLocation;
  readonly previous: StepPhase;
  readonly head: StepPhase;
  readonly assertionLost: boolean;
  readonly affectedRequirements: readonly AuthorizedRequirementTraceTarget[];
  readonly evidenceLevel: 'model_inferred';
}

type Stage = 'previous' | 'head';
export interface GherkinStepPhaseUnassessed {
  readonly scenarioId: string;
  readonly location: GherkinOrderScenarioLocation;
  readonly stage: Stage;
  readonly reason: GherkinStepOrderUnassessedReason | 'unresolved_step_keyword';
  readonly stepId?: string;
  readonly line?: number;
  readonly keyword?: GherkinOrderSourceKeyword;
  readonly kind?: RequirementTraceReference['kind'];
  readonly identifier?: string;
}

export interface GherkinStepPhaseChangeResult {
  readonly version: typeof GHERKIN_STEP_PHASE_CHANGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly representsTestExecution: false;
  readonly assessedScenarioIds: readonly string[];
  readonly changes: readonly GherkinStepPhaseChange[];
  readonly unassessed: readonly GherkinStepPhaseUnassessed[];
  readonly totalChanges: number;
  readonly totalUnassessed: number;
  readonly truncated: boolean;
}

const limits = GHERKIN_STEP_PHASE_CHANGE_LIMITS;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const locationKey = (path: string, line: number, name: string) =>
  JSON.stringify([path, line, name]);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);
const isPhase = (keyword: unknown): keyword is Phase =>
  keyword === 'given' || keyword === 'when' || keyword === 'then';
const validId = (id: unknown) => typeof id === 'string' && id.length > 0 && id.length <= 256;

function invalid(): never {
  throw new Error('Invalid gherkin step phase change input');
}

function validateStep(step: GherkinPhaseStep) {
  if (
    !step ||
    typeof step !== 'object' ||
    !validId(step.id) ||
    !Number.isSafeInteger(step.line) ||
    step.line < 1
  )
    invalid();
  const { keyword, resolvedKeyword } = step;
  if (!isPhase(keyword) && keyword !== 'and' && keyword !== 'but' && keyword !== 'star') invalid();
  if (resolvedKeyword !== undefined) {
    if (!isPhase(resolvedKeyword) && resolvedKeyword !== 'unknown') invalid();
    if (isPhase(keyword) && resolvedKeyword !== keyword) invalid();
  }
}

function validateAndCorrelate(input: GherkinStepPhaseRevisionInput) {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.scenarios) ||
    input.scenarios.length > limits.maxScenarios ||
    !Array.isArray(input.authorizedTargets) ||
    input.authorizedTargets.length > limits.maxTargets ||
    (input.parseComplete !== undefined && typeof input.parseComplete !== 'boolean')
  )
    invalid();

  let steps = 0;
  let refs = 0;
  for (const scenario of input.scenarios) {
    if (
      !scenario ||
      !validId(scenario.id) ||
      !Array.isArray(scenario.steps) ||
      !Array.isArray(scenario.references) ||
      (scenario.parseComplete !== undefined && typeof scenario.parseComplete !== 'boolean') ||
      (scenario.stepInventoryComplete !== undefined &&
        typeof scenario.stepInventoryComplete !== 'boolean') ||
      scenario.steps.length > limits.maxStepsPerScenario ||
      (steps += scenario.steps.length) > limits.maxTotalSteps ||
      (refs += scenario.references.length) > limits.maxTotalReferences
    )
      invalid();
    for (const step of scenario.steps) validateStep(step);
  }

  // The shared join also validates all locations, references and targets, even on duplicates.
  try {
    return correlateRequirementTraceLinks({
      scenarios: input.scenarios,
      linkedTargets: input.authorizedTargets,
      inventoryComplete: input.inventoryComplete,
    });
  } catch {
    return invalid();
  }
}

function duplicates<T>(values: readonly T[]): Set<T> {
  const seen = new Set<T>();
  const repeated = new Set<T>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return repeated;
}

type Report = (entry: GherkinStepPhaseUnassessed) => void;
interface Scenario {
  location: GherkinOrderScenarioLocation;
  steps: readonly GherkinPhaseStep[];
  requirements: Map<string, AuthorizedRequirementTraceTarget>;
}

function analyze(input: GherkinStepPhaseRevisionInput, stage: Stage, report: Report) {
  const correlation = validateAndCorrelate(input);
  const duplicateIds = duplicates(input.scenarios.map((s) => s.id));
  const duplicateLocations = duplicates(
    input.scenarios.map((s) => locationKey(s.path, s.line, s.name)),
  );
  const byId = new Map<string, Scenario>();
  const byLocation = new Map<string, Scenario>();

  for (const scenario of input.scenarios) {
    const { id, path, line, name, steps } = scenario;
    const key = locationKey(path, line, name);
    const location = { id, path, line, name };
    const base = { scenarioId: id, stage, location };
    if (duplicateIds.has(id) || duplicateLocations.has(key)) {
      report({ ...base, reason: 'ambiguous_scenario_match' });
      continue;
    }

    const duplicateSteps = duplicates(steps.map((s) => s.id));
    const duplicateLines = duplicates(steps.map((s) => s.line));
    for (const step of steps) {
      if (duplicateSteps.has(step.id) || duplicateLines.has(step.line)) {
        report({ ...base, reason: 'ambiguous_step_match', stepId: step.id });
      }
    }
    const incomplete = input.parseComplete === false || scenario.parseComplete === false;
    if (incomplete) report({ ...base, reason: 'incomplete_parse' });
    if (scenario.stepInventoryComplete === false)
      report({ ...base, reason: 'partial_step_inventory' });
    if (!input.inventoryComplete) {
      for (const { kind, identifier } of scenario.references) {
        report({ ...base, reason: 'incomplete_inventory', kind, identifier });
      }
    }

    if (
      incomplete ||
      scenario.stepInventoryComplete === false ||
      duplicateSteps.size ||
      duplicateLines.size ||
      (!input.inventoryComplete && scenario.references.length)
    )
      continue;
    const entry = {
      location,
      steps,
      requirements: new Map<string, AuthorizedRequirementTraceTarget>(),
    };
    byId.set(id, entry);
    byLocation.set(key, entry);
  }

  for (const row of correlation.ambiguous) {
    const entry = byLocation.get(locationKey(row.path, row.line, row.scenario));
    if (!entry) continue;
    const { location } = entry;
    report({
      stage,
      scenarioId: location.id,
      location,
      reason: 'ambiguous_link',
      kind: row.kind,
      identifier: row.identifier,
    });
    byId.delete(location.id);
  }

  // Only resolved rows have a unique authorized source. Copy no target payloads.
  const sources = new Map(input.authorizedTargets.map((target) => [refKey(target), target.source]));
  for (const row of correlation.resolved) {
    const entry = byLocation.get(locationKey(row.path, row.line, row.scenario));
    if (!entry) continue;
    const key = refKey(row);
    const source = sources.get(key);
    entry.requirements.set(key, {
      kind: row.kind,
      identifier: row.identifier,
      ...(source === undefined ? {} : { source }),
    });
  }
  return byId;
}

function resolvePhases(scenario: Scenario, stage: Stage, report: Report) {
  const phases = new Map<string, StepPhase>();
  let source: StepPhase['source'] | undefined;
  for (const { id, line, keyword } of scenario.steps.toSorted((a, b) => a.line - b.line)) {
    if (isPhase(keyword)) source = { stepId: id, line, keyword };
    else if (keyword === 'star') source = undefined;
    if (source) {
      phases.set(id, { line, keyword, phase: source.keyword, source });
    } else {
      report({
        stage,
        scenarioId: scenario.location.id,
        location: scenario.location,
        reason: 'unresolved_step_keyword',
        stepId: id,
        line,
        keyword,
      });
    }
  }
  return phases;
}

/** Compare static phases within retained definitions. No feature execution or text matching. */
export function compareGherkinStepPhaseChange(input: {
  readonly previous: GherkinStepPhaseRevisionInput;
  readonly head: GherkinStepPhaseRevisionInput;
}): GherkinStepPhaseChangeResult {
  if (!input || typeof input !== 'object') invalid();
  const diagnostics = new Map<string, GherkinStepPhaseUnassessed>();
  const report: Report = (entry) => diagnostics.set(JSON.stringify(entry), entry);
  const previous = analyze(input.previous, 'previous', report);
  const head = analyze(input.head, 'head', report);
  const assessedScenarioIds: string[] = [];
  const changes: GherkinStepPhaseChange[] = [];
  let totalChanges = 0;
  for (const scenarioId of [...previous.keys()].sort(compare)) {
    const before = previous.get(scenarioId)!;
    const after = head.get(scenarioId);
    if (!after) continue;
    assessedScenarioIds.push(scenarioId);
    // The correlation rows are already ordered by kind and identifier within a location.
    const affectedRequirements = [...before.requirements.values()].filter((ref) => {
      const retained = after.requirements.get(refKey(ref));
      return retained && retained.source === ref.source;
    });
    if (!affectedRequirements.length) continue;

    // Resolve before intersecting IDs so an inserted or deleted source still affects its followers.
    const previousPhases = resolvePhases(before, 'previous', report);
    const headPhases = resolvePhases(after, 'head', report);
    for (const stepId of [...previousPhases.keys()].sort(compare)) {
      const from = previousPhases.get(stepId)!;
      const to = headPhases.get(stepId);
      if (!to || from.phase === to.phase) continue;
      totalChanges++;
      if (changes.length < limits.maxOutputChanges) {
        changes.push({
          scenarioId,
          stepId,
          previousLocation: before.location,
          headLocation: after.location,
          previous: from,
          head: to,
          assertionLost: from.phase === 'then',
          affectedRequirements,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  const unassessed = [...diagnostics.values()]
    .sort(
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
    )
    .slice(0, limits.maxOutputUnassessed);
  return {
    version: GHERKIN_STEP_PHASE_CHANGE_VERSION,
    evidenceLevel: 'model_inferred',
    representsTestExecution: false,
    assessedScenarioIds,
    changes,
    unassessed,
    totalChanges,
    totalUnassessed: diagnostics.size,
    truncated: totalChanges > changes.length || diagnostics.size > unassessed.length,
  };
}
