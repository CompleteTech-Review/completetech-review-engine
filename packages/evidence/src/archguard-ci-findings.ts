import { assessArchUnitEvidence } from './archunit.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';
import type { NormalizedJunit } from './junit.js';
import { NormalizationError } from './sarif.js';

export type ArchGuardEvidenceLevel =
  'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';

export type ArchGuardCiAvailability = 'available' | 'absent' | 'unknown';

export type ArchGuardFindingCorrelation =
  | 'matched'
  | 'unmatched'
  | 'missing_association'
  | 'conflicting_association'
  | 'absent'
  | 'unknown';

export interface ArchGuardFinding {
  readonly id: string;
  readonly headSha: string;
  readonly evidenceLevel: ArchGuardEvidenceLevel;
  readonly architecture: { readonly type: string };
}

export interface ArchGuardRuleIdentity {
  readonly classname: string;
  readonly name: string;
}

export interface ArchGuardRuleAssociation {
  readonly findingId: string;
  readonly rule: ArchGuardRuleIdentity;
}

export interface ArchGuardCiFindingsInput<T extends ArchGuardFinding = ArchGuardFinding> {
  /** Authorized scope supplied by the caller, never by the report. */
  readonly scope: AnnotationScope;
  /** True only for a complete, consistent snapshot of the relevant CI sources. */
  readonly complete: boolean;
  /** Normalized, scope-bound ArchUnit JUnit reports. */
  readonly reports: readonly (AnnotationScope & { readonly evidence: NormalizedJunit })[];
  /** Bounded list of head-bound ArchGuard findings to project. */
  readonly findings: readonly T[];
  /** Caller-supplied ceilings keyed by architecture type, from the ArchGuard policy. */
  readonly evidenceCeilings: Readonly<Record<string, ArchGuardEvidenceLevel>>;
  /**
   * Independently verified finding-to-rule associations, kept separate from
   * normalized reports and from finding properties.
   */
  readonly associations: readonly ArchGuardRuleAssociation[];
}

export interface ArchGuardProjectedFinding<T extends ArchGuardFinding = ArchGuardFinding> {
  readonly finding: T;
  readonly correlation: ArchGuardFindingCorrelation;
  readonly promoted: boolean;
}

export interface ArchGuardCiProjection<T extends ArchGuardFinding = ArchGuardFinding> {
  readonly availability: ArchGuardCiAvailability;
  readonly findings: readonly ArchGuardProjectedFinding<T>[];
  readonly card: string;
  readonly summary: string;
}

const MAX_FINDINGS = 2000;
const MAX_ASSOCIATIONS = 2000;
const EVIDENCE_LEVELS: readonly ArchGuardEvidenceLevel[] = [
  'model_inferred',
  'static_tool',
  'test_reproduced',
  'runtime_verified',
];
const EVIDENCE_RANK: Readonly<Record<ArchGuardEvidenceLevel, number>> = Object.freeze({
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
});
const VALIDATION_RULE: ArchGuardRuleIdentity = {
  classname: '__validation__',
  name: '__validation__',
};

function hasControlChar(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function validId(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxLength &&
    !hasControlChar(value)
  );
}

function validHeadSha(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value);
}

function validRule(rule: unknown): rule is ArchGuardRuleIdentity {
  if (!rule || typeof rule !== 'object') return false;
  const candidate = rule as { classname?: unknown; name?: unknown };
  return validId(candidate.classname, 1024) && validId(candidate.name, 1024);
}

/**
 * Bridge `assessArchUnitEvidence` to a finding-level ArchGuard projection.
 *
 * The trusted caller must authorize scope, verify execution provenance and
 * snapshot completeness, and supply finding-to-rule associations separately
 * from normalized reports. Fields embedded on a finding never establish an
 * association. This function does not fetch Java artifacts, execute builds,
 * or change upload admission.
 */
