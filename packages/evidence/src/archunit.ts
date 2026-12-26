import type { AnnotationScope } from './check-annotation-ingestion.js';
import type { NormalizedJunit } from './junit.js';
import { NormalizationError } from './sarif.js';

export interface ArchUnitSnapshot {
  /** Authorized scope, supplied by the caller, never by the report. */
  readonly scope: AnnotationScope;
  /** True only for a complete, consistent view of the relevant CI sources. */
  readonly complete: boolean;
  readonly reports: readonly (AnnotationScope & { readonly evidence: NormalizedJunit })[];
  /** Caller-verified association between the finding and this exact test identity. */
  readonly rule: { readonly classname: string; readonly name: string };
}

export interface ArchUnitAssessment {
  readonly state: 'matched' | 'unmatched' | 'absent' | 'unknown';
  readonly evidenceLevel: 'test_reproduced' | null;
  readonly message: string;
}

function validScope(scope: AnnotationScope): boolean {
  return (
    !!scope &&
    Number.isSafeInteger(scope.installationId) &&
    scope.installationId > 0 &&
    Number.isSafeInteger(scope.repositoryId) &&
    scope.repositoryId > 0 &&
    typeof scope.headSha === 'string' &&
    /^[a-f0-9]{40}$/.test(scope.headSha)
  );
}

/**
 * Assess already-normalized, authorized reports without fetching or persisting them.
 * The trusted caller establishes execution provenance, snapshot completeness and
 * the finding-to-test association; a test identity alone does not prove that link.
 */
export function assessArchUnitEvidence(input: ArchUnitSnapshot): ArchUnitAssessment {
  if (
    !input ||
    !validScope(input.scope) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.reports) ||
    input.reports.length > 100 ||
    !input.rule ||
    typeof input.rule.classname !== 'string' ||
    !input.rule.classname.trim() ||
    input.rule.classname.length > 1024 ||
    typeof input.rule.name !== 'string' ||
    !input.rule.name.trim() ||
    input.rule.name.length > 1024
  )
    throw new NormalizationError('invalid_input');
  let count = 0;
  const matches: string[] = [];
  for (const entry of input.reports) {
    if (
      !validScope(entry) ||
      entry.installationId !== input.scope.installationId ||
      entry.repositoryId !== input.scope.repositoryId ||
      entry.headSha !== input.scope.headSha
    )
      throw new NormalizationError('invalid_provenance');
    const evidence = entry.evidence;
    if (
      !evidence ||
      evidence.format !== 'junit-xml' ||
      evidence.source !== 'test' ||
      evidence.evidenceLevel !== 'test_reproduced' ||
      ![1, 2].includes(evidence.tier) ||
      evidence.tool?.name !== 'archunit' ||
      !evidence.tool.version ||
      !Array.isArray(evidence.testCases)
    )
      throw new NormalizationError('invalid_provenance');
    count += evidence.testCases.length;
    if (count > 20000) throw new NormalizationError('size_limit');
    for (const test of evidence.testCases) {
      if (test.classname === input.rule.classname && test.name === input.rule.name)
        matches.push(test.status);
    }
  }
  if (!input.complete)
    return {
      state: 'unknown',
      evidenceLevel: null,
      message: 'CI evidence availability is unknown.',
    };
  if (input.reports.length === 0)
    return { state: 'absent', evidenceLevel: null, message: 'No CI evidence is available.' };
  if (matches.length === 1 && matches[0] === 'failed')
    return {
      state: 'matched',
      evidenceLevel: 'test_reproduced',
      message: 'A matching ArchUnit test failed.',
    };
  return {
    state: 'unmatched',
    evidenceLevel: null,
    message: 'No unambiguous matching ArchUnit failure was found.',
  };
}
