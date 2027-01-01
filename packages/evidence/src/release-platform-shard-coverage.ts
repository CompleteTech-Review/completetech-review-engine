import { NormalizationError } from './sarif.js';
import type { ReleaseGuardScope } from './releaseguard-ci.js';
import {
  evaluateReleasePlatformTestBinding,
  type ReleasePlatformTestFinding,
  type ReleasePlatformTestReport,
} from './release-platform-test-binding.js';

/** Trusted expected artifact ownership entry for a single head. */
export interface ExpectedPlatformArtifact {
  /** Independently verified runner platform identity. */
  readonly platform: string;
  /** Opaque identity for an expected uploaded artifact. */
  readonly artifactId: string;
}

const validLabel = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max &&
  /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value);

/**
 * Checks per-platform artifact coverage against a trusted expected inventory
 * before applying evaluateReleasePlatformTestBinding. Multiple report records
 * carrying the same artifactId count as one observed artifact and never satisfy
 * a different missing artifact. Platform and artifact ownership assertions must
 * come from a trusted caller.
 */
export function evaluateReleasePlatformShardCoverage(input: {
  readonly scope: ReleaseGuardScope;
  readonly expectedArtifacts: readonly ExpectedPlatformArtifact[];
  readonly reports: readonly ReleasePlatformTestReport[];
  readonly findings: readonly ReleasePlatformTestFinding[];
}) {
  if (
    !input ||
    !Array.isArray(input.expectedArtifacts) ||
    input.expectedArtifacts.length > 2000 ||
    !Array.isArray(input.reports) ||
    !Array.isArray(input.findings)
  )
    throw new NormalizationError('invalid_input');

  const expectedOwnerByArtifact = new Map<string, string>();
  const expectedPlatforms = new Set<string>();
  for (const entry of input.expectedArtifacts) {
    if (!entry || !validLabel(entry.platform, 128) || !validLabel(entry.artifactId, 256))
      throw new NormalizationError('invalid_input');
    if (expectedOwnerByArtifact.has(entry.artifactId))
      throw new NormalizationError('invalid_provenance');
    expectedOwnerByArtifact.set(entry.artifactId, entry.platform);
    expectedPlatforms.add(entry.platform);
  }

  // Validate scope, all normalized reports (including nonmatching reports),
  // artifact ownership consistency, and findings against the existing policy.
  const incompleteBaseline = evaluateReleasePlatformTestBinding({
    scope: input.scope,
    complete: false,
    reports: input.reports,
    findings: input.findings,
  });

  const observedByPlatform = new Map<string, Set<string>>();
  for (const report of input.reports) {
    const expectedOwner = expectedOwnerByArtifact.get(report.artifactId);
    if (expectedOwner === undefined || expectedOwner !== report.platform)
      throw new NormalizationError('invalid_provenance');
    let observed = observedByPlatform.get(report.platform);
    if (!observed) {
      observed = new Set<string>();
      observedByPlatform.set(report.platform, observed);
    }
    observed.add(report.artifactId);
  }

  const missingArtifacts: ExpectedPlatformArtifact[] = [];
  const incompletePlatforms = new Set<string>();
  for (const entry of input.expectedArtifacts) {
    if (!observedByPlatform.get(entry.platform)?.has(entry.artifactId)) {
      missingArtifacts.push({ platform: entry.platform, artifactId: entry.artifactId });
      incompletePlatforms.add(entry.platform);
    }
  }

  const completePlatforms = new Set<string>();
  for (const platform of expectedPlatforms) {
    if (!incompletePlatforms.has(platform)) completePlatforms.add(platform);
  }

  const allComplete = missingArtifacts.length === 0;
  const completeIndices: number[] = [];
  input.findings.forEach((finding, index) => {
    if (completePlatforms.has(finding.expectedPlatform)) completeIndices.push(index);
  });

  const findings = [...incompleteBaseline.findings];
  let card = incompleteBaseline.card;
  let summary = incompleteBaseline.summary;

  if (completeIndices.length > 0) {
    const completeResult = evaluateReleasePlatformTestBinding({
      scope: input.scope,
      complete: true,
      reports: input.reports,
      findings: completeIndices.map((index) => input.findings[index]!),
    });
    completeIndices.forEach((originalIndex, position) => {
      findings[originalIndex] = completeResult.findings[position]!;
    });
    if (allComplete) {
      card = completeResult.card;
      summary = completeResult.summary;
    }
  } else if (allComplete) {
    const completeBaseline = evaluateReleasePlatformTestBinding({
      scope: input.scope,
      complete: true,
      reports: input.reports,
      findings: [],
    });
    card = completeBaseline.card;
    summary = completeBaseline.summary;
  }

  return {
    card,
    summary,
    complete: allComplete,
    missingArtifacts,
    findings,
  };
}
