import type { RequirementTraceReference } from './requirement-trace-links.js';

export const GHERKIN_RULE_TAG_INHERITANCE_VERSION = '1.0.0';
const LIMIT = 10_000;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);
const validText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const validLocation = (value: unknown): value is GherkinTagLocation => {
  if (!value || typeof value !== 'object') return false;
  const location = value as GherkinTagLocation;
  return (
    validText(location.path, 512) &&
    /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(location.path) &&
    Number.isSafeInteger(location.line) &&
    location.line > 0 &&
    location.line <= 1_000_000
  );
};

export interface GherkinTagLocation {
  readonly path: string;
  readonly line: number;
}
export interface GherkinRequirementTag {
  readonly name: string;
  readonly location: GherkinTagLocation;
}
export interface GherkinTagExampleBlock {
  readonly id: string;
  readonly name: string;
  readonly location: GherkinTagLocation;
  readonly tags: readonly GherkinRequirementTag[];
}
export interface GherkinTagScenario {
  readonly id: string;
  readonly name: string;
  readonly location: GherkinTagLocation;
  readonly tags: readonly GherkinRequirementTag[];
  readonly examples?: readonly GherkinTagExampleBlock[];
}
export interface GherkinTagRule {
  readonly id: string;
  readonly tags: readonly GherkinRequirementTag[];
  readonly scenarios: readonly GherkinTagScenario[];
}
export interface GherkinTagFeature {
  readonly path: string;
  readonly tags: readonly GherkinRequirementTag[];
  readonly scenarios?: readonly GherkinTagScenario[];
  readonly rules?: readonly GherkinTagRule[];
}
export interface GherkinTagSnapshot {
  readonly features: readonly GherkinTagFeature[];
  readonly complete: boolean;
}
export interface GherkinTagMapping {
  readonly tag: string;
  readonly references: readonly RequirementTraceReference[];
}
export interface GherkinTagSource {
  readonly scope: 'feature' | 'rule' | 'scenario' | 'examples';
  readonly tag: string;
  readonly location: GherkinTagLocation;
  readonly ruleId?: string;
  readonly blockId?: string;
}

interface EffectiveLink {
  reference: RequirementTraceReference;
  sources: GherkinTagSource[];
}
interface Entity {
  key: string;
  scenarioId: string;
  blockId?: string;
  name: string;
  location: GherkinTagLocation;
  links: Map<string, EffectiveLink>;
  uncertainReferences: Set<string>;
}
const invalid = () => new Error('Invalid Gherkin rule tag inheritance input');

function indexSnapshot(
  snapshot: GherkinTagSnapshot,
  mappings: Map<string, Map<string, RequirementTraceReference>>,
): { entities: Map<string, Entity>; duplicateKeys: Set<string> } {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !Array.isArray(snapshot.features) ||
    snapshot.features.length > LIMIT ||
    typeof snapshot.complete !== 'boolean'
  )
    throw invalid();
  const entities = new Map<string, Entity>();
  const duplicateKeys = new Set<string>();
  const duplicateScenarioIds = new Set<string>();
  const seenScenarioIds = new Set<string>();
  const featurePaths = new Set<string>();
  let count = 0;
  const checkTags = (tags: readonly GherkinRequirementTag[]) => {
    if (!Array.isArray(tags) || (count += tags.length) > LIMIT) throw invalid();
    for (const tag of tags)
      if (!tag || !validText(tag.name, 128) || !validLocation(tag.location)) throw invalid();
  };
  const addScenario = (
    scenario: GherkinTagScenario,
    inherited: readonly {
      tag: GherkinRequirementTag;
      scope: 'feature' | 'rule';
      ruleId?: string;
    }[],
  ) => {
    if (
      !scenario ||
      !validText(scenario.id, 128) ||
      !validText(scenario.name, 256) ||
      !validLocation(scenario.location) ||
      !Array.isArray(scenario.tags) ||
      (scenario.examples !== undefined && !Array.isArray(scenario.examples))
    )
      throw invalid();
    if (seenScenarioIds.has(scenario.id)) duplicateScenarioIds.add(scenario.id);
    seenScenarioIds.add(scenario.id);
    checkTags(scenario.tags);
    const blocks: (GherkinTagExampleBlock | undefined)[] = [
      undefined,
      ...(scenario.examples ?? []),
    ];
    if ((count += blocks.length) > LIMIT) throw invalid();
    for (const block of blocks) {
      if (
        block &&
        (!validText(block.id, 128) ||
          typeof block.name !== 'string' ||
          block.name.length > 256 ||
          !validLocation(block.location))
      )
        throw invalid();
      if (block) checkTags(block.tags);
      const key = block ? `${scenario.id}\u0000${block.id}` : scenario.id;
      const links = new Map<string, EffectiveLink>();
      const uncertainReferences = new Set<string>();
      const observations: {
        tag: GherkinRequirementTag;
        scope: GherkinTagSource['scope'];
        ruleId?: string;
        blockId?: string;
      }[] = [
        ...inherited,
        ...scenario.tags.map((tag) => ({ tag, scope: 'scenario' as const })),
        ...(block?.tags ?? []).map((tag) => ({
          tag,
          scope: 'examples' as const,
          ...(block ? { blockId: block.id } : {}),
        })),
      ];
      for (const item of observations) {
        const candidates = mappings.get(item.tag.name);
        if (candidates && candidates.size > 1)
          for (const candidate of candidates.keys()) uncertainReferences.add(candidate);
        if (!candidates || candidates.size !== 1) continue;
        const reference = candidates.values().next().value as RequirementTraceReference;
        const k = refKey(reference);
        const link = links.get(k) ?? { reference, sources: [] };
        link.sources.push({
          scope: item.scope,
          tag: item.tag.name,
          location: item.tag.location,
          ...(item.ruleId ? { ruleId: item.ruleId } : {}),
          ...(item.blockId ? { blockId: item.blockId } : {}),
        });
        links.set(k, link);
      }
      if (entities.has(key)) duplicateKeys.add(key);
      else
        entities.set(key, {
          key,
          scenarioId: scenario.id,
          ...(block ? { blockId: block.id } : {}),
          name: scenario.name,
          location: block?.location ?? scenario.location,
          links,
          uncertainReferences,
        });
    }
  };
  for (const feature of snapshot.features) {
    if (
      !feature ||
      !validText(feature.path, 512) ||
      !validLocation({ path: feature.path, line: 1 }) ||
      featurePaths.has(feature.path) ||
      !Array.isArray(feature.tags) ||
      (feature.scenarios !== undefined && !Array.isArray(feature.scenarios)) ||
      (feature.rules !== undefined && !Array.isArray(feature.rules))
    )
      throw invalid();
    featurePaths.add(feature.path);
    checkTags(feature.tags);
    const ft = feature.tags.map((tag: GherkinRequirementTag) => ({
      tag,
      scope: 'feature' as const,
    }));
    for (const scenario of feature.scenarios ?? []) addScenario(scenario, ft);
    const rules = new Set<string>();
    for (const rule of feature.rules ?? []) {
      if (!rule || !validText(rule.id, 128) || rules.has(rule.id) || !Array.isArray(rule.scenarios))
        throw invalid();
      rules.add(rule.id);
      checkTags(rule.tags);
      const inherited = [
        ...ft,
        ...rule.tags.map((tag: GherkinRequirementTag) => ({
          tag,
          scope: 'rule' as const,
          ruleId: rule.id,
        })),
      ];
      for (const scenario of rule.scenarios) addScenario(scenario, inherited);
    }
  }
  for (const [key, entity] of entities)
    if (duplicateScenarioIds.has(entity.scenarioId)) duplicateKeys.add(key);
  return { entities, duplicateKeys };
}

