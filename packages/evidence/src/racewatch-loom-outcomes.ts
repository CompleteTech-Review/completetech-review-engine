import { NormalizationError } from './sarif.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';
import {
  assessRaceWatchFindings,
  type RaceWatchFindingInput,
} from './racewatch-finding-projection.js';
import type { RaceWatchObservation } from './race-watch.js';

export type LoomOutcomeKind =
  'counterexample' | 'bounded_exploration' | 'budget_exhausted' | 'harness_error';

/** Trusted outside the sanitized Loom result, binding one explored case to a finding. */
export interface LoomFindingAssociation extends AnnotationScope {
  readonly testRevision: string;
  readonly suite: string;
  readonly caseName: string;
  readonly findingFingerprint: string;
}

/** Sanitized outcome metadata. No traces, states, schedules, source, or program data. */
export interface SanitizedLoomOutcome {
  readonly testRevision: string;
  readonly suite: string;
  readonly caseName: string;
  readonly outcome: LoomOutcomeKind;
  /** Opaque producer reference; never a trace or payload. */
  readonly reference: string;
}

const MAX_FINDINGS = 2000;
const MAX_ASSOCIATIONS = 2000;
const MAX_OUTCOMES = 2000;
const SHA = /^[a-f0-9]{40}$/;
const OPAQUE_REFERENCE = /^loom:[A-Za-z0-9_-]{1,128}$/;
const OUTCOMES: readonly LoomOutcomeKind[] = [
  'counterexample',
  'bounded_exploration',
  'budget_exhausted',
  'harness_error',
];

function caseKey(revision: string, suite: string, caseName: string): string {
  return JSON.stringify([revision, suite, caseName]);
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 512;
}

/**
 * Maps sanitized Loom results through separately trusted case-to-finding associations,
 * then delegates evidence-level decisions to the existing RaceWatch projection.
 */
export function projectRaceWatchLoomOutcomes<T extends RaceWatchFindingInput>(
  scope: AnnotationScope,
  findings: readonly T[],
  associations: readonly LoomFindingAssociation[],
  outcomes: readonly SanitizedLoomOutcome[],
  collectionComplete: boolean,
) {
  if (
    !scope ||
    !Number.isSafeInteger(scope.installationId) ||
    scope.installationId < 1 ||
    !Number.isSafeInteger(scope.repositoryId) ||
    scope.repositoryId < 1 ||
    !SHA.test(scope.headSha) ||
    !Array.isArray(findings) ||
    findings.length > MAX_FINDINGS ||
    !Array.isArray(associations) ||
    associations.length > MAX_ASSOCIATIONS ||
    !Array.isArray(outcomes) ||
    outcomes.length > MAX_OUTCOMES ||
    typeof collectionComplete !== 'boolean'
  )
    throw new NormalizationError('invalid_input');

  const byCase = new Map<string, string>();
  for (const association of associations) {
    if (
      !association ||
      !Number.isSafeInteger(association.installationId) ||
      association.installationId < 1 ||
      !Number.isSafeInteger(association.repositoryId) ||
      association.repositoryId < 1 ||
      !SHA.test(association.headSha) ||
      !SHA.test(association.testRevision) ||
      !validText(association.suite) ||
      !validText(association.caseName) ||
      !validText(association.findingFingerprint)
    )
      throw new NormalizationError('invalid_provenance');
    // Associations outside the requested review scope are not eligible evidence.
    if (
      association.installationId !== scope.installationId ||
      association.repositoryId !== scope.repositoryId ||
      association.headSha !== scope.headSha ||
      association.testRevision !== scope.headSha
    )
      continue;
    const key = caseKey(association.testRevision, association.suite, association.caseName);
    if (byCase.has(key)) throw new NormalizationError('invalid_provenance');
    byCase.set(key, association.findingFingerprint);
  }

  const seen = new Map<string, Set<LoomOutcomeKind>>();
  const references = new Map<string, string[]>();
  let hasUnknownAssociation = false;
  for (const result of outcomes) {
    if (
      !result ||
      !SHA.test(result.testRevision) ||
      !validText(result.suite) ||
      !validText(result.caseName) ||
      !OUTCOMES.includes(result.outcome) ||
      typeof result.reference !== 'string' ||
      !OPAQUE_REFERENCE.test(result.reference)
    )
      throw new NormalizationError('invalid_input');
    // Stale revisions and unassociated cases are unknown, not evidence.
    if (result.testRevision !== scope.headSha) continue;
    const key = caseKey(result.testRevision, result.suite, result.caseName);
    if (!byCase.has(key)) {
      hasUnknownAssociation = true;
      continue;
    }
    const kinds = seen.get(key) ?? new Set<LoomOutcomeKind>();
    kinds.add(result.outcome);
    seen.set(key, kinds);
    if (result.outcome === 'counterexample') {
      const refs = references.get(key) ?? [];
      if (!refs.includes(result.reference)) refs.push(result.reference);
      references.set(key, refs);
    }
  }

  const conflicted = [...seen.values()].some((kinds) => kinds.size > 1);
  const items: RaceWatchObservation[] = [];
  const retainedReferences: string[] = [];
  for (const [key, kinds] of seen) {
    if (kinds.size !== 1 || !kinds.has('counterexample')) continue;
    const fingerprint = byCase.get(key)!;
    items.push({
      ...scope,
      tool: 'loom',
      tier: 2,
      findingFingerprint: fingerprint,
      verification: 'test',
      supportsFinding: true,
    });
    retainedReferences.push(...references.get(key)!);
  }

  const projected = assessRaceWatchFindings(scope, findings, {
    complete: collectionComplete && !conflicted && !hasUnknownAssociation,
    items,
  });
  const isComplete = collectionComplete && !conflicted && !hasUnknownAssociation;
  return Object.freeze({
    ...projected,
    references: Object.freeze(isComplete ? [...new Set(retainedReferences)] : []),
  });
}
