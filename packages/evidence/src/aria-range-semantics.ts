import {
  ARIA_RULE_EVIDENCE_MAX_ITEMS,
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaLocation,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';

export const ARIA_RANGE_SEMANTICS_VERSION = '1.0.0';
export const ARIA_RANGE_SEMANTICS_MAX_ITEMS = ARIA_RULE_EVIDENCE_MAX_ITEMS;

const MAX_DECLARATIONS_PER_WIDGET = 16;
const MAX_LITERAL_LENGTH = 4096;
const RANGE_ATTRIBUTES = new Set<AriaRangeAttribute>([
  'aria-valuemin',
  'aria-valuemax',
  'aria-valuenow',
]);
const DECIMAL_NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export type AriaRangeAttribute = 'aria-valuemin' | 'aria-valuemax' | 'aria-valuenow';

export type AriaRangeValue =
  { readonly kind: 'literal'; readonly text: string } | { readonly kind: 'dynamic' };

export interface AriaRangeDeclaration {
  readonly attribute: AriaRangeAttribute;
  readonly value: AriaRangeValue;
}

export interface AriaRangeRoleContract {
  readonly role: string;
  /** Caller-supplied numeric default when aria-valuemin is omitted; null/undefined means unknown. */
  readonly defaultMin?: number | null;
  /** Caller-supplied numeric default when aria-valuemax is omitted; null/undefined means unknown. */
  readonly defaultMax?: number | null;
  /** Exact rule identity used to obtain the caller's WCAG mapping. */
  readonly rule: string;
}

export interface AriaRangeInventory {
  readonly version: string;
  readonly roles: readonly AriaRangeRoleContract[];
}

export interface AriaRangeObservation {
  readonly widgetId?: string;
  /** null means role resolution did not produce one unambiguous role. */
  readonly role: string | null;
  readonly location: AriaLocation;
  readonly declarations: readonly AriaRangeDeclaration[];
}

export interface AriaRangeEffectiveValues {
  readonly min: number;
  readonly max: number;
  readonly now?: number;
}

export type AriaRangeDiagnostic = {
  readonly widgetId?: string;
  readonly role: string | null;
  readonly location: AriaLocation;
  readonly status: 'valid' | 'invalid' | 'indeterminate' | 'inconclusive';
  readonly violation?: 'inverted_bounds' | 'value_out_of_range';
  readonly reason?:
    | 'indeterminate_widget'
    | 'version_mismatch'
    | 'unresolved_role'
    | 'unknown_role'
    | 'conflicting_declarations'
    | 'dynamic_value'
    | 'invalid_number'
    | 'unknown_default'
    | 'missing_wcag_mapping';
  readonly effectiveRange?: AriaRangeEffectiveValues;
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
function widgetIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/.test(value);
}
function validDefault(value: unknown): value is number | null | undefined {
  if (value === undefined || value === null) return true;
  return typeof value === 'number' && Number.isFinite(value);
}
function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}
function parseFiniteNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed || !DECIMAL_NUMBER_PATTERN.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return normalizeZero(parsed);
}
function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
function compareDiagnostics(
  left: { readonly diagnostic: AriaRangeDiagnostic; readonly index: number },
  right: { readonly diagnostic: AriaRangeDiagnostic; readonly index: number },
): number {
  const a = left.diagnostic;
  const b = right.diagnostic;
  return (
    compareStrings(a.location.path, b.location.path) ||
    a.location.line - b.location.line ||
    (a.location.column ?? 0) - (b.location.column ?? 0) ||
    (a.location.endLine ?? 0) - (b.location.endLine ?? 0) ||
    (a.location.endColumn ?? 0) - (b.location.endColumn ?? 0) ||
    compareStrings(a.widgetId ?? '', b.widgetId ?? '') ||
    compareStrings(a.role ?? '', b.role ?? '') ||
    left.index - right.index
  );
}

type ResolvedBound =
  | { readonly state: 'value'; readonly value: number }
  | { readonly state: 'missing' }
  | { readonly state: 'dynamic' }
  | { readonly state: 'invalid_number' };

