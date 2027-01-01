import {
  bridgeRegoDecisionObservations,
  type RegoRuleDecision,
  type RegoRuleInventory,
} from './rego-decision-observations.js';
import type {
  PolicyControlMappingTable,
  PolicyMappingRevisions,
} from './policy-control-mapping.js';

export const REGO_DECISION_COVERAGE_LOSS_VERSION = '1.0.0';

export interface RegoDecisionCoverageRun {
  readonly revisions: PolicyMappingRevisions;
  readonly mappings: PolicyControlMappingTable;
  readonly inventory: RegoRuleInventory;
  readonly decisions: readonly RegoRuleDecision[];
}

export type RegoDecisionCoverageLossUnavailableReason =
  'bundle-revision-mismatch' | 'mapping-revision-mismatch' | 'rule-inventory-mismatch';

export interface RegoDecisionCoverageLoss {
  readonly ruleId: string;
  readonly previousStatus: 'clear' | 'violation';
  readonly headStatus: 'undefined' | 'missing' | 'failed' | 'conflicting' | 'unattributable';
  readonly previousLocations: readonly RegoDecisionCoverageLocation[];
}

export interface RegoDecisionCoverageLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
  readonly endLine?: number;
  readonly endColumn?: number;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const mappingKey = (r: PolicyMappingRevisions) => JSON.stringify([r.standard, r.standardRevision]);
const locationKey = (location: RegoDecisionCoverageLocation) => JSON.stringify(location);

/** Compare two already supplied decision runs without executing or selecting policy. */
export function compareRegoDecisionCoverage(input: {
  readonly previous: RegoDecisionCoverageRun;
  readonly head: RegoDecisionCoverageRun;
}):
  | {
      readonly available: true;
      readonly version: typeof REGO_DECISION_COVERAGE_LOSS_VERSION;
      readonly lostCoverage: readonly RegoDecisionCoverageLoss[];
      readonly violationBecameClear: readonly {
        readonly ruleId: string;
        readonly previousLocations: readonly RegoDecisionCoverageLocation[];
      }[];
    }
  | { readonly available: false; readonly reason: RegoDecisionCoverageLossUnavailableReason } {
  const { previous, head } = input;
  if (
    previous.revisions.policyBundle !== head.revisions.policyBundle ||
    previous.revisions.policyBundleRevision !== head.revisions.policyBundleRevision ||
    previous.inventory.policyBundle !== head.inventory.policyBundle ||
    previous.inventory.policyBundleRevision !== head.inventory.policyBundleRevision
  ) {
    return { available: false, reason: 'bundle-revision-mismatch' };
  }
  if (
    mappingKey(previous.revisions) !== mappingKey(head.revisions) ||
    previous.mappings.version !== head.mappings.version
  ) {
    return { available: false, reason: 'mapping-revision-mismatch' };
  }

  const previousIds = [...previous.inventory.ruleIds].sort(compare);
  const headIds = [...head.inventory.ruleIds].sort(compare);
  if (
    previousIds.length !== headIds.length ||
    previousIds.some((ruleId, index) => ruleId !== headIds[index])
  ) {
    return { available: false, reason: 'rule-inventory-mismatch' };
  }

  const previousResult = bridgeRegoDecisionObservations(
    previous.revisions,
    previous.mappings,
    previous.inventory,
    previous.decisions,
  );
  const headResult = bridgeRegoDecisionObservations(
    head.revisions,
    head.mappings,
    head.inventory,
    head.decisions,
  );
  const previousById = new Map(
    previousResult.coverage.map((entry) => [entry.ruleId, entry.status]),
  );
  const headById = new Map(headResult.coverage.map((entry) => [entry.ruleId, entry.status]));
  const locationsById = new Map<string, RegoDecisionCoverageLocation[]>();

  for (const observation of previousResult.mappedViolations) {
    const location: RegoDecisionCoverageLocation = {
      path: observation.location.path,
      line: observation.location.line!,
      ...(observation.location.column === undefined ? {} : { column: observation.location.column }),
      ...(observation.location.endLine === undefined
        ? {}
        : { endLine: observation.location.endLine }),
      ...(observation.location.endColumn === undefined
        ? {}
        : { endColumn: observation.location.endColumn }),
    };
    const locations = locationsById.get(observation.ruleId) ?? [];
    locations.push(location);
    locationsById.set(observation.ruleId, locations);
  }
  for (const locations of locationsById.values()) {
    const unique = new Map(locations.map((location) => [locationKey(location), location]));
    locations.splice(
      0,
      locations.length,
      ...[...unique.values()].sort((a, b) => compare(locationKey(a), locationKey(b))),
    );
  }

  const lostCoverage: RegoDecisionCoverageLoss[] = [];
  const violationBecameClear: {
    ruleId: string;
    previousLocations: readonly RegoDecisionCoverageLocation[];
  }[] = [];
  for (const ruleId of previousIds) {
    const before = previousById.get(ruleId);
    const after = headById.get(ruleId);
    const previousLocations = locationsById.get(ruleId) ?? [];
    if (before === 'violation' && after === 'clear') {
      violationBecameClear.push({ ruleId, previousLocations });
    } else if (
      (before === 'clear' || before === 'violation') &&
      (after === 'undefined' ||
        after === 'missing' ||
        after === 'failed' ||
        after === 'conflicting' ||
        after === 'unattributable')
    ) {
      lostCoverage.push({ ruleId, previousStatus: before, headStatus: after, previousLocations });
    }
  }
  return {
    available: true,
    version: REGO_DECISION_COVERAGE_LOSS_VERSION,
    lostCoverage,
    violationBecameClear,
  };
}
