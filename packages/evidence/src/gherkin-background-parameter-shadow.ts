/** Bounded comparison of caller-normalized Gherkin prerequisite facts. */
import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
} from './requirement-trace-links.js';

export const GHERKIN_BACKGROUND_PARAMETER_SHADOW_VERSION = '1.0.0';
const LIMIT = 10_000;
const MAX_LINE = 1_000_000;
const INVALID = 'Invalid Gherkin background parameter shadow input';

export interface GherkinPrerequisiteFact {
  readonly factId: string;
  /** A literal or a caller-provided `<column>` token for outline substitution. */
  readonly value: string;
  readonly line: number;
  readonly references: readonly RequirementTraceReference[];
}
export interface GherkinBackgroundParameterExample {
  readonly line: number;
  readonly bindings: Readonly<Record<string, string>>;
}
export interface GherkinBackgroundParameterScenario {
  readonly id: string;
  readonly line: number;
  readonly name: string;
  readonly ruleId?: string;
  readonly references: readonly RequirementTraceReference[];
  readonly prerequisites: readonly GherkinPrerequisiteFact[];
  /** Rows are explicit caller-normalized example bindings; absent means one ordinary scenario. */
  readonly examples?: readonly GherkinBackgroundParameterExample[];
}
export interface GherkinBackgroundParameterRule {
  readonly id: string;
  readonly background: readonly GherkinPrerequisiteFact[];
}
export interface GherkinBackgroundParameterFeature {
  readonly path: string;
  readonly featureId: string;
  readonly background: readonly GherkinPrerequisiteFact[];
  readonly rules: readonly GherkinBackgroundParameterRule[];
  readonly scenarios: readonly GherkinBackgroundParameterScenario[];
}

