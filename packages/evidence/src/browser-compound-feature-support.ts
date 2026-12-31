/** Offline evaluation of explicitly declared feature requirements per UI operation. */
import {
  checkBrowserSupport,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserTarget,
  type FeatureUsage,
} from './browser-support-check.js';
import type { BROWSER_SUPPORT_CHECK_VERSION } from './browser-support-check.js';

export const BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION = '1.0.0';

export interface BrowserCompoundOperation {
  readonly id: string;
  /** Every requirement must be supported for this operation to be supported. */
  readonly requirements: readonly FeatureUsage[];
}

export interface BrowserCompoundFeatureSupportInput {
  readonly operations: readonly BrowserCompoundOperation[];
  readonly targets: readonly BrowserTarget[];
  readonly table?: BrowserSupportInput['table'];
}

export type CompoundOperationStatus = 'supported' | 'incompatible' | 'unknown';

export interface BrowserCompoundBlockingPrerequisite extends BrowserSupportDiagnostic {
  readonly tableRevision: string | null;
}

export interface BrowserCompoundTargetResult {
  readonly target: BrowserTarget | null;
  readonly status: CompoundOperationStatus;
  readonly blockingPrerequisites: readonly BrowserCompoundBlockingPrerequisite[];
}

export interface BrowserCompoundOperationResult {
  readonly id: string;
  readonly targets: readonly BrowserCompoundTargetResult[];
}

export interface BrowserCompoundFeatureSupportResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly operations: readonly BrowserCompoundOperationResult[];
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

function uniqueRequirements(requirements: readonly FeatureUsage[]): FeatureUsage[] {
  const seen = new Set<string>();
  return requirements.filter((usage) => {
    const key = JSON.stringify([
      usage.feature,
      usage.source.repository,
      usage.source.revision,
      usage.source.path,
      usage.source.line,
    ]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Checks each declared operation as a conjunction of feature requirements for
 * each exact target. It consumes synthetic or caller supplied normalized data;
 * it does not resolve targets, fetch tables, or execute browser behavior.
 */
export function checkBrowserCompoundFeatureSupport(
  input: BrowserCompoundFeatureSupportInput,
): BrowserCompoundFeatureSupportResult {
  if (
    !isObject(input) ||
    !Array.isArray(input.operations) ||
    !Array.isArray(input.targets) ||
    input.operations.length > 1000 ||
    input.targets.length > 1000
  )
    return invalid();

  const ids = new Set<string>();
  let requirementCount = 0;
  for (const operation of input.operations) {
    if (
      !isObject(operation) ||
      !isIdentifier(operation.id) ||
      ids.has(operation.id) ||
      !Array.isArray(operation.requirements) ||
      operation.requirements.length > 1000
    )
      return invalid();
    ids.add(operation.id);
    requirementCount += operation.requirements.length;
  }
  if (requirementCount * Math.max(1, input.targets.length) > 10000) return invalid();

  const targets = uniqueTargets(input.targets);
  const requirementsByOperation = input.operations.map((operation) =>
    uniqueRequirements(operation.requirements),
  );
  const allRequirements = uniqueRequirements(requirementsByOperation.flat());
  const checked = checkBrowserSupport({
    usages: allRequirements,
    targets,
    ...(input.table === undefined ? {} : { table: input.table }),
  });

  const diagnostics = new Map<string, BrowserSupportDiagnostic>();
  for (const diagnostic of checked.diagnostics) {
    diagnostics.set(
      JSON.stringify([
        diagnostic.feature,
        diagnostic.source.repository,
        diagnostic.source.revision,
        diagnostic.source.path,
        diagnostic.source.line,
        diagnostic.target?.browser ?? null,
        diagnostic.target?.version ?? null,
      ]),
      diagnostic,
    );
  }

  const operations = input.operations.map((operation, index) => {
    const requirements = requirementsByOperation[index]!;
    const perTarget = targets.length ? targets : [null];
    return {
      id: operation.id,
      targets: perTarget.map((target) => {
        const blockingPrerequisites = requirements
          .map((usage) =>
            diagnostics.get(
              JSON.stringify([
                usage.feature,
                usage.source.repository,
                usage.source.revision,
                usage.source.path,
                usage.source.line,
                target?.browser ?? null,
                target?.version ?? null,
              ]),
            ),
          )
          .filter(
            (diagnostic): diagnostic is BrowserSupportDiagnostic =>
              diagnostic !== undefined && diagnostic.status !== 'supported',
          )
          .map((diagnostic) => ({
            ...diagnostic,
            tableRevision: checked.provenance.tableRevision,
          }));
        const status: CompoundOperationStatus = blockingPrerequisites.some(
          (prerequisite) => prerequisite.status === 'unsupported',
        )
          ? 'incompatible'
          : blockingPrerequisites.length > 0
            ? 'unknown'
            : requirements.length > 0
              ? 'supported'
              : 'unknown';
        return {
          target: target ? { browser: target.browser, version: target.version } : null,
          status,
          blockingPrerequisites,
        };
      }),
    };
  });

  return {
    provenance: {
      validatorVersion: BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION,
      checkVersion: checked.provenance.validatorVersion,
      tableRevision: checked.provenance.tableRevision,
      evidenceLevel: 'static_tool',
    },
    operations,
  };
}
