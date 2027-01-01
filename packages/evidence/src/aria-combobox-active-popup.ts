import {
  inspectAriaComboboxPopupRoles,
  type AriaComboboxPopupDocument,
  type AriaComboboxPopupMappings,
  type AriaComboboxPopupNode,
  type AriaComboboxPopupResult,
} from './aria-combobox-popup-role.js';
import {
  ARIA_RELATIONSHIP_MAX_TOKENS,
  type AriaRelationshipLocation,
} from './aria-relationship-targets.js';
import {
  ARIA_RULE_EVIDENCE_MAX_ITEMS,
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaObservation,
  type AriaRuleDiagnostic,
} from './aria-rule-evidence.js';

export const ARIA_COMBOBOX_ACTIVE_POPUP_VERSION = '1.0.0';
export const ARIA_COMBOBOX_ACTIVE_POPUP_RULE = 'aria/combobox-active-popup';

export interface AriaComboboxActivePopupNode extends AriaComboboxPopupNode {
  readonly ariaActiveDescendant?: string;
  /** Caller-resolved immediate owner in this document and tree scope. */
  readonly ownerId?: string | null;
  readonly dynamic?: boolean;
}

interface ActiveDocument extends AriaComboboxPopupDocument {
  readonly nodes: readonly AriaComboboxActivePopupNode[];
}

type OwnershipError =
  'missing-owner' | 'ambiguous-owner' | 'cyclic-ownership' | 'dynamic-ownership';
type UnavailableReason =
  | OwnershipError
  | 'unknown-owner-role'
  | 'ambiguous-combobox'
  | 'not-expanded'
  | 'incomplete-document'
  | 'unavailable-popup'
  | 'unavailable-option';

export interface AriaComboboxActivePopupResult {
  readonly document: string;
  readonly treeScope: string;
  readonly comboboxId?: string;
  readonly location: AriaRelationshipLocation;
  readonly popupId?: string;
  readonly popupLocation?: AriaRelationshipLocation;
  readonly optionId?: string;
  readonly optionLocation?: AriaRelationshipLocation;
  readonly listboxId?: string;
  readonly listboxLocation?: AriaRelationshipLocation;
  readonly status: 'match' | 'mismatch' | 'unavailable';
  readonly reason?: UnavailableReason;
}

type Node = AriaComboboxActivePopupNode;
type Scope = Map<string, Node | null>;
type Ownership = Node | OwnershipError | 'unknown-owner-role' | undefined;

function invalid(): never {
  throw new Error('invalid normalized input');
}

function location({ path, line, column }: AriaRelationshipLocation): AriaRelationshipLocation {
  return { path, line, ...(column === undefined ? {} : { column }) };
}

function tokens(value: string | undefined): string[] {
  if (value === undefined) return [];
  if (typeof value !== 'string' || value.length > 100_000) invalid();
  const ids = value.split(/[\t\n\f\r ]+/).filter(Boolean);
  for (const id of ids) {
    if (id.length > 512) invalid();
    for (let i = 0; i < id.length; i++) {
      const code = id.charCodeAt(i);
      if (code < 32 || code === 127) invalid();
    }
  }
  return ids;
}

const role = (node: Node) => node.role?.trim().toLowerCase();

/**
 * Walk the supplied parent links iteratively. Check even above the nearest
 * listbox for cycles, then propagate membership only through groups. Cache
 * each suffix, including failed walks, for options sharing a deep chain.
 */
function listboxFor(
  id: string | null | undefined,
  scope: Scope,
  cache: Map<Node, Ownership>,
): Ownership {
  const path = new Set<Node>();
  let result: Ownership;
  while (id !== null && id !== undefined) {
    const owner = scope.get(id);
    if (!owner) {
      result = owner === null ? 'ambiguous-owner' : 'missing-owner';
      break;
    }
    if (owner.dynamic) {
      result = 'dynamic-ownership';
      break;
    }
    if (path.has(owner)) {
      result = 'cyclic-ownership';
      break;
    }
    if (cache.has(owner)) {
      result = cache.get(owner);
      break;
    }
    path.add(owner);
    id = owner.ownerId;
  }

  for (const owner of [...path].reverse()) {
    if (typeof result !== 'string' || result === 'unknown-owner-role') {
      if (role(owner) === 'listbox') result = owner;
      else if (role(owner) !== 'group') result = 'unknown-owner-role';
    }
    cache.set(owner, result);
  }
  return result;
}

