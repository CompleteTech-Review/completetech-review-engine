/** Offline comparison of caller-parsed Gherkin background setup across revisions. */
import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceScenario,
} from './requirement-trace-links.js';

export const GHERKIN_BACKGROUND_INHERITANCE_LOSS_VERSION = '1.0.0';
const LIMIT = 10_000;
const MAX_LINE = 1_000_000;

export interface GherkinSetupStep {
  readonly id: string;
  readonly line: number;
}
export interface GherkinSetupRule {
  readonly id: string;
  readonly backgroundSteps: readonly GherkinSetupStep[];
}
export interface GherkinSetupScenario {
  /** Caller-trusted stable identity across the before and after snapshots. */
  readonly id: string;
  readonly line: number;
  readonly name: string;
  readonly ruleId?: string;
  readonly references: readonly RequirementTraceReference[];
}
export interface GherkinSetupFeature {
  readonly path: string;
  readonly featureBackgroundSteps: readonly GherkinSetupStep[];
  readonly rules: readonly GherkinSetupRule[];
  readonly scenarios: readonly GherkinSetupScenario[];
}
export interface GherkinSetupSnapshot {
  readonly features: readonly GherkinSetupFeature[];
  /** Caller assertion that parsing and scenario-to-rule membership are complete. */
  readonly complete: boolean;
}

const validText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MAX_LINE;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const pathValid = (value: unknown): value is string =>
  validText(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const stepKey = (id: string) => id;
const scenarioKey = (path: string, id: string) => JSON.stringify([path, id]);

function validateSnapshot(
  snapshot: GherkinSetupSnapshot,
): Map<string, GherkinSetupScenario & { path: string }> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !Array.isArray(snapshot.features) ||
    snapshot.features.length > LIMIT ||
    typeof snapshot.complete !== 'boolean'
  )
    throw new Error('Invalid Gherkin background inheritance input');
  const paths = new Set<string>();
  const scenarios = new Map<string, GherkinSetupScenario & { path: string }>();
  let count = 0;
  for (const feature of snapshot.features) {
    if (
      !feature ||
      !pathValid(feature.path) ||
      paths.has(feature.path) ||
      !Array.isArray(feature.featureBackgroundSteps) ||
      !Array.isArray(feature.rules) ||
      !Array.isArray(feature.scenarios)
    )
      throw new Error('Invalid Gherkin background inheritance input');
    paths.add(feature.path);
    count +=
      feature.featureBackgroundSteps.length + feature.rules.length + feature.scenarios.length;
    if (count > LIMIT) throw new Error('Invalid Gherkin background inheritance input');
    for (const step of feature.featureBackgroundSteps) validateStep(step);
    const rules = new Map<string, GherkinSetupRule>();
    for (const rule of feature.rules) {
      if (
        !rule ||
        !validText(rule.id, 128) ||
        rules.has(rule.id) ||
        !Array.isArray(rule.backgroundSteps) ||
        rule.backgroundSteps.length > LIMIT
      )
        throw new Error('Invalid Gherkin background inheritance input');
      count += rule.backgroundSteps.length;
      if (count > LIMIT) throw new Error('Invalid Gherkin background inheritance input');
      for (const step of rule.backgroundSteps) validateStep(step);
      rules.set(rule.id, rule);
    }
    for (const scenario of feature.scenarios) {
      if (
        !scenario ||
        !validText(scenario.id, 256) ||
        !validLine(scenario.line) ||
        !validText(scenario.name, 256) ||
        (scenario.ruleId !== undefined &&
          (!validText(scenario.ruleId, 128) || !rules.has(scenario.ruleId))) ||
        (snapshot.complete && scenario.ruleId === undefined) ||
        !Array.isArray(scenario.references)
      )
        throw new Error('Invalid Gherkin background inheritance input');
      const key = scenarioKey(feature.path, scenario.id);
      if (scenarios.has(key)) throw new Error('Invalid Gherkin background inheritance input');
      scenarios.set(key, { ...scenario, path: feature.path });
    }
  }
  return scenarios;
}

function validateStep(step: GherkinSetupStep): void {
  if (!step || !validText(step.id, 128) || !validLine(step.line))
    throw new Error('Invalid Gherkin background inheritance input');
}

function effectiveSetup(
  feature: GherkinSetupFeature,
  scenario: GherkinSetupScenario,
): GherkinSetupStep[] {
  const rule = feature.rules.find((candidate) => candidate.id === scenario.ruleId)!;
  return [...feature.featureBackgroundSteps, ...rule.backgroundSteps];
}

/**
 * Compares stable corresponding scenarios and correlates links for scenarios that
 * lost rule-provided setup. Inputs must be authorized and bound to one revision pair.
 */
