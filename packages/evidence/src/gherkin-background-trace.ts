/** Offline trace projection over caller-decoded Gherkin structure; no parser or I/O is used. */
import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceScenario,
} from './requirement-trace-links.js';

export const GHERKIN_BACKGROUND_TRACE_VERSION = '1.0.0';
const LIMIT = 10_000;
const MAX_LINE = 1_000_000;

export interface GherkinLineRange {
  readonly start: number;
  readonly end: number;
}
export interface GherkinBackgroundStepLocation {
  readonly line: number;
}
export interface GherkinBackgroundScenario {
  readonly line: number;
  readonly name: string;
  /** Missing membership is accepted only as incomplete caller scope. */
  readonly ruleId?: string;
  readonly references: readonly RequirementTraceReference[];
}
export interface GherkinBackgroundRule {
  readonly id: string;
  readonly backgroundSteps: readonly GherkinBackgroundStepLocation[];
}
export interface GherkinBackgroundFeature {
  readonly path: string;
  readonly backgroundSteps: readonly GherkinBackgroundStepLocation[];
  readonly rules: readonly GherkinBackgroundRule[];
  readonly scenarios: readonly GherkinBackgroundScenario[];
  readonly changedRanges: readonly GherkinLineRange[];
}

const validText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MAX_LINE;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const overlaps = (line: number, ranges: readonly GherkinLineRange[]) =>
  ranges.some((range) => range.start <= line && line <= range.end);

function validateFeature(feature: GherkinBackgroundFeature): void {
  if (
    !feature ||
    typeof feature !== 'object' ||
    !validText(feature.path, 512) ||
    !/^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(feature.path) ||
    !Array.isArray(feature.backgroundSteps) ||
    !Array.isArray(feature.rules) ||
    !Array.isArray(feature.scenarios) ||
    !Array.isArray(feature.changedRanges)
  )
    throw new Error('Invalid Gherkin background trace input');
  if (
    feature.backgroundSteps.length + feature.rules.length + feature.scenarios.length > LIMIT ||
    feature.changedRanges.length > LIMIT
  )
    throw new Error('Invalid Gherkin background trace input');
  for (const step of feature.backgroundSteps)
    if (!step || !validLine(step.line)) throw new Error('Invalid Gherkin background trace input');
  const ruleIds = new Set<string>();
  for (const rule of feature.rules) {
    if (
      !rule ||
      !validText(rule.id, 128) ||
      ruleIds.has(rule.id) ||
      !Array.isArray(rule.backgroundSteps) ||
      rule.backgroundSteps.length > LIMIT
    )
      throw new Error('Invalid Gherkin background trace input');
    ruleIds.add(rule.id);
    for (const step of rule.backgroundSteps)
      if (!step || !validLine(step.line)) throw new Error('Invalid Gherkin background trace input');
  }
  for (const scenario of feature.scenarios) {
    if (
      !scenario ||
      !validLine(scenario.line) ||
      !validText(scenario.name, 256) ||
      (scenario.ruleId !== undefined &&
        (!validText(scenario.ruleId, 128) || !ruleIds.has(scenario.ruleId))) ||
      !Array.isArray(scenario.references)
    )
      throw new Error('Invalid Gherkin background trace input');
  }
  for (let i = 0; i < feature.changedRanges.length; i++) {
    const range = feature.changedRanges[i]!;
    if (
      !range ||
      !validLine(range.start) ||
      !validLine(range.end) ||
      range.end < range.start ||
      (i > 0 && feature.changedRanges[i - 1]!.end >= range.start)
    )
      throw new Error('Invalid Gherkin background trace input');
  }
}

/** Caller authenticates scope, supplies decoded structure and authorizes target links. */
export function traceGherkinBackgroundEdits(input: {
  readonly features: readonly GherkinBackgroundFeature[];
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  readonly scopeComplete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.features) ||
    !Array.isArray(input.linkedTargets) ||
    input.features.length > LIMIT ||
    input.linkedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean' ||
    typeof input.scopeComplete !== 'boolean'
  )
    throw new Error('Invalid Gherkin background trace input');
  let scenarioCount = 0;
  let normalizedRecordCount = 0;
  const paths = new Set<string>();
  const affected: (RequirementTraceScenario & { scope: 'complete' | 'incomplete' })[] = [];
  for (const feature of input.features) {
    validateFeature(feature);
    if (paths.has(feature.path)) throw new Error('Invalid Gherkin background trace input');
    paths.add(feature.path);
    scenarioCount += feature.scenarios.length;
    if (scenarioCount > LIMIT) throw new Error('Invalid Gherkin background trace input');
    normalizedRecordCount +=
      feature.backgroundSteps.length +
      feature.rules.length +
      feature.scenarios.length +
      feature.changedRanges.length +
      feature.rules.reduce(
        (count: number, rule: GherkinBackgroundRule) => count + rule.backgroundSteps.length,
        0,
      );
    if (normalizedRecordCount > LIMIT) throw new Error('Invalid Gherkin background trace input');
    const changedFeatureBackground = feature.backgroundSteps.some(
      (step: GherkinBackgroundStepLocation) => overlaps(step.line, feature.changedRanges),
    );
    const changedRuleBackgrounds = new Set(
      feature.rules
        .filter((rule: GherkinBackgroundRule) =>
          rule.backgroundSteps.some((step: GherkinBackgroundStepLocation) =>
            overlaps(step.line, feature.changedRanges),
          ),
        )
        .map((rule: GherkinBackgroundRule) => rule.id),
    );
    for (const scenario of feature.scenarios) {
      const changedMemberRule =
        scenario.ruleId !== undefined && changedRuleBackgrounds.has(scenario.ruleId);
      const uncertainRuleMembership =
        scenario.ruleId === undefined && changedRuleBackgrounds.size > 0;
      if (changedFeatureBackground || changedMemberRule || uncertainRuleMembership) {
        affected.push({
          path: feature.path,
          line: scenario.line,
          name: scenario.name,
          references: scenario.references,
          scope: uncertainRuleMembership ? 'incomplete' : 'complete',
        });
      }
    }
  }
  affected.sort((a, b) => compare(a.path, b.path) || a.line - b.line || compare(a.name, b.name));
  const correlation = correlateRequirementTraceLinks({
    scenarios: affected,
    linkedTargets: input.linkedTargets,
    inventoryComplete:
      input.inventoryComplete &&
      input.scopeComplete &&
      affected.every((scenario) => scenario.scope === 'complete'),
  });
  return {
    version: GHERKIN_BACKGROUND_TRACE_VERSION,
    affectedScenarios: affected.map(({ path, line, name, scope }) => ({ path, line, name, scope })),
    correlation,
  };
}
