import { diffPublicExports, type PublicEntryPoint } from './public-export-delta.js';

/** A package declaration set supplied and verified by the caller. */
export const CHANGESET_PACKAGE_COVERAGE_VERSION = '1.0.0';

export type ChangesetCoverage = 'declared' | 'absent' | 'unresolved';

type ExportDelta = ReturnType<typeof diffPublicExports>;
type RemovalDiagnostic = Extract<
  ExportDelta['diagnostics'][number],
  { code: 'removed-export' | 'lost-value' }
>;
type OtherDiagnostic = Extract<ExportDelta['diagnostics'][number], { code: 'unresolved-star' }>;

export type ChangesetCoverageFinding =
  (RemovalDiagnostic & { readonly changesetCoverage: ChangesetCoverage }) | OtherDiagnostic;

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const packagePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/**
 * Annotate removed exports from a normalized public export comparison with
 * caller-verified Changesets package declarations. This does not parse files or
 * infer compatibility or release policy.
 */
export function projectChangesetPackageCoverage(input: {
  readonly before: readonly PublicEntryPoint[];
  readonly after: readonly PublicEntryPoint[];
  readonly changesetPackages: readonly string[];
  readonly changesetInventoryComplete: boolean;
}): {
  readonly validatorVersion: typeof CHANGESET_PACKAGE_COVERAGE_VERSION;
  readonly findings: readonly ChangesetCoverageFinding[];
  readonly additions: ExportDelta['additions'];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  if (
    typeof input.changesetInventoryComplete !== 'boolean' ||
    !Array.isArray(input.changesetPackages) ||
    input.changesetPackages.length > 1000
  )
    return invalid();

  const declaredPackages = new Set<string>();
  for (const packageName of input.changesetPackages) {
    if (
      typeof packageName !== 'string' ||
      packageName.length > 214 ||
      !packagePattern.test(packageName) ||
      declaredPackages.has(packageName)
    )
      return invalid();
    declaredPackages.add(packageName);
  }

  const delta = diffPublicExports({ before: input.before, after: input.after });
  const findings = delta.diagnostics.map((diagnostic): ChangesetCoverageFinding => {
    if (diagnostic.code === 'unresolved-star') return diagnostic;
    const changesetCoverage: ChangesetCoverage = declaredPackages.has(diagnostic.packageName)
      ? 'declared'
      : input.changesetInventoryComplete
        ? 'absent'
        : 'unresolved';
    return { ...diagnostic, changesetCoverage } as ChangesetCoverageFinding;
  });
  return {
    validatorVersion: CHANGESET_PACKAGE_COVERAGE_VERSION,
    findings,
    additions: delta.additions,
  };
}
