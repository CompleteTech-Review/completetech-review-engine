/** Caller supplied, static ARIA role contracts. This module does not infer implicit roles. */
export const ARIA_ROLE_STATE_CONTRACTS_VERSION = '1.0.0';
const LIMIT = 1000;

export interface AriaRoleAttributeRule {
  readonly name: string;
  readonly wcag?: readonly string[];
}

export interface AriaRoleContract {
  readonly role: string;
  readonly required: readonly AriaRoleAttributeRule[];
  readonly prohibited: readonly AriaRoleAttributeRule[];
}

export interface AriaRoleStateContractInput {
  readonly mapping: { readonly version: string; readonly roles: readonly AriaRoleContract[] };
  readonly elements: readonly {
    readonly role: string;
    readonly location: { readonly path: string; readonly line: number; readonly column?: number };
    readonly observedAttributes: readonly string[];
    readonly attributesComplete: boolean;
  }[];
}

export interface AriaRoleStateDiagnostic {
  readonly code: 'missing_required_attribute' | 'prohibited_attribute' | 'unknown_role';
  readonly role: string;
  readonly attribute?: string;
  readonly location: { readonly path: string; readonly line: number; readonly column?: number };
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaRoleStateContractResult {
  readonly status: 'complete' | 'incomplete';
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaRoleStateDiagnostic[];
  readonly incompleteElements: number;
  readonly evidenceCeiling: 'static_tool';
}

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

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validateRule(rule: AriaRoleContract): void {
  if (
    !rule ||
    !identifier(rule.role) ||
    !Array.isArray(rule.required) ||
    !Array.isArray(rule.prohibited) ||
    rule.required.length > LIMIT ||
    rule.prohibited.length > LIMIT
  )
    invalid();
  const seen = new Set<string>();
  for (const entry of [...rule.required, ...rule.prohibited] as AriaRoleAttributeRule[]) {
    if (
      !entry ||
      !identifier(entry.name) ||
      seen.has(entry.name) ||
      (entry.wcag !== undefined &&
        (!Array.isArray(entry.wcag) ||
          entry.wcag.length > 20 ||
          entry.wcag.some((item) => typeof item !== 'string' || !/^\d+\.\d+\.\d+$/.test(item))))
    )
      invalid();
    seen.add(entry.name);
  }
}

/** Evaluate only explicit role rules and caller-normalized attribute inventories. */
export function evaluateAriaRoleStateContracts(
  input: AriaRoleStateContractInput,
): AriaRoleStateContractResult {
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

  const rules = new Map<string, AriaRoleContract>();
  for (const rule of input.mapping.roles) {
    validateRule(rule);
    if (rules.has(rule.role)) invalid();
    rules.set(rule.role, rule);
  }

  const diagnostics: AriaRoleStateDiagnostic[] = [];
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
      !Array.isArray(element.observedAttributes) ||
      element.observedAttributes.length > LIMIT ||
      typeof element.attributesComplete !== 'boolean' ||
      element.observedAttributes.some((name: string) => !identifier(name))
    )
      invalid();
    const attrs = new Set(element.observedAttributes);
    if (attrs.size !== element.observedAttributes.length) invalid();
    const rule = rules.get(element.role);
    if (!rule) {
      incompleteElements++;
      diagnostics.push({
        code: 'unknown_role',
        role: element.role,
        location,
        wcag: [],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
      continue;
    }
    if (!element.attributesComplete) incompleteElements++;
    for (const item of rule.required)
      if (element.attributesComplete && !attrs.has(item.name))
        diagnostics.push({
          code: 'missing_required_attribute',
          role: element.role,
          attribute: item.name,
          location,
          wcag: item.wcag ?? [],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
    for (const item of rule.prohibited)
      if (attrs.has(item.name))
        diagnostics.push({
          code: 'prohibited_attribute',
          role: element.role,
          attribute: item.name,
          location,
          wcag: item.wcag ?? [],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
  }
  diagnostics.sort((a, b) => {
    const left = JSON.stringify([
      a.location.path,
      a.location.line,
      a.location.column ?? 0,
      a.role,
      a.code,
      a.attribute ?? '',
    ]);
    const right = JSON.stringify([
      b.location.path,
      b.location.line,
      b.location.column ?? 0,
      b.role,
      b.code,
      b.attribute ?? '',
    ]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return {
    status: incompleteElements === 0 ? 'complete' : 'incomplete',
    mappingVersion: input.mapping.version,
    diagnostics,
    incompleteElements,
    evidenceCeiling: 'static_tool',
  };
}
