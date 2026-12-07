import { types } from 'node:util';

/** Stable diagnostics never contain caller-supplied keys or exception text. */
export type FusionIsolationRejectionReason =
  'invalid-candidate' | 'invalid-mandatory' | 'protected-agent' | 'mandatory-agent';

export type FusionIsolationResult =
  | { readonly allowed: true; readonly members: readonly string[] }
  | { readonly allowed: false; readonly reason: FusionIsolationRejectionReason };

const INVALID_CANDIDATE = Object.freeze({ allowed: false, reason: 'invalid-candidate' } as const);
const INVALID_MANDATORY = Object.freeze({ allowed: false, reason: 'invalid-mandatory' } as const);
const PROTECTED_AGENT = Object.freeze({ allowed: false, reason: 'protected-agent' } as const);
const MANDATORY_AGENT = Object.freeze({ allowed: false, reason: 'mandatory-agent' } as const);

// AgentManifestV1 key syntax, with an absolute end assertion to reject final newlines.
const CANONICAL_KEY = /^[a-z0-9][a-z0-9-]{1,63}(?![\s\S])/;

/** Snapshot bounded own data entries; never call array iterators or entry getters. */
function readKeys(input: unknown, minimum: number, maximum: number): string[] | undefined {
  try {
    if (types.isProxy(input) || !Array.isArray(input)) return undefined;
    const length: unknown = Object.getOwnPropertyDescriptor(input, 'length')?.value;
    if (
      typeof length !== 'number' ||
      !Number.isInteger(length) ||
      length < minimum ||
      length > maximum
    ) {
      return undefined;
    }

    const keys: string[] = [];
    const seen = new Set<string>();
    for (let index = 0; index < length; index++) {
      const key: unknown = Object.getOwnPropertyDescriptor(input, String(index))?.value;
      if (
        typeof key !== 'string' ||
        key.length < 2 ||
        key.length > 64 ||
        !CANONICAL_KEY.test(key) ||
        seen.has(key)
      ) {
        return undefined;
      }
      seen.add(key);
      keys.push(key);
    }
    return keys;
  } catch {
    // Unexpected reflection failures remain nonreflecting and fail closed.
    return undefined;
  }
}

/**
 * Validate only fusion isolation, without executing or authorizing any work.
 * Both arguments are required. The caller must supply complete, trusted resolved
 * mandatory policy and resolve canonical identities before calling this function.
 * Success preserves order in a detached frozen list, inside a frozen result.
 */
export function validateFusionIsolation(
  candidate: unknown,
  mandatory: unknown,
): FusionIsolationResult {
  const members = readKeys(candidate, 2, 30);
  if (members === undefined) return INVALID_CANDIDATE;
  const required = readKeys(mandatory, 0, 64);
  if (required === undefined) return INVALID_MANDATORY;

  // Check exclusions only after every supplied member of both lists is valid.
  if (
    members.some(
      (key) => key === 'data-guard' || key === 'threat-sentinel' || key === 'trust-keeper',
    )
  ) {
    return PROTECTED_AGENT;
  }
  const mandatoryKeys = new Set(required);
  if (members.some((key) => mandatoryKeys.has(key))) return MANDATORY_AGENT;

  return Object.freeze({ allowed: true, members: Object.freeze(members) });
}
