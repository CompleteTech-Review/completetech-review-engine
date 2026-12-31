/** Static comparison of caller-normalized effective live region settings. */
export const ARIA_LIVE_REGION_CONTRACTS_VERSION = '1.0.0';
const LIMIT = 1000;

export type AriaLiveMode = 'off' | 'polite' | 'assertive' | 'unknown';
export type AriaLiveSource = 'inherited' | 'explicit' | 'unknown';

export interface AriaLiveRegionRoleRule {
  readonly role: string;
  readonly defaultLive: 'off' | 'polite' | 'assertive';
  readonly rule: string;
  readonly wcag: readonly string[];
}

export interface AriaLiveRegionObservation {
  readonly id: string;
  readonly role: string;
  readonly effective: { readonly mode: AriaLiveMode; readonly source: AriaLiveSource };
  readonly attributesComplete: boolean;
  readonly location: { readonly path: string; readonly line: number; readonly column?: number };
}

export interface AriaLiveRegionContractInput {
  readonly mapping: { readonly version: string; readonly roles: readonly AriaLiveRegionRoleRule[] };
  readonly before: {
    readonly mappingVersion: string;
    readonly elements: readonly AriaLiveRegionObservation[];
  };
  readonly after: {
    readonly mappingVersion: string;
    readonly elements: readonly AriaLiveRegionObservation[];
  };
}

export interface AriaLiveRegionDiagnostic {
  readonly code: 'live_announcement_silenced';
  readonly elementId: string;
  readonly role: string;
  readonly rule: string;
  readonly from: 'polite' | 'assertive';
  readonly to: 'off';
  readonly toSource: 'inherited' | 'explicit';
  readonly location: AriaLiveRegionObservation['location'];
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaLiveRegionContractResult {
  readonly status: 'complete' | 'incomplete';
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaLiveRegionDiagnostic[];
  readonly incompleteElements: number;
  readonly evidenceCeiling: 'static_tool';
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const version = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(value);
const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validateObservation(element: AriaLiveRegionObservation): void {
  const location = element?.location;
  if (
    !element ||
    !identifier(element.id) ||
    !identifier(element.role) ||
    !element.effective ||
    !['off', 'polite', 'assertive', 'unknown'].includes(element.effective.mode) ||
    !['inherited', 'explicit', 'unknown'].includes(element.effective.source) ||
    typeof element.attributesComplete !== 'boolean' ||
    !location ||
    !validPath(location.path) ||
    !positive(location.line) ||
    (location.column !== undefined && !positive(location.column))
  )
    invalid();
}

/** Compare retained stable identities using only supplied effective settings. */
export function evaluateAriaLiveRegionContracts(
  input: AriaLiveRegionContractInput,
): AriaLiveRegionContractResult {
  if (
    !input?.mapping ||
    !version(input.mapping.version) ||
    !Array.isArray(input.mapping.roles) ||
    input.mapping.roles.length > LIMIT ||
    !input.before ||
    !input.after ||
    !version(input.before.mappingVersion) ||
    !version(input.after.mappingVersion) ||
    !Array.isArray(input.before.elements) ||
    !Array.isArray(input.after.elements) ||
    input.before.elements.length > LIMIT ||
    input.after.elements.length > LIMIT
  )
    invalid();

  const rules = new Map<string, AriaLiveRegionRoleRule>();
  for (const rule of input.mapping.roles) {
    if (
      !rule ||
      !identifier(rule.role) ||
      !['off', 'polite', 'assertive'].includes(rule.defaultLive) ||
      !identifier(rule.rule) ||
      !Array.isArray(rule.wcag) ||
      rule.wcag.length > 20 ||
      rule.wcag.some(
        (criterion: unknown) =>
          typeof criterion !== 'string' || !/^[1-4]\.[1-9][0-9]*\.[1-9][0-9]*$/.test(criterion),
      ) ||
      rules.has(rule.role)
    )
      invalid();
    rules.set(rule.role, rule);
  }

  const before = new Map<string, AriaLiveRegionObservation>();
  const after = new Map<string, AriaLiveRegionObservation>();
  for (const [observations, indexed] of [
    [input.before.elements, before],
    [input.after.elements, after],
  ] as const) {
    for (const element of observations) {
      validateObservation(element);
      if (indexed.has(element.id)) invalid();
      indexed.set(element.id, element);
    }
  }

  let incompleteElements = 0;
  const versionsMatch =
    input.before.mappingVersion === input.mapping.version &&
    input.after.mappingVersion === input.mapping.version;
  if (!versionsMatch) incompleteElements += before.size + after.size;

  const diagnostics: AriaLiveRegionDiagnostic[] = [];
  const identities = new Set([...before.keys(), ...after.keys()]);
  for (const id of identities) {
    const previous = before.get(id);
    const current = after.get(id);
    if (!previous || !current) {
      incompleteElements++;
      continue;
    }
    const previousRule = rules.get(previous.role);
    const currentRule = rules.get(current.role);
    if (!previousRule || !currentRule) {
      incompleteElements++;
      continue;
    }
    if (!previous.attributesComplete) incompleteElements++;
    if (!current.attributesComplete) incompleteElements++;
    if (!versionsMatch || !previous.attributesComplete || !current.attributesComplete) continue;
    if (
      previous.role !== current.role ||
      previous.effective.mode === 'unknown' ||
      current.effective.mode === 'unknown' ||
      previous.effective.source === 'unknown' ||
      current.effective.source === 'unknown'
    ) {
      if (
        previous.effective.mode === 'unknown' ||
        current.effective.mode === 'unknown' ||
        previous.effective.source === 'unknown' ||
        current.effective.source === 'unknown'
      )
        incompleteElements++;
      continue;
    }
    // The effective value already accounts for role defaults and ancestor scopes.
    // Source is retained to distinguish explicit overrides from inherited settings.
    if (
      (previous.effective.mode === 'polite' || previous.effective.mode === 'assertive') &&
      current.effective.mode === 'off'
    )
      diagnostics.push({
        code: 'live_announcement_silenced',
        elementId: id,
        role: current.role,
        rule: currentRule.rule,
        from: previous.effective.mode,
        to: 'off',
        toSource: current.effective.source,
        location: current.location,
        wcag: [...currentRule.wcag],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
  }

  diagnostics.sort((a, b) => {
    const left = JSON.stringify([
      a.location.path,
      a.location.line,
      a.location.column ?? 0,
      a.elementId,
      a.rule,
    ]);
    const right = JSON.stringify([
      b.location.path,
      b.location.line,
      b.location.column ?? 0,
      b.elementId,
      b.rule,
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
