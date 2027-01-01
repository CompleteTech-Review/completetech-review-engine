/** Offline support analysis for UI operations with explicitly declared alternatives. */
import {
  checkBrowserCompoundFeatureSupport,
  type BrowserCompoundBlockingPrerequisite,
  type BrowserCompoundFeatureSupportInput,
} from './browser-compound-feature-support.js';
import type { BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION } from './browser-compound-feature-support.js';
import type {
  BROWSER_SUPPORT_CHECK_VERSION,
  BrowserTarget,
  FeatureUsage,
} from './browser-support-check.js';

export const BROWSER_OPERATION_ALTERNATIVES_VERSION = '1.0.0';

export interface BrowserOperationAlternative {
  readonly id: string;
  /** Every requirement in a path is necessary; paths are independent alternatives. */
  readonly requirements: readonly FeatureUsage[];
}

export interface BrowserOperationAlternativesOperation {
  readonly id: string;
  readonly alternatives: readonly BrowserOperationAlternative[];
}

export interface BrowserOperationAlternativesInput {
  readonly operations: readonly BrowserOperationAlternativesOperation[];
  readonly targets: readonly BrowserTarget[];
  readonly table?: BrowserCompoundFeatureSupportInput['table'];
}

export type BrowserOperationAlternativeStatus = 'supported' | 'incompatible' | 'unknown';
export interface BrowserOperationAlternativeEvidence {
  readonly id: string;
  readonly blockingPrerequisites: readonly BrowserCompoundBlockingPrerequisite[];
}
export interface BrowserOperationTargetResult {
  readonly target: BrowserTarget | null;
  readonly status: BrowserOperationAlternativeStatus;
  readonly supportedAlternatives: readonly string[];
  readonly blockedAlternatives: readonly BrowserOperationAlternativeEvidence[];
  readonly unresolvedAlternatives: readonly BrowserOperationAlternativeEvidence[];
}
export interface BrowserOperationAlternativesResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_OPERATION_ALTERNATIVES_VERSION;
    readonly compoundCheckVersion: typeof BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly operations: readonly {
    readonly id: string;
    readonly targets: readonly BrowserOperationTargetResult[];
  }[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}
function uniqueTargets(targets: readonly BrowserTarget[]): BrowserTarget[] {
  const seen = new Set<string>();
  return targets.filter((target) => {
    const key = JSON.stringify([target.browser, target.version]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Checks explicit alternative paths against one caller supplied offline table.
 * It does not infer fallback reachability, fetch compatibility data, or run UI code.
 */
export function checkBrowserOperationAlternatives(
  input: BrowserOperationAlternativesInput,
): BrowserOperationAlternativesResult {
  if (
    !isObject(input) ||
    !Array.isArray(input.operations) ||
    !Array.isArray(input.targets) ||
    input.operations.length > 1000 ||
    input.targets.length > 1000
  )
    return invalid();

  const operationIds = new Set<string>();
  let requirementCount = 0;
  let alternativeCount = 0;
  for (const operation of input.operations) {
    if (
      !isObject(operation) ||
      !isIdentifier(operation.id) ||
      operationIds.has(operation.id) ||
      !Array.isArray(operation.alternatives) ||
      operation.alternatives.length > 1000
    )
      return invalid();
    operationIds.add(operation.id);
    alternativeCount += operation.alternatives.length;
    if (alternativeCount > 1000) return invalid();
    const alternativeIds = new Set<string>();
    for (const alternative of operation.alternatives) {
      if (
        !isObject(alternative) ||
        !isIdentifier(alternative.id) ||
        alternativeIds.has(alternative.id) ||
        !Array.isArray(alternative.requirements) ||
        alternative.requirements.length === 0 ||
        alternative.requirements.length > 1000
      )
        return invalid();
      alternativeIds.add(alternative.id);
      requirementCount += alternative.requirements.length;
    }
  }
  if (requirementCount * Math.max(1, input.targets.length) > 10000) return invalid();

  const targets = uniqueTargets(input.targets);
  const alternatives = input.operations.flatMap((operation, operationIndex) =>
    operation.alternatives.map(
      (alternative: BrowserOperationAlternative, alternativeIndex: number) => ({
        operationIndex,
        alternative,
        checkId: `path-${operationIndex}-${alternativeIndex}`,
      }),
    ),
  );
  const checked = checkBrowserCompoundFeatureSupport({
    operations: alternatives.map(({ checkId, alternative }) => ({
      id: checkId,
      requirements: alternative.requirements,
    })),
    targets,
    ...(input.table === undefined ? {} : { table: input.table }),
  });
  const checkedById = new Map(checked.operations.map((operation) => [operation.id, operation]));
  const pathsByOperation = input.operations.map((_, operationIndex) =>
    alternatives.filter((item) => item.operationIndex === operationIndex),
  );

  return {
    provenance: {
      validatorVersion: BROWSER_OPERATION_ALTERNATIVES_VERSION,
      compoundCheckVersion: checked.provenance.validatorVersion,
      checkVersion: checked.provenance.checkVersion,
      tableRevision: checked.provenance.tableRevision,
      evidenceLevel: 'static_tool',
    },
    operations: input.operations.map((operation, operationIndex) => ({
      id: operation.id,
      targets: (targets.length ? targets : [null]).map((target, targetIndex) => {
        const supportedAlternatives: string[] = [];
        const blockedAlternatives: BrowserOperationAlternativeEvidence[] = [];
        const unresolvedAlternatives: BrowserOperationAlternativeEvidence[] = [];
        for (const path of pathsByOperation[operationIndex]!) {
          const result = checkedById.get(path.checkId)!.targets[targetIndex]!;
          if (result.status === 'supported') supportedAlternatives.push(path.alternative.id);
          else {
            const evidence = {
              id: path.alternative.id,
              blockingPrerequisites: result.blockingPrerequisites,
            };
            if (result.status === 'incompatible') blockedAlternatives.push(evidence);
            else unresolvedAlternatives.push(evidence);
          }
        }
        const status: BrowserOperationAlternativeStatus = supportedAlternatives.length
          ? 'supported'
          : blockedAlternatives.length === pathsByOperation[operationIndex]!.length &&
              blockedAlternatives.length > 0
            ? 'incompatible'
            : 'unknown';
        return {
          target: target ? { browser: target.browser, version: target.version } : null,
          status,
          supportedAlternatives,
          blockedAlternatives,
          unresolvedAlternatives,
        };
      }),
    })),
  };
}
