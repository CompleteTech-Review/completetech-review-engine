import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceScenario,
} from './requirement-trace-links.js';

export const REQUIREMENT_SCENARIO_COVERAGE_VERSION = '1.0.0';

export interface RequirementScenarioLocation {
  readonly path: string;
  readonly line: number;
  readonly scenario: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface RequirementScenarioCoverageTarget extends AuthorizedRequirementTraceTarget {
  readonly status: 'referenced' | 'unreferenced' | 'unknown' | 'ambiguous';
  readonly scenarios: readonly RequirementScenarioLocation[];
  readonly candidates?: readonly AuthorizedRequirementTraceTarget[];
}

const LIMIT = 10000;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (target: AuthorizedRequirementTraceTarget) =>
  JSON.stringify([target.kind, target.identifier]);
const targetKey = (target: AuthorizedRequirementTraceTarget) =>
  JSON.stringify([target.kind, target.identifier, target.source ?? null]);
const locationKey = (location: RequirementScenarioLocation) =>
  JSON.stringify([location.path, location.line, location.scenario]);

/** The caller must authenticate and authorize targets and bind both inputs to one snapshot. */
export function correlateRequirementScenarioCoverage(input: {
  readonly scenarios: readonly RequirementTraceScenario[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.scenarios) ||
    !Array.isArray(input.authorizedTargets) ||
    input.authorizedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  )
    throw new Error('Invalid requirement scenario coverage input');

  const uniqueTargets = new Map<string, AuthorizedRequirementTraceTarget>();
  for (const target of input.authorizedTargets) {
    if (!target || typeof target !== 'object')
      throw new Error('Invalid requirement scenario coverage input');
    const projectedTarget = {
      kind: target.kind,
      identifier: target.identifier,
      ...(target.source === undefined ? {} : { source: target.source }),
    };
    uniqueTargets.set(targetKey(projectedTarget), projectedTarget);
  }

  const correlation = correlateRequirementTraceLinks({
    scenarios: input.scenarios,
    linkedTargets: [...uniqueTargets.values()],
    inventoryComplete: input.inventoryComplete,
  });
  const resolvedByTarget = new Map<string, Map<string, RequirementScenarioLocation>>();
  for (const row of correlation.resolved) {
    const key = refKey(row);
    const locations = resolvedByTarget.get(key) ?? new Map();
    const location = {
      path: row.path,
      line: row.line,
      scenario: row.scenario,
      evidenceLevel: row.evidenceLevel,
    } as const;
    locations.set(locationKey(location), location);
    resolvedByTarget.set(key, locations);
  }
  const targetsByReference = new Map<string, AuthorizedRequirementTraceTarget[]>();
  for (const target of uniqueTargets.values()) {
    const key = refKey(target);
    const candidates = targetsByReference.get(key) ?? [];
    candidates.push(target);
    targetsByReference.set(key, candidates);
  }
  const ambiguousByTarget = new Map(
    [...targetsByReference]
      .filter(([, candidates]) => candidates.length > 1)
      .map(([key, candidates]) => [
        key,
        [...candidates].sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b))),
      ]),
  );
  const targets: RequirementScenarioCoverageTarget[] = [...uniqueTargets.values()]
    .sort((a, b) => compare(refKey(a), refKey(b)) || compare(targetKey(a), targetKey(b)))
    .map((target) => {
      const key = refKey(target);
      const candidates = ambiguousByTarget.get(key);
      const scenarios = [...(resolvedByTarget.get(key)?.values() ?? [])].sort(
        (a, b) => compare(a.path, b.path) || a.line - b.line || compare(a.scenario, b.scenario),
      );
      if (candidates) {
        return {
          kind: target.kind,
          identifier: target.identifier,
          ...(target.source === undefined ? {} : { source: target.source }),
          status: 'ambiguous',
          scenarios: [],
          candidates,
        };
      }
      if (scenarios.length > 0)
        return {
          kind: target.kind,
          identifier: target.identifier,
          ...(target.source === undefined ? {} : { source: target.source }),
          status: 'referenced',
          scenarios,
        };
      return {
        kind: target.kind,
        identifier: target.identifier,
        ...(target.source === undefined ? {} : { source: target.source }),
        status: input.inventoryComplete ? 'unreferenced' : 'unknown',
        scenarios: [],
      };
    });

  return { version: REQUIREMENT_SCENARIO_COVERAGE_VERSION, targets };
}
