/** Offline trace projection over caller-decoded Gherkin rule transfers; no parser or I/O is used. */
import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceScenario,
} from './requirement-trace-links.js';

export const GHERKIN_RULE_TRANSFER_VERSION = '1.0.0';
const LIMIT = 10_000;
const MAX_LINE = 1_000_000;
const INVALID_INPUT = 'Invalid Gherkin rule transfer input';

export interface GherkinRuleTransferStep {
  readonly id: string;
}

export interface GherkinRuleTransferRule {
  readonly id: string;
  readonly backgroundSteps: readonly GherkinRuleTransferStep[];
}

export type GherkinRuleMembership =
  | { readonly scope: 'feature' }
  | { readonly scope: 'rule'; readonly ruleId: string }
  | { readonly scope: 'unknown' };

export interface GherkinRuleTransferScenario {
  readonly id: string;
  readonly line: number;
  readonly name: string;
  readonly membership: GherkinRuleMembership;
  readonly references: readonly RequirementTraceReference[];
}

export interface GherkinRuleTransferFeature {
  readonly path: string;
  readonly backgroundSteps: readonly GherkinRuleTransferStep[];
  readonly rules: readonly GherkinRuleTransferRule[];
  readonly scenarios: readonly GherkinRuleTransferScenario[];
}

export interface GherkinRuleTransferSnapshot {
  readonly features: readonly GherkinRuleTransferFeature[];
  readonly complete: boolean;
}

export interface GherkinRuleTransferRecord {
  readonly scenarioId: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly beforePath: string;
  readonly beforeLine: number;
  readonly beforeMembership: GherkinRuleMembership;
  readonly afterMembership: GherkinRuleMembership;
  readonly scope: 'complete' | 'incomplete';
  readonly beforeEffectiveStepIds: readonly string[];
  readonly afterEffectiveStepIds: readonly string[];
  readonly lostStepIds: readonly string[];
  readonly gainedStepIds: readonly string[];
  readonly retainedStepIds: readonly string[];
  readonly orderChanged: boolean;
  readonly backgroundChanged: boolean | null;
  readonly affectedRequirementKeys: readonly string[];
}

interface IndexedScenario {
  readonly path: string;
  readonly scenario: GherkinRuleTransferScenario;
  readonly effectiveStepIds: readonly string[] | null;
}

const validText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MAX_LINE;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function validateSteps(steps: unknown): readonly string[] {
  if (!Array.isArray(steps) || steps.length > LIMIT) throw new Error(INVALID_INPUT);
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const step of steps) {
    if (!step || typeof step !== 'object' || !validText(step.id, 128) || seen.has(step.id)) {
      throw new Error(INVALID_INPUT);
    }
    seen.add(step.id);
    ids.push(step.id);
  }
  return ids;
}

function validateMembership(membership: unknown, ruleIds: Set<string>): GherkinRuleMembership {
  if (!membership || typeof membership !== 'object') throw new Error(INVALID_INPUT);
  const candidate = membership as { scope?: unknown; ruleId?: unknown };
  if (candidate.scope === 'feature') return { scope: 'feature' };
  if (candidate.scope === 'unknown') return { scope: 'unknown' };
  if (
    candidate.scope === 'rule' &&
    validText(candidate.ruleId, 128) &&
    ruleIds.has(candidate.ruleId)
  ) {
    return { scope: 'rule', ruleId: candidate.ruleId };
  }
  throw new Error(INVALID_INPUT);
}

function indexSnapshot(snapshot: GherkinRuleTransferSnapshot): Map<string, IndexedScenario> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !Array.isArray(snapshot.features) ||
    snapshot.features.length > LIMIT ||
    typeof snapshot.complete !== 'boolean'
  ) {
    throw new Error(INVALID_INPUT);
  }

  const paths = new Set<string>();
  const scenariosById = new Map<string, IndexedScenario>();
  let normalizedRecordCount = 0;

  for (const feature of snapshot.features) {
    if (
      !feature ||
      typeof feature !== 'object' ||
      !validText(feature.path, 512) ||
      !/^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(feature.path) ||
      paths.has(feature.path) ||
      !Array.isArray(feature.rules) ||
      !Array.isArray(feature.scenarios)
    ) {
      throw new Error(INVALID_INPUT);
    }
    paths.add(feature.path);

    const featureStepIds = validateSteps(feature.backgroundSteps);
    normalizedRecordCount +=
      featureStepIds.length + feature.rules.length + feature.scenarios.length;
    if (normalizedRecordCount > LIMIT) throw new Error(INVALID_INPUT);

    const rulesById = new Map<string, readonly string[]>();
    for (const rule of feature.rules) {
      if (!rule || typeof rule !== 'object' || !validText(rule.id, 128) || rulesById.has(rule.id)) {
        throw new Error(INVALID_INPUT);
      }
      const ruleStepIds = validateSteps(rule.backgroundSteps);
      normalizedRecordCount += ruleStepIds.length;
      if (normalizedRecordCount > LIMIT) throw new Error(INVALID_INPUT);
      rulesById.set(rule.id, ruleStepIds);
    }

    const ruleIdSet = new Set(rulesById.keys());
    for (const scenario of feature.scenarios) {
      if (
        !scenario ||
        typeof scenario !== 'object' ||
        !validText(scenario.id, 128) ||
        scenariosById.has(scenario.id) ||
        !validLine(scenario.line) ||
        !validText(scenario.name, 256) ||
        !Array.isArray(scenario.references)
      ) {
        throw new Error(INVALID_INPUT);
      }
      const membership = validateMembership(scenario.membership, ruleIdSet);
      const effectiveStepIds =
        membership.scope === 'unknown'
          ? null
          : membership.scope === 'feature'
            ? featureStepIds
            : [...featureStepIds, ...(rulesById.get(membership.ruleId) ?? [])];

      scenariosById.set(scenario.id, {
        path: feature.path,
        scenario: {
          ...scenario,
          membership,
        },
        effectiveStepIds,
      });
    }
  }

  return scenariosById;
}

