import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
} from './requirement-trace-links.js';

export const GHERKIN_RULE_SCOPE_VERSION = '1.0.0';

export interface GherkinSourceLocation {
  readonly path: string;
  readonly line: number;
}

export interface GherkinRequirementReference extends RequirementTraceReference {
  readonly location: GherkinSourceLocation;
}

export interface GherkinScenarioRecord {
  readonly name: string;
  readonly location: GherkinSourceLocation;
  readonly references: readonly GherkinRequirementReference[];
}

export interface GherkinRuleRecord {
  readonly name: string;
  readonly location: GherkinSourceLocation;
  readonly references: readonly GherkinRequirementReference[];
  readonly scenarios: readonly GherkinScenarioRecord[];
}

export interface GherkinFeatureRecord {
  readonly name: string;
  readonly location: GherkinSourceLocation;
  readonly references: readonly GherkinRequirementReference[];
  /** Feature-owned scenarios have no Rule parent. */
  readonly scenarios: readonly GherkinScenarioRecord[];
  readonly rules: readonly GherkinRuleRecord[];
}

const LIMIT = 10000;
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const referenceKey = (reference: RequirementTraceReference) =>
  JSON.stringify([reference.kind, reference.identifier]);
const locationKey = (location: GherkinSourceLocation) =>
  JSON.stringify([location.path, location.line]);

function validLocation(value: unknown): value is GherkinSourceLocation {
  if (!value || typeof value !== 'object') return false;
  const location = value as GherkinSourceLocation;
  return pathValid(location.path) && Number.isSafeInteger(location.line) && location.line > 0;
}

function validReference(value: unknown): value is GherkinRequirementReference {
  if (!value || typeof value !== 'object') return false;
  const reference = value as GherkinRequirementReference;
  return (
    (reference.kind === 'issue' || reference.kind === 'project_requirement') &&
    text(reference.identifier, 256) &&
    /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(reference.identifier) &&
    reference.identifier.includes('/') &&
    validLocation(reference.location)
  );
}

/** Correlates decoded Gherkin metadata. Callers must authorize targets and bind records to a snapshot. */
export function correlateGherkinRuleScope(input: {
  readonly features: readonly GherkinFeatureRecord[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.features) ||
    !Array.isArray(input.authorizedTargets) ||
    input.features.length > LIMIT ||
    input.authorizedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  )
    throw new Error('Invalid Gherkin rule scope input');

  let scenarioCount = 0;
  let referenceCount = 0;
  const scenarios: {
    path: string;
    line: number;
    name: string;
    references: RequirementTraceReference[];
  }[] = [];
  const contributors = new Map<string, Map<string, GherkinSourceLocation>>();

  const addScenario = (
    scenario: GherkinScenarioRecord,
    inherited: readonly GherkinRequirementReference[],
  ) => {
    if (
      !scenario ||
      typeof scenario !== 'object' ||
      !text(scenario.name, 256) ||
      !validLocation(scenario.location) ||
      !Array.isArray(scenario.references) ||
      ++scenarioCount > LIMIT
    )
      throw new Error('Invalid Gherkin rule scope input');
    const all = [...inherited, ...scenario.references];
    referenceCount += scenario.references.length;
    if (referenceCount > LIMIT || all.some((reference: unknown) => !validReference(reference)))
      throw new Error('Invalid Gherkin rule scope input');
    const unique = new Map<string, RequirementTraceReference>();
    for (const reference of all) {
      const key = referenceKey(reference);
      unique.set(key, { kind: reference.kind, identifier: reference.identifier });
      const recordKey = JSON.stringify([
        scenario.location.path,
        scenario.location.line,
        scenario.name,
        key,
      ]);
      const locations = contributors.get(recordKey) ?? new Map<string, GherkinSourceLocation>();
      locations.set(locationKey(reference.location), {
        path: reference.location.path,
        line: reference.location.line,
      });
      contributors.set(recordKey, locations);
    }
    scenarios.push({
      path: scenario.location.path,
      line: scenario.location.line,
      name: scenario.name,
      references: [...unique.values()],
    });
  };

  for (const feature of input.features as readonly GherkinFeatureRecord[]) {
    if (
      !feature ||
      typeof feature !== 'object' ||
      !text(feature.name, 256) ||
      !validLocation(feature.location) ||
      !Array.isArray(feature.references) ||
      !Array.isArray(feature.scenarios) ||
      !Array.isArray(feature.rules)
    )
      throw new Error('Invalid Gherkin rule scope input');
    referenceCount += feature.references.length;
    if (
      referenceCount > LIMIT ||
      feature.references.some((reference: unknown) => !validReference(reference))
    )
      throw new Error('Invalid Gherkin rule scope input');
    for (const scenario of feature.scenarios) addScenario(scenario, feature.references);
    for (const rule of feature.rules) {
      if (
        !rule ||
        typeof rule !== 'object' ||
        !text(rule.name, 256) ||
        !validLocation(rule.location) ||
        !Array.isArray(rule.references) ||
        !Array.isArray(rule.scenarios)
      )
        throw new Error('Invalid Gherkin rule scope input');
      referenceCount += rule.references.length;
      if (
        referenceCount > LIMIT ||
        rule.references.some((reference: unknown) => !validReference(reference))
      )
        throw new Error('Invalid Gherkin rule scope input');
      const inherited = [...feature.references, ...rule.references];
      for (const scenario of rule.scenarios) addScenario(scenario, inherited);
    }
  }

  const correlation = correlateRequirementTraceLinks({
    scenarios,
    linkedTargets: input.authorizedTargets,
    inventoryComplete: input.inventoryComplete,
  });
  const attachLocations = <
    T extends { path: string; line: number; scenario: string; kind: string; identifier: string },
  >(
    row: T,
  ) => {
    const key = JSON.stringify([
      row.path,
      row.line,
      row.scenario,
      referenceKey(row as RequirementTraceReference),
    ]);
    return {
      ...row,
      contributingLocations: [...(contributors.get(key)?.values() ?? [])].sort(
        (a, b) => compare(a.path, b.path) || a.line - b.line,
      ),
    };
  };
  return {
    version: GHERKIN_RULE_SCOPE_VERSION,
    resolved: correlation.resolved.map(attachLocations),
    ambiguous: correlation.ambiguous.map(attachLocations),
    missing: correlation.missing.map(attachLocations),
  };
}
