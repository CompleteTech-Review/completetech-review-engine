import { NormalizationError } from './sarif.js';
import {
  assessRaceWatchFindings,
  type RaceWatchFindingInput,
  type RaceWatchFindingsProjection,
} from './racewatch-finding-projection.js';
import type { RaceWatchObservation } from './race-watch.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';

type JcstressClassification =
  'forbidden' | 'acceptable' | 'interesting' | 'unobserved' | 'unclassified';

export interface NormalizedJcstressResultBucket {
  readonly outcome: string;
  readonly classification: JcstressClassification;
  readonly observedCount: number;
}

export interface NormalizedJcstressExecution {
  readonly testId: string;
  readonly executionId: string;
  readonly harnessError: boolean;
  readonly results: readonly NormalizedJcstressResultBucket[];
}

export interface NormalizedJcstressSnapshot {
  readonly repositoryId: number;
  readonly headSha: string;
  readonly complete: boolean;
  readonly executions: readonly NormalizedJcstressExecution[];
}

/** Independently established association; no finding identity is read from jcstress output. */
export interface JcstressFindingBinding {
  readonly testId: string;
  readonly executionId: string;
  readonly outcome: string;
  readonly findingFingerprint: string;
  readonly verification: 'test' | 'runtime';
}

const MAX_EXECUTIONS = 2_000;
const MAX_RESULTS = 20_000;
const MAX_BINDINGS = 20_000;
const SHA = /^[a-f0-9]{40}$/;
const classifications: readonly JcstressClassification[] = [
  'forbidden',
  'acceptable',
  'interesting',
  'unobserved',
  'unclassified',
];

function validText(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 1024;
}

function invalid(): never {
  throw new NormalizationError('invalid_provenance');
}

/**
 * Maps a caller-normalized jcstress snapshot into the existing RaceWatch finding
 * projection. The caller supplies repository authorization and finding bindings.
 * Raw thread state and logs are neither accepted nor copied by this projection.
 */
export function assessJcstressRaceWatchFindings<T extends RaceWatchFindingInput>(
  scope: AnnotationScope,
  findings: readonly T[],
  snapshot: NormalizedJcstressSnapshot,
  bindings: readonly JcstressFindingBinding[],
): RaceWatchFindingsProjection<T> {
  if (
    !scope ||
    !Number.isSafeInteger(scope.repositoryId) ||
    scope.repositoryId < 1 ||
    !snapshot ||
    snapshot.repositoryId !== scope.repositoryId ||
    snapshot.headSha !== scope.headSha ||
    !SHA.test(snapshot.headSha) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.executions) ||
    snapshot.executions.length > MAX_EXECUTIONS ||
    !Array.isArray(bindings) ||
    bindings.length > MAX_BINDINGS
  )
    invalid();

  const executions = new Map<string, NormalizedJcstressExecution>();
  let resultCount = 0;
  for (const execution of snapshot.executions) {
    if (
      !execution ||
      !validText(execution.testId) ||
      !validText(execution.executionId) ||
      typeof execution.harnessError !== 'boolean' ||
      !Array.isArray(execution.results)
    )
      invalid();
    const executionKey = JSON.stringify([execution.testId, execution.executionId]);
    if (executions.has(executionKey)) invalid();
    executions.set(executionKey, execution);
    resultCount += execution.results.length;
    if (resultCount > MAX_RESULTS) throw new NormalizationError('invalid_input');
    for (const result of execution.results) {
      if (
        !result ||
        !validText(result.outcome) ||
        !classifications.includes(result.classification) ||
        !Number.isSafeInteger(result.observedCount) ||
        result.observedCount < 0
      )
        invalid();
    }
  }

  const seenBindings = new Set<string>();
  const items: RaceWatchObservation[] = [];
  for (const binding of bindings) {
    if (
      !binding ||
      !validText(binding.testId) ||
      !validText(binding.executionId) ||
      !validText(binding.outcome) ||
      !validText(binding.findingFingerprint) ||
      (binding.verification !== 'test' && binding.verification !== 'runtime')
    )
      invalid();
    const key = JSON.stringify([binding.testId, binding.executionId, binding.outcome]);
    if (seenBindings.has(key)) invalid();
    seenBindings.add(key);

    const execution = executions.get(JSON.stringify([binding.testId, binding.executionId]));
    const matching =
      execution?.results.filter((result) => result.outcome === binding.outcome) ?? [];
    const seenClassifications = new Set(matching.map((result) => result.classification));
    const classification = seenClassifications.size === 1 ? matching[0]?.classification : undefined;
    const positiveCount = matching.reduce((total, result) => total + result.observedCount, 0);
    const supportsFinding =
      !!execution && !execution.harnessError && classification === 'forbidden' && positiveCount > 0;

    items.push({
      ...scope,
      tool: 'jcstress',
      tier: 2,
      findingFingerprint: binding.findingFingerprint,
      verification: binding.verification,
      supportsFinding,
    });
  }

  return assessRaceWatchFindings(scope, findings, { complete: snapshot.complete, items });
}
