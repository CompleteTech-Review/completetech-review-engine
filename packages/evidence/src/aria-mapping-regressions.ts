import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaObservation,
} from './aria-rule-evidence.js';

/** Compares two reviewed WCAG tables against one caller-authenticated observation set. */
export const ARIA_MAPPING_REGRESSIONS_VERSION = '1.0.0';

type FindingType = 'semantics' | 'aria';
type MappingSnapshot = {
  readonly version: string;
  readonly rules: Parameters<typeof mapAriaRuleEvidence>[1]['rules'];
};
type Change =
  | { readonly kind: 'became_unmapped' }
  | { readonly kind: 'criteria_lost'; readonly criteria: readonly string[] }
  | { readonly kind: 'finding_type_changed'; readonly from: FindingType; readonly to: FindingType };

export interface AriaMappingRegressionDiagnostic {
  readonly checker: { readonly tool: string; readonly toolVersion: string };
  readonly rule: string;
  readonly location: AriaObservation['location'];
  readonly changes: readonly Change[];
  readonly before: { readonly findingType: FindingType; readonly wcag: readonly string[] };
  readonly after: { readonly findingType: FindingType; readonly wcag: readonly string[] } | null;
  readonly evidenceLevel: 'static_tool';
}

/** Reports only regressions for observations mapped by the before snapshot. */
export function compareAriaMappingRegressions(input: {
  readonly provenance: AriaExecutionProvenance;
  readonly before: MappingSnapshot;
  readonly after: MappingSnapshot;
  readonly observations: readonly AriaObservation[];
}): {
  readonly validatorVersion: typeof ARIA_MAPPING_REGRESSIONS_VERSION;
  readonly beforeMappingVersion: string;
  readonly afterMappingVersion: string;
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly AriaMappingRegressionDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized input');
  const before = mapAriaRuleEvidence(input.provenance, input.before, input.observations);
  const after = mapAriaRuleEvidence(input.provenance, input.after, input.observations);
  const diagnostics: AriaMappingRegressionDiagnostic[] = [];

  for (let index = 0; index < before.diagnostics.length; index++) {
    const prior = before.diagnostics[index]!;
    const next = after.diagnostics[index]!;
    if (prior.mapping !== 'mapped' || !prior.findingType) continue;

    if (next.mapping !== 'mapped' || !next.findingType) {
      diagnostics.push({
        checker: { tool: input.provenance.tool, toolVersion: input.provenance.toolVersion },
        rule: prior.rule,
        location: prior.location,
        changes: [{ kind: 'became_unmapped' }],
        before: { findingType: prior.findingType, wcag: [...prior.wcag] },
        after: null,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    const retainedCriteria = new Set(next.wcag);
    const lostCriteria = prior.wcag.filter((criterion) => !retainedCriteria.has(criterion));
    const changes: Change[] = [];
    if (lostCriteria.length > 0) changes.push({ kind: 'criteria_lost', criteria: lostCriteria });
    if (prior.findingType !== next.findingType)
      changes.push({
        kind: 'finding_type_changed',
        from: prior.findingType,
        to: next.findingType,
      });
    if (changes.length > 0) {
      diagnostics.push({
        checker: { tool: input.provenance.tool, toolVersion: input.provenance.toolVersion },
        rule: prior.rule,
        location: prior.location,
        changes,
        before: { findingType: prior.findingType, wcag: [...prior.wcag] },
        after: { findingType: next.findingType, wcag: [...next.wcag] },
        evidenceLevel: 'static_tool',
      });
    }
  }

  return {
    validatorVersion: ARIA_MAPPING_REGRESSIONS_VERSION,
    beforeMappingVersion: before.mappingVersion,
    afterMappingVersion: after.mappingVersion,
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