export function projectArchGuardCiFindings<T extends ArchGuardFinding = ArchGuardFinding>(
  input: ArchGuardCiFindingsInput<T>,
): ArchGuardCiProjection<T> {
  if (
    !input ||
    !Array.isArray(input.findings) ||
    !Array.isArray(input.associations) ||
    !input.evidenceCeilings ||
    typeof input.evidenceCeilings !== 'object' ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.reports) ||
    !input.scope ||
    !validHeadSha(input.scope.headSha)
  ) {
    throw new NormalizationError('invalid_input');
  }
  if (input.findings.length > MAX_FINDINGS || input.associations.length > MAX_ASSOCIATIONS) {
    throw new NormalizationError('size_limit');
  }

  const findingIds = new Set<string>();
  for (const finding of input.findings) {
    if (
      !finding ||
      !validId(finding.id, 256) ||
      findingIds.has(finding.id) ||
      !EVIDENCE_LEVELS.includes(finding.evidenceLevel) ||
      !finding.architecture ||
      !validId(finding.architecture.type, 256) ||
      !validHeadSha(finding.headSha)
    ) {
      throw new NormalizationError('invalid_input');
    }
    if (finding.headSha !== input.scope.headSha) {
      throw new NormalizationError('invalid_provenance');
    }
    findingIds.add(finding.id);
    const ceiling = input.evidenceCeilings[finding.architecture.type];
    if (!ceiling || !EVIDENCE_LEVELS.includes(ceiling)) {
      throw new NormalizationError('invalid_input');
    }
  }

  const associationsByFinding = new Map<string, ArchGuardRuleIdentity[]>();
  for (const association of input.associations) {
    if (
      !association ||
      !validId(association.findingId, 256) ||
      !findingIds.has(association.findingId) ||
      !validRule(association.rule)
    ) {
      throw new NormalizationError('invalid_input');
    }
    const existing = associationsByFinding.get(association.findingId) ?? [];
    existing.push(association.rule);
    associationsByFinding.set(association.findingId, existing);
  }

  // Always run report/scope/size validation through assessArchUnitEvidence,
  // even when no finding has a unique association or the snapshot is incomplete.
  let validatedReports = false;
  let promotedCount = 0;
  let matchedCount = 0;

  const projected: ArchGuardProjectedFinding<T>[] = input.findings.map((finding) => {
    const linkedRules = associationsByFinding.get(finding.id) ?? [];

    if (!input.complete) {
      return { finding: { ...finding }, correlation: 'unknown', promoted: false };
    }
    if (input.reports.length === 0) {
      return { finding: { ...finding }, correlation: 'absent', promoted: false };
    }
    if (linkedRules.length === 0) {
      return { finding: { ...finding }, correlation: 'missing_association', promoted: false };
    }
    if (linkedRules.length > 1) {
      return { finding: { ...finding }, correlation: 'conflicting_association', promoted: false };
    }

    const rule = linkedRules[0]!;
    const assessment = assessArchUnitEvidence({
      scope: input.scope,
      complete: input.complete,
      reports: input.reports,
      rule,
    });
    validatedReports = true;

    if (assessment.state === 'matched' && assessment.evidenceLevel === 'test_reproduced') {
      matchedCount += 1;
      const canPromote =
        (finding.evidenceLevel === 'model_inferred' || finding.evidenceLevel === 'static_tool') &&
        EVIDENCE_RANK.test_reproduced <=
          EVIDENCE_RANK[input.evidenceCeilings[finding.architecture.type]!];
      if (canPromote) {
        promotedCount += 1;
        return {
          finding: { ...finding, evidenceLevel: 'test_reproduced' },
          correlation: 'matched',
          promoted: true,
        };
      }
      return { finding: { ...finding }, correlation: 'matched', promoted: false };
    }

    return { finding: { ...finding }, correlation: 'unmatched', promoted: false };
  });

  if (!validatedReports) {
    assessArchUnitEvidence({
      scope: input.scope,
      complete: input.complete,
      reports: input.reports,
      rule: VALIDATION_RULE,
    });
  }

  const availability: ArchGuardCiAvailability = !input.complete
    ? 'unknown'
    : input.reports.length === 0
      ? 'absent'
      : 'available';

  const message =
    availability === 'unknown'
      ? 'ArchUnit CI evidence availability is unknown.'
      : availability === 'absent'
        ? 'No ArchUnit CI evidence is available.'
        : `ArchUnit CI evidence is available: ${matchedCount} matched, ${promotedCount} promoted across ${input.findings.length} finding(s).`;

  return {
    availability,
    findings: projected,
    card: message,
    summary: message,
  };
}
