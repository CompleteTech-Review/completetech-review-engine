import {
  compareGherkinStepOutcomes,
  type GherkinOutcomeScenario,
  type GherkinStepOutcomesRevisionInput,
} from './gherkin-step-outcomes.js';
import type { AuthorizedRequirementTraceTarget } from './requirement-trace-links.js';

/** Internal, offline comparison of requirement assertion coverage in Gherkin. */
export const GHERKIN_ASSERTION_TRACE_LOSS_VERSION = '1.0.0';

export type GherkinAssertionScenario = GherkinOutcomeScenario;
export type GherkinAssertionRevisionInput = GherkinStepOutcomesRevisionInput;

export interface GherkinAssertionScenarioLocation {
  readonly scenarioId: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinAssertionRequirementInventory {
  readonly contributingScenarios: readonly GherkinAssertionScenarioLocation[];
  readonly assertionScenarios: readonly GherkinAssertionScenarioLocation[];
  readonly inventoryComplete: boolean;
}

export interface GherkinAssertionRequirementLoss {
  readonly kind: AuthorizedRequirementTraceTarget['kind'];
  readonly identifier: string;
  readonly source?: string;
  readonly reason: 'all-assertion-scenarios-lost';
  readonly status: 'lost';
  readonly previousAssertionScenarios: readonly GherkinAssertionScenarioLocation[];
  readonly headScenarios: readonly GherkinAssertionScenarioLocation[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinAssertionUnknown {
  readonly kind?: AuthorizedRequirementTraceTarget['kind'];
  readonly identifier?: string;
  readonly scenarioId?: string;
  readonly reason:
    | 'incomplete-inventory'
    | 'ambiguous-link'
    | 'tag-removed'
    | 'unresolved-step-context'
    | 'incomplete-input';
  readonly stage: 'previous' | 'head' | 'comparison';
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinAssertionRequirementSummary {
  readonly kind: AuthorizedRequirementTraceTarget['kind'];
  readonly identifier: string;
  readonly source?: string;
  readonly status: 'has-assertion' | 'no-assertion' | 'unknown';
  readonly previous: GherkinAssertionRequirementInventory;
  readonly head: GherkinAssertionRequirementInventory;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const targetKey = (target: AuthorizedRequirementTraceTarget) =>
  JSON.stringify([target.kind, target.identifier, target.source ?? null]);
const refKey = (target: { kind: string; identifier: string }) =>
  JSON.stringify([target.kind, target.identifier]);
const locationKey = (location: GherkinAssertionScenarioLocation) =>
  JSON.stringify([location.scenarioId, location.path, location.line, location.name]);

function inventory(
  revision: GherkinAssertionRevisionInput,
  target: AuthorizedRequirementTraceTarget,
  statusById: Map<string, string>,
): GherkinAssertionRequirementInventory {
  const authorized = revision.authorizedTargets.some(
    (candidate) => targetKey(candidate) === targetKey(target),
  );
  const contributing = new Map<string, GherkinAssertionScenarioLocation>();
  for (const scenario of authorized ? revision.scenarios : []) {
    if (!scenario.references.some((reference) => refKey(reference) === refKey(target))) continue;
    const location = {
      scenarioId: scenario.id,
      path: scenario.path,
      line: scenario.line,
      name: scenario.name,
      evidenceLevel: 'model_inferred' as const,
    };
    contributing.set(locationKey(location), location);
  }
  const contributingScenarios = [...contributing.values()].sort(
    (a, b) => compare(a.path, b.path) || a.line - b.line || compare(a.scenarioId, b.scenarioId),
  );
  const assertionScenarios = contributingScenarios.filter(
    (scenario) => statusById.get(scenario.scenarioId) === 'has_outcome',
  );
  return {
    contributingScenarios,
    assertionScenarios,
    inventoryComplete: revision.inventoryComplete,
  };
}

/**
 * Compares complete, caller-normalized requirement and scenario inventories.
 * It reuses step outcome correlation, including caller-resolved inherited
 * keywords. Results describe specification structure and never test execution.
 */
export function compareGherkinAssertionTraceLoss(input: {
  readonly previous: GherkinAssertionRevisionInput;
  readonly head: GherkinAssertionRevisionInput;
}) {
  if (!input?.previous || !input?.head)
    throw new Error('Invalid gherkin assertion trace loss input');
  const stepComparison = compareGherkinStepOutcomes(input);
  const statuses = (revision: GherkinAssertionRevisionInput) =>
    new Map(
      stepComparison[revision === input.previous ? 'previous' : 'head'].scenarioStatuses.map(
        (scenario) => [scenario.id, scenario.status],
      ),
    );
  const previousStatus = statuses(input.previous);
  const headStatus = statuses(input.head);
  const previousTargets = new Map(
    input.previous.authorizedTargets.map((target) => [targetKey(target), target]),
  );
  const headTargets = new Map(
    input.head.authorizedTargets.map((target) => [targetKey(target), target]),
  );
  const targets = new Map([...previousTargets, ...headTargets]);
  const requirements: GherkinAssertionRequirementSummary[] = [];
  const requirementLosses: GherkinAssertionRequirementLoss[] = [];
  const unknown: GherkinAssertionUnknown[] = [];
  const scenarioLosses = stepComparison.losses;

  const addUnknown = (entry: GherkinAssertionUnknown) => {
    const key = JSON.stringify(entry);
    if (!unknown.some((item) => JSON.stringify(item) === key)) unknown.push(entry);
  };

  for (const target of [...targets.values()].sort((a, b) => compare(targetKey(a), targetKey(b)))) {
    const before = inventory(input.previous, target, previousStatus);
    const after = inventory(input.head, target, headStatus);
    let uncertain = false;
    if (!input.previous.inventoryComplete || !input.head.inventoryComplete) {
      uncertain = true;
      addUnknown({
        kind: target.kind,
        identifier: target.identifier,
        reason: 'incomplete-inventory',
        stage: 'comparison',
        evidenceLevel: 'model_inferred',
      });
    }
    if (
      !input.previous.parseComplete ||
      !input.head.parseComplete ||
      !input.previous.dialectKnown ||
      !input.head.dialectKnown
    ) {
      uncertain = true;
      addUnknown({
        kind: target.kind,
        identifier: target.identifier,
        reason: 'incomplete-input',
        stage: 'comparison',
        evidenceLevel: 'model_inferred',
      });
    }
    const sameReferenceExists = (revision: GherkinAssertionRevisionInput) =>
      revision.authorizedTargets.some(
        (candidate) => candidate.kind === target.kind && candidate.identifier === target.identifier,
      );
    if (!sameReferenceExists(input.previous) || !sameReferenceExists(input.head)) {
      uncertain = true;
      addUnknown({
        kind: target.kind,
        identifier: target.identifier,
        reason: 'incomplete-input',
        stage: 'comparison',
        evidenceLevel: 'model_inferred',
      });
    }
    const previousSources = input.previous.authorizedTargets
      .filter(
        (candidate) => candidate.kind === target.kind && candidate.identifier === target.identifier,
      )
      .map((candidate) => candidate.source ?? null);
    const headSources = input.head.authorizedTargets
      .filter(
        (candidate) => candidate.kind === target.kind && candidate.identifier === target.identifier,
      )
      .map((candidate) => candidate.source ?? null);
    if (previousSources.some((source) => !headSources.includes(source))) {
      uncertain = true;
      addUnknown({
        kind: target.kind,
        identifier: target.identifier,
        reason: 'ambiguous-link',
        stage: 'comparison',
        evidenceLevel: 'model_inferred',
      });
    }

    for (const scenario of input.previous.scenarios) {
      if (!scenario.references.some((reference) => refKey(reference) === refKey(target))) continue;
      const next = input.head.scenarios.find((candidate) => candidate.id === scenario.id);
      if (next && !next.references.some((reference) => refKey(reference) === refKey(target))) {
        uncertain = true;
        addUnknown({
          kind: target.kind,
          identifier: target.identifier,
          scenarioId: scenario.id,
          reason: 'tag-removed',
          stage: 'head',
          evidenceLevel: 'model_inferred',
        });
      }
    }
    for (const inconclusive of stepComparison.inconclusive) {
      const revision = inconclusive.stage === 'previous' ? input.previous : input.head;
      const linkedScenario = revision.scenarios.find(
        (scenario) => scenario.id === inconclusive.scenarioId,
      );
      const relevant =
        inconclusive.kind === target.kind && inconclusive.identifier === target.identifier;
      const scenarioRelevant = linkedScenario?.references.some(
        (reference) => refKey(reference) === refKey(target),
      );
      if (relevant || scenarioRelevant) {
        uncertain = true;
        const reason =
          inconclusive.reason === 'ambiguous_link'
            ? 'ambiguous-link'
            : inconclusive.reason === 'unresolved_step_keyword'
              ? 'unresolved-step-context'
              : 'incomplete-input';
        addUnknown({
          kind: target.kind,
          identifier: target.identifier,
          scenarioId: inconclusive.scenarioId,
          reason,
          stage: inconclusive.stage,
          evidenceLevel: 'model_inferred',
        });
      }
    }

    const status: GherkinAssertionRequirementSummary['status'] = uncertain
      ? 'unknown'
      : after.assertionScenarios.length > 0
        ? 'has-assertion'
        : 'no-assertion';
    requirements.push({
      kind: target.kind,
      identifier: target.identifier,
      ...(target.source === undefined ? {} : { source: target.source }),
      status,
      previous: before,
      head: after,
    });
    if (
      !uncertain &&
      before.assertionScenarios.length > 0 &&
      after.assertionScenarios.length === 0
    ) {
      requirementLosses.push({
        kind: target.kind,
        identifier: target.identifier,
        ...(target.source === undefined ? {} : { source: target.source }),
        reason: 'all-assertion-scenarios-lost',
        status: 'lost',
        previousAssertionScenarios: before.assertionScenarios,
        headScenarios: after.contributingScenarios,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    version: GHERKIN_ASSERTION_TRACE_LOSS_VERSION,
    evidenceLevel: 'model_inferred' as const,
    representsTestExecution: false as const,
    requirements,
    scenarioLosses,
    requirementLosses,
    unknown: unknown.sort(
      (a, b) => compare(a.reason, b.reason) || compare(a.scenarioId ?? '', b.scenarioId ?? ''),
    ),
  };
}
