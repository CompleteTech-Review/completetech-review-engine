import { types } from 'node:util';
import { AGENT_CATALOG } from './agent-catalog.js';
import { validateFusionIsolation } from './fusion-isolation.js';

export type SpecialistFusionResult =
  | {
      readonly allowed: true;
      readonly members: readonly { readonly key: string; readonly attribution: 'per-agent' }[];
    }
  | { readonly allowed: false };

const DENIED = Object.freeze({ allowed: false } as const);
const CATALOG_KEYS = new Set(AGENT_CATALOG.map(({ key }) => key));

/**
 * Check a trusted, resolved risk class and complete mandatory set against projections
 * of the selected versioned manifests. This is an eligibility check, not execution
 * authorization. Callers must obtain the projections from validated registry entries.
 */
export function evaluateSpecialistFusion(
  candidates: unknown,
  mandatory: unknown,
  risk: unknown,
): SpecialistFusionResult {
  try {
    if (risk !== 'low' || types.isProxy(candidates) || !Array.isArray(candidates)) return DENIED;
    const length: unknown = Object.getOwnPropertyDescriptor(candidates, 'length')?.value;
    if (typeof length !== 'number' || !Number.isInteger(length) || length < 2 || length > 30)
      return DENIED;
    const keys: string[] = [];
    for (let i = 0; i < length; i++) {
      const candidate: unknown = Object.getOwnPropertyDescriptor(candidates, String(i))?.value;
      if (candidate === null || typeof candidate !== 'object' || types.isProxy(candidate))
        return DENIED;
      const key: unknown = Object.getOwnPropertyDescriptor(candidate, 'key')?.value;
      const eligible: unknown = Object.getOwnPropertyDescriptor(candidate, 'eligible')?.value;
      const attribution: unknown = Object.getOwnPropertyDescriptor(candidate, 'attribution')?.value;
      if (
        typeof key !== 'string' ||
        !CATALOG_KEYS.has(key) ||
        key === 'ship-ready' ||
        eligible !== true ||
        attribution !== 'per-agent'
      )
        return DENIED;
      keys.push(key);
    }
    const isolation = validateFusionIsolation(keys, mandatory);
    if (!isolation.allowed) return DENIED;
    return Object.freeze({
      allowed: true,
      members: Object.freeze(
        isolation.members.map((key) => Object.freeze({ key, attribution: 'per-agent' as const })),
      ),
    });
  } catch {
    return DENIED;
  }
}
