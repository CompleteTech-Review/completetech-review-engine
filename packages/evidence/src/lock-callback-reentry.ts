import { NormalizationError } from './sarif.js';

const MAX_OBSERVATIONS = 2000;
const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 1024;

export interface LockCallbackLocation {
  readonly path: string;
  readonly line: number;
  readonly column: number;
}

export interface LockCallbackDispatch {
  /** Caller-resolved identity of this callback invocation site. */
  readonly callbackCallSiteId: string;
  readonly callbackName: string;
  readonly targetResolution: 'resolved' | 'unresolved' | 'ambiguous';
  /** Caller-resolved implementation identity; required only for resolved targets. */
  readonly targetId?: string;
  readonly dispatch: 'synchronous' | 'deferred';
  readonly lockId: string;
  readonly lockReentrant: boolean;
  /** True when the caller releases the lock before dispatch can begin. */
  readonly releasedBeforeDispatch: boolean;
  readonly location: LockCallbackLocation;
}

export interface LockCallbackAcquisition {
  /** Identity of the callback invocation site containing this acquisition. */
  readonly callbackCallSiteId: string;
  readonly targetId: string;
  readonly lockId: string;
  readonly mode: 'blocking' | 'try';
  readonly location: LockCallbackLocation;
}

export interface LockCallbackReentryInput {
  readonly complete: boolean;
  readonly dispatches: readonly LockCallbackDispatch[];
  readonly acquisitions: readonly LockCallbackAcquisition[];
}

export interface LockCallbackReentryWitness {
  readonly callbackCallSiteId: string;
  readonly callbackName: string;
  readonly targetId: string;
  readonly lockId: string;
  readonly callerLocation: LockCallbackLocation;
  readonly callbackLocation: LockCallbackLocation;
  readonly evidenceLevel: 'model_inferred';
}

export interface LockCallbackReentryResult {
  readonly complete: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly LockCallbackReentryWitness[];
  readonly inconclusive: readonly {
    readonly callbackCallSiteId: string;
    readonly reason: 'unresolved-target' | 'ambiguous-target';
  }[];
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

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code <= 0x1f || code === 0x7f;
  });
}

function validLocation(value: unknown): value is LockCallbackLocation {
  if (!value || typeof value !== 'object') return false;
  const location = value as Partial<LockCallbackLocation>;
  if (
    typeof location.path !== 'string' ||
    location.path.length === 0 ||
    location.path.length > MAX_PATH_LENGTH ||
    location.path.startsWith('/') ||
    location.path.includes('\\') ||
    hasControlCharacter(location.path) ||
    !Number.isSafeInteger(location.line) ||
    location.line! < 1 ||
    !Number.isSafeInteger(location.column) ||
    location.column! < 1
  )
    return false;
  return location.path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateInput(input: unknown): asserts input is LockCallbackReentryInput {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof (input as LockCallbackReentryInput).complete !== 'boolean' ||
    !Array.isArray((input as LockCallbackReentryInput).dispatches) ||
    !Array.isArray((input as LockCallbackReentryInput).acquisitions) ||
    (input as LockCallbackReentryInput).dispatches.length +
      (input as LockCallbackReentryInput).acquisitions.length >
      MAX_OBSERVATIONS
  )
    throw new NormalizationError('invalid_input');

  const value = input as LockCallbackReentryInput;
  for (const item of value.dispatches) {
    if (
      !item ||
      typeof item !== 'object' ||
      !validId(item.callbackCallSiteId) ||
      !validId(item.callbackName) ||
      !['resolved', 'unresolved', 'ambiguous'].includes(item.targetResolution) ||
      (item.targetResolution === 'resolved'
        ? !validId(item.targetId)
        : item.targetId !== undefined) ||
      !['synchronous', 'deferred'].includes(item.dispatch) ||
      !validId(item.lockId) ||
      typeof item.lockReentrant !== 'boolean' ||
      typeof item.releasedBeforeDispatch !== 'boolean' ||
      !validLocation(item.location)
    )
      throw new NormalizationError('invalid_input');
  }
  for (const item of value.acquisitions) {
    if (
      !item ||
      typeof item !== 'object' ||
      !validId(item.callbackCallSiteId) ||
      !validId(item.targetId) ||
      !validId(item.lockId) ||
      !['blocking', 'try'].includes(item.mode) ||
      !validLocation(item.location)
    )
      throw new NormalizationError('invalid_input');
  }
}

