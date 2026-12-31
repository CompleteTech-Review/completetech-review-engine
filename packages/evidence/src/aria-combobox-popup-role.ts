import {
  ARIA_RELATIONSHIP_MAX_DOCUMENTS,
  ARIA_RELATIONSHIP_MAX_NODES,
  ARIA_RELATIONSHIP_MAX_TOKENS,
  type AriaRelationshipLocation,
  type AriaRelationshipNode,
} from './aria-relationship-targets.js';
import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaRuleDiagnostic,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';
import { repositoryRelativePath } from './changed-lines.js';

/** Bounded offline inspection of combobox aria-haspopup vs controlled popup role agreement. */
export const ARIA_COMBOBOX_POPUP_ROLE_VERSION = '1.0.0';
export const ARIA_COMBOBOX_POPUP_ROLE_RULE = 'aria/combobox-popup-role';

const MAX_INPUT_CHARACTERS = 1_000_000;
const MAX_OBSERVATIONS = 1000;

export type AriaComboboxPopupRole = 'listbox' | 'menu' | 'tree' | 'grid' | 'dialog';
export type AriaComboboxPopupSource = 'implicit' | 'explicit' | 'unrecognized';
export type AriaComboboxExpandedState = 'expanded' | 'collapsed' | 'unknown';
export type AriaComboboxTargetStatus = 'resolved' | 'ambiguous' | 'absent';
export type AriaComboboxAgreementStatus = 'match' | 'mismatch' | 'unavailable';
export type AriaComboboxUnavailableReason =
  | 'ambiguous-target'
  | 'collapsed-popup-absent'
  | 'incomplete-document'
  | 'target-absent'
  | 'popup-disabled'
  | 'unrecognized-haspopup'
  | 'unknown-target-role';

export interface AriaComboboxPopupNode extends Pick<
  AriaRelationshipNode,
  'location' | 'treeScope' | 'id'
> {
  readonly role?: string;
  readonly ariaControls?: string;
  readonly ariaExpanded?: string;
  readonly ariaHaspopup?: string;
}

export interface AriaComboboxPopupDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaComboboxPopupNode[];
}

export interface AriaComboboxPopupInput {
  readonly documents: readonly AriaComboboxPopupDocument[];
}

export interface AriaComboboxPopupMappings {
  readonly version: string;
  readonly rules: readonly AriaRuleMapping[];
}

export interface AriaComboboxPopupResult {
  readonly document: string;
  readonly treeScope: string;
  readonly attribute: 'aria-controls';
  readonly token: string;
  readonly location: AriaRelationshipLocation;
  readonly targetLocation?: AriaRelationshipLocation;
  readonly expanded: AriaComboboxExpandedState;
  readonly popupSource: AriaComboboxPopupSource;
  readonly expectedPopup?: AriaComboboxPopupRole;
  readonly actualRole?: string;
  readonly targetStatus: AriaComboboxTargetStatus;
  readonly status: AriaComboboxAgreementStatus;
  readonly reason?: AriaComboboxUnavailableReason;
}

export interface AriaComboboxPopupObservation {
  readonly rule: typeof ARIA_COMBOBOX_POPUP_ROLE_RULE;
  readonly location: AriaRelationshipLocation;
}

export interface AriaComboboxPopupReport {
  readonly validatorVersion: typeof ARIA_COMBOBOX_POPUP_ROLE_VERSION;
  readonly results: readonly AriaComboboxPopupResult[];
  readonly observations: readonly AriaComboboxPopupObservation[];
  readonly mappingVersion?: string;
  readonly diagnostics: readonly AriaRuleDiagnostic[];
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function hasNonWhitespaceControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 12 && code !== 13) || code === 127)
      return true;
  }
  return false;
}

function label(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !hasControlCharacter(value)
  );
}

function optionalAttr(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && !hasControlCharacter(value);
}

function reference(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 100_000 && !hasNonWhitespaceControlCharacter(value)
  );
}

function locationIsValid(value: unknown): value is AriaRelationshipLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as AriaRelationshipLocation;
  if (
    typeof candidate.path !== 'string' ||
    candidate.path.length > 512 ||
    !Number.isSafeInteger(candidate.line) ||
    candidate.line < 1 ||
    (candidate.column !== undefined &&
      (!Number.isSafeInteger(candidate.column) || candidate.column < 1))
  )
    return false;
  try {
    repositoryRelativePath(candidate.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}

function copyLocation(location: AriaRelationshipLocation): AriaRelationshipLocation {
  return {
    path: location.path,
    line: location.line,
    ...(location.column === undefined ? {} : { column: location.column }),
  };
}

function normalizeSingleRole(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0 || /[\t\n\f\r ]/.test(trimmed)) return undefined;
  return trimmed;
}