export function detectGherkinBackgroundInheritanceLoss(input: {
  readonly before: GherkinSetupSnapshot;
  readonly after: GherkinSetupSnapshot;
  readonly correspondenceComplete: boolean;
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
}) {
  if (
    !input ||
    !Array.isArray(input.linkedTargets) ||
    input.linkedTargets.length > LIMIT ||
    typeof input.correspondenceComplete !== 'boolean'
  )
    throw new Error('Invalid Gherkin background inheritance input');
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  if (!input.before.complete || !input.after.complete || !input.correspondenceComplete) {
    return {
      version: GHERKIN_BACKGROUND_INHERITANCE_LOSS_VERSION,
      status: 'inconclusive' as const,
      reason: 'incomplete_parse' as const,
      losses: [],
      comparisons: [],
      correlation: correlateRequirementTraceLinks({
        scenarios: [],
        linkedTargets: input.linkedTargets,
        inventoryComplete: false,
      }),
    };
  }

  const afterFeatures = new Map(input.after.features.map((feature) => [feature.path, feature]));
  const beforeFeatures = new Map(input.before.features.map((feature) => [feature.path, feature]));
  const losses: {
    path: string;
    scenarioId: string;
    before: { line: number; ruleId: string };
    after: { line: number; ruleId: string };
    lostSteps: { id: string; line: number }[];
    references: readonly RequirementTraceReference[];
    name: string;
  }[] = [];
  const comparisons: {
    path: string;
    scenarioId: string;
    before: { line: number; ruleId: string };
    after: { line: number; ruleId: string };
    beforeSetup: string[];
    afterSetup: string[];
    changed: boolean;
  }[] = [];
  for (const [key, prior] of before) {
    const current = after.get(key);
    if (!current || prior.ruleId === undefined || current.ruleId === undefined) continue;
    const priorFeature = beforeFeatures.get(prior.path)!;
    const currentFeature = afterFeatures.get(current.path)!;
    const beforeSetup = effectiveSetup(priorFeature, prior).map((step) => step.id);
    const afterSetup = effectiveSetup(currentFeature, current).map((step) => step.id);
    comparisons.push({
      path: current.path,
      scenarioId: current.id,
      before: { line: prior.line, ruleId: prior.ruleId },
      after: { line: current.line, ruleId: current.ruleId },
      beforeSetup,
      afterSetup,
      changed:
        beforeSetup.length !== afterSetup.length ||
        beforeSetup.some((id, index) => id !== afterSetup[index]),
    });
    if (prior.ruleId === current.ruleId) continue;
    const newCounts = new Map<string, number>();
    for (const step of effectiveSetup(currentFeature, current))
      newCounts.set(stepKey(step.id), (newCounts.get(stepKey(step.id)) ?? 0) + 1);
    const consume = (step: GherkinSetupStep) => {
      const key = stepKey(step.id);
      const count = newCounts.get(key) ?? 0;
      if (count === 0) return false;
      newCounts.set(key, count - 1);
      return true;
    };
    // Reserve matching current feature-level occurrences before checking old rule setup.
    for (const step of priorFeature.featureBackgroundSteps) consume(step);
    const lostSteps: { id: string; line: number }[] = [];
    for (const step of priorFeature.rules.find((rule) => rule.id === prior.ruleId)!.backgroundSteps)
      if (!consume(step)) lostSteps.push({ id: step.id, line: step.line });
    if (lostSteps.length)
      losses.push({
        path: current.path,
        scenarioId: current.id,
        before: { line: prior.line, ruleId: prior.ruleId },
        after: { line: current.line, ruleId: current.ruleId },
        lostSteps,
        references: current.references,
        name: current.name,
      });
  }
  losses.sort(
    (a, b) =>
      compare(a.path, b.path) || a.after.line - b.after.line || compare(a.scenarioId, b.scenarioId),
  );
  comparisons.sort(
    (a, b) =>
      compare(a.path, b.path) || a.after.line - b.after.line || compare(a.scenarioId, b.scenarioId),
  );
  const scenarios: RequirementTraceScenario[] = losses.map((loss) => ({
    path: loss.path,
    line: loss.after.line,
    name: loss.name,
    references: loss.references,
  }));
  const correlation = correlateRequirementTraceLinks({
    scenarios,
    linkedTargets: input.linkedTargets,
    inventoryComplete: true,
  });
  return {
    version: GHERKIN_BACKGROUND_INHERITANCE_LOSS_VERSION,
    status: 'complete' as const,
    losses: losses.map(({ name: _name, references: _references, ...loss }) => loss),
    comparisons,
    correlation,
  };
}
