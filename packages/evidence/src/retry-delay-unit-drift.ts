/** Offline comparison of normalized retry schedules when declared duration units change. */
export const RETRY_DELAY_UNIT_DRIFT_VERSION = '1.0.0';

export type RetryDelayDurationUnit = 'seconds' | 'milliseconds';

export interface RetryDelayUnitDriftSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryDelayUnitDriftStep {
  /** 1-based retry position within the policy schedule. */
  readonly position: number;
  /** Explicit integral delay literal declared in the policy's unit. */
  readonly literalDelay?: number;
  readonly source?: RetryDelayUnitDriftSource;
}

export interface RetryDelayUnitDriftPolicy {
  readonly identity: string;
  readonly source?: RetryDelayUnitDriftSource;
  /** Declared duration unit (supported: 's', 'seconds', 'ms', 'milliseconds'). */
  readonly unit?: string;
  /** Optional explicit integral cap declared in the policy's unit. */
  readonly cap?: number;
  /** Whether all defaults affecting this schedule were resolved. */
  readonly defaultsResolved?: boolean;
  /** Whether the schedule covers all retry positions for this policy. */
  readonly complete?: boolean;
  readonly schedule?: readonly RetryDelayUnitDriftStep[];
}

export interface RetryDelayUnitDriftInventory {
  readonly complete: boolean;
  readonly policies: readonly RetryDelayUnitDriftPolicy[];
}

export interface RetryDelayUnitDriftInput {
  readonly before: RetryDelayUnitDriftInventory;
  readonly after: RetryDelayUnitDriftInventory;
}

export type RetryDelayUnitDriftIncompleteReason =
  | 'incomplete-inventory'
  | 'duplicate-identity'
  | 'missing-policy'
  | 'missing-evidence'
  | 'unknown-unit'
  | 'partial-schedule'
  | 'invalid-duration'
  | 'unsafe-conversion';

export type RetryDelayUnitDriftDiagnostic =
  | {
      readonly code: 'unit-drift-delay-change';
      readonly identity: string;
      readonly position: number;
      readonly literalDelay: number;
      readonly beforeUnit: RetryDelayDurationUnit;
      readonly afterUnit: RetryDelayDurationUnit;
      readonly beforeRawDelayMs: number;
      readonly afterRawDelayMs: number;
      readonly beforeEffectiveDelayMs: number;
      readonly afterEffectiveDelayMs: number;
      readonly beforeCapMs?: number;
      readonly afterCapMs?: number;
      readonly beforeSource: RetryDelayUnitDriftSource;
      readonly afterSource: RetryDelayUnitDriftSource;
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_DELAY_UNIT_DRIFT_VERSION;
    }
  | {
      readonly code: 'incomplete';
      readonly identity?: string;
      readonly position?: number;
      readonly reason: RetryDelayUnitDriftIncompleteReason;
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_DELAY_UNIT_DRIFT_VERSION;
    };

export interface RetryDelayUnitDriftResult {
  readonly validatorVersion: typeof RETRY_DELAY_UNIT_DRIFT_VERSION;
  readonly status: 'complete' | 'incomplete';
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryDelayUnitDriftDiagnostic[];
}

interface NormalizedStep {
  readonly position: number;
  readonly literalDelay?: number;
  readonly source?: RetryDelayUnitDriftSource;
}

interface NormalizedPolicy {
  readonly identity: string;
  readonly source?: RetryDelayUnitDriftSource;
  readonly unit?: string;
  readonly cap?: number;
  readonly defaultsResolved: boolean;
  readonly complete: boolean;
  readonly hasSchedule: boolean;
  readonly stepsByPosition: Map<number, NormalizedStep>;
  readonly duplicatePositions: Set<number>;
}

interface NormalizedInventory {
  readonly policiesById: Map<string, NormalizedPolicy>;
  readonly duplicateIdentities: Set<string>;
}

const LIMIT = 1_000;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function validSource(value: unknown): value is RetryDelayUnitDriftSource {
  if (!isRecord(value)) return false;
  return (
    validIdentifier(value.repository) &&
    validIdentifier(value.revision) &&
    typeof value.path === 'string' &&
    value.path.length <= 512 &&
    SAFE_PATH.test(value.path) &&
    typeof value.line === 'number' &&
    Number.isSafeInteger(value.line) &&
    value.line > 0
  );
}

function copySource(source: RetryDelayUnitDriftSource): RetryDelayUnitDriftSource {
  return {
    repository: source.repository,
    revision: source.revision,
    path: source.path,
    line: source.line,
  };
}

function normalizeUnit(unit: string | undefined): RetryDelayDurationUnit | undefined {
  if (unit === 'seconds' || unit === 's') return 'seconds';
  if (unit === 'milliseconds' || unit === 'ms') return 'milliseconds';
  return undefined;
}

