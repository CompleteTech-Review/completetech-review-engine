import {
  correlateRequirementScenarioCoverage,
  type RequirementScenarioLocation,
} from './requirement-scenario-coverage.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceScenario,
} from './requirement-trace-links.js';

export const REQUIREMENT_SCENARIO_COVERAGE_LOSS_VERSION = '1.0.0';

export interface RequirementScenarioCoverageRevisionInput {
  readonly scenarios: readonly RequirementTraceScenario[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}

export interface RequirementScenarioCoverageLoss {
  readonly kind: AuthorizedRequirementTraceTarget['kind'];
  readonly identifier: string;
  readonly source?: string;
  readonly reason: 'removed-from-authorized-inventory' | 'last-scenario-reference-lost';
  readonly previousScenarios: readonly RequirementScenarioLocation[];
  readonly evidenceLevel: 'model_inferred';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const targetKey = (target: AuthorizedRequirementTraceTarget) =>
  JSON.stringify([target.kind, target.identifier, target.source ?? null]);

/**
 * Compares normalized scenario coverage from two caller-authorized revisions.
 * The caller must bind both inventories to their respective revisions and
 * authenticate and authorize each target set.
 */
export function compareRequirementScenarioCoverage(input: {
  readonly previous: RequirementScenarioCoverageRevisionInput;
  readonly head: RequirementScenarioCoverageRevisionInput;
}) {
  if (!input || !input.previous || !input.head)
    throw new Error('Invalid requirement scenario coverage comparison input');

  const previous = correlateRequirementScenarioCoverage(input.previous);
  const head = correlateRequirementScenarioCoverage(input.head);
  const headByTarget = new Map(head.targets.map((target) => [targetKey(target), target]));
  const losses: RequirementScenarioCoverageLoss[] = [];

  if (input.previous.inventoryComplete && input.head.inventoryComplete) {
    for (const previousTarget of previous.targets) {
      if (previousTarget.status !== 'referenced') continue;
      const matchingHead = headByTarget.get(targetKey(previousTarget));
      if (matchingHead?.status === 'ambiguous' || matchingHead?.status === 'unknown') continue;
      if (matchingHead?.status === 'referenced') continue;
      losses.push({
        kind: previousTarget.kind,
        identifier: previousTarget.identifier,
        ...(previousTarget.source === undefined ? {} : { source: previousTarget.source }),
        reason: matchingHead ? 'last-scenario-reference-lost' : 'removed-from-authorized-inventory',
        previousScenarios: previousTarget.scenarios,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  losses.sort(
    (a, b) =>
      compare(a.kind, b.kind) ||
      compare(a.identifier, b.identifier) ||
      compare(a.source ?? '', b.source ?? '') ||
      compare(a.reason, b.reason),
  );
  return {
    version: REQUIREMENT_SCENARIO_COVERAGE_LOSS_VERSION,
    previousCoverage: previous,
    headCoverage: head,
    losses,
  };
}
