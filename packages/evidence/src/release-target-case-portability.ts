import {
  checkReleaseEntryPointTargets,
  type CheckReleaseEntryPointTargetsInput,
  type EntryPointMissingRecord,
  type ReleaseEntryPointDiagnostic,
} from './release-entrypoint-targets.js';

/** Offline ReleaseGuard check for ASCII case-only mismatches on missing concrete targets. */
export const RELEASE_TARGET_CASE_PORTABILITY_VERSION = '1.0.0';

export type ReleaseTargetCaseMismatchKind = 'single' | 'ambiguous';

export interface ReleaseTargetCaseMismatchDiagnostic {
  readonly code: 'target-case-mismatch';
  readonly packageName: string;
  readonly subpath: string;
  readonly condition: string;
  readonly targetPath: string;
  readonly isDeclaration: boolean;
  readonly matchKind: ReleaseTargetCaseMismatchKind;
  readonly candidatePaths: readonly string[];
  readonly evidenceLevel: 'static_tool';
}

export type ReleaseTargetCasePortabilityDiagnostic =
  ReleaseEntryPointDiagnostic | ReleaseTargetCaseMismatchDiagnostic;

export interface ReleaseTargetCasePortabilityResult {
  readonly validatorVersion: typeof RELEASE_TARGET_CASE_PORTABILITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseTargetCasePortabilityDiagnostic[];
  readonly preexistingOmissions: readonly EntryPointMissingRecord[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const stripLeadingDotSlash = (value: string): string =>
  value.startsWith('./') ? value.slice(2) : value;

function asciiFold(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : value[i];
  }
  return out;
}

function diagnosticOrder(
  a: ReleaseTargetCasePortabilityDiagnostic,
  b: ReleaseTargetCasePortabilityDiagnostic,
): number {
  const byCode = compare(a.code, b.code);
  if (byCode !== 0) return byCode;
  const aSubpath = 'subpath' in a && a.subpath !== undefined ? a.subpath : '';
  const bSubpath = 'subpath' in b && b.subpath !== undefined ? b.subpath : '';
  const bySubpath = compare(aSubpath, bSubpath);
  if (bySubpath !== 0) return bySubpath;
  const aCondition = 'condition' in a && a.condition !== undefined ? a.condition : '';
  const bCondition = 'condition' in b && b.condition !== undefined ? b.condition : '';
  const byCondition = compare(aCondition, bCondition);
  if (byCondition !== 0) return byCondition;
  const aSide = 'side' in a ? a.side : '';
  const bSide = 'side' in b ? b.side : '';
  const bySide = compare(aSide, bSide);
  if (bySide !== 0) return bySide;
  const aTarget = 'targetPath' in a ? a.targetPath : '';
  const bTarget = 'targetPath' in b ? b.targetPath : '';
  return compare(aTarget, bTarget);
}

/**
 * Compose `checkReleaseEntryPointTargets` with an ASCII case-only diagnostic for
 * missing concrete `head` targets. Groups `head.packedFiles` by ASCII lowercase
 * spelling and reports either a single candidate or multiple ambiguous matches
 * while keeping `missing-target` and `incomplete-inventory` results intact.
 * Does not access a filesystem, execute package code, or infer wildcard expansion.
 */
export function checkReleaseTargetCasePortability(
  input: CheckReleaseEntryPointTargetsInput,
): ReleaseTargetCasePortabilityResult {
  const targetResult = checkReleaseEntryPointTargets(input);

  const missingTargets = targetResult.diagnostics.filter(
    (diagnostic): diagnostic is Extract<ReleaseEntryPointDiagnostic, { code: 'missing-target' }> =>
      diagnostic.code === 'missing-target',
  );

  const diagnostics: ReleaseTargetCasePortabilityDiagnostic[] = [...targetResult.diagnostics];

  if (missingTargets.length > 0 && input.head.inventoryComplete && input.base.inventoryComplete) {
    const packedByAsciiFold = new Map<string, string[]>();
    for (const rawFile of input.head.packedFiles) {
      const file = stripLeadingDotSlash(rawFile);
      const key = asciiFold(file);
      const group = packedByAsciiFold.get(key);
      if (group === undefined) {
        packedByAsciiFold.set(key, [file]);
      } else {
        group.push(file);
      }
    }

    for (const candidates of packedByAsciiFold.values()) {
      if (candidates.length > 1) {
        candidates.sort(compare);
      }
    }

    for (const missing of missingTargets) {
      const group = packedByAsciiFold.get(asciiFold(missing.targetPath));
      if (group === undefined) continue;
      const candidates = group.filter((candidate) => candidate !== missing.targetPath);
      if (candidates.length === 0) continue;

      diagnostics.push({
        code: 'target-case-mismatch',
        packageName: missing.packageName,
        subpath: missing.subpath,
        condition: missing.condition,
        targetPath: missing.targetPath,
        isDeclaration: missing.isDeclaration,
        matchKind: candidates.length === 1 ? 'single' : 'ambiguous',
        candidatePaths: candidates,
        evidenceLevel: 'static_tool',
      });
    }
  }

  diagnostics.sort(diagnosticOrder);

  return {
    validatorVersion: RELEASE_TARGET_CASE_PORTABILITY_VERSION,
    status: targetResult.status,
    diagnostics,
    preexistingOmissions: targetResult.preexistingOmissions,
  };
}
