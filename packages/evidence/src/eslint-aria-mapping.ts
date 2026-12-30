import {
  ARIA_RULE_EVIDENCE_MAX_ITEMS,
  mapAriaRuleEvidence,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';
import type { ChangedFile } from './changed-lines.js';
import { normalizeToolJson } from './json-normalizer.js';
import { assertProvenance, NormalizationError, type TrustedToolProvenance } from './sarif.js';

export interface EslintAriaMappingInput {
  /** Trusted execution attestation from the caller, never decoded from report bytes. */
  readonly provenance: TrustedToolProvenance;
  readonly repositoryRoot: string;
  readonly changedFiles: readonly ChangedFile[];
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly report: Uint8Array;
}

export type EslintAriaMappingResult =
  | {
      readonly status: 'complete';
      readonly mappingVersion: string;
      readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
      readonly unlocatableResults: 0;
      readonly evidenceLevel: 'static_tool';
      readonly tier: 0;
    }
  | {
      readonly status: 'incomplete';
      readonly reason: string;
      readonly mappingVersion: string;
      readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
      readonly unlocatableResults: number;
      readonly evidenceLevel: 'static_tool';
      readonly tier: 0;
    };

/** Normalize an executed ESLint report and map only rule diagnostics with source lines. */
export function mapExecutedEslintAriaEvidence(
  input: EslintAriaMappingInput,
): EslintAriaMappingResult {
  assertProvenance(input?.provenance);
  if (input.provenance.toolName !== 'eslint' || input.provenance.tier !== 0)
    throw new NormalizationError('invalid_provenance');

  let normalized;
  try {
    normalized = normalizeToolJson(input.report, input.provenance, input.changedFiles, {
      format: 'eslint-json',
      origin: 'executed',
      repositoryRoot: input.repositoryRoot,
    });
  } catch (error) {
    if (error instanceof NormalizationError) {
      return {
        status: 'incomplete',
        reason: error.reason,
        mappingVersion: input.mappings.version,
        diagnostics: [],
        unlocatableResults: 0,
        evidenceLevel: 'static_tool',
        tier: 0,
      };
    }
    throw error;
  }

  const located = normalized.results.filter(
    (result) =>
      result.status === 'diagnostic' && result.ruleId !== null && result.startLine !== null,
  );
  const unlocatableResults = normalized.results.length - located.length;
  if (located.length > ARIA_RULE_EVIDENCE_MAX_ITEMS) {
    return {
      status: 'incomplete',
      reason: 'too_many_results',
      mappingVersion: input.mappings.version,
      diagnostics: [],
      unlocatableResults,
      evidenceLevel: 'static_tool',
      tier: 0,
    };
  }
  const mapped = mapAriaRuleEvidence(
    {
      status: 'executed',
      tool: normalized.tool.name,
      toolVersion: normalized.tool.version,
    },
    input.mappings,
    located.map((result) => ({
      rule: result.ruleId!,
      location: { path: result.path, line: result.startLine! },
    })),
  );
  if (unlocatableResults === 0) {
    return {
      status: 'complete',
      mappingVersion: mapped.mappingVersion,
      diagnostics: mapped.diagnostics,
      unlocatableResults: 0,
      evidenceLevel: 'static_tool',
      tier: 0,
    };
  }
  return {
    status: 'incomplete',
    reason: 'unlocatable_results',
    mappingVersion: mapped.mappingVersion,
    diagnostics: mapped.diagnostics,
    unlocatableResults,
    evidenceLevel: 'static_tool',
    tier: 0,
  };
}
