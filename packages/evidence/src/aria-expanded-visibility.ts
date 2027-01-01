import { repositoryRelativePath } from './changed-lines.js';

/** Bounded inspection of caller-normalized, static disclosure observations. */
export const ARIA_EXPANDED_VISIBILITY_VERSION = '1.0.0';
export const ARIA_EXPANDED_VISIBILITY_RULE = 'aria/expanded-hidden-region';
const MAX_DOCUMENTS = 200;
const MAX_NODES = 20_000;
const MAX_REFERENCES = 20_000;
const MAX_CHARACTERS = 1_000_000;

export interface AriaExpandedVisibilityLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaExpandedVisibilityNode {
  readonly location: AriaExpandedVisibilityLocation;
  readonly treeScope: string;
  readonly id?: string;
  readonly ariaExpanded?: boolean;
  /** One normalized ID reference; multi-target token lists are intentionally unsupported. */
  readonly ariaControls?: string;
  /** Explicit HTML hidden state extracted by the caller. */
  readonly hiddenState?: 'hidden' | 'not-hidden' | 'unknown' | 'hidden-until-found';
}
export interface AriaExpandedVisibilityDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaExpandedVisibilityNode[];
}
export interface AriaExpandedVisibilityMapping {
  readonly rule: string;
  readonly wcag: readonly string[];
}
export interface AriaExpandedVisibilityInput {
  readonly documents: readonly AriaExpandedVisibilityDocument[];
  readonly ruleMappings?: readonly AriaExpandedVisibilityMapping[];
}
export interface AriaExpandedVisibilityObservation {
  readonly rule: typeof ARIA_EXPANDED_VISIBILITY_RULE;
  readonly triggerLocation: AriaExpandedVisibilityLocation;
  readonly regionLocation: AriaExpandedVisibilityLocation;
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

function invalid(): never {
  throw new Error('invalid normalized input');
}
function label(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !hasControl(value, false)
  );
}
function hasControl(value: string, allowWhitespace: boolean): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 127 || (code < 32 && !(allowWhitespace && [9, 10, 12, 13].includes(code))))
      return true;
  }
  return false;
}
function location(value: unknown): value is AriaExpandedVisibilityLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as AriaExpandedVisibilityLocation;
  if (
    typeof item.path !== 'string' ||
    item.path.length > 512 ||
    !Number.isSafeInteger(item.line) ||
    item.line < 1 ||
    (item.column !== undefined && (!Number.isSafeInteger(item.column) || item.column < 1))
  )
    return false;
  try {
    repositoryRelativePath(item.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}
function reference(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 100_000 && !hasControl(value, true);
}
function compareLocation(
  a: AriaExpandedVisibilityLocation,
  b: AriaExpandedVisibilityLocation,
): number {
  return a.path.localeCompare(b.path) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0);
}

/** Checks explicit HTML hidden state only; it does not infer CSS visibility or simulate interactions. */
export function inspectAriaExpandedVisibility(input: AriaExpandedVisibilityInput): {
  readonly validatorVersion: typeof ARIA_EXPANDED_VISIBILITY_VERSION;
  readonly observations: readonly AriaExpandedVisibilityObservation[];
} {
  if (
    !input ||
    !Array.isArray(input.documents) ||
    input.documents.length > MAX_DOCUMENTS ||
    (input.ruleMappings !== undefined &&
      (!Array.isArray(input.ruleMappings) || input.ruleMappings.length > 1000))
  )
    invalid();

  const mappings = new Map<string, readonly string[]>();
  for (const item of input.ruleMappings ?? []) {
    if (
      !item ||
      !label(item.rule) ||
      !Array.isArray(item.wcag) ||
      item.wcag.length > 20 ||
      item.wcag.some(
        (criterion: unknown) =>
          typeof criterion !== 'string' || !/^[1-4]\.\d+\.\d+$/.test(criterion),
      ) ||
      mappings.has(item.rule)
    )
      invalid();
    mappings.set(item.rule, [...item.wcag]);
  }

  const documentIds = new Set<string>();
  let nodesSeen = 0;
  let referencesSeen = 0;
  let characters = 0;
  const observations: AriaExpandedVisibilityObservation[] = [];
  for (const doc of input.documents) {
    if (
      !doc ||
      !label(doc.id) ||
      documentIds.has(doc.id) ||
      typeof doc.complete !== 'boolean' ||
      typeof doc.dynamicContent !== 'boolean' ||
      !Array.isArray(doc.nodes)
    )
      invalid();
    documentIds.add(doc.id);
    nodesSeen += doc.nodes.length;
    if (nodesSeen > MAX_NODES) invalid();
    const ids = new Map<string, AriaExpandedVisibilityNode[]>();
    for (const item of doc.nodes) {
      if (
        !item ||
        !location(item.location) ||
        !label(item.treeScope) ||
        (item.id !== undefined && !label(item.id)) ||
        (item.ariaExpanded !== undefined && typeof item.ariaExpanded !== 'boolean') ||
        (item.ariaControls !== undefined && !reference(item.ariaControls)) ||
        (item.hiddenState !== undefined &&
          !['hidden', 'not-hidden', 'unknown', 'hidden-until-found'].includes(item.hiddenState))
      )
        invalid();
      characters +=
        doc.id.length +
        item.treeScope.length +
        item.location.path.length +
        (item.id?.length ?? 0) +
        (item.ariaControls?.length ?? 0);
      if (characters > MAX_CHARACTERS) invalid();
      if (item.ariaControls !== undefined && ++referencesSeen > MAX_REFERENCES) invalid();
      if (item.id !== undefined) {
        const key = JSON.stringify([item.treeScope, item.id]);
        ids.set(key, [...(ids.get(key) ?? []), item]);
      }
    }
    if (!doc.complete || doc.dynamicContent) continue;
    for (const trigger of doc.nodes) {
      if (trigger.ariaExpanded !== true || trigger.ariaControls === undefined) continue;
      const tokens = trigger.ariaControls.split(/[\t\n\f\r ]+/).filter(Boolean);
      if (tokens.length !== 1 || tokens[0]!.length > 512) continue;
      const targets = ids.get(JSON.stringify([trigger.treeScope, tokens[0]])) ?? [];
      if (targets.length !== 1 || targets[0]?.hiddenState !== 'hidden') continue;
      const wcag = mappings.get(ARIA_EXPANDED_VISIBILITY_RULE) ?? [];
      observations.push({
        rule: ARIA_EXPANDED_VISIBILITY_RULE,
        triggerLocation: { ...trigger.location },
        regionLocation: { ...targets[0].location },
        wcag: [...wcag],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
  }
  observations.sort(
    (a, b) =>
      compareLocation(a.triggerLocation, b.triggerLocation) ||
      compareLocation(a.regionLocation, b.regionLocation),
  );
  return { validatorVersion: ARIA_EXPANDED_VISIBILITY_VERSION, observations };
}