function sameMembership(
  beforePath: string,
  before: GherkinRuleMembership,
  afterPath: string,
  after: GherkinRuleMembership,
): boolean {
  if (beforePath !== afterPath) return false;
  if (before.scope !== after.scope) return false;
  if (before.scope === 'rule' && after.scope === 'rule') return before.ruleId === after.ruleId;
  return true;
}

function combineReferences(
  beforeRefs: readonly RequirementTraceReference[],
  afterRefs: readonly RequirementTraceReference[],
): readonly RequirementTraceReference[] {
  const combined = new Map<string, RequirementTraceReference>();
  for (const ref of [...beforeRefs, ...afterRefs]) {
    if (!ref || typeof ref !== 'object') throw new Error(INVALID_INPUT);
    combined.set(JSON.stringify([ref.kind, ref.identifier]), ref);
  }
  return [...combined.entries()].sort(([a], [b]) => compare(a, b)).map(([, ref]) => ref);
}

/** Caller authenticates scope, supplies decoded snapshots and authorizes target links. */
export function traceGherkinRuleTransfers(input: {
  readonly before: GherkinRuleTransferSnapshot;
  readonly after: GherkinRuleTransferSnapshot;
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}) {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.linkedTargets) ||
    input.linkedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  ) {
    throw new Error(INVALID_INPUT);
  }

  const beforeById = indexSnapshot(input.before);
  const afterById = indexSnapshot(input.after);

  const transfers: GherkinRuleTransferRecord[] = [];
  const affected: RequirementTraceScenario[] = [];

  for (const [scenarioId, beforeEntry] of beforeById) {
    const afterEntry = afterById.get(scenarioId);
    if (!afterEntry) continue;

    const beforeMembership = beforeEntry.scenario.membership;
    const afterMembership = afterEntry.scenario.membership;
    const membershipUnknown =
      beforeMembership.scope === 'unknown' || afterMembership.scope === 'unknown';

    if (
      !membershipUnknown &&
      sameMembership(beforeEntry.path, beforeMembership, afterEntry.path, afterMembership)
    ) {
      continue;
    }

    const references = combineReferences(
      beforeEntry.scenario.references,
      afterEntry.scenario.references,
    );
    const requirementKeys = [...new Set(references.map((ref) => ref.identifier))].sort(compare);

    if (membershipUnknown) {
      transfers.push({
        scenarioId,
        path: afterEntry.path,
        line: afterEntry.scenario.line,
        name: afterEntry.scenario.name,
        beforePath: beforeEntry.path,
        beforeLine: beforeEntry.scenario.line,
        beforeMembership,
        afterMembership,
        scope: 'incomplete',
        beforeEffectiveStepIds: beforeEntry.effectiveStepIds ?? [],
        afterEffectiveStepIds: afterEntry.effectiveStepIds ?? [],
        lostStepIds: [],
        gainedStepIds: [],
        retainedStepIds: [],
        orderChanged: false,
        backgroundChanged: null,
        affectedRequirementKeys: requirementKeys,
      });
      affected.push({
        path: afterEntry.path,
        line: afterEntry.scenario.line,
        name: afterEntry.scenario.name,
        references,
      });
      continue;
    }

    const beforeSteps = beforeEntry.effectiveStepIds ?? [];
    const afterSteps = afterEntry.effectiveStepIds ?? [];
    const beforeSet = new Set(beforeSteps);
    const afterSet = new Set(afterSteps);

    const lostStepIds = beforeSteps.filter((id) => !afterSet.has(id));
    const gainedStepIds = afterSteps.filter((id) => !beforeSet.has(id));
    const retainedStepIds = afterSteps.filter((id) => beforeSet.has(id));
    const beforeRetained = beforeSteps.filter((id) => afterSet.has(id));
    const orderChanged =
      beforeRetained.length !== retainedStepIds.length ||
      beforeRetained.some((id, index) => id !== retainedStepIds[index]);
    const backgroundChanged = lostStepIds.length > 0 || gainedStepIds.length > 0 || orderChanged;

    transfers.push({
      scenarioId,
      path: afterEntry.path,
      line: afterEntry.scenario.line,
      name: afterEntry.scenario.name,
      beforePath: beforeEntry.path,
      beforeLine: beforeEntry.scenario.line,
      beforeMembership,
      afterMembership,
      scope: 'complete',
      beforeEffectiveStepIds: beforeSteps,
      afterEffectiveStepIds: afterSteps,
      lostStepIds,
      gainedStepIds,
      retainedStepIds,
      orderChanged,
      backgroundChanged,
      affectedRequirementKeys: backgroundChanged ? requirementKeys : [],
    });

    if (backgroundChanged) {
      affected.push({
        path: afterEntry.path,
        line: afterEntry.scenario.line,
        name: afterEntry.scenario.name,
        references,
      });
    }
  }

  transfers.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.line - b.line ||
      compare(a.name, b.name) ||
      compare(a.scenarioId, b.scenarioId),
  );
  affected.sort((a, b) => compare(a.path, b.path) || a.line - b.line || compare(a.name, b.name));

  const correlation = correlateRequirementTraceLinks({
    scenarios: affected,
    linkedTargets: input.linkedTargets,
    inventoryComplete:
      input.inventoryComplete &&
      input.before.complete &&
      input.after.complete &&
      transfers.every((transfer) => transfer.scope === 'complete'),
  });

  return {
    version: GHERKIN_RULE_TRANSFER_VERSION,
    transfers,
    correlation,
  };
}
