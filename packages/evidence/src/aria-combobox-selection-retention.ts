import {
  ARIA_RELATIONSHIP_MAX_DOCUMENTS,
  ARIA_RELATIONSHIP_MAX_NODES,
  type AriaRelationshipLocation,
} from './aria-relationship-targets.js';
import {
  ARIA_RULE_EVIDENCE_MAX_ITEMS,
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaRuleDiagnostic,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';
import { repositoryRelativePath } from './changed-lines.js';

/** Bounded offline comparison for retained single-select combobox selection state. */
export const ARIA_COMBOBOX_SELECTION_RETENTION_VERSION = '1.0.0';
export const ARIA_COMBOBOX_SELECTION_RETENTION_RULE = 'aria/combobox-selection-retention';
export const ARIA_COMBOBOX_SELECTION_RETENTION_MAX_DOCUMENTS = ARIA_RELATIONSHIP_MAX_DOCUMENTS;
export const ARIA_COMBOBOX_SELECTION_RETENTION_MAX_NODES = ARIA_RELATIONSHIP_MAX_NODES;
export const ARIA_COMBOBOX_SELECTION_RETENTION_MAX_COMBOBOXES = 2_000;
export const ARIA_COMBOBOX_SELECTION_RETENTION_MAX_CHARACTERS = 1_000_000;
export const ARIA_COMBOBOX_SELECTION_RETENTION_MAX_OBSERVATIONS = ARIA_RULE_EVIDENCE_MAX_ITEMS;

export type AriaComboboxSelectionMode = 'single' | 'multi' | 'unknown';
export type AriaComboboxFocusContract = 'selection_follows_focus' | 'manual' | 'unknown';
export type AriaComboboxOptionSelected = 'true' | 'false' | 'unknown';

export interface AriaComboboxSelectionNode {
  readonly location: AriaRelationshipLocation;
  readonly treeScope: string;
  readonly id?: string;
  readonly role?: string;
  readonly ariaControls?: string;
  readonly ariaActiveDescendant?: string;
  readonly ariaSelected?: AriaComboboxOptionSelected;
  readonly ariaMultiSelectable?: 'true' | 'false';
  /** Caller-resolved owning listbox ID for option nodes. */
  readonly ownerListboxId?: string;
  /** Caller-declared focus/selection contract for a combobox control. */
  readonly selectionContract?: AriaComboboxFocusContract;
  /** Caller-declared selection cardinality for a combobox or listbox. */
  readonly selectionMode?: AriaComboboxSelectionMode;
}

export interface AriaComboboxSelectionDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaComboboxSelectionNode[];
}

export interface AriaComboboxSelectionSnapshot {
  readonly documents: readonly AriaComboboxSelectionDocument[];
}

export interface AriaComboboxSelectionRetentionInput {
  readonly before: AriaComboboxSelectionSnapshot;
  readonly after: AriaComboboxSelectionSnapshot;
}

export interface AriaComboboxSelectionRetentionMappings {
  readonly version: string;
  readonly rules: readonly AriaRuleMapping[];
}

export type AriaComboboxSelectionRetentionStatus =
  | 'synchronized'
  | 'newly_divergent'
  | 'existing_divergence'
  | 'resolved'
  | 'skipped'
  | 'unavailable';

export type AriaComboboxSelectionDivergenceKind = 'lost_selection' | 'stale_selection';

export type AriaComboboxSelectionUnavailableReason =
  | 'missing_focus_contract'
  | 'missing_before_state'
  | 'incomplete_or_dynamic'
  | 'missing_listbox'
  | 'non_listbox_target'
  | 'unstable_listbox_identity'
  | 'not_single_select'
  | 'ambiguous_ownership'
  | 'missing_active_descendant'
  | 'unknown_selection_state'
  | 'ambiguous_selection'
  | 'unstable_option_identity';

export interface AriaComboboxSelectionRetentionResult {
  readonly document: string;
  readonly treeScope: string;
  readonly controlId: string;
  readonly listboxId?: string;
  readonly location: AriaRelationshipLocation;
  readonly activeLocation?: AriaRelationshipLocation;
  readonly selectedLocation?: AriaRelationshipLocation;
  readonly beforeActiveId?: string;
  readonly beforeSelectedId?: string;
  readonly afterActiveId?: string;
  readonly afterSelectedId?: string;
  readonly status: AriaComboboxSelectionRetentionStatus;
  readonly divergenceKind?: AriaComboboxSelectionDivergenceKind;
  readonly reason?: AriaComboboxSelectionUnavailableReason;
}

