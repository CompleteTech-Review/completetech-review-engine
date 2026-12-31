/** Offline attribution of retained browser operation support regressions. */
import {
  checkBrowserCompoundFeatureSupport,
  type BrowserCompoundOperation,
  type BrowserCompoundFeatureSupportResult,
} from './browser-compound-feature-support.js';
import type { BrowserSupportInput, BrowserTarget } from './browser-support-check.js';

export const BROWSER_OPERATION_REGRESSION_CAUSES_VERSION = '1.0.0';
const MAX_ITEMS = 1000;
const MAX_COMPARISONS = 10_000;

export interface BrowserOperationRegressionSide {
  readonly operations: readonly BrowserCompoundOperation[];
  readonly table?: BrowserSupportInput['table'];
}

export interface BrowserOperationRegressionCausesInput {
  readonly base: BrowserOperationRegressionSide;
  readonly head: BrowserOperationRegressionSide;
  /** The retained target set is shared by all four comparisons. */
  readonly targets: readonly BrowserTarget[];
}

export type BrowserOperationRegressionCause =
  'none' | 'requirements' | 'table' | 'independent' | 'interaction' | 'uncertain';

export interface BrowserOperationRegressionTargetResult {
  readonly target: BrowserTarget | null;
  readonly status: 'regressed' | 'no-regression' | 'uncertain';
  readonly cause: BrowserOperationRegressionCause;
  readonly combinations: {
    readonly base: 'supported' | 'incompatible' | 'unknown';
    readonly requirementsOnly: 'supported' | 'incompatible' | 'unknown';
    readonly tableOnly: 'supported' | 'incompatible' | 'unknown';
    readonly head: 'supported' | 'incompatible' | 'unknown';
  };
}

export interface BrowserOperationRegressionCausesResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_OPERATION_REGRESSION_CAUSES_VERSION;
    readonly checkVersion: BrowserCompoundFeatureSupportResult['provenance']['checkVersion'];
    readonly tableRevisions: { readonly base: string | null; readonly head: string | null };
    readonly evidenceLevel: 'static_tool';
  };
  readonly operations: readonly {
    readonly id: string;
    readonly targets: readonly BrowserOperationRegressionTargetResult[];
  }[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function exactTargetKey(target: BrowserTarget | null): string {
  return JSON.stringify(target ? [target.browser, target.version] : null);
}

function operationMap(side: BrowserOperationRegressionSide): Map<string, BrowserCompoundOperation> {
  return new Map(side.operations.map((operation) => [operation.id, operation]));
}

function statusMap(
  result: BrowserCompoundFeatureSupportResult,
): Map<string, Map<string, 'supported' | 'incompatible' | 'unknown'>> {
  return new Map(
    result.operations.map((operation) => [
      operation.id,
      new Map(operation.targets.map((target) => [exactTargetKey(target.target), target.status])),
    ]),
  );
}

function supported(status: 'supported' | 'incompatible' | 'unknown' | undefined): boolean {
  return status === 'supported';
}

/**
 * Runs the compound checker on base/base, head/base, base/head and head/head
 * inputs over the same retained targets. Unknown counterfactuals stay unknown.
 */
export function analyzeBrowserOperationRegressionCauses(
  input: BrowserOperationRegressionCausesInput,
): BrowserOperationRegressionCausesResult {
  if (
    input === null ||
    typeof input !== 'object' ||
    !Array.isArray(input.targets) ||
    input.targets.length > MAX_ITEMS ||
    !input.base ||
    !input.head ||
    !Array.isArray(input.base.operations) ||
    !Array.isArray(input.head.operations) ||
    input.base.operations.length > MAX_ITEMS ||
    input.head.operations.length > MAX_ITEMS
  )
    return invalid();

  const baseOperations = operationMap(input.base);
  const headOperations = operationMap(input.head);
  if (
    baseOperations.size !== input.base.operations.length ||
    headOperations.size !== input.head.operations.length ||
    baseOperations.size !== headOperations.size ||
    [...baseOperations.keys()].some((id) => !headOperations.has(id))
  )
    return invalid();

  const requirementCount = [...baseOperations.values(), ...headOperations.values()].reduce(
    (sum, operation) => sum + operation.requirements.length,
    0,
  );
  if (requirementCount * Math.max(1, input.targets.length) * 4 > MAX_COMPARISONS) return invalid();

  const retainedTargets = [
    ...new Map(input.targets.map((target) => [exactTargetKey(target), target])).values(),
  ];
  const evaluate = (
    operations: readonly BrowserCompoundOperation[],
    table: BrowserSupportInput['table'],
  ) =>
    checkBrowserCompoundFeatureSupport({
      operations,
      targets: retainedTargets,
      ...(table === undefined ? {} : { table }),
    });
  const base = evaluate(input.base.operations, input.base.table);
  const requirementsOnly = evaluate(input.head.operations, input.base.table);
  const tableOnly = evaluate(input.base.operations, input.head.table);
  const head = evaluate(input.head.operations, input.head.table);
  const maps = [base, requirementsOnly, tableOnly, head].map(statusMap);
  const ids = [...baseOperations.keys()].sort();
  const targets = retainedTargets.length ? retainedTargets : [null];

  return {
    provenance: {
      validatorVersion: BROWSER_OPERATION_REGRESSION_CAUSES_VERSION,
      checkVersion: base.provenance.checkVersion,
      tableRevisions: { base: base.provenance.tableRevision, head: head.provenance.tableRevision },
      evidenceLevel: 'static_tool',
    },
    operations: ids.map((id) => ({
      id,
      targets: targets.map((target) => {
        const key = exactTargetKey(target);
        const states = maps.map((map) => map.get(id)?.get(key) ?? 'unknown') as [
          'supported' | 'incompatible' | 'unknown',
          'supported' | 'incompatible' | 'unknown',
          'supported' | 'incompatible' | 'unknown',
          'supported' | 'incompatible' | 'unknown',
        ];
        const [baseStatus, requirementsStatus, tableStatus, headStatus] = states;
        const combinations = {
          base: baseStatus,
          requirementsOnly: requirementsStatus,
          tableOnly: tableStatus,
          head: headStatus,
        };
        if (baseStatus === 'incompatible' || supported(headStatus))
          return { target, status: 'no-regression' as const, cause: 'none' as const, combinations };
        if (
          baseStatus === 'unknown' ||
          headStatus === 'unknown' ||
          requirementsStatus === 'unknown' ||
          tableStatus === 'unknown'
        )
          return {
            target,
            status: 'uncertain' as const,
            cause: 'uncertain' as const,
            combinations,
          };
        const requirementLoss = !supported(requirementsStatus);
        const tableLoss = !supported(tableStatus);
        const cause: BrowserOperationRegressionCause =
          requirementLoss && tableLoss
            ? 'independent'
            : requirementLoss
              ? 'requirements'
              : tableLoss
                ? 'table'
                : 'interaction';
        return { target, status: 'regressed' as const, cause, combinations };
      }),
    })),
  };
}
