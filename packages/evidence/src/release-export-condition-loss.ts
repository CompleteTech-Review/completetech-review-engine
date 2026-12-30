import {
  checkReleaseEntryPointTargets,
  type CheckReleaseEntryPointTargetsInput,
  type ReleaseEntryPointDiagnostic,
} from './release-entrypoint-targets.js';

/** Offline comparison of complete published condition inventories. */
export const RELEASE_EXPORT_CONDITION_LOSS_VERSION = '1.0.0';

type MissingConditionDiagnostic = {
  readonly code: 'missing-condition';
  readonly packageName: string;
  readonly subpath: string;
  readonly condition: string;
  readonly evidenceLevel: 'static_tool';
};

export type ReleaseExportConditionLossDiagnostic =
  MissingConditionDiagnostic | ReleaseEntryPointDiagnostic;

export interface ReleaseExportConditionLossResult {
  readonly validatorVersion: typeof RELEASE_EXPORT_CONDITION_LOSS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseExportConditionLossDiagnostic[];
  readonly preexistingOmissions: ReturnType<
    typeof checkReleaseEntryPointTargets
  >['preexistingOmissions'];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Compare package/subpath/condition identities and packed targets from the
 * release entrypoint inventory. This does not resolve modules or infer fallback.
 */
export function compareReleaseExportConditionLoss(
  input: CheckReleaseEntryPointTargetsInput,
): ReleaseExportConditionLossResult {
  const targetResult = checkReleaseEntryPointTargets(input);
  const base = input.base;
  const head = input.head;
  const canCompareConditions =
    base.inventoryComplete &&
    head.inventoryComplete &&
    base.unresolvedPatterns !== true &&
    head.unresolvedPatterns !== true &&
    !base.targets.some((target) => target.unresolvedPattern === true) &&
    !head.targets.some((target) => target.unresolvedPattern === true);

  const missingConditions: MissingConditionDiagnostic[] = [];
  if (canCompareConditions) {
    const headIdentities = new Set(
      head.targets.map((target) => JSON.stringify([target.subpath, target.condition])),
    );
    const retainedSubpaths = new Set(head.targets.map((target) => target.subpath));
    const seen = new Set<string>();
    for (const target of base.targets) {
      const identity = JSON.stringify([target.subpath, target.condition]);
      if (
        retainedSubpaths.has(target.subpath) &&
        !headIdentities.has(identity) &&
        !seen.has(identity)
      ) {
        seen.add(identity);
        missingConditions.push({
          code: 'missing-condition',
          packageName: base.packageName,
          subpath: target.subpath,
          condition: target.condition,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  const diagnostics: ReleaseExportConditionLossDiagnostic[] = [
    ...targetResult.diagnostics,
    ...missingConditions,
  ];
  diagnostics.sort((a, b) => {
    const byCode = compare(a.code, b.code);
    if (byCode !== 0) return byCode;
    const aSubpath = 'subpath' in a ? a.subpath : '';
    const bSubpath = 'subpath' in b ? b.subpath : '';
    const bySubpath = compare(aSubpath, bSubpath);
    if (bySubpath !== 0) return bySubpath;
    const aCondition = 'condition' in a ? a.condition : '';
    const bCondition = 'condition' in b ? b.condition : '';
    return compare(aCondition, bCondition);
  });

  return {
    validatorVersion: RELEASE_EXPORT_CONDITION_LOSS_VERSION,
    status: targetResult.status,
    diagnostics,
    preexistingOmissions: targetResult.preexistingOmissions,
  };
}
