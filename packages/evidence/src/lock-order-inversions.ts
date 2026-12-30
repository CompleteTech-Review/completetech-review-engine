import { NormalizationError } from './sarif.js';

const MAX_OBSERVATIONS = 2000;
const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 1024;

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code <= 0x1f || code === 0x7f;
  });
}

export interface LockOrderObservation {
  readonly actor: string;
  /** Canonical lock identities are supplied by the caller and compared as-is. */
  readonly heldLock: string;
  readonly nextLock: string;
  readonly location: { readonly path: string; readonly line: number };
}

export interface LockOrderInversion {
  readonly firstLock: string;
  readonly secondLock: string;
  readonly forward: {
    readonly actor: string;
    readonly location: { readonly path: string; readonly line: number };
  };
  readonly reverse: {
    readonly actor: string;
    readonly location: { readonly path: string; readonly line: number };
  };
  readonly evidenceLevel: 'model_inferred';
}

export interface LockOrderInversionResult {
  readonly complete: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly LockOrderInversion[];
  readonly summary: string;
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    !hasControlCharacter(value)
  );
}

function validPath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH_LENGTH ||
    value.startsWith('/') ||
    value.includes('\\') ||
    hasControlCharacter(value)
  )
    return false;
  return value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function observationKey(item: LockOrderObservation): string {
  return JSON.stringify([
    item.actor,
    item.heldLock,
    item.nextLock,
    item.location.path,
    item.location.line,
  ]);
}

function locationKey(item: LockOrderObservation): string {
  return `${item.location.path}\u0000${String(item.location.line).padStart(12, '0')}\u0000${item.actor}`;
}

function validateObservation(value: unknown): asserts value is LockOrderObservation {
  if (!value || typeof value !== 'object') throw new NormalizationError('invalid_input');
  const item = value as Partial<LockOrderObservation>;
  if (
    !validId(item.actor) ||
    !validId(item.heldLock) ||
    !validId(item.nextLock) ||
    item.heldLock === item.nextLock ||
    !item.location ||
    typeof item.location !== 'object' ||
    !validPath(item.location.path) ||
    !Number.isSafeInteger(item.location.line) ||
    item.location.line! < 1
  )
    throw new NormalizationError('invalid_input');
}

/**
 * Compares only caller-normalized lock identities and locations. It is a bounded,
 * advisory inventory check; it does not inspect source, execute a detector, or
 * establish that a deadlock occurred.
 */
export function findLockOrderInversions(snapshot: {
  readonly complete: boolean;
  readonly observations: readonly LockOrderObservation[];
}): LockOrderInversionResult {
  if (
    !snapshot ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.observations) ||
    snapshot.observations.length > MAX_OBSERVATIONS
  )
    throw new NormalizationError('invalid_input');

  const unique = new Map<string, LockOrderObservation>();
  for (const item of snapshot.observations) {
    validateObservation(item);
    unique.set(observationKey(item), item);
  }

  const pairs = new Map<
    string,
    {
      first: string;
      second: string;
      forward: LockOrderObservation[];
      reverse: LockOrderObservation[];
    }
  >();
  for (const item of unique.values()) {
    const [first, second] =
      compareText(item.heldLock, item.nextLock) < 0
        ? [item.heldLock, item.nextLock]
        : [item.nextLock, item.heldLock];
    const key = JSON.stringify([first, second]);
    let pair = pairs.get(key);
    if (!pair) {
      pair = { first, second, forward: [], reverse: [] };
      pairs.set(key, pair);
    }
    (item.heldLock === first ? pair.forward : pair.reverse).push(item);
  }

  const findings: LockOrderInversion[] = [];
  for (const pair of pairs.values()) {
    if (pair.forward.length === 0 || pair.reverse.length === 0) continue;
    pair.forward.sort((a, b) => compareText(locationKey(a), locationKey(b)));
    pair.reverse.sort((a, b) => compareText(locationKey(a), locationKey(b)));
    let selected: [LockOrderObservation, LockOrderObservation] | undefined;
    for (const forward of pair.forward) {
      const reverse = pair.reverse.find((candidate) => candidate.actor !== forward.actor);
      if (reverse) {
        selected = [forward, reverse];
        break;
      }
    }
    if (!selected) continue;
    const [forward, reverse] = selected;
    findings.push({
      firstLock: pair.first,
      secondLock: pair.second,
      forward: { actor: forward.actor, location: { ...forward.location } },
      reverse: { actor: reverse.actor, location: { ...reverse.location } },
      evidenceLevel: 'model_inferred',
    });
  }
  findings.sort(
    (a, b) => compareText(a.firstLock, b.firstLock) || compareText(a.secondLock, b.secondLock),
  );

  const summary = !snapshot.complete
    ? 'Lock order inventory is incomplete; no conclusion can be drawn from missing observations.'
    : findings.length === 0
      ? 'Complete lock order inventory contains no observed inversion.'
      : `Observed ${findings.length} possible lock-order inversion${findings.length === 1 ? '' : 's'} across distinct actors.`;

  return Object.freeze({
    complete: snapshot.complete,
    evidenceLevel: 'model_inferred',
    findings: Object.freeze(findings.map((finding) => Object.freeze(finding))),
    summary,
  });
}
