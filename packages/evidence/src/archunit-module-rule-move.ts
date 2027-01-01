import {
  assessArchUnitModuleEvidence,
  type ArchUnitModuleAssessment,
  type AttributedArchUnitReport,
} from './archunit-module-attribution.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';
import { NormalizationError } from './sarif.js';

const MAX_LINKS = 200;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_RULE_FIELD_LENGTH = 1024;
const VALIDATION_MODULE = '__archunit_validation__';
const VALIDATION_RULE = { classname: '__archunit_validation__', name: '__archunit_validation__' };

export interface ArchUnitRuleIdentity {
  /** Caller-supplied module identifier, never inferred from report XML. */
  readonly module: string;
  /** Caller-confirmed test class name. */
  readonly classname: string;
  /** Caller-confirmed test method/rule name. */
  readonly name: string;
}

export interface ArchUnitRuleMoveLink {
  /** Caller-supplied stable identifier linking the prior and relocated rule. */
  readonly linkId: string;
  readonly before: ArchUnitRuleIdentity;
  readonly after: ArchUnitRuleIdentity;
}

export interface ArchUnitRuleMoveSide {
  /** Authorized scope supplied by the caller, never read from report XML. */
  readonly scope: AnnotationScope;
  /** True only for a complete, consistent view of this side's CI sources. */
  readonly complete: boolean;
  /** All authorized, normalized ArchUnit reports for this side's head. */
  readonly reports: readonly AttributedArchUnitReport[];
}

export interface ArchUnitRuleMoveInput {
  readonly before: ArchUnitRuleMoveSide;
  readonly after: ArchUnitRuleMoveSide;
  /** Caller-confirmed stable rule links across module/class/test changes. */
  readonly links: readonly ArchUnitRuleMoveLink[];
}

export type ArchUnitRuleMoveStatus =
  | 'still_supported'
  | 'resolved_at_target'
  | 'new_target_failure'
  | 'missing_target_evidence'
  | 'unknown_target_evidence'
  | 'not_supported';

export type ArchUnitRuleMoveDiagnosticCode =
  | 'prior_failure_contextual_only'
  | 'legacy_rule_still_failing_at_after'
  | 'missing_target_artifacts'
  | 'partial_before_inventory'
  | 'partial_after_inventory'
  | 'target_unmatched_or_ambiguous'
  | 'target_failure_verified';

export interface ArchUnitRuleMoveDiagnostic {
  readonly code: ArchUnitRuleMoveDiagnosticCode;
  readonly message: string;
}

export interface ArchUnitRuleMoveResult {
  readonly linkId: string;
  readonly before: ArchUnitRuleIdentity;
  readonly after: ArchUnitRuleIdentity;
  readonly beforeAssessment: ArchUnitModuleAssessment;
  readonly afterAssessment: ArchUnitModuleAssessment;
  /**
   * Assessment of the prior rule identity against the `after` head inventory
   * when the identity changed across the move. Diagnostic only: never promotes
   * `currentEvidenceLevel`.
   */
  readonly priorRuleAtAfter: ArchUnitModuleAssessment | null;
  readonly priorMatched: boolean;
  readonly remainsSupported: boolean;
  /** Only current verified `after` evidence can populate this field. */
  readonly currentEvidenceLevel: 'test_reproduced' | null;
  readonly status: ArchUnitRuleMoveStatus;
  readonly diagnostics: readonly ArchUnitRuleMoveDiagnostic[];
}

export interface ArchUnitRuleMoveSummary {
  readonly total: number;
  readonly stillSupported: number;
  readonly resolvedAtTarget: number;
  readonly newTargetFailure: number;
  readonly missingTargetEvidence: number;
  readonly unknownTargetEvidence: number;
  readonly notSupported: number;
}

export interface ArchUnitRuleMoveReconciliation {
  readonly beforeScope: AnnotationScope;
  readonly afterScope: AnnotationScope;
  readonly beforeComplete: boolean;
  readonly afterComplete: boolean;
  readonly results: readonly ArchUnitRuleMoveResult[];
  readonly summary: ArchUnitRuleMoveSummary;
}