function locationKey(location: LockCallbackLocation): string {
  return `${location.path}\0${String(location.line).padStart(12, '0')}\0${String(location.column).padStart(8, '0')}`;
}

/**
 * Correlates caller-normalized dispatch and acquisition records. Findings are bounded,
 * model_inferred witnesses only; this does not execute code or demonstrate a runtime deadlock.
 */
export function findLockCallbackReentry(
  input: LockCallbackReentryInput,
): LockCallbackReentryResult {
  validateInput(input);
  const dispatches = new Map<string, LockCallbackDispatch>();
  for (const item of input.dispatches) {
    const key = JSON.stringify([
      item.callbackCallSiteId,
      item.targetResolution,
      item.targetId,
      item.dispatch,
      item.lockId,
      item.lockReentrant,
      item.releasedBeforeDispatch,
      item.location,
    ]);
    dispatches.set(key, item);
  }
  const acquisitions = new Map<string, LockCallbackAcquisition>();
  for (const item of input.acquisitions) {
    const key = JSON.stringify([
      item.callbackCallSiteId,
      item.targetId,
      item.lockId,
      item.mode,
      item.location,
    ]);
    acquisitions.set(key, item);
  }

  const inconclusive = new Map<string, 'unresolved-target' | 'ambiguous-target'>();
  const findings = new Map<string, LockCallbackReentryWitness>();
  for (const dispatch of dispatches.values()) {
    if (dispatch.targetResolution !== 'resolved') {
      inconclusive.set(
        JSON.stringify([dispatch.callbackCallSiteId, dispatch.targetResolution]),
        dispatch.targetResolution === 'unresolved' ? 'unresolved-target' : 'ambiguous-target',
      );
      continue;
    }
    if (
      dispatch.dispatch !== 'synchronous' ||
      dispatch.releasedBeforeDispatch ||
      dispatch.lockReentrant
    )
      continue;
    for (const acquisition of acquisitions.values()) {
      if (
        acquisition.callbackCallSiteId !== dispatch.callbackCallSiteId ||
        acquisition.targetId !== dispatch.targetId ||
        acquisition.lockId !== dispatch.lockId ||
        acquisition.mode !== 'blocking'
      )
        continue;
      const witness: LockCallbackReentryWitness = {
        callbackCallSiteId: dispatch.callbackCallSiteId,
        callbackName: dispatch.callbackName,
        targetId: dispatch.targetId!,
        lockId: dispatch.lockId,
        callerLocation: { ...dispatch.location },
        callbackLocation: { ...acquisition.location },
        evidenceLevel: 'model_inferred',
      };
      findings.set(JSON.stringify(witness), witness);
    }
  }
  const orderedFindings = [...findings.values()].sort(
    (a, b) =>
      compareText(a.callbackCallSiteId, b.callbackCallSiteId) ||
      compareText(locationKey(a.callbackLocation), locationKey(b.callbackLocation)),
  );
  const orderedInconclusive = [...inconclusive.entries()]
    .map(([key, reason]) => ({
      callbackCallSiteId: JSON.parse(key)[0] as string,
      reason,
    }))
    .sort((a, b) => compareText(a.callbackCallSiteId, b.callbackCallSiteId));
  return Object.freeze({
    complete: input.complete,
    evidenceLevel: 'model_inferred',
    findings: Object.freeze(orderedFindings.map((finding) => Object.freeze(finding))),
    inconclusive: Object.freeze(orderedInconclusive),
    summary: !input.complete
      ? 'Lock callback inventory is incomplete; missing observations may change the result.'
      : orderedFindings.length === 0
        ? 'Complete lock callback inventory contains no observed blocking reentry witness.'
        : `Observed ${orderedFindings.length} possible synchronous lock callback reentry witness${orderedFindings.length === 1 ? '' : 'es'}; runtime deadlock is not established.`,
  });
}
