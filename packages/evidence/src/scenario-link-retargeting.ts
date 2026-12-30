import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceScenario,
} from './requirement-trace-links.js';

export const SCENARIO_LINK_RETARGETING_VERSION = '1.0.0';

export interface StableRequirementTraceScenario extends RequirementTraceScenario {
  /** Stable caller supplied identity, retained across path and line changes. */
  readonly identity: string;
}

export interface ScenarioLinkLocation {
  readonly path: string;
  readonly line: number;
  readonly scenario: string;
}

export type ScenarioRequirementAssociation = AuthorizedRequirementTraceTarget;

export interface ScenarioLinkRetargetingChange {
  readonly identity: string;
  readonly previous: ScenarioLinkLocation;
  readonly current: ScenarioLinkLocation;
  readonly added: readonly ScenarioRequirementAssociation[];
  readonly removed: readonly ScenarioRequirementAssociation[];
  readonly evidenceLevel: 'model_inferred';
}

export interface ScenarioLinkRetargetingUnknown {
  readonly identity: string;
  readonly previous?: ScenarioLinkLocation;
  readonly current?: ScenarioLinkLocation;
  readonly reason: 'ambiguous-target' | 'unresolved-reference' | 'incomplete-inventory';
}

interface ScenarioSnapshot {
  readonly scenarios: readonly StableRequirementTraceScenario[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}

const LIMIT = 10000;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const associationKey = (target: AuthorizedRequirementTraceTarget) =>
  JSON.stringify([target.kind, target.identifier, target.source ?? null]);
const location = (scenario: StableRequirementTraceScenario): ScenarioLinkLocation => ({
  path: scenario.path,
  line: scenario.line,
  scenario: scenario.name,
});

function validateIdentities(scenarios: readonly StableRequirementTraceScenario[]): void {
  if (scenarios.length > LIMIT) throw new Error('Invalid scenario link retargeting input');
  const identities = new Set<string>();
  for (const scenario of scenarios) {
    if (
      !scenario ||
      typeof scenario.identity !== 'string' ||
      scenario.identity.length === 0 ||
      scenario.identity.length > 256 ||
      identities.has(scenario.identity)
    )
      throw new Error('Invalid scenario link retargeting input');
    identities.add(scenario.identity);
  }
}

function scenarioAssociations(
  scenario: StableRequirementTraceScenario,
  snapshot: ScenarioSnapshot,
) {
  const correlation = correlateRequirementTraceLinks({
    scenarios: [scenario],
    linkedTargets: snapshot.authorizedTargets,
    inventoryComplete: snapshot.inventoryComplete,
  });
  if (correlation.ambiguous.length > 0) return { reason: 'ambiguous-target' as const };
  if (correlation.missing.length > 0) return { reason: 'unresolved-reference' as const };
  const targets = new Map<string, AuthorizedRequirementTraceTarget[]>();
  for (const target of snapshot.authorizedTargets) {
    const key = JSON.stringify([target.kind, target.identifier]);
    const candidates = targets.get(key) ?? [];
    candidates.push(target);
    targets.set(key, candidates);
  }
  const associations = correlation.resolved.map((row) => {
    const target = targets.get(JSON.stringify([row.kind, row.identifier]))?.[0];
    if (!target) throw new Error('Invalid requirement trace correlation');
    return target;
  });
  return {
    associations: new Map(associations.map((target) => [associationKey(target), target] as const)),
  };
}

/** Compares caller-normalized authorized requirement links for retained stable scenario identities. */
export function compareScenarioRequirementLinks(input: {
  readonly base: ScenarioSnapshot;
  readonly head: ScenarioSnapshot;
}) {
  if (!input?.base || !input?.head) throw new Error('Invalid scenario link retargeting input');
  for (const snapshot of [input.base, input.head]) {
    if (
      !Array.isArray(snapshot.scenarios) ||
      !Array.isArray(snapshot.authorizedTargets) ||
      typeof snapshot.inventoryComplete !== 'boolean'
    )
      throw new Error('Invalid scenario link retargeting input');
  }
  validateIdentities(input.base.scenarios);
  validateIdentities(input.head.scenarios);

  const baseByIdentity = new Map(
    input.base.scenarios.map((scenario) => [scenario.identity, scenario]),
  );
  const headByIdentity = new Map(
    input.head.scenarios.map((scenario) => [scenario.identity, scenario]),
  );
  const changed: ScenarioLinkRetargetingChange[] = [];
  const unknown: ScenarioLinkRetargetingUnknown[] = [];

  for (const identity of [...baseByIdentity.keys()]
    .filter((key) => headByIdentity.has(key))
    .sort(compare)) {
    const previous = baseByIdentity.get(identity)!;
    const current = headByIdentity.get(identity)!;
    const previousLocation = location(previous);
    const currentLocation = location(current);
    if (!input.base.inventoryComplete || !input.head.inventoryComplete) {
      unknown.push({
        identity,
        previous: previousLocation,
        current: currentLocation,
        reason: 'incomplete-inventory',
      });
      continue;
    }
    const before = scenarioAssociations(previous, input.base);
    const after = scenarioAssociations(current, input.head);
    if ('reason' in before) {
      unknown.push({
        identity,
        previous: previousLocation,
        current: currentLocation,
        reason: before.reason,
      });
      continue;
    }
    if ('reason' in after) {
      unknown.push({
        identity,
        previous: previousLocation,
        current: currentLocation,
        reason: after.reason,
      });
      continue;
    }
    const oldAssociations = before.associations;
    const newAssociations = after.associations;
    const removed = [...oldAssociations]
      .filter(([key]) => !newAssociations.has(key))
      .map(([, target]) => target)
      .sort((a, b) => compare(associationKey(a), associationKey(b)));
    const added = [...newAssociations]
      .filter(([key]) => !oldAssociations.has(key))
      .map(([, target]) => target)
      .sort((a, b) => compare(associationKey(a), associationKey(b)));
    if (added.length > 0 || removed.length > 0)
      changed.push({
        identity,
        previous: previousLocation,
        current: currentLocation,
        added,
        removed,
        evidenceLevel: 'model_inferred',
      });
  }

  changed.sort((a, b) => compare(a.identity, b.identity));
  unknown.sort((a, b) => compare(a.identity, b.identity));
  return { version: SCENARIO_LINK_RETARGETING_VERSION, changed, unknown };
}