const validText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;
const validLine = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= MAX_LINE;
const validPath = (v: unknown): v is string =>
  validText(v, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refsKey = (r: RequirementTraceReference) => JSON.stringify([r.kind, r.identifier]);
const validReference = (ref: RequirementTraceReference) =>
  !!ref &&
  (ref.kind === 'issue' || ref.kind === 'project_requirement') &&
  validText(ref.identifier, 256) &&
  /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(ref.identifier) &&
  ref.identifier.includes('/');

function validateFact(f: GherkinPrerequisiteFact): void {
  if (
    !f ||
    typeof f !== 'object' ||
    !validText(f.factId, 128) ||
    !validText(f.value, 256) ||
    !validLine(f.line) ||
    !Array.isArray(f.references)
  )
    throw new Error(INVALID);
  for (const ref of f.references) if (!validReference(ref)) throw new Error(INVALID);
}

function substitute(value: string, bindings: Readonly<Record<string, string>>): string {
  const substituted = value.replace(/<([A-Za-z0-9_]+)>/g, (_token, name: string) => {
    const binding = bindings[name];
    if (!validText(binding, 256) || /[<>]/.test(binding)) throw new Error(INVALID);
    return binding;
  });
  if (/[<>]/.test(substituted)) throw new Error(INVALID);
  return substituted;
}

/** Inputs are caller-decoded, normalized facts with explicit ownership and authorized links. */
export function detectGherkinBackgroundParameterShadows(input: {
  readonly features: readonly GherkinBackgroundParameterFeature[];
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
}) {
  if (
    !input ||
    !Array.isArray(input.features) ||
    !Array.isArray(input.linkedTargets) ||
    input.features.length > LIMIT ||
    input.linkedTargets.length > LIMIT
  )
    throw new Error(INVALID);
  const paths = new Set<string>();
  let records = input.features.length + input.linkedTargets.length;
  let comparisons = 0;
  for (const target of input.linkedTargets)
    if (!validReference(target) || (target.source !== undefined && !validText(target.source, 64)))
      throw new Error(INVALID);
  const candidates: {
    factId: string;
    backgroundValue: string;
    scenarioValue: string;
    backgroundLocation: { path: string; line: number; owner: string };
    scenarioLocation: { path: string; line: number; owner: string };
    exampleLine?: number;
    references: RequirementTraceReference[];
  }[] = [];
  for (const feature of input.features) {
    if (
      !feature ||
      !validPath(feature.path) ||
      !validText(feature.featureId, 128) ||
      paths.has(feature.path) ||
      !Array.isArray(feature.background) ||
      !Array.isArray(feature.rules) ||
      !Array.isArray(feature.scenarios)
    )
      throw new Error(INVALID);
    paths.add(feature.path);
    records +=
      1 +
      feature.background.length +
      feature.background.reduce(
        (sum: number, fact: GherkinPrerequisiteFact) => sum + (fact?.references?.length ?? 0),
        0,
      ) +
      feature.rules.length +
      feature.scenarios.length;
    if (records > LIMIT) throw new Error(INVALID);
    for (const ref of feature.scenarios.flatMap(
      (scenario: GherkinBackgroundParameterScenario) => scenario?.references ?? [],
    ))
      if (!validReference(ref)) throw new Error(INVALID);
    const ruleMap = new Map<string, GherkinBackgroundParameterRule>();
    for (const rule of feature.rules) {
      if (
        !rule ||
        !validText(rule.id, 128) ||
        ruleMap.has(rule.id) ||
        !Array.isArray(rule.background)
      )
        throw new Error(INVALID);
      ruleMap.set(rule.id, rule);
      records +=
        rule.background.length +
        rule.background.reduce(
          (sum: number, fact: GherkinPrerequisiteFact) => sum + (fact?.references?.length ?? 0),
          0,
        );
      if (records > LIMIT) throw new Error(INVALID);
      for (const fact of rule.background) validateFact(fact);
    }
    for (const fact of feature.background) validateFact(fact);
    const scenarioIds = new Set<string>();
    for (const scenario of feature.scenarios) {
      if (
        !scenario ||
        !validText(scenario.id, 128) ||
        scenarioIds.has(scenario.id) ||
        !validLine(scenario.line) ||
        !validText(scenario.name, 256) ||
        (scenario.ruleId !== undefined &&
          (!validText(scenario.ruleId, 128) || !ruleMap.has(scenario.ruleId))) ||
        !Array.isArray(scenario.references) ||
        !Array.isArray(scenario.prerequisites) ||
        (scenario.examples !== undefined && !Array.isArray(scenario.examples))
      )
        throw new Error(INVALID);
      scenarioIds.add(scenario.id);
      for (const fact of scenario.prerequisites) validateFact(fact);
      const examples = scenario.examples ?? [{ line: scenario.line, bindings: {} }];
      records +=
        scenario.prerequisites.length +
        scenario.prerequisites.reduce(
          (sum: number, fact: GherkinPrerequisiteFact) => sum + (fact?.references?.length ?? 0),
          0,
        ) +
        examples.length +
        scenario.references.length;
      if (records > LIMIT) throw new Error(INVALID);
      for (const row of examples) {
        if (
          !row ||
          !validLine(row.line) ||
          !row.bindings ||
          typeof row.bindings !== 'object' ||
          Array.isArray(row.bindings)
        )
          throw new Error(INVALID);
        const bindings = row.bindings;
        for (const [key, value] of Object.entries(bindings))
          if (!/^[A-Za-z0-9_]{1,128}$/.test(key) || !validText(value, 256) || /[<>]/.test(value))
            throw new Error(INVALID);
        const inherited = [
          ...feature.background.map((fact: GherkinPrerequisiteFact) => ({
            fact,
            owner: `feature:${feature.featureId}`,
          })),
          ...(scenario.ruleId
            ? ruleMap.get(scenario.ruleId)!.background.map((fact: GherkinPrerequisiteFact) => ({
                fact,
                owner: `rule:${scenario.ruleId}`,
              }))
            : []),
        ];
        comparisons += inherited.length * scenario.prerequisites.length;
        if (comparisons > LIMIT) throw new Error(INVALID);
        for (const scenarioFact of scenario.prerequisites) {
          const scenarioValue = substitute(scenarioFact.value, bindings);
          for (const { fact: backgroundFact, owner } of inherited) {
            if (backgroundFact.factId !== scenarioFact.factId) continue;
            const backgroundValue = substitute(backgroundFact.value, bindings);
            if (backgroundValue === scenarioValue) continue;
            const refs = new Map<string, RequirementTraceReference>();
            for (const ref of [
              ...backgroundFact.references,
              ...scenarioFact.references,
              ...scenario.references,
            ])
              refs.set(refsKey(ref), { kind: ref.kind, identifier: ref.identifier });
            candidates.push({
              factId: scenarioFact.factId,
              backgroundValue,
              scenarioValue,
              backgroundLocation: { path: feature.path, line: backgroundFact.line, owner },
              scenarioLocation: {
                path: feature.path,
                line: scenarioFact.line,
                owner: `scenario:${scenario.id}`,
              },
              ...(scenario.examples ? { exampleLine: row.line } : {}),
              references: [...refs.values()].sort((a, b) => cmp(refsKey(a), refsKey(b))),
            });
          }
        }
      }
    }
  }
  candidates.sort(
    (a, b) =>
      cmp(a.backgroundLocation.path, b.backgroundLocation.path) ||
      a.scenarioLocation.line - b.scenarioLocation.line ||
      cmp(a.scenarioLocation.owner, b.scenarioLocation.owner) ||
      (a.exampleLine ?? 0) - (b.exampleLine ?? 0) ||
      cmp(a.factId, b.factId) ||
      cmp(a.backgroundLocation.owner, b.backgroundLocation.owner) ||
      a.backgroundLocation.line - b.backgroundLocation.line ||
      cmp(a.backgroundValue, b.backgroundValue) ||
      cmp(a.scenarioValue, b.scenarioValue),
  );
  const correlation = correlateRequirementTraceLinks({
    scenarios: candidates.map((c) => ({
      path: c.scenarioLocation.path,
      line: c.scenarioLocation.line,
      name: c.scenarioLocation.owner,
      references: c.references,
    })),
    linkedTargets: input.linkedTargets,
    inventoryComplete: true,
  });
  return {
    version: GHERKIN_BACKGROUND_PARAMETER_SHADOW_VERSION,
    candidates: candidates.map((candidate) => ({
      ...candidate,
      evidenceLevel: 'model_inferred' as const,
    })),
    correlation,
  };
}