function normalizeExpanded(value: string | undefined): AriaComboboxExpandedState {
  if (value === undefined) return 'unknown';
  switch (value.trim().toLowerCase()) {
    case 'true':
      return 'expanded';
    case 'false':
      return 'collapsed';
    default:
      return 'unknown';
  }
}

function resolveExpectedPopup(value: string | undefined): {
  readonly popupSource: AriaComboboxPopupSource;
  readonly expectedPopup?: AriaComboboxPopupRole;
  readonly disabled: boolean;
} {
  if (value === undefined) {
    return { popupSource: 'implicit', expectedPopup: 'listbox', disabled: false };
  }
  switch (value.trim().toLowerCase()) {
    case 'true':
    case 'menu':
      return { popupSource: 'explicit', expectedPopup: 'menu', disabled: false };
    case 'listbox':
      return { popupSource: 'explicit', expectedPopup: 'listbox', disabled: false };
    case 'tree':
      return { popupSource: 'explicit', expectedPopup: 'tree', disabled: false };
    case 'grid':
      return { popupSource: 'explicit', expectedPopup: 'grid', disabled: false };
    case 'dialog':
      return { popupSource: 'explicit', expectedPopup: 'dialog', disabled: false };
    case 'false':
      return { popupSource: 'explicit', disabled: true };
    default:
      return { popupSource: 'unrecognized', disabled: false };
  }
}

/**
 * Inspects explicitly declared combobox aria-controls relationships in a bounded normalized
 * snapshot. Performs no DOM execution, parsing, or WCAG policy invention. When provenance and
 * mappings are both supplied, observations are mapped through mapAriaRuleEvidence.
 */
