import {
  correlateRequirementScenarioCoverage,
  type RequirementScenarioLocation,
} from './requirement-scenario-coverage.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceScenario,
} from './requirement-trace-links.js';

export const SPEC_TRACE_SCENARIO_SELECTION_VERSION = '1.0.0';

export interface RequirementScenarioSelectionLocation {
  readonly path: string;
  readonly line: number;
  readonly scenario: string;
  readonly status: 'selected' | 'excluded';
}

export interface RequirementScenarioSelectionTarget extends AuthorizedRequirementTraceTarget {
  readonly status: 'selected' | 'excluded_only' | 'unreferenced' | 'unknown' | 'ambiguous';
  readonly evidenceLevel: 'model_inferred';
  readonly selectedScenarios: readonly RequirementScenarioLocation[];
  readonly excludedScenarios: readonly RequirementScenarioLocation[];
  readonly candidates?: readonly AuthorizedRequirementTraceTarget[];
}

const LIMIT = 10000;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (target: AuthorizedRequirementTraceTarget) =>
  JSON.stringify([target.kind, target.identifier]);
const locationKey = (location: RequirementScenarioSelectionLocation) =>
  JSON.stringify([location.path, location.line, location.scenario]);

/** The caller must authorize targets and bind both inventories to the same snapshot. */
export function correlateRequirementScenarioSelection(input: {
  readonly scenarios: readonly RequirementTraceScenario[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  readonly selection: readonly RequirementScenarioSelectionLocation[];
  readonly selectionComplete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.scenarios) ||
    !Array.isArray(input.authorizedTargets) ||
    !Array.isArray(input.selection) ||
    input.scenarios.length > LIMIT ||
    input.authorizedTargets.length > LIMIT ||
    input.selection.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean' ||
    typeof input.selectionComplete !== 'boolean'
  )
    throw new Error('Invalid scenario selection input');

  const coverage = correlateRequirementScenarioCoverage({
    scenarios: input.scenarios,
    authorizedTargets: input.authorizedTargets,
    inventoryComplete: input.inventoryComplete,
  });
  const authorizedReferences = new Set(input.authorizedTargets.map(refKey));
  for (const scenario of input.scenarios) {
    if (!scenario || !Array.isArray(scenario.references))
      throw new Error('Invalid scenario selection input');
    for (const reference of scenario.references) {
      if (!authorizedReferences.has(refKey(reference)))
        throw new Error('Unauthorized requirement scenario reference');
    }
  }

  const scenarioLocations = new Set<string>();
  for (const scenario of input.scenarios) {
    if (
      scenario &&
      typeof scenario.path === 'string' &&
      Number.isSafeInteger(scenario.line) &&
      typeof scenario.name === 'string'
    )
      scenarioLocations.add(
        locationKey({
          path: scenario.path,
          line: scenario.line,
          scenario: scenario.name,
          status: 'selected',
        }),
      );
  }

  const selectionByLocation = new Map<string, 'selected' | 'excluded'>();
  for (const row of input.selection) {
    if (
      !row ||
      typeof row !== 'object' ||
      typeof row.path !== 'string' ||
      !Number.isSafeInteger(row.line) ||
      row.line < 1 ||
      typeof row.scenario !== 'string' ||
      row.scenario.length === 0 ||
      row.scenario.length > 256 ||
      (row.status !== 'selected' && row.status !== 'excluded') ||
      !scenarioLocations.has(locationKey(row))
    )
      throw new Error('Invalid scenario selection inventory');
    const key = locationKey(row);
    const previous = selectionByLocation.get(key);
    if (previous && previous !== row.status)
      throw new Error('Contradictory scenario selection rows');
    selectionByLocation.set(key, row.status);
  }
  if (
    input.selectionComplete &&
    [...scenarioLocations].some((key) => !selectionByLocation.has(key))
  )
    throw new Error('Invalid scenario selection inventory');

  const targets: RequirementScenarioSelectionTarget[] = coverage.targets.map((target) => {
    if (target.status === 'ambiguous')
      return {
        kind: target.kind,
        identifier: target.identifier,
        ...(target.source === undefined ? {} : { source: target.source }),
        status: 'ambiguous',
        evidenceLevel: 'model_inferred',
        selectedScenarios: [],
        excludedScenarios: [],
        ...(target.candidates === undefined ? {} : { candidates: target.candidates }),
      };
    if (target.status === 'unreferenced')
      return {
        kind: target.kind,
        identifier: target.identifier,
        ...(target.source === undefined ? {} : { source: target.source }),
        status: 'unreferenced',
        evidenceLevel: 'model_inferred',
        selectedScenarios: [],
        excludedScenarios: [],
      };
    if (target.status === 'unknown')
      return {
        kind: target.kind,
        identifier: target.identifier,
        ...(target.source === undefined ? {} : { source: target.source }),
        status: 'unknown',
        evidenceLevel: 'model_inferred',
        selectedScenarios: [],
        excludedScenarios: [],
      };
    const selectedScenarios = target.scenarios.filter(
      (location) =>
        selectionByLocation.get(locationKey({ ...location, status: 'selected' })) === 'selected',
    );
    const excludedScenarios = target.scenarios
      .filter(
        (location) =>
          selectionByLocation.get(locationKey({ ...location, status: 'excluded' })) === 'excluded',
      )
      .map((location) => ({ ...location, evidenceLevel: 'model_inferred' as const }));
    const allReferencesKnown =
      selectedScenarios.length + excludedScenarios.length === target.scenarios.length;
    const status =
      selectedScenarios.length > 0
        ? 'selected'
        : input.selectionComplete && allReferencesKnown && excludedScenarios.length > 0
          ? 'excluded_only'
          : 'unknown';
    return {
      kind: target.kind,
      identifier: target.identifier,
      ...(target.source === undefined ? {} : { source: target.source }),
      status,
      evidenceLevel: 'model_inferred',
      selectedScenarios,
      excludedScenarios,
    };
  });

  targets.sort(
    (a, b) => compare(refKey(a), refKey(b)) || compare(JSON.stringify(a), JSON.stringify(b)),
  );
  return { version: SPEC_TRACE_SCENARIO_SELECTION_VERSION, targets };
}
