import { assessArchUnitEvidence, type ArchUnitAssessment } from './archunit.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';
import type { NormalizedJunit } from './junit.js';
import { NormalizationError } from './sarif.js';

const MAX_REPORTS = 100;
const MAX_TEST_CASES = 20_000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_RULE_FIELD_LENGTH = 1024;

export interface ArchUnitReportAttribution {
  /** Trusted module identifier supplied by the caller, never read from report XML. */
  readonly module: string;
  /** Trusted artifact reference uniquely identifying this uploaded report artifact. */
  readonly artifactId: string;
}

export type AttributedArchUnitReport = AnnotationScope & {
  readonly attribution: ArchUnitReportAttribution;
  readonly evidence: NormalizedJunit;
};

export interface ArchUnitModuleSnapshot {
  /** Authorized scope supplied by the caller, never by the report. */
  readonly scope: AnnotationScope;
  /** True only for a complete, consistent view of the relevant CI sources. */
  readonly complete: boolean;
  /** All authorized, normalized ArchUnit reports for the head across modules. */
  readonly reports: readonly AttributedArchUnitReport[];
  /** Independent expected module on the finding, supplied by the caller. */
  readonly expectedModule: string;
  /** Caller-verified association between the finding and this exact test identity. */
  readonly rule: { readonly classname: string; readonly name: string };
}

export interface ArchUnitModuleAssessment extends ArchUnitAssessment {
  readonly module: string;
  readonly matchedArtifactIds: readonly string[];
}

function hasControlChar(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function validScope(scope: AnnotationScope): boolean {
  return (
    !!scope &&
    Number.isSafeInteger(scope.installationId) &&
    scope.installationId > 0 &&
    Number.isSafeInteger(scope.repositoryId) &&
    scope.repositoryId > 0 &&
    typeof scope.headSha === 'string' &&
    /^[a-f0-9]{40}$/u.test(scope.headSha)
  );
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

/**
 * Disambiguate normalized ArchUnit reports from multi-module builds before
 * delegating the matching module's subset to `assessArchUnitEvidence`.
 *
 * The trusted caller supplies installation, repository, head SHA, per-report
 * `(module, artifactId)` attribution, and the finding's independent expected
 * module. Every report is validated before module filtering so stale scope,
 * invalid provenance, duplicate artifact references, or excessive test-case
 * counts cannot be hidden behind another module. This helper does not fetch or
 * execute Java builds or change upload admission.
 */
export function assessArchUnitModuleEvidence(
  input: ArchUnitModuleSnapshot,
): ArchUnitModuleAssessment {
  if (
    !input ||
    !validScope(input.scope) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.reports) ||
    input.reports.length > MAX_REPORTS ||
    !validIdentifier(input.expectedModule, MAX_IDENTIFIER_LENGTH) ||
    !input.rule ||
    !validRuleField(input.rule.classname) ||
    !validRuleField(input.rule.name)
  ) {
    throw new NormalizationError('invalid_input');
  }

  const seenArtifacts = new Map<string, string>();
  let totalTestCases = 0;
  const matching: AttributedArchUnitReport[] = [];

  for (const entry of input.reports) {
    if (
      !entry ||
      !validScope(entry) ||
      entry.installationId !== input.scope.installationId ||
      entry.repositoryId !== input.scope.repositoryId ||
      entry.headSha !== input.scope.headSha
    ) {
      throw new NormalizationError('invalid_provenance');
    }

    const attribution = entry.attribution;
    if (
      !attribution ||
      typeof attribution !== 'object' ||
      !validIdentifier(attribution.module, MAX_IDENTIFIER_LENGTH) ||
      !validIdentifier(attribution.artifactId, MAX_IDENTIFIER_LENGTH)
    ) {
      throw new NormalizationError('invalid_provenance');
    }

    // Reject duplicate artifact IDs regardless of ownership so contradictory
    // module claims or replayed artifacts cannot pass or skew ambiguity.
    if (seenArtifacts.has(attribution.artifactId)) {
      throw new NormalizationError('invalid_provenance');
    }
    seenArtifacts.set(attribution.artifactId, attribution.module);

    const evidence = entry.evidence;
    if (
      !evidence ||
      evidence.format !== 'junit-xml' ||
      evidence.source !== 'test' ||
      evidence.evidenceLevel !== 'test_reproduced' ||
      (evidence.tier !== 1 && evidence.tier !== 2) ||
      evidence.tool?.name !== 'archunit' ||
      !evidence.tool.version ||
      !Array.isArray(evidence.testCases)
    ) {
      throw new NormalizationError('invalid_provenance');
    }

    totalTestCases += evidence.testCases.length;
    if (totalTestCases > MAX_TEST_CASES) {
      throw new NormalizationError('size_limit');
    }

    if (attribution.module === input.expectedModule) {
      matching.push(entry);
    }
  }

  const assessment = assessArchUnitEvidence({
    scope: input.scope,
    complete: input.complete,
    reports: matching.map((entry) => ({
      installationId: entry.installationId,
      repositoryId: entry.repositoryId,
      headSha: entry.headSha,
      evidence: entry.evidence,
    })),
    rule: input.rule,
  });

  if (!input.complete || input.reports.length === 0) {
    return {
      ...assessment,
      module: input.expectedModule,
      matchedArtifactIds: [],
    };
  }

  if (matching.length === 0) {
    return {
      state: 'absent',
      evidenceLevel: null,
      message: `No CI evidence is available for module "${input.expectedModule}".`,
      module: input.expectedModule,
      matchedArtifactIds: [],
    };
  }

  const matchedArtifactIds =
    assessment.state === 'matched'
      ? matching
          .filter((entry) =>
            entry.evidence.testCases.some(
              (test) =>
                test.classname === input.rule.classname &&
                test.name === input.rule.name &&
                test.status === 'failed',
            ),
          )
          .map((entry) => entry.attribution.artifactId)
      : [];

  return {
    ...assessment,
    module: input.expectedModule,
    matchedArtifactIds,
  };
}
