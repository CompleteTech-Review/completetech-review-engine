import { repositoryRelativePath } from './changed-lines.js';

/** Bounded static checks for caller-normalized heading level observations. */
export const ARIA_HEADING_LEVEL_CONTRACT_VERSION = '1.0.0';
const LIMIT = 1000;

export interface AriaHeadingLevelRoleRule {
  readonly role: string;
  readonly requiresExplicitLevel: boolean;
  readonly wcag: readonly string[];
}

export interface AriaHeadingLevelContractInput {
  readonly mapping: {
    readonly version: string;
    readonly roles: readonly AriaHeadingLevelRoleRule[];
  };
  readonly elements: readonly {
    readonly role: string;
    /** Explicit aria-level value; undefined means the attribute was not observed. */
    readonly ariaLevel?: string;
    /** Independently established native heading level, when the caller has one. */
    readonly nativeLevel?: number;
    readonly location: { readonly path: string; readonly line: number; readonly column?: number };
    readonly attributesComplete: boolean;
  }[];
}

export interface AriaHeadingLevelDiagnostic {
  readonly code: 'missing_aria_level' | 'invalid_aria_level';
  readonly role: string;
  readonly value?: string;
  readonly location: { readonly path: string; readonly line: number; readonly column?: number };
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaHeadingLevelContractResult {
  readonly status: 'complete' | 'incomplete';
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaHeadingLevelDiagnostic[];
  readonly incompleteElements: number;
  readonly evidenceCeiling: 'static_tool';
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const version = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(value);
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

function invalid(): never {
  throw new Error('invalid normalized input');
}

function locationIsValid(
  value: unknown,
): value is AriaHeadingLevelContractInput['elements'][number]['location'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const location = value as AriaHeadingLevelContractInput['elements'][number]['location'];
  if (
    typeof location.path !== 'string' ||
    !positive(location.line) ||
    (location.column !== undefined && !positive(location.column))
  )
    return false;
  try {
    repositoryRelativePath(location.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}

/** Evaluate explicit ARIA level requirements from a caller supplied mapping. */
export function evaluateAriaHeadingLevelContract(
  input: AriaHeadingLevelContractInput,
): AriaHeadingLevelContractResult {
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

  const rules = new Map<string, AriaHeadingLevelRoleRule>();
  for (const rule of input.mapping.roles) {
    if (
      !rule ||
      !identifier(rule.role) ||
      typeof rule.requiresExplicitLevel !== 'boolean' ||
      !Array.isArray(rule.wcag) ||
      rule.wcag.length > 20 ||
      rule.wcag.some(
        (criterion: unknown) =>
          typeof criterion !== 'string' ||
          criterion.length > 32 ||
          !/^[1-4]\.[1-9][0-9]*\.[1-9][0-9]*$/.test(criterion),
      ) ||
      rules.has(rule.role)
    )
      invalid();
    rules.set(rule.role, rule);
  }

  const diagnostics: AriaHeadingLevelDiagnostic[] = [];
  let incompleteElements = 0;
  for (const element of input.elements) {
    if (
      !element ||
      !identifier(element.role) ||
      !locationIsValid(element.location) ||
      typeof element.attributesComplete !== 'boolean' ||
      (element.ariaLevel !== undefined &&
        (typeof element.ariaLevel !== 'string' || element.ariaLevel.length > 64)) ||
      (element.nativeLevel !== undefined && !positive(element.nativeLevel))
    )
      invalid();

    const rule = rules.get(element.role);
    if (!rule?.requiresExplicitLevel) continue;
    if (!element.attributesComplete) incompleteElements++;
    if (element.ariaLevel !== undefined) {
      if (!/^[1-9][0-9]*$/.test(element.ariaLevel))
        diagnostics.push({
          code: 'invalid_aria_level',
          role: element.role,
          value: element.ariaLevel,
          location: element.location,
          wcag: [...rule.wcag],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
    } else if (element.nativeLevel === undefined && element.attributesComplete) {
      diagnostics.push({
        code: 'missing_aria_level',
        role: element.role,
        location: element.location,
        wcag: [...rule.wcag],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
  }

  diagnostics.sort((a, b) => {
    const left = JSON.stringify([
      a.location.path,
      a.location.line,
      a.location.column ?? 0,
      a.role,
      a.code,
      a.value ?? '',
    ]);
    const right = JSON.stringify([
      b.location.path,
      b.location.line,
      b.location.column ?? 0,
      b.role,
      b.code,
      b.value ?? '',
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
