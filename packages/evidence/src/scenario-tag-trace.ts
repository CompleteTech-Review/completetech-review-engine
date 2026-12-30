import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
} from './requirement-trace-links.js';

const LIMIT = 10_000;
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const locationValid = (value: ScenarioTagLocation): boolean =>
  !!value &&
  typeof value === 'object' &&
  pathValid(value.path) &&
  Number.isSafeInteger(value.line) &&
  value.line > 0;
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export interface ScenarioTagLocation {
  readonly path: string;
  readonly line: number;
}
export interface ScenarioTagObservation {
  readonly name: string;
  readonly location: ScenarioTagLocation;
}
export interface ScenarioTagExampleGroup {
  readonly name: string;
  readonly location: ScenarioTagLocation;
  readonly tags: readonly ScenarioTagObservation[];
}
export interface ScenarioTagScenario {
  readonly name: string;
  readonly location: ScenarioTagLocation;
  readonly tags: readonly ScenarioTagObservation[];
  readonly examples?: readonly ScenarioTagExampleGroup[];
}
export interface ScenarioTagRule {
  readonly location: ScenarioTagLocation;
  readonly tags: readonly ScenarioTagObservation[];
  readonly scenarios: readonly ScenarioTagScenario[];
}
export interface ScenarioTagFeature {
  readonly location: ScenarioTagLocation;
  readonly tags: readonly ScenarioTagObservation[];
  readonly scenarios?: readonly ScenarioTagScenario[];
  readonly rules?: readonly ScenarioTagRule[];
}
export interface ScenarioTagMapping {
  readonly tag: string;
  readonly references: readonly RequirementTraceReference[];
}