function resolveDeclaration(declaration: AriaRangeDeclaration | undefined): ResolvedBound {
  if (!declaration) return { state: 'missing' };
  if (declaration.value.kind === 'dynamic') return { state: 'dynamic' };
  const parsed = parseFiniteNumber(declaration.value.text);
  if (parsed === null) return { state: 'invalid_number' };
  return { state: 'value', value: parsed };
}

/** Check numeric range consistency for normalized ARIA widget observations against a versioned inventory. */
export function checkAriaRangeSemantics(input: {
  readonly provenance: AriaExecutionProvenance;
  readonly inventoryVersion: string;
  readonly inventory: AriaRangeInventory;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly observations: readonly AriaRangeObservation[];
}): {
  readonly validatorVersion: typeof ARIA_RANGE_SEMANTICS_VERSION;
  readonly inventoryVersion: string;
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaRangeDiagnostic[];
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
    !Array.isArray(input.inventory.roles) ||
    input.inventory.roles.length > ARIA_RANGE_SEMANTICS_MAX_ITEMS ||
    !input.mappings ||
    !version(input.mappings.version) ||
    !Array.isArray(input.mappings.rules) ||
    input.mappings.rules.length > ARIA_RANGE_SEMANTICS_MAX_ITEMS ||
    !Array.isArray(input.observations) ||
    input.observations.length > ARIA_RANGE_SEMANTICS_MAX_ITEMS
  )
    throw new Error('invalid normalized input');

  const roles = new Map<string, AriaRangeRoleContract>();
  for (const contract of input.inventory.roles) {
    if (
      !contract ||
      !identifier(contract.role) ||
      !ruleIdentifier(contract.rule) ||
      !validDefault(contract.defaultMin) ||
      !validDefault(contract.defaultMax) ||
      roles.has(contract.role)
    )
      throw new Error('invalid normalized input');
    roles.set(contract.role, {
      role: contract.role,
      rule: contract.rule,
      defaultMin:
        contract.defaultMin === undefined || contract.defaultMin === null
          ? null
          : normalizeZero(contract.defaultMin),
      defaultMax:
        contract.defaultMax === undefined || contract.defaultMax === null
          ? null
          : normalizeZero(contract.defaultMax),
    });
  }

  mapAriaRuleEvidence(input.provenance, input.mappings, []);

  const entries: Array<{ readonly diagnostic: AriaRangeDiagnostic; readonly index: number }> = [];
  for (let index = 0; index < input.observations.length; index++) {
    const observation = input.observations[index];
    if (
      !observation ||
      (observation.widgetId !== undefined && !widgetIdentifier(observation.widgetId)) ||
      (observation.role !== null && !identifier(observation.role)) ||
      !observation.location ||
      !Array.isArray(observation.declarations) ||
      observation.declarations.length > MAX_DECLARATIONS_PER_WIDGET
    )
      throw new Error('invalid normalized input');

    const byAttribute = new Map<AriaRangeAttribute, AriaRangeDeclaration[]>();
    for (const declaration of observation.declarations) {
      if (
        !declaration ||
        !RANGE_ATTRIBUTES.has(declaration.attribute) ||
        !declaration.value ||
        !['literal', 'dynamic'].includes(declaration.value.kind) ||
        (declaration.value.kind === 'literal' &&
          (typeof declaration.value.text !== 'string' ||
            declaration.value.text.length > MAX_LITERAL_LENGTH))
      )
        throw new Error('invalid normalized input');
      const existing = byAttribute.get(declaration.attribute) ?? [];
      existing.push(declaration);
      byAttribute.set(declaration.attribute, existing);
    }

    const location = mapAriaRuleEvidence(input.provenance, input.mappings, [
      { rule: 'aria-range-semantics', location: observation.location },
    ]).diagnostics[0]!.location;

    const base = {
      ...(observation.widgetId === undefined ? {} : { widgetId: observation.widgetId }),
      role: observation.role,
      location,
      evidenceLevel: 'static_tool' as const,
      evidence: { source: 'static_tool' as const, tier: 0 as const },
    };

    const push = (diagnostic: AriaRangeDiagnostic): void => {
      entries.push({ diagnostic, index });
    };

    if (input.inventory.version !== input.inventoryVersion) {
      push({ ...base, status: 'inconclusive', reason: 'version_mismatch' });
      continue;
    }
    if (observation.role === null) {
      push({ ...base, status: 'inconclusive', reason: 'unresolved_role' });
      continue;
    }
    const contract = roles.get(observation.role);
    if (!contract) {
      push({ ...base, status: 'inconclusive', reason: 'unknown_role' });
      continue;
    }
    const mapped = mapAriaRuleEvidence(input.provenance, input.mappings, [
      { rule: contract.rule, location },
    ]).diagnostics[0]!;
    if (mapped.mapping !== 'mapped' || mapped.wcag.length === 0) {
      push({ ...base, status: 'inconclusive', reason: 'missing_wcag_mapping' });
      continue;
    }

    const hasConflict = [...byAttribute.values()].some((items) => items.length > 1);
    if (hasConflict) {
      push({ ...base, status: 'inconclusive', reason: 'conflicting_declarations' });
      continue;
    }

    const minBound = resolveDeclaration(byAttribute.get('aria-valuemin')?.[0]);
    const maxBound = resolveDeclaration(byAttribute.get('aria-valuemax')?.[0]);
    const nowBound = resolveDeclaration(byAttribute.get('aria-valuenow')?.[0]);

    if (minBound.state === 'dynamic' || maxBound.state === 'dynamic') {
      push({ ...base, status: 'inconclusive', reason: 'dynamic_value' });
      continue;
    }
    if (minBound.state === 'invalid_number' || maxBound.state === 'invalid_number') {
      push({ ...base, status: 'inconclusive', reason: 'invalid_number' });
      continue;
    }

    const min = minBound.state === 'value' ? minBound.value : (contract.defaultMin ?? null);
    const max = maxBound.state === 'value' ? maxBound.value : (contract.defaultMax ?? null);
    if (min === null || max === null) {
      push({ ...base, status: 'inconclusive', reason: 'unknown_default' });
      continue;
    }

    const mappedMeta = {
      mapping: 'mapped' as const,
      ...(mapped.findingType ? { findingType: mapped.findingType } : {}),
      wcag: mapped.wcag,
    };

    if (min > max) {
      const effectiveRange: AriaRangeEffectiveValues =
        nowBound.state === 'value' ? { min, max, now: nowBound.value } : { min, max };
      push({
        ...base,
        status: 'invalid',
        violation: 'inverted_bounds',
        effectiveRange,
        ...mappedMeta,
      });
      continue;
    }

    if (nowBound.state === 'missing') {
      push({
        ...base,
        status: 'indeterminate',
        reason: 'indeterminate_widget',
        effectiveRange: { min, max },
      });
      continue;
    }
    if (nowBound.state === 'dynamic') {
      push({ ...base, status: 'inconclusive', reason: 'dynamic_value' });
      continue;
    }
    if (nowBound.state === 'invalid_number') {
      push({ ...base, status: 'inconclusive', reason: 'invalid_number' });
      continue;
    }

    const effectiveRange: AriaRangeEffectiveValues = { min, max, now: nowBound.value };
    if (nowBound.value < min || nowBound.value > max) {
      push({
        ...base,
        status: 'invalid',
        violation: 'value_out_of_range',
        effectiveRange,
        ...mappedMeta,
      });
      continue;
    }

    push({
      ...base,
      status: 'valid',
      effectiveRange,
      ...mappedMeta,
    });
  }

  entries.sort(compareDiagnostics);
  return {
    validatorVersion: ARIA_RANGE_SEMANTICS_VERSION,
    inventoryVersion: input.inventory.version,
    mappingVersion: input.mappings.version,
    diagnostics: entries.map((entry) => entry.diagnostic),
  };
}
