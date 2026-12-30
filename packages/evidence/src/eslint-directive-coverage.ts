import { NormalizationError, type TrustedToolProvenance } from './sarif.js';

export interface EslintDirectiveObservation {
  readonly path: string;
  readonly ruleId: string;
  /** Stable identity assigned by the trusted normalizer/caller, not inferred from source. */
  readonly occurrenceId: string;
  readonly state: 'visible' | 'suppressed';
}

export interface EslintDirectiveSnapshot {
  readonly provenance: TrustedToolProvenance;
  /** Trusted platform configuration reference used for this observation. */
  readonly platformConfigurationRef: string;
  /** False when any file or suppression inventory was not completely captured. */
  readonly suppressionInventoryComplete: boolean;
  readonly observations: readonly EslintDirectiveObservation[];
}

export interface EslintDirectiveCoverageInput {
  readonly before: EslintDirectiveSnapshot;
  readonly after: EslintDirectiveSnapshot;
}

export type EslintDirectiveCoverage =
  | {
      readonly status: 'compared';
      readonly newlySuppressed: readonly EslintDirectiveObservation[];
      readonly unchangedSuppressed: readonly EslintDirectiveObservation[];
      readonly absent: readonly EslintDirectiveObservation[];
    }
  | {
      readonly status: 'unavailable';
      readonly reason: 'incomplete_inventory' | 'provenance_mismatch';
    };

const identifier = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/u;

function validate(snapshot: EslintDirectiveSnapshot): void {
  if (
    !snapshot ||
    !snapshot.provenance ||
    snapshot.provenance.toolName !== 'eslint' ||
    typeof snapshot.provenance.toolVersion !== 'string' ||
    !snapshot.provenance.toolVersion ||
    ![0, 1, 2].includes(snapshot.provenance.tier) ||
    typeof snapshot.platformConfigurationRef !== 'string' ||
    !identifier.test(snapshot.platformConfigurationRef) ||
    typeof snapshot.suppressionInventoryComplete !== 'boolean' ||
    !Array.isArray(snapshot.observations)
  )
    throw new NormalizationError('invalid_input');
  if (snapshot.observations.length > 100_000) throw new NormalizationError('size_limit');
  const keys = new Set<string>();
  for (const observation of snapshot.observations) {
    if (
      !observation ||
      typeof observation.path !== 'string' ||
      !identifier.test(observation.path) ||
      typeof observation.ruleId !== 'string' ||
      !identifier.test(observation.ruleId) ||
      typeof observation.occurrenceId !== 'string' ||
      !identifier.test(observation.occurrenceId) ||
      (observation.state !== 'visible' && observation.state !== 'suppressed')
    )
      throw new NormalizationError('invalid_input');
    const key = `${observation.path}\0${observation.ruleId}\0${observation.occurrenceId}`;
    if (keys.has(key)) throw new NormalizationError('invalid_input');
    keys.add(key);
  }
}

/** Compare normalized caller-supplied observations; this function never reads files or runs ESLint. */
export function compareEslintDirectiveCoverage(
  input: EslintDirectiveCoverageInput,
): EslintDirectiveCoverage {
  if (!input) throw new NormalizationError('invalid_input');
  validate(input.before);
  validate(input.after);
  if (!input.before.suppressionInventoryComplete || !input.after.suppressionInventoryComplete)
    return Object.freeze({ status: 'unavailable', reason: 'incomplete_inventory' });
  if (
    input.before.provenance.toolVersion !== input.after.provenance.toolVersion ||
    input.before.provenance.tier !== input.after.provenance.tier ||
    input.before.platformConfigurationRef !== input.after.platformConfigurationRef
  )
    return Object.freeze({ status: 'unavailable', reason: 'provenance_mismatch' });

  const keyOf = (item: EslintDirectiveObservation) =>
    `${item.path}\0${item.ruleId}\0${item.occurrenceId}`;
  const after = new Map(input.after.observations.map((item) => [keyOf(item), item]));
  const newlySuppressed: EslintDirectiveObservation[] = [];
  const unchangedSuppressed: EslintDirectiveObservation[] = [];
  const absent: EslintDirectiveObservation[] = [];
  for (const previous of input.before.observations) {
    const current = after.get(keyOf(previous));
    if (!current) {
      absent.push(previous);
    } else if (previous.state === 'visible' && current.state === 'suppressed') {
      newlySuppressed.push(current);
    } else if (previous.state === 'suppressed' && current.state === 'suppressed') {
      unchangedSuppressed.push(current);
    }
  }
  const ordered = (items: EslintDirectiveObservation[]) =>
    Object.freeze(items.sort((a, b) => keyOf(a).localeCompare(keyOf(b))));
  return Object.freeze({
    status: 'compared',
    newlySuppressed: ordered(newlySuppressed),
    unchangedSuppressed: ordered(unchangedSuppressed),
    absent: ordered(absent),
  });
}
