import {
  assessArchUnitModuleEvidence,
  type AttributedArchUnitReport,
} from './archunit-module-attribution.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';
import type {
  ArchGuardCiAvailability,
  ArchGuardEvidenceLevel,
  ArchGuardFinding,
  ArchGuardFindingCorrelation,
  ArchGuardProjectedFinding,
  ArchGuardRuleIdentity,
} from './archguard-ci-findings.js';
import { NormalizationError } from './sarif.js';

export interface ArchGuardModuleRuleAssociation {
  readonly findingId: string;
  /** Independently verified module identity, separate from report content. */
  readonly module: string;
  readonly rule: ArchGuardRuleIdentity;
}

export interface ArchGuardModuleFindingLinksInput<T extends ArchGuardFinding = ArchGuardFinding> {
  readonly scope: AnnotationScope;
  readonly complete: boolean;
  readonly reports: readonly AttributedArchUnitReport[];
  readonly findings: readonly T[];
  readonly evidenceCeilings: Readonly<Record<string, ArchGuardEvidenceLevel>>;
  readonly associations: readonly ArchGuardModuleRuleAssociation[];
}

export interface ArchGuardModuleProjectedFinding<
  T extends ArchGuardFinding = ArchGuardFinding,
> extends ArchGuardProjectedFinding<T> {
  readonly matchedArtifactIds: readonly string[];
}

export interface ArchGuardModuleFindingLinksProjection<
  T extends ArchGuardFinding = ArchGuardFinding,
> {
  readonly availability: ArchGuardCiAvailability;
  readonly findings: readonly ArchGuardModuleProjectedFinding<T>[];
  readonly card: string;
  readonly summary: string;
}

const MAX_FINDINGS = 2000;
const MAX_ASSOCIATIONS = 2000;
const LEVELS: readonly ArchGuardEvidenceLevel[] = [
  'model_inferred',
  'static_tool',
  'test_reproduced',
  'runtime_verified',
];
const RANK: Readonly<Record<ArchGuardEvidenceLevel, number>> = Object.freeze({
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
});
const VALIDATION_RULE = { classname: '__validation__', name: '__validation__' };

function validText(value: unknown, maxLength = 256): value is string {
  if (
    typeof value !== 'string' ||
    value.trim() !== value ||
    value.length === 0 ||
    value.length > maxLength
  )
    return false;
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function validHead(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value);
}

function validRule(value: unknown): value is ArchGuardRuleIdentity {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { classname?: unknown; name?: unknown };
  return validText(candidate.classname, 1024) && validText(candidate.name, 1024);
}

/** Project module-attributed ArchUnit reports onto findings using independent module/rule links. */
export function projectArchGuardModuleFindingLinks<T extends ArchGuardFinding = ArchGuardFinding>(
  input: ArchGuardModuleFindingLinksInput<T>,
): ArchGuardModuleFindingLinksProjection<T> {
  if (
    !input ||
    !Array.isArray(input.findings) ||
    !Array.isArray(input.associations) ||
    !Array.isArray(input.reports) ||
    !input.evidenceCeilings ||
    typeof input.evidenceCeilings !== 'object' ||
    typeof input.complete !== 'boolean' ||
    !input.scope ||
    !Number.isSafeInteger(input.scope.installationId) ||
    input.scope.installationId <= 0 ||
    !Number.isSafeInteger(input.scope.repositoryId) ||
    input.scope.repositoryId <= 0 ||
    !validHead(input.scope.headSha)
  )
    throw new NormalizationError('invalid_input');
  if (input.findings.length > MAX_FINDINGS || input.associations.length > MAX_ASSOCIATIONS)
    throw new NormalizationError('size_limit');

  const findingIds = new Set<string>();
  for (const finding of input.findings) {
    if (
      !finding ||
      !validText(finding.id) ||
      findingIds.has(finding.id) ||
      !LEVELS.includes(finding.evidenceLevel) ||
      !finding.architecture ||
      !validText(finding.architecture.type) ||
      !validHead(finding.headSha)
    )
      throw new NormalizationError('invalid_input');
    if (finding.headSha !== input.scope.headSha) throw new NormalizationError('invalid_provenance');
    findingIds.add(finding.id);
    const ceiling = input.evidenceCeilings[finding.architecture.type];
    if (!ceiling || !LEVELS.includes(ceiling)) throw new NormalizationError('invalid_input');
  }

  const byFinding = new Map<string, ArchGuardModuleRuleAssociation[]>();
  for (const association of input.associations) {
    if (
      !association ||
      !validText(association.findingId) ||
      !findingIds.has(association.findingId) ||
      !validText(association.module) ||
      !validRule(association.rule)
    )
      throw new NormalizationError('invalid_input');
    const linked = byFinding.get(association.findingId) ?? [];
    linked.push(association);
    byFinding.set(association.findingId, linked);
  }

  let promotedCount = 0;
  let matchedCount = 0;
  let validated = false;
  const findings = input.findings.map((finding): ArchGuardModuleProjectedFinding<T> => {
    const linked = byFinding.get(finding.id) ?? [];
    if (!input.complete)
      return {
        finding: { ...finding },
        correlation: 'unknown',
        promoted: false,
        matchedArtifactIds: [],
      };
    if (input.reports.length === 0)
      return {
        finding: { ...finding },
        correlation: 'absent',
        promoted: false,
        matchedArtifactIds: [],
      };
    if (linked.length === 0)
      return {
        finding: { ...finding },
        correlation: 'missing_association',
        promoted: false,
        matchedArtifactIds: [],
      };
    if (linked.length !== 1)
      return {
        finding: { ...finding },
        correlation: 'conflicting_association',
        promoted: false,
        matchedArtifactIds: [],
      };

    const association = linked[0]!;
    const assessment = assessArchUnitModuleEvidence({
      scope: input.scope,
      complete: input.complete,
      reports: input.reports,
      expectedModule: association.module,
      rule: association.rule,
    });
    validated = true;
    const correlation: ArchGuardFindingCorrelation =
      assessment.state === 'matched'
        ? 'matched'
        : assessment.state === 'absent'
          ? 'absent'
          : 'unmatched';
    if (assessment.state !== 'matched')
      return { finding: { ...finding }, correlation, promoted: false, matchedArtifactIds: [] };

    matchedCount += 1;
    const canPromote =
      (finding.evidenceLevel === 'model_inferred' || finding.evidenceLevel === 'static_tool') &&
      RANK.test_reproduced <= RANK[input.evidenceCeilings[finding.architecture.type]!];
    if (canPromote) promotedCount += 1;
    return {
      finding: canPromote ? { ...finding, evidenceLevel: 'test_reproduced' } : { ...finding },
      correlation: 'matched',
      promoted: canPromote,
      matchedArtifactIds: assessment.matchedArtifactIds,
    };
  });

  if (!validated)
    assessArchUnitModuleEvidence({
      scope: input.scope,
      complete: input.complete,
      reports: input.reports,
      expectedModule: '__validation__',
      rule: VALIDATION_RULE,
    });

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
  return { availability, findings, card: message, summary: message };
}