type ConvertedDuration =
  | { readonly ok: true; readonly ms: number }
  | { readonly ok: false; readonly reason: 'invalid-duration' | 'unsafe-conversion' };

function convertIntegralDurationToMs(
  value: number,
  unit: RetryDelayDurationUnit,
): ConvertedDuration {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return { ok: false, reason: 'invalid-duration' };
  }
  const normalized = value === 0 ? 0 : value;
  const scale = unit === 'seconds' ? 1_000n : 1n;
  const scaled = BigInt(normalized) * scale;
  if (scaled > MAX_SAFE_BIGINT) {
    return { ok: false, reason: 'unsafe-conversion' };
  }
  return { ok: true, ms: Number(scaled) };
}

function normalizeInventory(value: RetryDelayUnitDriftInventory): NormalizedInventory {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.policies) ||
    value.policies.length > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }

  const policiesById = new Map<string, NormalizedPolicy>();
  const duplicateIdentities = new Set<string>();

  for (const rawPolicy of value.policies) {
    if (!isRecord(rawPolicy) || !validIdentifier(rawPolicy.identity)) {
      throw new Error('invalid normalized input');
    }
    const policy = rawPolicy as unknown as RetryDelayUnitDriftPolicy;
    if (
      (policy.source !== undefined && !validSource(policy.source)) ||
      (policy.unit !== undefined && typeof policy.unit !== 'string') ||
      (policy.defaultsResolved !== undefined && typeof policy.defaultsResolved !== 'boolean') ||
      (policy.complete !== undefined && typeof policy.complete !== 'boolean') ||
      (policy.schedule !== undefined &&
        (!Array.isArray(policy.schedule) || policy.schedule.length > LIMIT))
    ) {
      throw new Error('invalid normalized input');
    }

    if (policiesById.has(policy.identity) || duplicateIdentities.has(policy.identity)) {
      policiesById.delete(policy.identity);
      duplicateIdentities.add(policy.identity);
      continue;
    }

    const stepsByPosition = new Map<number, NormalizedStep>();
    const duplicatePositions = new Set<number>();

    if (policy.schedule !== undefined) {
      for (const rawStep of policy.schedule) {
        if (
          !isRecord(rawStep) ||
          typeof rawStep.position !== 'number' ||
          !Number.isSafeInteger(rawStep.position) ||
          rawStep.position < 1
        ) {
          throw new Error('invalid normalized input');
        }
        const step = rawStep as unknown as RetryDelayUnitDriftStep;
        if (step.source !== undefined && !validSource(step.source)) {
          throw new Error('invalid normalized input');
        }
        if (stepsByPosition.has(step.position) || duplicatePositions.has(step.position)) {
          stepsByPosition.delete(step.position);
          duplicatePositions.add(step.position);
          continue;
        }
        stepsByPosition.set(step.position, {
          position: step.position,
          ...(step.literalDelay !== undefined ? { literalDelay: step.literalDelay } : {}),
          ...(step.source ? { source: copySource(step.source) } : {}),
        });
      }
    }

    policiesById.set(policy.identity, {
      identity: policy.identity,
      ...(policy.source ? { source: copySource(policy.source) } : {}),
      ...(policy.unit !== undefined ? { unit: policy.unit } : {}),
      ...(policy.cap !== undefined ? { cap: policy.cap } : {}),
      defaultsResolved: policy.defaultsResolved ?? false,
      complete: policy.complete ?? true,
      hasSchedule: policy.schedule !== undefined,
      stepsByPosition,
      duplicatePositions,
    });
  }

  return { policiesById, duplicateIdentities };
}

