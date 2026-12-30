export type ProbeRequirementCapability = 'structuredOutput' | 'toolCalls' | 'context';

export interface ProbeRequirementTarget {
  readonly modelId: string;
  readonly modelVersion: number;
  readonly connectionId: string;
  readonly connectionVersion: number;
}

export interface ProbeRequirementObservation {
  readonly target: ProbeRequirementTarget;
  readonly structuredOutput?: { readonly observed: boolean };
  readonly toolCall?: {
    readonly completed: boolean;
    readonly callId: string;
    readonly resultCallId: string;
  };
  readonly acceptedContextTokens?: number;
}

export interface ProbeRequirementCheckInput {
  readonly target: ProbeRequirementTarget;
  readonly requiredCapabilities: readonly ProbeRequirementCapability[];
  readonly requiredContextTokens?: number;
  readonly observation?: ProbeRequirementObservation;
}

export interface ProbeRequirementResult {
  readonly satisfied: boolean;
  readonly checks: readonly {
    readonly capability: ProbeRequirementCapability;
    readonly status: 'verified' | 'missing' | 'insufficient';
  }[];
}

type TargetSnapshot = {
  readonly modelId: unknown;
  readonly modelVersion: unknown;
  readonly connectionId: unknown;
  readonly connectionVersion: unknown;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function snapshotTarget(value: unknown): TargetSnapshot | undefined {
  const target = record(value);
  if (!target) return undefined;
  return {
    modelId: target.modelId,
    modelVersion: target.modelVersion,
    connectionId: target.connectionId,
    connectionVersion: target.connectionVersion,
  };
}

function validTarget(target: TargetSnapshot | undefined): target is ProbeRequirementTarget {
  return (
    !!target &&
    typeof target.modelId === 'string' &&
    target.modelId.trim().length > 0 &&
    Number.isSafeInteger(target.modelVersion) &&
    (target.modelVersion as number) > 0 &&
    typeof target.connectionId === 'string' &&
    target.connectionId.trim().length > 0 &&
    Number.isSafeInteger(target.connectionVersion) &&
    (target.connectionVersion as number) > 0
  );
}

function sameTarget(left: TargetSnapshot, right: TargetSnapshot): boolean {
  return (
    left.modelId === right.modelId &&
    left.modelVersion === right.modelVersion &&
    left.connectionId === right.connectionId &&
    left.connectionVersion === right.connectionVersion
  );
}

/** Evaluate synthetic, offline evidence without invoking a provider or exposing payloads. */
export function checkProbeRequirements(input: ProbeRequirementCheckInput): ProbeRequirementResult {
  const source = record(input);
  if (!source) throw new TypeError('Invalid probe requirements');
  const target = snapshotTarget(source.target);
  const rawCapabilities = source.requiredCapabilities;
  const requiredCapabilities = Array.isArray(rawCapabilities) ? [...rawCapabilities] : undefined;
  const requiredContextTokens = source.requiredContextTokens;
  const observation = record(source.observation);

  if (
    !validTarget(target) ||
    !requiredCapabilities ||
    requiredCapabilities.some(
      (capability) =>
        typeof capability !== 'string' ||
        !['structuredOutput', 'toolCalls', 'context'].includes(capability),
    ) ||
    new Set(requiredCapabilities).size !== requiredCapabilities.length ||
    (requiredContextTokens !== undefined &&
      (!Number.isSafeInteger(requiredContextTokens) || (requiredContextTokens as number) < 1))
  )
    throw new TypeError('Invalid probe requirements');

  const requiresContext = requiredCapabilities.includes('context');
  if (requiresContext !== (requiredContextTokens !== undefined))
    throw new TypeError('Context requirements need an explicit token count');

  const observationTarget = observation ? snapshotTarget(observation.target) : undefined;
  const matches = validTarget(observationTarget) && sameTarget(target, observationTarget);
  const structuredOutput = observation?.structuredOutput;
  const structuredRecord = record(structuredOutput);
  const structuredObserved = structuredRecord?.observed;
  const rawToolCall = observation?.toolCall;
  const toolCall = record(rawToolCall);
  const completed = toolCall?.completed;
  const callId = toolCall?.callId;
  const resultCallId = toolCall?.resultCallId;
  const acceptedContextTokens = observation?.acceptedContextTokens;

  const checks = requiredCapabilities.map((capability) => {
    if (!matches || !observation) return { capability, status: 'missing' as const };
    if (capability === 'structuredOutput') {
      if (structuredOutput === undefined) return { capability, status: 'missing' as const };
      return {
        capability,
        status:
          typeof structuredObserved !== 'boolean'
            ? ('insufficient' as const)
            : structuredObserved
              ? ('verified' as const)
              : ('insufficient' as const),
      };
    }
    if (capability === 'toolCalls') {
      if (rawToolCall === undefined) return { capability, status: 'missing' as const };
      return {
        capability,
        status:
          completed === true &&
          typeof callId === 'string' &&
          callId.trim().length > 0 &&
          typeof resultCallId === 'string' &&
          resultCallId.trim().length > 0 &&
          callId === resultCallId
            ? ('verified' as const)
            : ('insufficient' as const),
      };
    }
    if (acceptedContextTokens === undefined) return { capability, status: 'missing' as const };
    return {
      capability,
      status:
        Number.isSafeInteger(acceptedContextTokens) &&
        (acceptedContextTokens as number) > 0 &&
        (acceptedContextTokens as number) >= (requiredContextTokens as number)
          ? ('verified' as const)
          : ('insufficient' as const),
    };
  });
  return Object.freeze({
    satisfied: checks.every((check) => check.status === 'verified'),
    checks: Object.freeze(checks.map((check) => Object.freeze(check))),
  });
}