/** Resolves caller-normalized Gherkin tags through an explicit caller-supplied map. */
export function correlateScenarioTagTrace(input: {
  readonly features: readonly ScenarioTagFeature[];
  readonly tagMappings: readonly ScenarioTagMapping[];
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.features) ||
    !Array.isArray(input.tagMappings) ||
    !Array.isArray(input.linkedTargets) ||
    input.features.length > LIMIT ||
    input.tagMappings.length > LIMIT ||
    input.linkedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  )
    throw new Error('Invalid scenario tag trace input');

  let observationCount = 0;
  let expandedTagCount = 0;
  let scenarioGroupCount = 0;
  let referenceCount = 0;
  let ambiguousCandidateCount = 0;
  const mappings = new Map<string, Map<string, RequirementTraceReference>>();
  for (const mapping of input.tagMappings) {
    if (
      !mapping ||
      typeof mapping !== 'object' ||
      !text(mapping.tag, 128) ||
      !Array.isArray(mapping.references)
    )
      throw new Error('Invalid scenario tag trace input');
    referenceCount += mapping.references.length;
    if (referenceCount > LIMIT) throw new Error('Invalid scenario tag trace input');
    const refs = mappings.get(mapping.tag) ?? new Map<string, RequirementTraceReference>();
    for (const reference of mapping.references) {
      if (
        !reference ||
        !['issue', 'project_requirement'].includes(reference.kind) ||
        !text(reference.identifier, 256) ||
        !/^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(reference.identifier) ||
        !reference.identifier.includes('/')
      )
        throw new Error('Invalid scenario tag trace input');
      refs.set(refKey(reference), { kind: reference.kind, identifier: reference.identifier });
    }
    mappings.set(mapping.tag, refs);
  }

  const scenarios: {
    path: string;
    line: number;
    name: string;
    references: RequirementTraceReference[];
  }[] = [];
  const unmapped: {
    path: string;
    line: number;
    scenario: string;
    tag: string;
    tagLocation: ScenarioTagLocation;
  }[] = [];
  const ambiguousMappings: {
    path: string;
    line: number;
    scenario: string;
    tag: string;
    tagLocation: ScenarioTagLocation;
    candidates: RequirementTraceReference[];
  }[] = [];

  const collectTags = (tags: readonly ScenarioTagObservation[]) => {
    if (!Array.isArray(tags) || (observationCount += tags.length) > LIMIT)
      throw new Error('Invalid scenario tag trace input');
    for (const tag of tags) {
      if (!tag || typeof tag !== 'object' || !text(tag.name, 128) || !locationValid(tag.location))
        throw new Error('Invalid scenario tag trace input');
    }
    return tags;
  };
  const addScenario = (
    scenario: ScenarioTagScenario,
    inherited: readonly ScenarioTagObservation[],
  ) => {
    if (
      !scenario ||
      typeof scenario !== 'object' ||
      !text(scenario.name, 256) ||
      !locationValid(scenario.location) ||
      (scenario.examples !== undefined && !Array.isArray(scenario.examples))
    )
      throw new Error('Invalid scenario tag trace input');
    const ownTags = collectTags(scenario.tags);
    const groups = scenario.examples?.length ? scenario.examples : [undefined];
    if ((scenarioGroupCount += groups.length) > LIMIT)
      throw new Error('Invalid scenario tag trace input');
    const groupTags = groups.map((group) => {
      if (
        group !== undefined &&
        (!group ||
          typeof group !== 'object' ||
          typeof group.name !== 'string' ||
          group.name.length > 256 ||
          !locationValid(group.location))
      )
        throw new Error('Invalid scenario tag trace input');
      return group === undefined ? [] : collectTags(group.tags);
    });
    for (const tags of groupTags) {
      expandedTagCount += inherited.length + ownTags.length + tags.length;
      if (expandedTagCount > LIMIT) throw new Error('Invalid scenario tag trace input');
    }
    for (const [index, group] of groups.entries()) {
      const tags = [...inherited, ...ownTags, ...(groupTags[index] ?? [])];
      const refs = new Map<string, RequirementTraceReference>();
      const seenTags = new Set<string>();
      const location = group?.location ?? scenario.location;
      for (const tag of tags) {
        if (seenTags.has(tag.name)) continue;
        seenTags.add(tag.name);
        const candidates = mappings.get(tag.name);
        if (!candidates?.size) {
          unmapped.push({
            path: location.path,
            line: location.line,
            scenario: scenario.name,
            tag: tag.name,
            tagLocation: tag.location,
          });
        } else if (candidates.size > 1) {
          if ((ambiguousCandidateCount += candidates.size) > LIMIT)
            throw new Error('Invalid scenario tag trace input');
          ambiguousMappings.push({
            path: location.path,
            line: location.line,
            scenario: scenario.name,
            tag: tag.name,
            tagLocation: tag.location,
            candidates: [...candidates.entries()]
              .sort(([a], [b]) => compare(a, b))
              .map(([, reference]) => reference),
          });
        } else {
          const reference = candidates.values().next().value as RequirementTraceReference;
          refs.set(refKey(reference), reference);
        }
      }
      scenarios.push({
        path: location.path,
        line: location.line,
        name: scenario.name,
        references: [...refs.values()],
      });
    }
  };

  for (const feature of input.features) {
    if (
      !feature ||
      typeof feature !== 'object' ||
      !locationValid(feature.location) ||
      (feature.scenarios !== undefined && !Array.isArray(feature.scenarios)) ||
      (feature.rules !== undefined && !Array.isArray(feature.rules))
    )
      throw new Error('Invalid scenario tag trace input');
    const featureTags = collectTags(feature.tags);
    for (const scenario of feature.scenarios ?? []) addScenario(scenario, featureTags);
    for (const rule of feature.rules ?? []) {
      if (
        !rule ||
        typeof rule !== 'object' ||
        !locationValid(rule.location) ||
        !Array.isArray(rule.scenarios)
      )
        throw new Error('Invalid scenario tag trace input');
      const inherited = [...featureTags, ...collectTags(rule.tags)];
      for (const scenario of rule.scenarios) addScenario(scenario, inherited);
    }
  }
  const trace = correlateRequirementTraceLinks({
    scenarios,
    linkedTargets: input.linkedTargets,
    inventoryComplete: input.inventoryComplete,
  });
  const sort = <T extends { path: string; line: number; scenario: string; tag: string }>(
    a: T,
    b: T,
  ) =>
    compare(a.path, b.path) ||
    a.line - b.line ||
    compare(a.scenario, b.scenario) ||
    compare(a.tag, b.tag);
  unmapped.sort(sort);
  ambiguousMappings.sort(sort);
  return { trace, unmapped, ambiguousMappings };
}