export interface AriaComboboxSelectionRetentionObservation {
  readonly rule: typeof ARIA_COMBOBOX_SELECTION_RETENTION_RULE;
  readonly location: AriaRelationshipLocation;
}

export interface AriaComboboxSelectionRetentionReport {
  readonly validatorVersion: typeof ARIA_COMBOBOX_SELECTION_RETENTION_VERSION;
  readonly results: readonly AriaComboboxSelectionRetentionResult[];
  readonly observations: readonly AriaComboboxSelectionRetentionObservation[];
  readonly observationsTruncated: boolean;
  readonly mappingVersion?: string;
  readonly diagnostics: readonly AriaRuleDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

interface IndexedNode extends AriaComboboxSelectionNode {
  readonly normalizedRole?: string;
}

interface IndexedControl {
  readonly documentId: string;
  readonly treeScope: string;
  readonly controlId: string;
  readonly document: AriaComboboxSelectionDocument;
  readonly node: IndexedNode;
  readonly idsByScope: Map<string, IndexedNode[]>;
  readonly optionsByListbox: Map<string, IndexedNode[]>;
}

type EvaluatedControl =
  | {
      readonly ok: true;
      readonly listboxId: string;
      readonly location: AriaRelationshipLocation;
      readonly activeId: string;
      readonly activeLocation: AriaRelationshipLocation;
      readonly selectedId?: string;
      readonly selectedLocation?: AriaRelationshipLocation;
      readonly optionIds: Set<string>;
    }
  | {
      readonly ok: false;
      readonly status: 'skipped' | 'unavailable';
      readonly reason: AriaComboboxSelectionUnavailableReason;
      readonly location: AriaRelationshipLocation;
      readonly listboxId?: string;
    };

function invalid(): never {
  throw new Error('invalid normalized input');
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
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

function optionalLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && !hasControlCharacter(value);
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

function singleToken(value: string | undefined): string | undefined | null {
  if (value === undefined) return undefined;
  const tokens = value.split(/[\t\n\f\r ]+/).filter(Boolean);
  if (tokens.length === 0) return undefined;
  if (tokens.length > 1) return null;
  return tokens[0];
}

function controlKey(documentId: string, treeScope: string, controlId: string): string {
  return JSON.stringify([documentId, treeScope, controlId]);
}

function isSelectionContract(value: unknown): value is AriaComboboxFocusContract {
  return value === 'selection_follows_focus' || value === 'manual' || value === 'unknown';
}

function isSelectionMode(value: unknown): value is AriaComboboxSelectionMode {
  return value === 'single' || value === 'multi' || value === 'unknown';
}

function isOptionSelected(value: unknown): value is AriaComboboxOptionSelected {
  return value === 'true' || value === 'false' || value === 'unknown';
}

function indexSnapshot(
  snapshot: AriaComboboxSelectionSnapshot,
  counters: { nodes: number; characters: number },
): Map<string, IndexedControl> {
  if (
    !snapshot ||
    !Array.isArray(snapshot.documents) ||
    snapshot.documents.length > ARIA_COMBOBOX_SELECTION_RETENTION_MAX_DOCUMENTS
  )
    invalid();

  const documentIds = new Set<string>();
  const controls = new Map<string, IndexedControl>();
  let comboboxes = 0;

  for (let d = 0; d < snapshot.documents.length; d++) {
    if (!Object.hasOwn(snapshot.documents, d)) invalid();
    const document = snapshot.documents[d];
    if (
      !document ||
      !label(document.id) ||
      typeof document.complete !== 'boolean' ||
      typeof document.dynamicContent !== 'boolean' ||
      !Array.isArray(document.nodes) ||
      documentIds.has(document.id)
    )
      invalid();
    documentIds.add(document.id);
    counters.characters += document.id.length;
    counters.nodes += document.nodes.length;
    if (
      counters.nodes > ARIA_COMBOBOX_SELECTION_RETENTION_MAX_NODES ||
      counters.characters > ARIA_COMBOBOX_SELECTION_RETENTION_MAX_CHARACTERS
    )
      invalid();

    const idsByScope = new Map<string, Map<string, IndexedNode[]>>();
    const optionsByScopeListbox = new Map<string, Map<string, IndexedNode[]>>();
    const scopeControls: IndexedNode[] = [];

    for (let n = 0; n < document.nodes.length; n++) {
      if (!Object.hasOwn(document.nodes, n)) invalid();
      const raw = document.nodes[n];
      if (
        !raw ||
        !label(raw.treeScope) ||
        !locationIsValid(raw.location) ||
        (raw.id !== undefined && !label(raw.id)) ||
        (raw.role !== undefined && !optionalLabel(raw.role)) ||
        (raw.ariaControls !== undefined && !optionalLabel(raw.ariaControls)) ||
        (raw.ariaActiveDescendant !== undefined && !optionalLabel(raw.ariaActiveDescendant)) ||
        (raw.ariaSelected !== undefined && !isOptionSelected(raw.ariaSelected)) ||
        (raw.ariaMultiSelectable !== undefined &&
          raw.ariaMultiSelectable !== 'true' &&
          raw.ariaMultiSelectable !== 'false') ||
        (raw.ownerListboxId !== undefined && !label(raw.ownerListboxId)) ||
        (raw.selectionContract !== undefined && !isSelectionContract(raw.selectionContract)) ||
        (raw.selectionMode !== undefined && !isSelectionMode(raw.selectionMode))
      )
        invalid();

      counters.characters +=
        raw.treeScope.length +
        raw.location.path.length +
        (raw.id?.length ?? 0) +
        (raw.role?.length ?? 0) +
        (raw.ariaControls?.length ?? 0) +
        (raw.ariaActiveDescendant?.length ?? 0) +
        (raw.ownerListboxId?.length ?? 0);
      if (counters.characters > ARIA_COMBOBOX_SELECTION_RETENTION_MAX_CHARACTERS) invalid();

      const normalizedRole = normalizeSingleRole(raw.role);
      const indexed: IndexedNode = {
        ...raw,
        location: copyLocation(raw.location),
        ...(normalizedRole === undefined ? {} : { normalizedRole }),
      };

      if (indexed.id !== undefined) {
        const scopeMap = idsByScope.get(indexed.treeScope) ?? new Map<string, IndexedNode[]>();
        const list = scopeMap.get(indexed.id) ?? [];
        list.push(indexed);
        scopeMap.set(indexed.id, list);
        idsByScope.set(indexed.treeScope, scopeMap);
      }

      if (indexed.normalizedRole === 'option' && indexed.ownerListboxId !== undefined) {
        const scopeOptions =
          optionsByScopeListbox.get(indexed.treeScope) ?? new Map<string, IndexedNode[]>();
        const list = scopeOptions.get(indexed.ownerListboxId) ?? [];
        list.push(indexed);
        scopeOptions.set(indexed.ownerListboxId, list);
        optionsByScopeListbox.set(indexed.treeScope, scopeOptions);
      }

      if (indexed.normalizedRole === 'combobox') {
        scopeControls.push(indexed);
      }
    }

    for (const node of scopeControls) {
      if (node.id === undefined) continue;
      comboboxes += 1;
      if (comboboxes > ARIA_COMBOBOX_SELECTION_RETENTION_MAX_COMBOBOXES) invalid();
      const key = controlKey(document.id, node.treeScope, node.id);
      if (controls.has(key)) invalid();
      controls.set(key, {
        documentId: document.id,
        treeScope: node.treeScope,
        controlId: node.id,
        document,
        node,
        idsByScope: idsByScope.get(node.treeScope) ?? new Map<string, IndexedNode[]>(),
        optionsByListbox:
          optionsByScopeListbox.get(node.treeScope) ?? new Map<string, IndexedNode[]>(),
      });
    }
  }

  return controls;
}

function evaluateControl(control: IndexedControl): EvaluatedControl {
  const location = control.node.location;

  if (control.node.selectionContract !== 'selection_follows_focus') {
    return { ok: false, status: 'skipped', reason: 'missing_focus_contract', location };
  }

  if (!control.document.complete || control.document.dynamicContent) {
    return { ok: false, status: 'unavailable', reason: 'incomplete_or_dynamic', location };
  }

  const controlsToken = singleToken(control.node.ariaControls);
  if (controlsToken === undefined) {
    return { ok: false, status: 'unavailable', reason: 'missing_listbox', location };
  }
  if (controlsToken === null) {
    return { ok: false, status: 'unavailable', reason: 'ambiguous_ownership', location };
  }

  const listboxMatches = control.idsByScope.get(controlsToken) ?? [];
  if (listboxMatches.length === 0) {
    return { ok: false, status: 'unavailable', reason: 'missing_listbox', location };
  }
  if (listboxMatches.length > 1) {
    return { ok: false, status: 'unavailable', reason: 'ambiguous_ownership', location };
  }

  const listbox = listboxMatches[0]!;
  if (listbox.normalizedRole !== 'listbox') {
    return { ok: false, status: 'unavailable', reason: 'non_listbox_target', location };
  }

  if (
    control.node.selectionMode === 'multi' ||
    listbox.selectionMode === 'multi' ||
    listbox.ariaMultiSelectable === 'true'
  ) {
    return {
      ok: false,
      status: 'skipped',
      reason: 'not_single_select',
      location,
      listboxId: controlsToken,
    };
  }

  const ownedOptions = control.optionsByListbox.get(controlsToken) ?? [];
  const optionIds = new Set<string>();
  const selectedOptions: IndexedNode[] = [];

  for (const option of ownedOptions) {
    if (option.id === undefined) {
      return {
        ok: false,
        status: 'unavailable',
        reason: 'ambiguous_ownership',
        location,
        listboxId: controlsToken,
      };
    }
    const idMatches = control.idsByScope.get(option.id) ?? [];
    if (idMatches.length > 1 || optionIds.has(option.id)) {
      return {
        ok: false,
        status: 'unavailable',
        reason: 'ambiguous_ownership',
        location,
        listboxId: controlsToken,
      };
    }
    optionIds.add(option.id);
    if (option.ariaSelected === 'unknown') {
      return {
        ok: false,
        status: 'unavailable',
        reason: 'unknown_selection_state',
        location,
        listboxId: controlsToken,
      };
    }
    if (option.ariaSelected === 'true') {
      selectedOptions.push(option);
    }
  }

  if (selectedOptions.length > 1) {
    return {
      ok: false,
      status: 'unavailable',
      reason: 'ambiguous_selection',
      location,
      listboxId: controlsToken,
    };
  }

  const activeToken = singleToken(control.node.ariaActiveDescendant);
  if (activeToken === undefined) {
    return {
      ok: false,
      status: 'unavailable',
      reason: 'missing_active_descendant',
      location,
      listboxId: controlsToken,
    };
  }
  if (activeToken === null) {
    return {
      ok: false,
      status: 'unavailable',
      reason: 'ambiguous_ownership',
      location,
      listboxId: controlsToken,
    };
  }

  const activeMatches = control.idsByScope.get(activeToken) ?? [];
  if (activeMatches.length !== 1) {
    return {
      ok: false,
      status: 'unavailable',
      reason: 'ambiguous_ownership',
      location,
      listboxId: controlsToken,
    };
  }

  const activeOption = activeMatches[0]!;
  if (activeOption.normalizedRole !== 'option' || activeOption.ownerListboxId !== controlsToken) {
    return {
      ok: false,
      status: 'unavailable',
      reason: 'ambiguous_ownership',
      location,
      listboxId: controlsToken,
    };
  }

  const selectedOption = selectedOptions[0];
  return {
    ok: true,
    listboxId: controlsToken,
    location,
    activeId: activeToken,
    activeLocation: activeOption.location,
    ...(selectedOption?.id === undefined ? {} : { selectedId: selectedOption.id }),
    ...(selectedOption === undefined ? {} : { selectedLocation: selectedOption.location }),
    optionIds,
  };
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareLocations(left: AriaRelationshipLocation, right: AriaRelationshipLocation): number {
  return (
    compareStrings(left.path, right.path) ||
    left.line - right.line ||
    (left.column ?? 0) - (right.column ?? 0)
  );
}

/**
 * Compares retained single-select combobox snapshots across a popup rerender.
 * Requires a caller-declared selection-follows-focus contract, resolved listbox ownership,
 * and stable document, treeScope, control, and option identities. Runs no browser or DOM.
 */
export function compareAriaComboboxSelectionRetention(
  input: AriaComboboxSelectionRetentionInput,
  provenance?: AriaExecutionProvenance,
  mappings?: AriaComboboxSelectionRetentionMappings,
): AriaComboboxSelectionRetentionReport {
  if (
    !input ||
    typeof input !== 'object' ||
    (provenance === undefined) !== (mappings === undefined)
  )
    invalid();

  const counters = { nodes: 0, characters: 0 };
  const beforeControls = indexSnapshot(input.before, counters);
  const afterControls = indexSnapshot(input.after, counters);

  const results: AriaComboboxSelectionRetentionResult[] = [];
  const observations: AriaComboboxSelectionRetentionObservation[] = [];

  for (const [key, afterControl] of afterControls) {
    const base = {
      document: afterControl.documentId,
      treeScope: afterControl.treeScope,
      controlId: afterControl.controlId,
      location: afterControl.node.location,
    };

    const afterEval = evaluateControl(afterControl);
    if (!afterEval.ok) {
      results.push({
        ...base,
        ...(afterEval.listboxId === undefined ? {} : { listboxId: afterEval.listboxId }),
        status: afterEval.status,
        reason: afterEval.reason,
      });
      continue;
    }

    const beforeControl = beforeControls.get(key);
    if (!beforeControl) {
      results.push({
        ...base,
        listboxId: afterEval.listboxId,
        status: 'unavailable',
        reason: 'missing_before_state',
      });
      continue;
    }

    const beforeEval = evaluateControl(beforeControl);
    if (!beforeEval.ok) {
      results.push({
        ...base,
        listboxId: afterEval.listboxId,
        status: beforeEval.status,
        reason: beforeEval.reason,
      });
      continue;
    }

    if (beforeEval.listboxId !== afterEval.listboxId) {
      results.push({
        ...base,
        listboxId: afterEval.listboxId,
        status: 'unavailable',
        reason: 'unstable_listbox_identity',
      });
      continue;
    }

    if (!beforeEval.optionIds.has(afterEval.activeId)) {
      results.push({
        ...base,
        listboxId: afterEval.listboxId,
        status: 'unavailable',
        reason: 'unstable_option_identity',
      });
      continue;
    }

    const pairBase = {
      ...base,
      listboxId: afterEval.listboxId,
      activeLocation: afterEval.activeLocation,
      ...(afterEval.selectedLocation === undefined
        ? {}
        : { selectedLocation: afterEval.selectedLocation }),
      beforeActiveId: beforeEval.activeId,
      ...(beforeEval.selectedId === undefined ? {} : { beforeSelectedId: beforeEval.selectedId }),
      afterActiveId: afterEval.activeId,
      ...(afterEval.selectedId === undefined ? {} : { afterSelectedId: afterEval.selectedId }),
    };

    const beforeDivergent = beforeEval.selectedId !== beforeEval.activeId;
    const afterDivergent = afterEval.selectedId !== afterEval.activeId;

    if (!afterDivergent) {
      results.push({
        ...pairBase,
        status: beforeDivergent ? 'resolved' : 'synchronized',
      });
      continue;
    }

    const divergenceKind: AriaComboboxSelectionDivergenceKind =
      afterEval.selectedId === undefined ? 'lost_selection' : 'stale_selection';

    if (
      beforeDivergent &&
      beforeEval.activeId === afterEval.activeId &&
      beforeEval.selectedId === afterEval.selectedId
    ) {
      results.push({
        ...pairBase,
        status: 'existing_divergence',
        divergenceKind,
      });
      continue;
    }

    results.push({
      ...pairBase,
      status: 'newly_divergent',
      divergenceKind,
    });
    observations.push({
      rule: ARIA_COMBOBOX_SELECTION_RETENTION_RULE,
      location: afterEval.location,
    });
  }

  results.sort(
    (left, right) =>
      compareStrings(left.document, right.document) ||
      compareStrings(left.treeScope, right.treeScope) ||
      compareStrings(left.controlId, right.controlId) ||
      compareLocations(left.location, right.location),
  );
  observations.sort(
    (left, right) =>
      compareLocations(left.location, right.location) || compareStrings(left.rule, right.rule),
  );

  const observationsTruncated =
    observations.length > ARIA_COMBOBOX_SELECTION_RETENTION_MAX_OBSERVATIONS;
  const boundedObservations = observationsTruncated
    ? observations.slice(0, ARIA_COMBOBOX_SELECTION_RETENTION_MAX_OBSERVATIONS)
    : observations;

  if (provenance !== undefined && mappings !== undefined) {
    const mapped = mapAriaRuleEvidence(provenance, mappings, boundedObservations);
    return {
      validatorVersion: ARIA_COMBOBOX_SELECTION_RETENTION_VERSION,
      results,
      observations: boundedObservations,
      observationsTruncated,
      mappingVersion: mapped.mappingVersion,
      diagnostics: mapped.diagnostics,
      evidenceCeiling: 'static_tool',
    };
  }

  return {
    validatorVersion: ARIA_COMBOBOX_SELECTION_RETENTION_VERSION,
    results,
    observations: boundedObservations,
    observationsTruncated,
    diagnostics: [],
    evidenceCeiling: 'static_tool',
  };
}
