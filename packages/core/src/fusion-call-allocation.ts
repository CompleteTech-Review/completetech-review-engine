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

const catalog = new Set(AGENT_CATALOG.map(({ key }) => key));
const protectedKeys = new Set(['data-guard', 'threat-sentinel', 'trust-keeper', 'ship-ready']);
const invalid = Object.freeze({ ok: false } as const);

/**
 * Allocate trusted resolved manifests using caller-supplied compatible groups.
 * Missing mandatory work or ambiguous identities reject the whole plan.
 */
export function allocateFusionCalls(
  selected: readonly AllocationManifest[],
  mandatory: readonly string[],
  risk: unknown,
  compatibleGroups: readonly (readonly string[])[],
): FusionCallAllocation {
  try {
    if (
      !Array.isArray(selected) ||
      selected.length > 30 ||
      !Array.isArray(mandatory) ||
      !Array.isArray(compatibleGroups)
    )
      return invalid;
    const byKey = new Map<string, AllocationManifest>();
    for (const manifest of selected) {
      if (
        !manifest ||
        !catalog.has(manifest.key) ||
        byKey.has(manifest.key) ||
        !manifest.fusion ||
        typeof manifest.fusion.eligible !== 'boolean' ||
        manifest.fusion.attribution !== 'per-agent'
      )
        return invalid;
      byKey.set(manifest.key, manifest);
    }
    const required = new Set<string>();
    for (const key of mandatory) {
      if (!byKey.has(key) || required.has(key)) return invalid;
      required.add(key);
    }
    const groupByKey = new Map<string, number>();
    for (const [index, group] of compatibleGroups.entries()) {
      if (!Array.isArray(group) || group.length === 0) return invalid;
      for (const key of group) {
        if (!byKey.has(key) || groupByKey.has(key)) return invalid;
        groupByKey.set(key, index);
      }
    }
    const fused = new Map<string, readonly string[]>();
    for (let index = 0; index < compatibleGroups.length; index++) {
      const candidates = selected.filter(
        ({ key, fusion }) =>
          groupByKey.get(key) === index &&
          !required.has(key) &&
          !protectedKeys.has(key) &&
          fusion.eligible,
      );
      const result = evaluateSpecialistFusion(
        candidates.map(({ key, fusion }) => ({
          key,
          eligible: fusion.eligible,
          attribution: fusion.attribution,
        })),
        mandatory,
        risk,
      );
      if (result.allowed) {
        const members = Object.freeze(result.members.map(({ key }) => key));
        for (const key of members) fused.set(key, members);
      }
    }
    const calls: { kind: 'dedicated' | 'fusion'; members: readonly string[] }[] = [];
    const emitted = new Set<string>();
    for (const { key } of selected) {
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