/** Compares effective requirement links per retained scenario and Examples block. */
export function traceGherkinRuleTagInheritance(input: {
  readonly before: GherkinTagSnapshot;
  readonly after: GherkinTagSnapshot;
  readonly tagMappings: readonly GherkinTagMapping[];
}) {
  if (!input || !Array.isArray(input.tagMappings) || input.tagMappings.length > LIMIT)
    throw invalid();
  const mapping = new Map<string, Map<string, RequirementTraceReference>>();
  let refs = 0;
  for (const entry of input.tagMappings) {
    if (
      !entry ||
      !validText(entry.tag, 128) ||
      !Array.isArray(entry.references) ||
      (refs += entry.references.length) > LIMIT
    )
      throw invalid();
    const candidates = mapping.get(entry.tag) ?? new Map<string, RequirementTraceReference>();
    for (const ref of entry.references) {
      if (
        !ref ||
        !['issue', 'project_requirement'].includes(ref.kind) ||
        !validText(ref.identifier, 256) ||
        !/^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(ref.identifier) ||
        !ref.identifier.includes('/')
      )
        throw invalid();
      candidates.set(refKey(ref), { kind: ref.kind, identifier: ref.identifier });
    }
    mapping.set(entry.tag, candidates);
  }
  const before = indexSnapshot(input.before, mapping);
  const after = indexSnapshot(input.after, mapping);
  const losses: {
    scenarioId: string;
    blockId?: string;
    path: string;
    line: number;
    scenario: string;
    kind: RequirementTraceReference['kind'];
    identifier: string;
    priorSources: GherkinTagSource[];
    evidenceLevel: 'model_inferred';
  }[] = [];
  const ambiguousIdentities: { key: string; side: 'before' | 'after' }[] = [];
  for (const key of before.duplicateKeys) ambiguousIdentities.push({ key, side: 'before' });
  for (const key of after.duplicateKeys) ambiguousIdentities.push({ key, side: 'after' });
  if (input.after.complete)
    for (const [key, prior] of before.entities) {
      if (before.duplicateKeys.has(key) || after.duplicateKeys.has(key)) continue;
      const current = after.entities.get(key);
      if (!current) continue;
      for (const [rk, link] of prior.links) {
        const unresolvedPreservation = current.uncertainReferences.has(rk);
        if (!current.links.has(rk) && !unresolvedPreservation)
          losses.push({
            scenarioId: prior.scenarioId,
            ...(prior.blockId ? { blockId: prior.blockId } : {}),
            path: current.location.path,
            line: current.location.line,
            scenario: current.name,
            ...link.reference,
            priorSources: link.sources.sort((a, b) =>
              compare(JSON.stringify(a), JSON.stringify(b)),
            ),
            evidenceLevel: 'model_inferred',
          });
      }
    }
  losses.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.line - b.line ||
      compare(a.scenario, b.scenario) ||
      compare(a.identifier, b.identifier) ||
      compare(a.blockId ?? '', b.blockId ?? ''),
  );
  ambiguousIdentities.sort((a, b) => compare(a.key, b.key) || compare(a.side, b.side));
  return {
    version: GHERKIN_RULE_TAG_INHERITANCE_VERSION,
    losses,
    ambiguousIdentities,
    complete: input.before.complete && input.after.complete,
  };
}
