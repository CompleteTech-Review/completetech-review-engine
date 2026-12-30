import {
  ARIA_RULE_EVIDENCE_MAX_ITEMS,
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaRuleMapping,
  type AriaLocation,
} from './aria-rule-evidence.js';

export const ARIA_VALUE_CONTRACTS_VERSION = '1.0.0';

export interface AriaValueContract {
  readonly attribute: string;
  readonly role: string;
  readonly kind: 'token' | 'token-list';
  readonly allowedTokens: readonly string[];
  /** Exact rule identity used to obtain the caller's WCAG mapping. */
  readonly rule: string;
}

export interface AriaValueInventory {
  readonly version: string;
  readonly contracts: readonly AriaValueContract[];
}

export interface AriaValueObservation {
  readonly attribute: string;
  /** null means role resolution did not produce one unambiguous role. */
  readonly role: string | null;
  readonly value:
    { readonly kind: 'literal'; readonly text: string } | { readonly kind: 'dynamic' };
  readonly location: AriaLocation;
}

export type AriaValueDiagnostic = {
  readonly attribute: string;
  readonly role: string | null;
  readonly location: AriaLocation;
  readonly status: 'valid' | 'invalid' | 'inconclusive';
  readonly reason?:
    | 'dynamic_value'
    | 'unresolved_role'
    | 'unknown_contract'
    | 'version_mismatch'
    | 'missing_wcag_mapping';
  readonly invalidTokens?: readonly string[];
  readonly mapping?: 'mapped';
  readonly findingType?: 'semantics' | 'aria';
  readonly wcag?: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
};

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9-]{0,127}$/.test(value);
}
function ruleIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/.test(value);
}
function version(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:+-]{0,127}$/.test(value);
}
function contractKey(attribute: string, role: string): string {
  return JSON.stringify([attribute, role]);
}

/** Check normalized source observations against an explicitly supplied, versioned token inventory. */
export function checkAriaValueContracts(input: {
  readonly provenance: AriaExecutionProvenance;
  readonly inventoryVersion: string;
  readonly inventory: AriaValueInventory;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly observations: readonly AriaValueObservation[];
}): {
  readonly validatorVersion: typeof ARIA_VALUE_CONTRACTS_VERSION;
  readonly inventoryVersion: string;
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaValueDiagnostic[];
} {
  if (
    !input ||
    !input.provenance ||
    input.provenance.status !== 'executed' ||
    !ruleIdentifier(input.provenance.tool) ||
    !version(input.provenance.toolVersion) ||
    !version(input.inventoryVersion) ||
    !input.inventory ||
    !version(input.inventory.version) ||
    !input.mappings ||
    !version(input.mappings.version) ||
    !Array.isArray(input.mappings.rules) ||
    input.mappings.rules.length > ARIA_RULE_EVIDENCE_MAX_ITEMS ||
    !Array.isArray(input.inventory.contracts) ||
    input.inventory.contracts.length > ARIA_RULE_EVIDENCE_MAX_ITEMS ||
    !Array.isArray(input.observations) ||
    input.observations.length > ARIA_RULE_EVIDENCE_MAX_ITEMS
  )
    throw new Error('invalid normalized input');

  const contracts = new Map<string, AriaValueContract>();
  for (const contract of input.inventory.contracts) {
    if (
      !contract ||
      !identifier(contract.attribute) ||
      !identifier(contract.role) ||
      !ruleIdentifier(contract.rule) ||
      !['token', 'token-list'].includes(contract.kind) ||
      !Array.isArray(contract.allowedTokens) ||
      contract.allowedTokens.length < 1 ||
      contract.allowedTokens.length > 256
    )
      throw new Error('invalid normalized input');
    const tokens = new Set<string>();
    for (const token of contract.allowedTokens) {
      if (
        typeof token !== 'string' ||
        token.length > 128 ||
        token.length === 0 ||
        /\s/.test(token) ||
        [...token].some((character) => {
          const code = character.charCodeAt(0);
          return code < 32 || code === 127;
        }) ||
        tokens.has(token)
      )
        throw new Error('invalid normalized input');
      tokens.add(token);
    }
    const key = contractKey(contract.attribute, contract.role);
    if (contracts.has(key)) throw new Error('invalid normalized input');
    contracts.set(key, contract);
  }

  mapAriaRuleEvidence(input.provenance, input.mappings, []);
  const diagnostics: AriaValueDiagnostic[] = [];
  for (const observation of input.observations) {
    if (
      !observation ||
      !identifier(observation.attribute) ||
      (observation.role !== null && !identifier(observation.role)) ||
      !observation.location ||
      !['literal', 'dynamic'].includes(observation.value?.kind) ||
      (observation.value?.kind === 'literal' &&
        (typeof observation.value.text !== 'string' || observation.value.text.length > 4096))
    )
      throw new Error('invalid normalized input');
    const location = mapAriaRuleEvidence(input.provenance, input.mappings, [
      { rule: 'aria-value-contract', location: observation.location },
    ]).diagnostics[0]!.location;
    const base = {
      attribute: observation.attribute,
      role: observation.role,
      location,
      evidenceLevel: 'static_tool' as const,
      evidence: { source: 'static_tool' as const, tier: 0 as const },
    };
    if (input.inventory.version !== input.inventoryVersion) {
      diagnostics.push({ ...base, status: 'inconclusive', reason: 'version_mismatch' });
      continue;
    }
    if (observation.value.kind !== 'literal') {
      diagnostics.push({ ...base, status: 'inconclusive', reason: 'dynamic_value' });
      continue;
    }
    if (observation.role === null) {
      diagnostics.push({ ...base, status: 'inconclusive', reason: 'unresolved_role' });
      continue;
    }
    const contract = contracts.get(contractKey(observation.attribute, observation.role));
    if (!contract) {
      diagnostics.push({ ...base, status: 'inconclusive', reason: 'unknown_contract' });
      continue;
    }
    const mapped = mapAriaRuleEvidence(input.provenance, input.mappings, [
      { rule: contract.rule, location },
    ]).diagnostics[0]!;
    if (mapped.mapping !== 'mapped' || mapped.wcag.length === 0) {
      diagnostics.push({ ...base, status: 'inconclusive', reason: 'missing_wcag_mapping' });
      continue;
    }
    const tokens: string[] =
      contract.kind === 'token'
        ? [observation.value.text]
        : observation.value.text.trim().split(/\s+/).filter(Boolean);
    const invalidTokens = tokens.filter((token) => !contract.allowedTokens.includes(token));
    diagnostics.push({
      ...base,
      status: invalidTokens.length ? 'invalid' : 'valid',
      ...(invalidTokens.length ? { invalidTokens } : {}),
      mapping: 'mapped',
      ...(mapped.findingType ? { findingType: mapped.findingType } : {}),
      wcag: mapped.wcag,
    });
  }
  return {
    validatorVersion: ARIA_VALUE_CONTRACTS_VERSION,
    inventoryVersion: input.inventory.version,
    mappingVersion: input.mappings.version,
    diagnostics,
  };
}