/** Compares caller-normalized retry schedules statically; live retries and runtime timeouts are untouched. */
export function compareRetryDelayUnitDrift(
  input: RetryDelayUnitDriftInput,
): RetryDelayUnitDriftResult {
  if (!isRecord(input)) {
    throw new Error('invalid normalized input');
  }

  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const diagnostics: RetryDelayUnitDriftDiagnostic[] = [];

  const pushIncomplete = (
    reason: RetryDelayUnitDriftIncompleteReason,
    identity?: string,
    position?: number,
  ): void => {
    diagnostics.push({
      code: 'incomplete',
      ...(identity !== undefined ? { identity } : {}),
      ...(position !== undefined ? { position } : {}),
      reason,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
    });
  };

  if (!input.before.complete || !input.after.complete) {
    pushIncomplete('incomplete-inventory');
    return {
      validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      status: 'incomplete',
      evidenceLevel: 'static_tool',
      diagnostics,
    };
  }

  const allIdentities = new Set<string>([
    ...before.policiesById.keys(),
    ...after.policiesById.keys(),
    ...before.duplicateIdentities,
    ...after.duplicateIdentities,
  ]);

  for (const identity of [...allIdentities].sort(compareStrings)) {
    if (before.duplicateIdentities.has(identity) || after.duplicateIdentities.has(identity)) {
      pushIncomplete('duplicate-identity', identity);
      continue;
    }

    const previous = before.policiesById.get(identity);
    const current = after.policiesById.get(identity);

    if (!previous || !current) {
      pushIncomplete('missing-policy', identity);
      continue;
    }

    if (!previous.complete || !current.complete) {
      pushIncomplete('partial-schedule', identity);
    }

    if (
      !previous.defaultsResolved ||
      !current.defaultsResolved ||
      !previous.hasSchedule ||
      !current.hasSchedule
    ) {
      pushIncomplete('missing-evidence', identity);
      continue;
    }

    const beforeUnit = normalizeUnit(previous.unit);
    const afterUnit = normalizeUnit(current.unit);
    if (!beforeUnit || !afterUnit) {
      pushIncomplete('unknown-unit', identity);
      continue;
    }

    let beforeCapMs: number | undefined;
    let afterCapMs: number | undefined;
    if (previous.cap !== undefined) {
      const converted = convertIntegralDurationToMs(previous.cap, beforeUnit);
      if (!converted.ok) {
        pushIncomplete(converted.reason, identity);
        continue;
      }
      beforeCapMs = converted.ms;
    }
    if (current.cap !== undefined) {
      const converted = convertIntegralDurationToMs(current.cap, afterUnit);
      if (!converted.ok) {
        pushIncomplete(converted.reason, identity);
        continue;
      }
      afterCapMs = converted.ms;
    }

    const allPositions = new Set<number>([
      ...previous.stepsByPosition.keys(),
      ...current.stepsByPosition.keys(),
      ...previous.duplicatePositions,
      ...current.duplicatePositions,
    ]);

    for (const position of [...allPositions].sort((a, b) => a - b)) {
      if (previous.duplicatePositions.has(position) || current.duplicatePositions.has(position)) {
        pushIncomplete('duplicate-identity', identity, position);
        continue;
      }

      const prevStep = previous.stepsByPosition.get(position);
      const currStep = current.stepsByPosition.get(position);

      if (!prevStep || !currStep) {
        pushIncomplete('partial-schedule', identity, position);
        continue;
      }

      const beforeSource = prevStep.source ?? previous.source;
      const afterSource = currStep.source ?? current.source;
      if (
        !beforeSource ||
        !afterSource ||
        prevStep.literalDelay === undefined ||
        currStep.literalDelay === undefined
      ) {
        pushIncomplete('missing-evidence', identity, position);
        continue;
      }

      const beforeRaw = convertIntegralDurationToMs(prevStep.literalDelay, beforeUnit);
      if (!beforeRaw.ok) {
        pushIncomplete(beforeRaw.reason, identity, position);
        continue;
      }

      const afterRaw = convertIntegralDurationToMs(currStep.literalDelay, afterUnit);
      if (!afterRaw.ok) {
        pushIncomplete(afterRaw.reason, identity, position);
        continue;
      }

      const beforeEffectiveMs =
        beforeCapMs !== undefined ? Math.min(beforeRaw.ms, beforeCapMs) : beforeRaw.ms;
      const afterEffectiveMs =
        afterCapMs !== undefined ? Math.min(afterRaw.ms, afterCapMs) : afterRaw.ms;

      const normalizedBeforeLiteral = prevStep.literalDelay === 0 ? 0 : prevStep.literalDelay;
      const normalizedAfterLiteral = currStep.literalDelay === 0 ? 0 : currStep.literalDelay;

      if (
        beforeUnit !== afterUnit &&
        normalizedBeforeLiteral === normalizedAfterLiteral &&
        beforeEffectiveMs !== afterEffectiveMs
      ) {
        diagnostics.push({
          code: 'unit-drift-delay-change',
          identity,
          position,
          literalDelay: normalizedAfterLiteral,
          beforeUnit,
          afterUnit,
          beforeRawDelayMs: beforeRaw.ms,
          afterRawDelayMs: afterRaw.ms,
          beforeEffectiveDelayMs: beforeEffectiveMs,
          afterEffectiveDelayMs: afterEffectiveMs,
          ...(beforeCapMs !== undefined ? { beforeCapMs } : {}),
          ...(afterCapMs !== undefined ? { afterCapMs } : {}),
          beforeSource: copySource(beforeSource),
          afterSource: copySource(afterSource),
          evidenceLevel: 'static_tool',
          validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
        });
      }
    }
  }

  const hasIncomplete = diagnostics.some((item) => item.code === 'incomplete');
  return {
    validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
    status: hasIncomplete ? 'incomplete' : 'complete',
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
