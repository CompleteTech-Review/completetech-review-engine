import { NormalizationError } from './sarif.js';

export const LOCK_REENTRANCY_MAX_PATHS = 200;
export const LOCK_REENTRANCY_MAX_SEGMENTS_PER_PATH = 256;
export const LOCK_REENTRANCY_MAX_OPERATIONS_PER_PATH = 2000;
export const LOCK_REENTRANCY_MAX_ID_LENGTH = 256;
export const LOCK_REENTRANCY_MAX_PATH_LENGTH = 1024;

export interface LockReentrancyLocation {
  readonly path: string;
  readonly line: number;
}

export type LockReentrancyOperation =
  | {
      readonly kind: 'acquire';
      readonly lockId: string;
      readonly displayName?: string;
      readonly reentrant: boolean | 'unknown';
      readonly mode: 'blocking' | 'try';
      /** Required for try-locks; false means the attempt did not acquire ownership. */
      readonly acquired?: boolean;
      readonly ownership: 'known' | 'unknown';
      readonly location: LockReentrancyLocation;
    }
  | {
      readonly kind: 'release';
      readonly lockId: string;
      readonly displayName?: string;
      readonly ownership: 'known' | 'unknown';
      readonly location: LockReentrancyLocation;
    }
  | { readonly kind: 'unsupported' };

export interface LockReentrancyPath {
  readonly context: string;
  readonly pathId: string;
  /** Segments must be present in order. A false complete flag makes this path inconclusive. */
  readonly complete: boolean;
  readonly segments: readonly {
    readonly segmentId: number;
    readonly operations: readonly LockReentrancyOperation[];
  }[];
}

export interface LockReentrancyFinding {
  readonly context: string;
  readonly pathId: string;
  readonly lockId: string;
  readonly firstAcquisition: LockReentrancyLocation;
  readonly secondAcquisition: LockReentrancyLocation;
  readonly evidenceLevel: 'model_inferred';
}

export interface LockReentrancyResult {
  readonly complete: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly LockReentrancyFinding[];
  readonly inconclusivePaths: readonly string[];
  readonly summary: string;
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= LOCK_REENTRANCY_MAX_ID_LENGTH &&
    !hasControlCharacter(value)
  );
}

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code <= 0x1f || code === 0x7f;
  });
}

function validLocation(value: unknown): value is LockReentrancyLocation {
  if (!value || typeof value !== 'object') return false;
  const location = value as Partial<LockReentrancyLocation>;
  return (
    typeof location.path === 'string' &&
    location.path.length > 0 &&
    location.path.length <= LOCK_REENTRANCY_MAX_PATH_LENGTH &&
    !location.path.startsWith('/') &&
    !location.path.includes('\\') &&
    !hasControlCharacter(location.path) &&
    location.path.split('/').every((part) => part !== '' && part !== '.' && part !== '..') &&
    Number.isSafeInteger(location.line) &&
    location.line! > 0
  );
}

function validateOperation(value: unknown): asserts value is LockReentrancyOperation {
  if (!value || typeof value !== 'object') throw new NormalizationError('invalid_input');
  const operation = value as Record<string, unknown>;
  if (operation.kind === 'unsupported') return;
  if (
    !validId(operation.lockId) ||
    (operation.displayName !== undefined && !validId(operation.displayName)) ||
    (operation.ownership !== 'known' && operation.ownership !== 'unknown') ||
    !validLocation(operation.location)
  )
    throw new NormalizationError('invalid_input');
  if (operation.kind === 'release') return;
  if (
    operation.kind !== 'acquire' ||
    (operation.reentrant !== true &&
      operation.reentrant !== false &&
      operation.reentrant !== 'unknown') ||
    (operation.mode !== 'blocking' && operation.mode !== 'try') ||
    (operation.mode === 'try' && typeof operation.acquired !== 'boolean') ||
    (operation.mode === 'blocking' && operation.acquired !== undefined)
  )
    throw new NormalizationError('invalid_input');
}

/**
 * Checks caller-normalized execution paths for a repeated blocking acquisition of
 * an explicitly non-reentrant lock. It does not parse or execute supplied code.
 */
