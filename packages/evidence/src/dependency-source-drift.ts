import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewInput,
  type NormalizedDependencyReviewDelta,
} from './dependency-review-delta.js';

/** Detects retained dependency versions whose opaque source attribution changed. */
export const DEPENDENCY_SOURCE_DRIFT_VERSION = '1.0.0';

type NormalizedChange = NormalizedDependencyReviewDelta['changes'][number];

export interface DependencySourceDrift {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly manifest: string;
  readonly version: string;
  readonly previousSource: string;
  readonly nextSource: string;
  readonly evidenceLevel: 'static_tool';
}

export interface DependencySourceDriftReport {
  readonly validatorVersion: typeof DEPENDENCY_SOURCE_DRIFT_VERSION;
  readonly binding: DependencyReviewBinding;
  readonly complete: boolean;
  readonly evidenceCeiling: 'static_tool';
  readonly drifts: readonly DependencySourceDrift[];
}

interface ChangePair {
  removed?: NormalizedChange;
  added?: NormalizedChange;
}

/**
 * Normalize caller-verified dependency changes against the trusted binding,
 * then report retained versions whose source attribution label changed within
 * the same ecosystem, package and manifest.
 */
export function detectDependencySourceDrift(
  trusted: DependencyReviewBinding,
  input: DependencyReviewInput,
): DependencySourceDriftReport {
  const normalized = normalizeDependencyReviewDelta(trusted, input);
  const pairs = new Map<string, ChangePair>();

  for (const change of normalized.changes) {
    const key = JSON.stringify([change.ecosystem, change.packageName, change.manifest]);
    let pair = pairs.get(key);
    if (!pair) {
      pair = {};
      pairs.set(key, pair);
    }
    pair[change.action] = change;
  }

  const drifts: DependencySourceDrift[] = [];
  for (const pair of pairs.values()) {
    if (!pair.removed || !pair.added) continue;
    if (pair.removed.version !== pair.added.version) continue;
    if (pair.removed.source === pair.added.source) continue;
    drifts.push(
      Object.freeze({
        ecosystem: pair.removed.ecosystem,
        packageName: pair.removed.packageName,
        manifest: pair.removed.manifest,
        version: pair.removed.version,
        previousSource: pair.removed.source,
        nextSource: pair.added.source,
        evidenceLevel: 'static_tool' as const,
      }),
    );
  }

  drifts.sort((a, b) => {
    const left = JSON.stringify([
      a.ecosystem,
      a.packageName,
      a.manifest,
      a.version,
      a.previousSource,
      a.nextSource,
    ]);
    const right = JSON.stringify([
      b.ecosystem,
      b.packageName,
      b.manifest,
      b.version,
      b.previousSource,
      b.nextSource,
    ]);
    return left < right ? -1 : left > right ? 1 : 0;
  });

  return Object.freeze({
    validatorVersion: DEPENDENCY_SOURCE_DRIFT_VERSION,
    binding: Object.freeze({ ...normalized.binding }),
    complete: normalized.complete,
    evidenceCeiling: 'static_tool',
    drifts: Object.freeze(drifts),
  });
}
