/** Caller supplied, static ARIA range consistency checks. This module does not infer defaults. */
export const ARIA_RANGE_CONSISTENCY_VERSION = '1.0.0';
const LIMIT = 1000;

export type AriaRangeAttribute = 'aria-valuemin' | 'aria-valuemax' | 'aria-valuenow';

export type AriaRangeValueObservation =
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'missing' }
  | { readonly kind: 'dynamic' }
  | { readonly kind: 'unsupported' };

export interface AriaRangeLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export interface AriaRangeRoleRule {
  readonly role: string;
  readonly supportsRange: boolean;
  readonly wcag?: readonly string[];
}

export interface AriaRangeElementObservation {
  readonly role: string;
  readonly location: AriaRangeLocation;
  readonly values: readonly {
    readonly attribute: AriaRangeAttribute;
    readonly observation: AriaRangeValueObservation;
  }[];
  readonly attributesComplete: boolean;
}

export interface AriaRangeConsistencyInput {
  readonly mapping: {
    readonly version: string;
    readonly roles: readonly AriaRangeRoleRule[];
  };
  readonly elements: readonly AriaRangeElementObservation[];
}

export type AriaRangeDiagnosticCode =
  'reversed_bounds' | 'value_below_min' | 'value_above_max' | 'unknown_role';

export interface AriaRangeDiagnostic {
  readonly code: AriaRangeDiagnosticCode;
  readonly role: string;
  readonly attribute?: AriaRangeAttribute;
  readonly location: AriaRangeLocation;
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaRangeConsistencyResult {
  readonly status: 'complete' | 'incomplete';
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaRangeDiagnostic[];
  readonly incompleteElements: number;
  readonly evidenceCeiling: 'static_tool';
}

const RANGE_ATTRIBUTES = new Set<string>(['aria-valuemin', 'aria-valuemax', 'aria-valuenow']);
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const version = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(value);
const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  value.length > 0 &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validateWcag(wcag: unknown): void {
  if (wcag === undefined) return;
  if (
    !Array.isArray(wcag) ||
    wcag.length > 20 ||
    wcag.some((item) => typeof item !== 'string' || !/^\d+\.\d+\.\d+$/.test(item))
  )
    invalid();
}

function validateRoleRule(rule: AriaRangeRoleRule): void {
  if (!rule || !identifier(rule.role) || typeof rule.supportsRange !== 'boolean') invalid();
  validateWcag(rule.wcag);
}

function validateObservation(observation: AriaRangeValueObservation): void {
  if (!observation || typeof observation !== 'object') invalid();
  if (observation.kind === 'number') {
    if (typeof observation.value !== 'number' || !Number.isFinite(observation.value)) invalid();
    return;
  }
  if (
    observation.kind !== 'missing' &&
    observation.kind !== 'dynamic' &&
    observation.kind !== 'unsupported'
  )
    invalid();
}

function copyLocation(location: AriaRangeLocation): AriaRangeLocation {
  return location.column === undefined
    ? { path: location.path, line: location.line }
    : { path: location.path, line: location.line, column: location.column };
}

/** Evaluate explicit normalized ARIA range values against caller-supplied role mappings. */
export function evaluateAriaRangeConsistency(
  input: AriaRangeConsistencyInput,
): AriaRangeConsistencyResult {
  if (
    !input ||
    !input.mapping ||
    !version(input.mapping.version) ||
    !Array.isArray(input.mapping.roles) ||
    input.mapping.roles.length > LIMIT ||
    !Array.isArray(input.elements) ||
    input.elements.length > LIMIT
  )
    invalid();

  const rules = new Map<string, AriaRangeRoleRule>();
  for (const rule of input.mapping.roles) {
    validateRoleRule(rule);
    if (rules.has(rule.role)) invalid();
    rules.set(rule.role, rule);
  }

  const diagnostics: AriaRangeDiagnostic[] = [];
  let incompleteElements = 0;

  for (const element of input.elements) {
    const location = element?.location;
    if (
      !element ||
      !identifier(element.role) ||
      !location ||
      !validPath(location.path) ||
      !positive(location.line) ||
      (location.column !== undefined && !positive(location.column)) ||
      !Array.isArray(element.values) ||
      element.values.length > LIMIT ||
      typeof element.attributesComplete !== 'boolean'
    )
      invalid();

    const observed = new Map<AriaRangeAttribute, AriaRangeValueObservation>();
    for (const entry of element.values) {
      if (!entry || !RANGE_ATTRIBUTES.has(entry.attribute)) invalid();
      if (observed.has(entry.attribute)) invalid();
      validateObservation(entry.observation);
      observed.set(entry.attribute, entry.observation);
    }

    const rule = rules.get(element.role);
    const copiedLocation = copyLocation(location);
    if (!rule) {
      incompleteElements++;
      diagnostics.push({
        code: 'unknown_role',
        role: element.role,
        location: copiedLocation,
        wcag: [],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
      continue;
    }

    if (!rule.supportsRange) continue;

    let elementIncomplete = !element.attributesComplete;
    for (const obs of observed.values()) {
      if (obs.kind === 'dynamic' || obs.kind === 'unsupported') elementIncomplete = true;
    }
    if (elementIncomplete) incompleteElements++;

    const minObs = observed.get('aria-valuemin');
    const maxObs = observed.get('aria-valuemax');
    const nowObs = observed.get('aria-valuenow');
    const min = minObs?.kind === 'number' ? minObs.value : undefined;
    const max = maxObs?.kind === 'number' ? maxObs.value : undefined;
    const now = nowObs?.kind === 'number' ? nowObs.value : undefined;
    const wcag = rule.wcag ? [...rule.wcag] : [];

    if (min !== undefined && max !== undefined && min > max) {
      diagnostics.push({
        code: 'reversed_bounds',
        role: element.role,
        location: copiedLocation,
        wcag,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
      continue;
    }

    if (now !== undefined && min !== undefined && now < min) {
      diagnostics.push({
        code: 'value_below_min',
        role: element.role,
        attribute: 'aria-valuenow',
        location: copiedLocation,
        wcag,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }

    if (now !== undefined && max !== undefined && now > max) {
      diagnostics.push({
        code: 'value_above_max',
        role: element.role,
        attribute: 'aria-valuenow',
        location: copiedLocation,
        wcag,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
  }

  diagnostics.sort((a, b) => {
    return (
      compareStrings(a.location.path, b.location.path) ||
      a.location.line - b.location.line ||
      (a.location.column ?? 0) - (b.location.column ?? 0) ||
      compareStrings(a.role, b.role) ||
      compareStrings(a.code, b.code) ||
      compareStrings(a.attribute ?? '', b.attribute ?? '')
    );
  });

  return {
    status: incompleteElements === 0 ? 'complete' : 'incomplete',
    mappingVersion: input.mapping.version,
    diagnostics,
    incompleteElements,
    evidenceCeiling: 'static_tool',
  };
}