export function findRepeatedLockAcquisitions(input: {
  readonly paths: readonly LockReentrancyPath[];
}): LockReentrancyResult {
  if (!input || !Array.isArray(input.paths) || input.paths.length > LOCK_REENTRANCY_MAX_PATHS)
    throw new NormalizationError('invalid_input');

  const findings: LockReentrancyFinding[] = [];
  const inconclusivePaths: string[] = [];
  const seenPaths = new Set<string>();
  for (const path of input.paths) {
    if (
      !path ||
      !validId(path.context) ||
      !validId(path.pathId) ||
      typeof path.complete !== 'boolean' ||
      !Array.isArray(path.segments) ||
      path.segments.length === 0 ||
      path.segments.length > LOCK_REENTRANCY_MAX_SEGMENTS_PER_PATH
    )
      throw new NormalizationError('invalid_input');
    const segments = path.segments as LockReentrancyPath['segments'];
    const pathKey = JSON.stringify([path.context, path.pathId]);
    if (seenPaths.has(pathKey)) throw new NormalizationError('invalid_input');
    seenPaths.add(pathKey);
    let operationCount = 0;
    let previousSegment = -1;
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      if (
        !segment ||
        !Number.isSafeInteger(segment.segmentId) ||
        segment.segmentId <= previousSegment ||
        !Array.isArray(segment.operations)
      )
        throw new NormalizationError('invalid_input');
      previousSegment = segment.segmentId;
      operationCount += segment.operations.length;
      if (operationCount > LOCK_REENTRANCY_MAX_OPERATIONS_PER_PATH)
        throw new NormalizationError('invalid_input');
      for (const operation of segment.operations) validateOperation(operation);
    }

    const label = `${path.context}/${path.pathId}`;
    const hasMissingSegment =
      segments[0]!.segmentId !== 0 ||
      segments.some(
        (segment: LockReentrancyPath['segments'][number], index: number) =>
          index > 0 && segment.segmentId !== segments[index - 1]!.segmentId + 1,
      );
    if (
      !path.complete ||
      hasMissingSegment ||
      segments.some((segment) => segment.operations.some((op) => op.kind === 'unsupported'))
    ) {
      inconclusivePaths.push(label);
      continue;
    }

    const active = new Map<string, { readonly location: LockReentrancyLocation; depth: number }>();
    let inconclusive = false;
    for (const segment of segments) {
      for (const operation of segment.operations) {
        if (operation.kind === 'unsupported' || operation.ownership === 'unknown') {
          inconclusive = true;
          break;
        }
        if (operation.kind === 'release') {
          const held = active.get(operation.lockId);
          if (!held) {
            inconclusive = true;
            break;
          }
          if (held.depth > 1) held.depth -= 1;
          else active.delete(operation.lockId);
          continue;
        }
        if (operation.mode === 'try') {
          if (operation.acquired && operation.reentrant === 'unknown') {
            inconclusive = true;
            break;
          }
          if (operation.acquired && operation.reentrant === true) {
            const held = active.get(operation.lockId);
            if (held) held.depth += 1;
            else
              active.set(operation.lockId, {
                location: operation.location,
                depth: 1,
              });
          } else if (operation.acquired && !active.has(operation.lockId)) {
            active.set(operation.lockId, {
              location: operation.location,
              depth: 1,
            });
          }
          continue;
        }
        if (operation.reentrant === 'unknown') {
          inconclusive = true;
          break;
        }
        const held = active.get(operation.lockId);
        if (operation.reentrant === true) {
          if (held) held.depth += 1;
          else
            active.set(operation.lockId, {
              location: operation.location,
              depth: 1,
            });
          continue;
        }
        const firstAcquisition = held?.location;
        if (firstAcquisition) {
          findings.push({
            context: path.context,
            pathId: path.pathId,
            lockId: operation.lockId,
            firstAcquisition: { ...firstAcquisition },
            secondAcquisition: { ...operation.location },
            evidenceLevel: 'model_inferred',
          });
          break;
        }
        active.set(operation.lockId, { location: operation.location, depth: 1 });
      }
      if (
        inconclusive ||
        findings.some(
          (finding) => finding.context === path.context && finding.pathId === path.pathId,
        )
      )
        break;
    }
    if (inconclusive) inconclusivePaths.push(label);
  }

  findings.sort(
    (a, b) =>
      a.context.localeCompare(b.context) ||
      a.pathId.localeCompare(b.pathId) ||
      a.lockId.localeCompare(b.lockId),
  );
  inconclusivePaths.sort();
  return Object.freeze({
    complete: inconclusivePaths.length === 0,
    evidenceLevel: 'model_inferred',
    findings: Object.freeze(findings),
    inconclusivePaths: Object.freeze(inconclusivePaths),
    summary:
      inconclusivePaths.length > 0
        ? `Analysis is inconclusive for ${inconclusivePaths.length} path${inconclusivePaths.length === 1 ? '' : 's'}.`
        : findings.length === 0
          ? 'Complete normalized paths contain no repeated blocking acquisition of an explicitly non-reentrant lock.'
          : `Observed ${findings.length} possible repeated blocking acquisition${findings.length === 1 ? '' : 's'} of a non-reentrant lock.`,
  });
}
