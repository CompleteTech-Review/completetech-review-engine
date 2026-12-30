import {
  assessArchUnitModuleEvidence,
  type ArchUnitModuleAssessment,
  type AttributedArchUnitReport,
} from './archunit-module-attribution.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';
import { NormalizationError } from './sarif.js';

const MAX_REPORTS = 100;
const MAX_IDENTIFIER_LENGTH = 256;

export interface ArchUnitReportIdentity {
  readonly module: string;
  readonly artifactId: string;
}

export interface ArchUnitReportRosterSnapshot {
  readonly scope: AnnotationScope;
  /** Upstream completeness is retained only when the independently authorized roster is present. */
  readonly complete: boolean;
  /** Independently authorized module/artifact pairs expected for this head. */
  readonly expectedRoster: readonly ArchUnitReportIdentity[];
  /** Normalized reports with trusted attribution. */
  readonly reports: readonly AttributedArchUnitReport[];
  readonly expectedModule: string;
  readonly rule: { readonly classname: string; readonly name: string };
}

function validIdentifier(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return false;
  }
  return value.length > 0 && value.length <= MAX_IDENTIFIER_LENGTH && value.trim() === value;
}

function identityKey(identity: ArchUnitReportIdentity): string {
  return JSON.stringify([identity.module, identity.artifactId]);
}

/**
 * Derive module snapshot completeness from an independently authorized report
 * roster before evaluating a finding. Report contents never establish identity.
 */
export function assessArchUnitReportRoster(
  input: ArchUnitReportRosterSnapshot,
): ArchUnitModuleAssessment {
  if (
    !input ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.expectedRoster) ||
    input.expectedRoster.length > MAX_REPORTS ||
    !Array.isArray(input.reports) ||
    input.reports.length > MAX_REPORTS
  ) {
    throw new NormalizationError('invalid_input');
  }

  const expected = new Set<string>();
  for (const identity of input.expectedRoster) {
    if (
      !identity ||
      typeof identity !== 'object' ||
      !validIdentifier(identity.module) ||
      !validIdentifier(identity.artifactId)
    ) {
      throw new NormalizationError('invalid_input');
    }
    const key = identityKey(identity);
    if (expected.has(key)) throw new NormalizationError('invalid_provenance');
    expected.add(key);
  }

  const seen = new Set<string>();
  for (const report of input.reports) {
    const attribution = report?.attribution;
    if (
      !attribution ||
      !validIdentifier(attribution.module) ||
      !validIdentifier(attribution.artifactId)
    ) {
      throw new NormalizationError('invalid_provenance');
    }
    const key = identityKey(attribution);
    if (seen.has(key)) throw new NormalizationError('invalid_provenance');
    if (!expected.has(key)) throw new NormalizationError('invalid_provenance');
    seen.add(key);
  }

  const rosterComplete = seen.size === expected.size;
  const reports = [...input.reports].sort((left, right) =>
    identityKey(left.attribution).localeCompare(identityKey(right.attribution)),
  );

  return assessArchUnitModuleEvidence({
    scope: input.scope,
    complete: input.complete && rosterComplete,
    reports,
    expectedModule: input.expectedModule,
    rule: input.rule,
  });
}
