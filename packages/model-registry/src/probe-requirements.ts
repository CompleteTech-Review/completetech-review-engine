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

function validTarget(target: ProbeRequirementTarget): boolean {
  return (
    typeof target.modelId === 'string' &&
    target.modelId.length > 0 &&
    Number.isSafeInteger(target.modelVersion) &&
    target.modelVersion > 0 &&
    typeof target.connectionId === 'string' &&
    target.connectionId.length > 0 &&
    Number.isSafeInteger(target.connectionVersion) &&
    target.connectionVersion > 0
  );
}

function sameTarget(left: ProbeRequirementTarget, right: ProbeRequirementTarget): boolean {
  return (
    left.modelId === right.modelId &&
    left.modelVersion === right.modelVersion &&
    left.connectionId === right.connectionId &&
    left.connectionVersion === right.connectionVersion
  );
}

/** Evaluate synthetic, offline evidence without invoking a provider or exposing payloads. */
export function checkProbeRequirements(input: ProbeRequirementCheckInput): ProbeRequirementResult {
  if (
    !input ||
    !validTarget(input.target) ||
    !Array.isArray(input.requiredCapabilities) ||
    input.requiredCapabilities.some(
      (capability) => !['structuredOutput', 'toolCalls', 'context'].includes(capability),
    ) ||
    new Set(input.requiredCapabilities).size !== input.requiredCapabilities.length ||
    (input.requiredContextTokens !== undefined &&
      (!Number.isSafeInteger(input.requiredContextTokens) || input.requiredContextTokens < 1))
  )
    throw new TypeError('Invalid probe requirements');

  const requiresContext = input.requiredCapabilities.includes('context');
  if (requiresContext !== (input.requiredContextTokens !== undefined))
    throw new TypeError('Context requirements need an explicit token count');

  const observation = input.observation;
  const matches =
    observation !== undefined &&
    validTarget(observation.target) &&
    sameTarget(input.target, observation.target);
  const checks = input.requiredCapabilities.map((capability) => {
    if (!matches || !observation) return { capability, status: 'missing' as const };
    if (capability === 'structuredOutput') {
      if (!observation.structuredOutput) return { capability, status: 'missing' as const };
      return {
        capability,
        status: observation.structuredOutput.observed
          ? ('verified' as const)
          : ('insufficient' as const),
      };
    }
    if (capability === 'toolCalls') {
      const call = observation.toolCall;
      if (!call) return { capability, status: 'missing' as const };
      return {
        capability,
        status:
          call.completed && call.callId.length > 0 && call.callId === call.resultCallId
            ? ('verified' as const)
            : ('insufficient' as const),
      };
    }
    const accepted = observation.acceptedContextTokens;
    if (accepted === undefined) return { capability, status: 'missing' as const };
    return {
      capability,
      status:
        accepted >= input.requiredContextTokens!
          ? ('verified' as const)
          : ('insufficient' as const),
    };
  });
  return Object.freeze({
    satisfied: checks.every((check) => check.status === 'verified'),
    checks: Object.freeze(checks.map((check) => Object.freeze(check))),
  });
}
