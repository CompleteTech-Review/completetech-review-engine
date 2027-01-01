import {
  assessArchUnitModuleEvidence,
  type ArchUnitModuleAssessment,
} from './archunit-module-attribution.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';
import type { NormalizedJunit } from './junit.js';
import { NormalizationError } from './sarif.js';

const MAX_REPORTS = 100;
const MAX_TEST_CASES = 20_000;
const MAX_IDENTIFIER_LENGTH = 256;

export interface ExpectedArchUnitModuleAttempt {
  readonly module: string;
  readonly runId: string;
  readonly attemptId: string;
}

export type ArchUnitModuleAttemptReport = AnnotationScope & {
  readonly runId: string;
  readonly attemptId: string;
  readonly module: string;
  readonly artifactId: string;
  readonly evidence: NormalizedJunit;
};

export interface ArchUnitModuleAttemptSelectionInput {
  readonly scope: AnnotationScope;
  readonly complete: boolean;
  readonly expected: ExpectedArchUnitModuleAttempt;
  readonly reports: readonly ArchUnitModuleAttemptReport[];
  readonly rule: { readonly classname: string; readonly name: string };
}

export interface ArchUnitModuleAttemptAssessment extends ArchUnitModuleAssessment {
  readonly runId: string;
  readonly attemptId: string;
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_IDENTIFIER_LENGTH &&
  value.trim() === value &&
  ![...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });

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

function validEvidence(evidence: NormalizedJunit): boolean {
  return (
    !!evidence &&
    evidence.format === 'junit-xml' &&
    evidence.source === 'test' &&
    evidence.evidenceLevel === 'test_reproduced' &&
    (evidence.tier === 1 || evidence.tier === 2) &&
    evidence.tool?.name === 'archunit' &&
    typeof evidence.tool.version === 'string' &&
    evidence.tool.version.length > 0 &&
    Array.isArray(evidence.testCases)
  );
}

/** Select the caller-authorized final module run and attempt before ArchUnit projection. */
export function assessArchUnitModuleAttemptEvidence(
  input: ArchUnitModuleAttemptSelectionInput,
): ArchUnitModuleAttemptAssessment {
  if (
    !input ||
    !validScope(input.scope) ||
    typeof input.complete !== 'boolean' ||
    !input.expected ||
    !validId(input.expected.module) ||
    !validId(input.expected.runId) ||
    !validId(input.expected.attemptId) ||
    !Array.isArray(input.reports) ||
    input.reports.length > MAX_REPORTS ||
    !input.rule ||
    typeof input.rule.classname !== 'string' ||
    !input.rule.classname.trim() ||
    input.rule.classname.length > 1024 ||
    typeof input.rule.name !== 'string' ||
    !input.rule.name.trim() ||
    input.rule.name.length > 1024
  ) {
    throw new NormalizationError('invalid_input');
  }

  const artifacts = new Set<string>();
  let totalTestCases = 0;
  const selected = [];
  for (const report of input.reports) {
    if (
      !report ||
      !validScope(report) ||
      report.installationId !== input.scope.installationId ||
      report.repositoryId !== input.scope.repositoryId ||
      report.headSha !== input.scope.headSha ||
      !validId(report.module) ||
      !validId(report.runId) ||
      !validId(report.attemptId) ||
      !validId(report.artifactId) ||
      !validEvidence(report.evidence)
    ) {
      throw new NormalizationError('invalid_provenance');
    }
    if (artifacts.has(report.artifactId)) throw new NormalizationError('invalid_provenance');
    artifacts.add(report.artifactId);
    totalTestCases += report.evidence.testCases.length;
    if (totalTestCases > MAX_TEST_CASES) throw new NormalizationError('size_limit');

    if (
      report.module === input.expected.module &&
      report.runId === input.expected.runId &&
      report.attemptId === input.expected.attemptId
    ) {
      selected.push({
        installationId: report.installationId,
        repositoryId: report.repositoryId,
        headSha: report.headSha,
        attribution: { module: report.module, artifactId: report.artifactId },
        evidence: report.evidence,
      });
    }
  }

  const assessment = assessArchUnitModuleEvidence({
    scope: input.scope,
    complete: input.complete,
    reports: selected,
    expectedModule: input.expected.module,
    rule: input.rule,
  });
  return {
    ...assessment,
    runId: input.expected.runId,
    attemptId: input.expected.attemptId,
  };
}