function hasControlChar(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function validIdentifier(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value &&
    !hasControlChar(value)
  );
}

function validRuleField(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_RULE_FIELD_LENGTH
  );
}

function validRuleIdentity(identity: unknown): identity is ArchUnitRuleIdentity {
  if (!identity || typeof identity !== 'object') return false;
  const candidate = identity as Partial<ArchUnitRuleIdentity>;
  return (
    validIdentifier(candidate.module, MAX_IDENTIFIER_LENGTH) &&
    validRuleField(candidate.classname) &&
    validRuleField(candidate.name)
  );
}

function identityKey(identity: ArchUnitRuleIdentity): string {
  return JSON.stringify([identity.module, identity.classname, identity.name]);
}

function sameIdentity(a: ArchUnitRuleIdentity, b: ArchUnitRuleIdentity): boolean {
  return a.module === b.module && a.classname === b.classname && a.name === b.name;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateSideInventory(side: ArchUnitRuleMoveSide): void {
  if (!side || typeof side !== 'object') {
    throw new NormalizationError('invalid_input');
  }
  // Delegate full scope, provenance, duplicate-artifact, and size-limit checks
  // to assessArchUnitModuleEvidence even when `links` is empty.
  assessArchUnitModuleEvidence({
    scope: side.scope,
    complete: side.complete,
    reports: side.reports,
    expectedModule: VALIDATION_MODULE,
    rule: VALIDATION_RULE,
  });
}

function buildDiagnostics(
  beforeAssessment: ArchUnitModuleAssessment,
  afterAssessment: ArchUnitModuleAssessment,
  priorRuleAtAfter: ArchUnitModuleAssessment | null,
): ArchUnitRuleMoveDiagnostic[] {
  const diagnostics: ArchUnitRuleMoveDiagnostic[] = [];

  if (beforeAssessment.state === 'unknown') {
    diagnostics.push({
      code: 'partial_before_inventory',
      message: 'Before-side CI inventory is incomplete; prior failure status is unknown.',
    });
  } else if (beforeAssessment.state === 'matched') {
    diagnostics.push({
      code: 'prior_failure_contextual_only',
      message:
        'A prior failure matched before the move; prior evidence is contextual and cannot support the current finding.',
    });
  }

  if (afterAssessment.state === 'unknown') {
    diagnostics.push({
      code: 'partial_after_inventory',
      message: 'After-side CI inventory is incomplete; current target support is unknown.',
    });
  } else if (afterAssessment.state === 'absent') {
    diagnostics.push({
      code: 'missing_target_artifacts',
      message: afterAssessment.message,
    });
  } else if (afterAssessment.state === 'unmatched') {
    diagnostics.push({
      code: 'target_unmatched_or_ambiguous',
      message: afterAssessment.message,
    });
  } else if (afterAssessment.state === 'matched') {
    diagnostics.push({
      code: 'target_failure_verified',
      message: 'A current verified failure matched the confirmed target rule identity.',
    });
  }

  if (priorRuleAtAfter?.state === 'matched' && afterAssessment.state !== 'matched') {
    diagnostics.push({
      code: 'legacy_rule_still_failing_at_after',
      message:
        'The prior rule identity still fails on the current head, but only the confirmed target identity can support the current finding.',
    });
  }

  return diagnostics;
}

/**
 * Reconcile caller-confirmed ArchUnit rule relocations between modules against
 * separate trusted `before` and `after` normalized JUnit report inventories.
 *
 * This helper is offline only: it does not execute Java, fetch artifacts, or
 * infer renames. It reuses `assessArchUnitModuleEvidence` for every check so
 * scope, provenance, artifact uniqueness, and test-case bounds are enforced
 * consistently. Prior failures are kept strictly contextual; only verified
 * current-head (`after`) evidence can support `currentEvidenceLevel`.
 */
export function reconcileArchUnitModuleRuleMoves(
  input: ArchUnitRuleMoveInput,
): ArchUnitRuleMoveReconciliation {
  if (!input || typeof input !== 'object' || !Array.isArray(input.links)) {
    throw new NormalizationError('invalid_input');
  }
  if (input.links.length > MAX_LINKS) {
    throw new NormalizationError('size_limit');
  }

  validateSideInventory(input.before);
  validateSideInventory(input.after);

  const seenLinkIds = new Set<string>();
  const seenBeforeIdentities = new Set<string>();
  const seenAfterIdentities = new Set<string>();

  for (const link of input.links) {
    if (
      !link ||
      typeof link !== 'object' ||
      !validIdentifier(link.linkId, MAX_IDENTIFIER_LENGTH) ||
      !validRuleIdentity(link.before) ||
      !validRuleIdentity(link.after)
    ) {
      throw new NormalizationError('invalid_input');
    }

    const beforeKey = identityKey(link.before);
    const afterKey = identityKey(link.after);

    if (
      seenLinkIds.has(link.linkId) ||
      seenBeforeIdentities.has(beforeKey) ||
      seenAfterIdentities.has(afterKey)
    ) {
      throw new NormalizationError('invalid_input');
    }

    seenLinkIds.add(link.linkId);
    seenBeforeIdentities.add(beforeKey);
    seenAfterIdentities.add(afterKey);
  }

  const orderedLinks = [...input.links].sort((a, b) => compareText(a.linkId, b.linkId));
  const summary = {
    total: orderedLinks.length,
    stillSupported: 0,
    resolvedAtTarget: 0,
    newTargetFailure: 0,
    missingTargetEvidence: 0,
    unknownTargetEvidence: 0,
    notSupported: 0,
  };

  const results: ArchUnitRuleMoveResult[] = orderedLinks.map((link) => {
    const beforeAssessment = assessArchUnitModuleEvidence({
      scope: input.before.scope,
      complete: input.before.complete,
      reports: input.before.reports,
      expectedModule: link.before.module,
      rule: { classname: link.before.classname, name: link.before.name },
    });

    const afterAssessment = assessArchUnitModuleEvidence({
      scope: input.after.scope,
      complete: input.after.complete,
      reports: input.after.reports,
      expectedModule: link.after.module,
      rule: { classname: link.after.classname, name: link.after.name },
    });

    const priorRuleAtAfter = sameIdentity(link.before, link.after)
      ? null
      : assessArchUnitModuleEvidence({
          scope: input.after.scope,
          complete: input.after.complete,
          reports: input.after.reports,
          expectedModule: link.before.module,
          rule: { classname: link.before.classname, name: link.before.name },
        });

    const priorMatched = beforeAssessment.state === 'matched';
    let currentEvidenceLevel: 'test_reproduced' | null = null;
    let remainsSupported = false;
    let status: ArchUnitRuleMoveStatus;

    if (afterAssessment.state === 'unknown') {
      status = 'unknown_target_evidence';
      summary.unknownTargetEvidence += 1;
    } else if (afterAssessment.state === 'matched') {
      currentEvidenceLevel = 'test_reproduced';
      if (priorMatched) {
        remainsSupported = true;
        status = 'still_supported';
        summary.stillSupported += 1;
      } else {
        status = 'new_target_failure';
        summary.newTargetFailure += 1;
      }
    } else if (afterAssessment.state === 'absent') {
      status = 'missing_target_evidence';
      summary.missingTargetEvidence += 1;
    } else if (priorMatched) {
      status = 'resolved_at_target';
      summary.resolvedAtTarget += 1;
    } else {
      status = 'not_supported';
      summary.notSupported += 1;
    }

    return {
      linkId: link.linkId,
      before: link.before,
      after: link.after,
      beforeAssessment,
      afterAssessment,
      priorRuleAtAfter,
      priorMatched,
      remainsSupported,
      currentEvidenceLevel,
      status,
      diagnostics: buildDiagnostics(beforeAssessment, afterAssessment, priorRuleAtAfter),
    };
  });

  return {
    beforeScope: {
      installationId: input.before.scope.installationId,
      repositoryId: input.before.scope.repositoryId,
      headSha: input.before.scope.headSha,
    },
    afterScope: {
      installationId: input.after.scope.installationId,
      repositoryId: input.after.scope.repositoryId,
      headSha: input.after.scope.headSha,
    },
    beforeComplete: input.before.complete,
    afterComplete: input.after.complete,
    results,
    summary,
  };
}