export function inspectAriaComboboxPopupRoles(
  input: AriaComboboxPopupInput,
  provenance?: AriaExecutionProvenance,
  mappings?: AriaComboboxPopupMappings,
): AriaComboboxPopupReport {
  if (
    !input ||
    !Array.isArray(input.documents) ||
    input.documents.length > ARIA_RELATIONSHIP_MAX_DOCUMENTS ||
    (provenance === undefined) !== (mappings === undefined)
  )
    throw new Error('invalid normalized input');

  let nodeCount = 0;
  let tokenCount = 0;
  let characters = 0;
  const documentIds = new Set<string>();
  const results: AriaComboboxPopupResult[] = [];
  const observations: AriaComboboxPopupObservation[] = [];

  for (const document of input.documents) {
    if (
      !document ||
      !label(document.id) ||
      typeof document.complete !== 'boolean' ||
      typeof document.dynamicContent !== 'boolean' ||
      !Array.isArray(document.nodes) ||
      documentIds.has(document.id)
    )
      throw new Error('invalid normalized input');
    documentIds.add(document.id);
    nodeCount += document.nodes.length;
    if (nodeCount > ARIA_RELATIONSHIP_MAX_NODES) throw new Error('invalid normalized input');

    const idsByScope = new Map<string, Map<string, AriaComboboxPopupNode[]>>();
    for (const node of document.nodes) {
      if (
        !node ||
        !label(node.treeScope) ||
        !locationIsValid(node.location) ||
        (node.id !== undefined && !label(node.id)) ||
        (node.role !== undefined && !optionalAttr(node.role)) ||
        (node.ariaControls !== undefined && !reference(node.ariaControls)) ||
        (node.ariaExpanded !== undefined && !optionalAttr(node.ariaExpanded)) ||
        (node.ariaHaspopup !== undefined && !optionalAttr(node.ariaHaspopup))
      )
        throw new Error('invalid normalized input');
      characters +=
        document.id.length +
        node.treeScope.length +
        node.location.path.length +
        (node.id?.length ?? 0) +
        (node.role?.length ?? 0) +
        (node.ariaControls?.length ?? 0) +
        (node.ariaExpanded?.length ?? 0) +
        (node.ariaHaspopup?.length ?? 0);
      if (characters > MAX_INPUT_CHARACTERS) throw new Error('invalid normalized input');

      if (node.id !== undefined) {
        const scope = idsByScope.get(node.treeScope) ?? new Map<string, AriaComboboxPopupNode[]>();
        const targets = scope.get(node.id) ?? [];
        targets.push(node);
        scope.set(node.id, targets);
        idsByScope.set(node.treeScope, scope);
      }
    }

    for (const node of document.nodes) {
      if (normalizeSingleRole(node.role) !== 'combobox' || node.ariaControls === undefined) {
        continue;
      }
      const expanded = normalizeExpanded(node.ariaExpanded);
      const { popupSource, expectedPopup, disabled } = resolveExpectedPopup(node.ariaHaspopup);
      const located = copyLocation(node.location);

      for (const token of node.ariaControls.split(/[\t\n\f\r ]+/).filter(Boolean)) {
        if (++tokenCount > ARIA_RELATIONSHIP_MAX_TOKENS || token.length > 512)
          throw new Error('invalid normalized input');

        const matches = idsByScope.get(node.treeScope)?.get(token) ?? [];
        if (matches.length > 1) {
          results.push({
            document: document.id,
            treeScope: node.treeScope,
            attribute: 'aria-controls',
            token,
            location: located,
            expanded,
            popupSource,
            ...(expectedPopup === undefined ? {} : { expectedPopup }),
            targetStatus: 'ambiguous',
            status: 'unavailable',
            reason: 'ambiguous-target',
          });
          continue;
        }

        if (matches.length === 0) {
          const reason: AriaComboboxUnavailableReason =
            expanded === 'collapsed'
              ? 'collapsed-popup-absent'
              : !document.complete || document.dynamicContent
                ? 'incomplete-document'
                : 'target-absent';
          results.push({
            document: document.id,
            treeScope: node.treeScope,
            attribute: 'aria-controls',
            token,
            location: located,
            expanded,
            popupSource,
            ...(expectedPopup === undefined ? {} : { expectedPopup }),
            targetStatus: 'absent',
            status: 'unavailable',
            reason,
          });
          continue;
        }

        const target = matches[0]!;
        const targetLocation = copyLocation(target.location);
        const actualRole = normalizeSingleRole(target.role);

        if (!document.complete || document.dynamicContent) {
          results.push({
            document: document.id,
            treeScope: node.treeScope,
            attribute: 'aria-controls',
            token,
            location: located,
            targetLocation,
            expanded,
            popupSource,
            ...(expectedPopup === undefined ? {} : { expectedPopup }),
            ...(actualRole === undefined ? {} : { actualRole }),
            targetStatus: 'resolved',
            status: 'unavailable',
            reason: 'incomplete-document',
          });
          continue;
        }

        if (expectedPopup === undefined) {
          results.push({
            document: document.id,
            treeScope: node.treeScope,
            attribute: 'aria-controls',
            token,
            location: located,
            targetLocation,
            expanded,
            popupSource,
            ...(actualRole === undefined ? {} : { actualRole }),
            targetStatus: 'resolved',
            status: 'unavailable',
            reason: disabled ? 'popup-disabled' : 'unrecognized-haspopup',
          });
          continue;
        }

        if (actualRole === undefined) {
          results.push({
            document: document.id,
            treeScope: node.treeScope,
            attribute: 'aria-controls',
            token,
            location: located,
            targetLocation,
            expanded,
            popupSource,
            expectedPopup,
            targetStatus: 'resolved',
            status: 'unavailable',
            reason: 'unknown-target-role',
          });
          continue;
        }

        const status: AriaComboboxAgreementStatus =
          actualRole === expectedPopup ? 'match' : 'mismatch';
        results.push({
          document: document.id,
          treeScope: node.treeScope,
          attribute: 'aria-controls',
          token,
          location: located,
          targetLocation,
          expanded,
          popupSource,
          expectedPopup,
          actualRole,
          targetStatus: 'resolved',
          status,
        });
        if (status === 'mismatch') {
          if (observations.length < MAX_OBSERVATIONS) {
            observations.push({ rule: ARIA_COMBOBOX_POPUP_ROLE_RULE, location: located });
          }
        }
      }
    }
  }

  if (provenance !== undefined && mappings !== undefined) {
    const mapped = mapAriaRuleEvidence(provenance, mappings, observations);
    return {
      validatorVersion: ARIA_COMBOBOX_POPUP_ROLE_VERSION,
      results,
      observations,
      mappingVersion: mapped.mappingVersion,
      diagnostics: mapped.diagnostics,
    };
  }

  return {
    validatorVersion: ARIA_COMBOBOX_POPUP_ROLE_VERSION,
    results,
    observations,
    diagnostics: [],
  };
}