function compare(
  document: ActiveDocument,
  combo: Node,
  popup: AriaComboboxPopupResult | undefined,
  optionId: string | undefined,
  scope: Scope,
  cache: Map<Node, Ownership>,
): AriaComboboxActivePopupResult {
  const option = optionId === undefined ? undefined : scope.get(optionId);
  const base = {
    document: document.id,
    treeScope: combo.treeScope,
    location: location(combo.location),
    ...(combo.id === undefined ? {} : { comboboxId: combo.id }),
    ...(popup && { popupId: popup.token }),
    ...(popup?.targetLocation && { popupLocation: popup.targetLocation }),
    ...(optionId !== undefined && { optionId }),
    ...(option && { optionLocation: location(option.location) }),
  };
  const unavailable = (reason: UnavailableReason) => ({
    ...base,
    status: 'unavailable' as const,
    reason,
  });
  if (!document.complete || document.dynamicContent) return unavailable('incomplete-document');
  if (!combo.id || scope.get(combo.id) !== combo) return unavailable('ambiguous-combobox');
  if (!popup) return unavailable('unavailable-popup');
  if (popup.expanded !== 'expanded') return unavailable('not-expanded');
  if (popup.status !== 'match' || popup.expectedPopup !== 'listbox')
    return unavailable('unavailable-popup');
  if (!option || role(option) !== 'option') return unavailable('unavailable-option');
  if (combo.dynamic || option.dynamic) return unavailable('dynamic-ownership');

  const controlled = listboxFor(popup.token, scope, cache);
  if (typeof controlled === 'string') return unavailable(controlled);
  const listbox = listboxFor(option.ownerId, scope, cache);
  if (typeof listbox === 'string') return unavailable(listbox);
  if (!listbox || !controlled) return unavailable('missing-owner');
  return {
    ...base,
    listboxId: listbox.id!,
    listboxLocation: location(listbox.location),
    status: listbox === controlled ? 'match' : 'mismatch',
  };
}

/** Inspects a normalized snapshot only. The caller authenticates all inputs and mappings. */
export function inspectAriaComboboxActivePopup(
  input: { readonly documents: readonly ActiveDocument[] },
  provenance?: AriaExecutionProvenance,
  mappings?: AriaComboboxPopupMappings,
): {
  readonly validatorVersion: typeof ARIA_COMBOBOX_ACTIVE_POPUP_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly results: readonly AriaComboboxActivePopupResult[];
  readonly observations: readonly AriaObservation[];
  readonly mappingVersion?: string;
  readonly diagnostics: readonly AriaRuleDiagnostic[];
} {
  if ((provenance === undefined) !== (mappings === undefined)) invalid();
  // Validates the common snapshot and emits one result per combobox controls
  // token in document/node order. Locations alone need not identify a node.
  const popups = inspectAriaComboboxPopupRoles(input).results;
  let popupIndex = 0;
  let characters = 0;
  let references = 0;
  const results: AriaComboboxActivePopupResult[] = [];
  const observations: AriaObservation[] = [];
  for (const document of input.documents) {
    const scopes = new Map<string, Scope>();
    const cache = new Map<Node, Ownership>();
    const candidates: {
      combo: Node;
      popup: AriaComboboxPopupResult | undefined;
      optionId: string | undefined;
    }[] = [];
    characters += document.id.length;
    for (const node of document.nodes) {
      const controls = tokens(node.ariaControls);
      const active = tokens(node.ariaActiveDescendant);
      if (node.dynamic !== undefined && typeof node.dynamic !== 'boolean') invalid();
      if (
        node.ownerId !== undefined &&
        node.ownerId !== null &&
        (tokens(node.ownerId).length !== 1 || /[\t\n\f\r ]/.test(node.ownerId))
      )
        invalid();
      references += controls.length + active.length + (node.ownerId ? 1 : 0);
      characters +=
        node.treeScope.length +
        node.location.path.length +
        (node.id?.length ?? 0) +
        (node.role?.length ?? 0) +
        (node.ariaControls?.length ?? 0) +
        (node.ariaExpanded?.length ?? 0) +
        (node.ariaHaspopup?.length ?? 0) +
        (node.ariaActiveDescendant?.length ?? 0) +
        (node.ownerId?.length ?? 0);
      if (references > ARIA_RELATIONSHIP_MAX_TOKENS || characters > 1_000_000) invalid();
      const scope = scopes.get(node.treeScope) ?? new Map<string, Node | null>();
      scopes.set(node.treeScope, scope);
      if (node.id !== undefined) scope.set(node.id, scope.has(node.id) ? null : node);
      if (role(node) !== 'combobox') continue;
      candidates.push({
        combo: node,
        popup: controls.length === 1 ? popups[popupIndex] : undefined,
        optionId: active.length === 1 ? active[0] : undefined,
      });
      popupIndex += controls.length;
    }
    for (const { combo, popup, optionId } of candidates) {
      const result = compare(document, combo, popup, optionId, scopes.get(combo.treeScope)!, cache);
      results.push(result);
      if (result.status === 'mismatch' && observations.length < ARIA_RULE_EVIDENCE_MAX_ITEMS)
        observations.push({ rule: ARIA_COMBOBOX_ACTIVE_POPUP_RULE, location: result.location });
    }
  }
  const mapped =
    provenance !== undefined && mappings !== undefined
      ? mapAriaRuleEvidence(provenance, mappings, observations)
      : undefined;
  return {
    validatorVersion: ARIA_COMBOBOX_ACTIVE_POPUP_VERSION,
    evidenceCeiling: 'static_tool',
    results,
    observations,
    ...(mapped && { mappingVersion: mapped.mappingVersion }),
    diagnostics: mapped?.diagnostics ?? [],
  };
}
