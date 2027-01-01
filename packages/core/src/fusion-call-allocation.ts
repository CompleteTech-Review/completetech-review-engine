import { AGENT_CATALOG } from './agent-catalog.js';
import { evaluateSpecialistFusion } from './specialist-eligibility.js';

/** A projection of a validated, resolved applicable manifest. */
export interface AllocationManifest {
  readonly key: string;
  readonly fusion: { readonly eligible: boolean; readonly attribution: 'per-agent' };
}
export type FusionCallAllocation =
  | { readonly ok: false }
  | {
      readonly ok: true;
      readonly calls: readonly {
        readonly kind: 'dedicated' | 'fusion';
        readonly members: readonly string[];
      }[];
    };

interface CapturedManifest {
  readonly key: string;
  readonly eligible: boolean;
  readonly attribution: 'per-agent';
}

const catalog = new Set(AGENT_CATALOG.map(({ key }) => key));
const protectedKeys = new Set(['data-guard', 'threat-sentinel', 'trust-keeper', 'ship-ready']);
const invalid = Object.freeze({ ok: false } as const);

/**
 * Allocate trusted resolved manifests using caller-supplied compatible groups.
 * Missing mandatory work or ambiguous identities reject the whole plan.
 * Captures primitive values and group membership once before computing calls so
 * later reads cannot change the selected roster, eligibility or grouping.
 */
export function allocateFusionCalls(
  selected: readonly AllocationManifest[],
  mandatory: readonly string[],
  risk: unknown,
  compatibleGroups: readonly (readonly string[])[],
): FusionCallAllocation {
  try {
    if (!Array.isArray(selected) || !Array.isArray(mandatory) || !Array.isArray(compatibleGroups))
      return invalid;
    const selectedLength = selected.length;
    if (!Number.isInteger(selectedLength) || selectedLength < 0 || selectedLength > 30)
      return invalid;

    const roster: CapturedManifest[] = [];
    const selectedKeys = new Set<string>();
    for (let i = 0; i < selectedLength; i++) {
      const manifest = selected[i];
      if (!manifest || typeof manifest !== 'object') return invalid;
      const key = manifest.key;
      if (typeof key !== 'string' || !catalog.has(key) || selectedKeys.has(key)) return invalid;
      const fusion = manifest.fusion;
      if (!fusion || typeof fusion !== 'object') return invalid;
      const eligible = fusion.eligible;
      const attribution = fusion.attribution;
      if (typeof eligible !== 'boolean' || attribution !== 'per-agent') return invalid;
      selectedKeys.add(key);
      roster.push({ key, eligible, attribution });
    }

    const mandatoryLength = mandatory.length;
    if (
      !Number.isInteger(mandatoryLength) ||
      mandatoryLength < 0 ||
      mandatoryLength > roster.length
    )
      return invalid;
    const required = new Set<string>();
    const requiredKeys: string[] = [];
    for (let i = 0; i < mandatoryLength; i++) {
      const key = mandatory[i];
      if (typeof key !== 'string' || !selectedKeys.has(key) || required.has(key)) return invalid;
      required.add(key);
      requiredKeys.push(key);
    }
    const frozenRequired = Object.freeze(requiredKeys);

    const groupCount = compatibleGroups.length;
    if (!Number.isInteger(groupCount) || groupCount < 0 || groupCount > roster.length)
      return invalid;
    const groupByKey = new Map<string, number>();
    for (let index = 0; index < groupCount; index++) {
      const group = compatibleGroups[index];
      if (!Array.isArray(group)) return invalid;
      const groupLength = group.length;
      if (!Number.isInteger(groupLength) || groupLength <= 0 || groupLength > roster.length)
        return invalid;
      for (let j = 0; j < groupLength; j++) {
        const key = group[j];
        if (typeof key !== 'string' || !selectedKeys.has(key) || groupByKey.has(key))
          return invalid;
        groupByKey.set(key, index);
      }
    }

    const candidatesByGroup: { key: string; eligible: boolean; attribution: 'per-agent' }[][] =
      Array.from({ length: groupCount }, () => []);
    for (const entry of roster) {
      const groupIndex = groupByKey.get(entry.key);
      if (
        groupIndex !== undefined &&
        !required.has(entry.key) &&
        !protectedKeys.has(entry.key) &&
        entry.eligible
      ) {
        candidatesByGroup[groupIndex]!.push({
          key: entry.key,
          eligible: entry.eligible,
          attribution: entry.attribution,
        });
      }
    }

    const fused = new Map<string, readonly string[]>();
    for (const candidates of candidatesByGroup) {
      const result = evaluateSpecialistFusion(candidates, frozenRequired, risk);
      if (result.allowed) {
        const members = Object.freeze(result.members.map(({ key }) => key));
        for (const key of members) fused.set(key, members);
      }
    }

    const calls: { kind: 'dedicated' | 'fusion'; members: readonly string[] }[] = [];
    const emitted = new Set<string>();
    for (const { key } of roster) {
      if (emitted.has(key)) continue;
      const members = fused.get(key) ?? Object.freeze([key]);
      for (const member of members) emitted.add(member);
      calls.push(Object.freeze({ kind: members.length > 1 ? 'fusion' : 'dedicated', members }));
    }
    return Object.freeze({ ok: true, calls: Object.freeze(calls) });
  } catch {
    return invalid;
  }
}
