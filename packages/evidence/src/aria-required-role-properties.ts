import { repositoryRelativePath } from './changed-lines.js';
import {
  ARIA_RULE_EVIDENCE_MAX_ITEMS,
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';

export const ARIA_REQUIRED_ROLE_PROPERTIES_VERSION = '1.0.0';

export interface AriaRequiredRoleRule {
  readonly role: string;
  readonly property: string;
  readonly rule: string;
}
export interface AriaRequiredRoleInventory {
  readonly version: string;
  readonly mappingVersion: string;
  readonly rules: readonly AriaRequiredRoleRule[];
}
export interface AriaRequiredRoleElement {
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly role:
    | { readonly status: 'resolved'; readonly name: string }
    | { readonly status: 'ambiguous'; readonly candidates: readonly string[] }
    | { readonly status: 'unknown' };
  readonly attributes: {
    /** False when spreads, computed props, or another source may add attributes. */
    readonly complete: boolean;
    readonly entries: readonly {
      readonly name: string;
      readonly valueKind: 'static' | 'dynamic';
    }[];
  };
}
export interface AriaRequiredRoleCheckInput {
  readonly provenance: AriaExecutionProvenance;
  readonly inventory: AriaRequiredRoleInventory;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly elements: readonly AriaRequiredRoleElement[];
}
export interface AriaRequiredRoleObservation {
  readonly elementId: string;
  readonly path: string;
  readonly line: number;
  readonly role: string;
  readonly property: string;
  readonly status: 'missing' | 'present' | 'unknown';
  readonly reason?: 'dynamic-value' | 'incomplete-attributes' | 'ambiguous-role' | 'unknown-role';
  readonly evidence?: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'][number];
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function name(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,127}$/.test(value);
}
function id(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
}
function version(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.:+-]{1,128}$/.test(value);
}
function validPath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > 512) return false;
  try {
    repositoryRelativePath(path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}
function invalid(): never {
  throw new Error('invalid normalized input');
}

/** Checks normalized static role and attribute facts; it executes no analyzer or browser. */
export function checkAriaRequiredRoleProperties(input: AriaRequiredRoleCheckInput): {
  readonly validatorVersion: typeof ARIA_REQUIRED_ROLE_PROPERTIES_VERSION;
  readonly inventoryVersion: string;
  readonly mappingVersion: string;
  readonly observations: readonly AriaRequiredRoleObservation[];
} {
  if (
    !record(input) ||
    !record(input.inventory) ||
    !version(input.inventory.version) ||
    !version(input.inventory.mappingVersion) ||
    !record(input.mappings) ||
    input.inventory.mappingVersion !== input.mappings.version
  ) {
    if (
      record(input) &&
      record(input.inventory) &&
      record(input.mappings) &&
      input.inventory.mappingVersion !== input.mappings.version
    )
      throw new Error('incompatible mapping versions');
    return invalid();
  }
  if (
    !Array.isArray(input.inventory.rules) ||
    input.inventory.rules.length > ARIA_RULE_EVIDENCE_MAX_ITEMS ||
    !Array.isArray(input.elements) ||
    input.elements.length > ARIA_RULE_EVIDENCE_MAX_ITEMS
  )
    return invalid();

  const rules = new Map<string, AriaRequiredRoleRule>();
  for (const item of input.inventory.rules) {
    if (
      !record(item) ||
      !name(item.role) ||
      !name(item.property) ||
      typeof item.rule !== 'string' ||
      !/^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/.test(item.rule)
    )
      return invalid();
    const key = JSON.stringify([item.role, item.property]);
    if (rules.has(key)) return invalid();
    rules.set(key, { role: item.role, property: item.property, rule: item.rule });
  }

  const candidates: {
    element: AriaRequiredRoleElement;
    role: string;
    status?: 'ambiguous' | 'unknown';
  }[] = [];
  for (const element of input.elements) {
    if (
      !record(element) ||
      !id(element.id) ||
      !validPath(element.path) ||
      !Number.isSafeInteger(element.line) ||
      element.line < 1 ||
      !record(element.role) ||
      !record(element.attributes) ||
      typeof element.attributes.complete !== 'boolean' ||
      !Array.isArray(element.attributes.entries) ||
      element.attributes.entries.length > ARIA_RULE_EVIDENCE_MAX_ITEMS
    )
      return invalid();
    let roleNames: string[] = [];
    let roleStatus: 'ambiguous' | 'unknown' | undefined;
    if (element.role.status === 'resolved' && name(element.role.name))
      roleNames = [element.role.name];
    else if (
      element.role.status === 'ambiguous' &&
      Array.isArray(element.role.candidates) &&
      element.role.candidates.length > 0 &&
      element.role.candidates.length <= 32 &&
      element.role.candidates.every(name) &&
      new Set(element.role.candidates).size === element.role.candidates.length
    ) {
      roleNames = [...element.role.candidates].sort();
      roleStatus = 'ambiguous';
    } else if (element.role.status === 'unknown') roleStatus = 'unknown';
    else return invalid();
    for (const attribute of element.attributes.entries) {
      if (
        !record(attribute) ||
        !name(attribute.name) ||
        !['static', 'dynamic'].includes(String(attribute.valueKind))
      )
        return invalid();
    }
    for (const role of roleNames)
      candidates.push({ element, role, ...(roleStatus ? { status: roleStatus } : {}) });
  }

  const observations: AriaRequiredRoleObservation[] = [];
  const missing: { key: number; rule: string; location: { path: string; line: number } }[] = [];
  for (const { element, role, status: roleStatus } of candidates) {
    for (const rule of rules.values()) {
      if (rule.role !== role) continue;
      const matching = element.attributes.entries.filter(
        (attribute) => attribute.name === rule.property,
      );
      const base = {
        elementId: element.id,
        path: element.path,
        line: element.line,
        role,
        property: rule.property,
      };
      if (roleStatus) {
        observations.push({ ...base, status: 'unknown', reason: 'ambiguous-role' });
      } else if (matching.some((attribute) => attribute.valueKind === 'static')) {
        observations.push({ ...base, status: 'present' });
      } else if (matching.length > 0) {
        observations.push({ ...base, status: 'unknown', reason: 'dynamic-value' });
      } else if (!element.attributes.complete) {
        observations.push({ ...base, status: 'unknown', reason: 'incomplete-attributes' });
      } else {
        const key = observations.length;
        observations.push({ ...base, status: 'missing' });
        missing.push({
          key,
          rule: rule.rule,
          location: { path: element.path, line: element.line },
        });
      }
    }
  }
  const mapped = mapAriaRuleEvidence(
    input.provenance,
    input.mappings,
    missing.map(({ rule, location }) => ({ rule, location })),
  );
  for (let index = 0; index < missing.length; index++) {
    const diagnostic = mapped.diagnostics[index];
    const item = missing[index];
    if (diagnostic && item)
      observations[item.key] = { ...observations[item.key]!, evidence: diagnostic };
  }
  return {
    validatorVersion: ARIA_REQUIRED_ROLE_PROPERTIES_VERSION,
    inventoryVersion: input.inventory.version,
    mappingVersion: mapped.mappingVersion,
    observations,
  };
}
