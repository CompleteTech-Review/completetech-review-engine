import { repositoryRelativePath } from './changed-lines.js';

export const ARIA_TAB_STOP_SELECTION_FIT_VERSION = '1.0.0';
const MAX_DOCUMENTS = 200;
const MAX_TABLISTS = 2_000;
const MAX_TABS = 20_000;
const MAX_CHARACTERS = 1_000_000;

export interface AriaTabStopLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaTabStopTab {
  readonly id: string;
  readonly tablistId: string;
  readonly role: string;
  readonly selected: 'true' | 'false' | 'unknown';
  readonly enabled: 'true' | 'false' | 'unknown';
  readonly focusability: 'focusable' | 'nonfocusable' | 'unknown';
  /** Zero-based position among sequentially focusable items; null means no evidence. */
  readonly sequentialFocusOrder: number | null;
  readonly location: AriaTabStopLocation;
}
export interface AriaTabStopTablist {
  readonly id: string;
  readonly role: string;
  readonly activation: 'automatic' | 'manual' | 'unknown';
  readonly settled: boolean;
  readonly membershipComplete: boolean;
  readonly tabs: readonly AriaTabStopTab[];
  readonly location: AriaTabStopLocation;
}
export interface AriaTabStopDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly tablists: readonly AriaTabStopTablist[];
}
export interface AriaTabStopSelectionFitInput {
  readonly mapping: { readonly version: string; readonly disagreement: readonly string[] };
  readonly documents: readonly AriaTabStopDocument[];
}
export type AriaTabStopSelectionFitResult = {
  readonly document: string;
  readonly tablist: string;
  readonly status: 'matching' | 'disagreement' | 'unknown';
  readonly reason?:
    | 'manual_activation'
    | 'transient_state'
    | 'incomplete_membership'
    | 'ambiguous_selection'
    | 'unresolved_state'
    | 'missing_focus_evidence';
  readonly selectedTab?: string;
  readonly focusedTab?: string;
  readonly selectedLocation?: AriaTabStopLocation;
  readonly focusedLocation?: AriaTabStopLocation;
};
export interface AriaTabStopSelectionFitObservation {
  readonly code: 'tab_selection_focus_order_disagreement';
  readonly document: string;
  readonly tablist: string;
  readonly selectedTab: string;
  readonly focusedTab: string;
  readonly selectedLocation: AriaTabStopLocation;
  readonly focusedLocation: AriaTabStopLocation;
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

const label = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
};
function validLocation(location: AriaTabStopLocation): boolean {
  if (
    !location ||
    typeof location.path !== 'string' ||
    location.path.length > 512 ||
    !Number.isSafeInteger(location.line) ||
    location.line < 1 ||
    (location.column !== undefined &&
      (!Number.isSafeInteger(location.column) || location.column < 1))
  )
    return false;
  try {
    repositoryRelativePath(location.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}
function invalid(): never {
  throw new Error('invalid normalized input');
}

/** Checks only caller-resolved tab ownership, state and sequential focus evidence. */
export function inspectAriaTabStopSelectionFit(input: AriaTabStopSelectionFitInput): {
  readonly validatorVersion: typeof ARIA_TAB_STOP_SELECTION_FIT_VERSION;
  readonly mappingVersion: string;
  readonly results: readonly AriaTabStopSelectionFitResult[];
  readonly observations: readonly AriaTabStopSelectionFitObservation[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (
    !input ||
    !input.mapping ||
    typeof input.mapping.version !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(input.mapping.version) ||
    !Array.isArray(input.mapping.disagreement) ||
    input.mapping.disagreement.length > 20 ||
    input.mapping.disagreement.some(
      (x) => typeof x !== 'string' || !/^\d+\.\d+\.\d+$/.test(x) || x.length > 128,
    ) ||
    new Set(input.mapping.disagreement).size !== input.mapping.disagreement.length ||
    !Array.isArray(input.documents) ||
    input.documents.length > MAX_DOCUMENTS
  )
    invalid();
  let chars =
    input.mapping.version.length + input.mapping.disagreement.reduce((n, x) => n + x.length, 0);
  let tablistCount = 0;
  let tabCount = 0;
  const documents = new Set<string>();
  const results: AriaTabStopSelectionFitResult[] = [];
  const observations: AriaTabStopSelectionFitObservation[] = [];
  for (const doc of input.documents) {
    if (
      !doc ||
      !label(doc.id) ||
      documents.has(doc.id) ||
      typeof doc.complete !== 'boolean' ||
      !Array.isArray(doc.tablists)
    )
      invalid();
    documents.add(doc.id);
    chars += doc.id.length;
    if (chars > MAX_CHARACTERS) invalid();
    tablistCount += doc.tablists.length;
    if (tablistCount > MAX_TABLISTS) invalid();
    const listIds = new Set<string>();
    for (const list of doc.tablists) {
      if (
        !list ||
        !label(list.id) ||
        listIds.has(list.id) ||
        !label(list.role) ||
        !['automatic', 'manual', 'unknown'].includes(list.activation) ||
        typeof list.settled !== 'boolean' ||
        typeof list.membershipComplete !== 'boolean' ||
        !Array.isArray(list.tabs) ||
        !validLocation(list.location)
      )
        invalid();
      listIds.add(list.id);
      chars += list.id.length + list.role.length + list.location.path.length;
      tabCount += list.tabs.length;
      if (chars > MAX_CHARACTERS || tabCount > MAX_TABS) invalid();
      const ids = new Set<string>();
      const tabs: readonly AriaTabStopTab[] = list.tabs;
      for (const tab of tabs) {
        if (
          !tab ||
          !label(tab.id) ||
          ids.has(tab.id) ||
          tab.tablistId !== list.id ||
          !label(tab.role) ||
          !['true', 'false', 'unknown'].includes(tab.selected) ||
          !['true', 'false', 'unknown'].includes(tab.enabled) ||
          !['focusable', 'nonfocusable', 'unknown'].includes(tab.focusability) ||
          (tab.sequentialFocusOrder !== null &&
            (!Number.isSafeInteger(tab.sequentialFocusOrder) || tab.sequentialFocusOrder < 0)) ||
          !validLocation(tab.location)
        )
          invalid();
        ids.add(tab.id);
        chars += tab.id.length + tab.tablistId.length + tab.role.length + tab.location.path.length;
        if (chars > MAX_CHARACTERS) invalid();
      }
      const base = { document: doc.id, tablist: list.id };
      const unknown = (reason: NonNullable<AriaTabStopSelectionFitResult['reason']>) =>
        results.push({ ...base, status: 'unknown', reason });
      if (list.role !== 'tablist' || list.activation === 'manual') {
        if (list.activation === 'manual') unknown('manual_activation');
        continue;
      }
      if (list.activation === 'unknown') {
        unknown('unresolved_state');
        continue;
      }
      if (!doc.complete || !list.settled) {
        unknown('transient_state');
        continue;
      }
      if (!list.membershipComplete) {
        unknown('incomplete_membership');
        continue;
      }
      if (
        tabs.some(
          (tab) =>
            tab.role !== 'tab' ||
            tab.enabled === 'unknown' ||
            tab.selected === 'unknown' ||
            tab.focusability === 'unknown',
        )
      ) {
        unknown('unresolved_state');
        continue;
      }
      const selected = tabs.filter((tab) => tab.selected === 'true');
      if (selected.length !== 1) {
        unknown('ambiguous_selection');
        continue;
      }
      const candidates = tabs.filter(
        (tab) => tab.enabled === 'true' && tab.focusability === 'focusable',
      );
      if (candidates.some((tab) => tab.sequentialFocusOrder === null)) {
        unknown('missing_focus_evidence');
        continue;
      }
      const ordered = candidates
        .slice()
        .sort((a, b) => a.sequentialFocusOrder! - b.sequentialFocusOrder!);
      if (ordered.length === 0 || ordered.some((tab, i) => tab.sequentialFocusOrder !== i)) {
        unknown('missing_focus_evidence');
        continue;
      }
      if (new Set(ordered.map((tab) => tab.sequentialFocusOrder)).size !== ordered.length) {
        unknown('missing_focus_evidence');
        continue;
      }
      const focused = ordered[0]!;
      if (selected[0]!.enabled !== 'true' || selected[0]!.focusability !== 'focusable') {
        unknown('unresolved_state');
        continue;
      }
      if (selected[0]!.id === focused.id)
        results.push({
          ...base,
          status: 'matching',
          selectedTab: selected[0]!.id,
          focusedTab: focused.id,
        });
      else {
        results.push({
          ...base,
          status: 'disagreement',
          selectedTab: selected[0]!.id,
          focusedTab: focused.id,
          selectedLocation: selected[0]!.location,
          focusedLocation: focused.location,
        });
        observations.push({
          code: 'tab_selection_focus_order_disagreement',
          ...base,
          selectedTab: selected[0]!.id,
          focusedTab: focused.id,
          selectedLocation: selected[0]!.location,
          focusedLocation: focused.location,
          wcag: input.mapping.disagreement.slice(),
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
      }
    }
  }
  const compare = (
    a: { document: string; tablist: string },
    b: { document: string; tablist: string },
  ) =>
    a.document < b.document
      ? -1
      : a.document > b.document
        ? 1
        : a.tablist < b.tablist
          ? -1
          : a.tablist > b.tablist
            ? 1
            : 0;
  results.sort(compare);
  observations.sort(
    (a, b) =>
      compare(a, b) || (a.selectedTab < b.selectedTab ? -1 : a.selectedTab > b.selectedTab ? 1 : 0),
  );
  return {
    validatorVersion: ARIA_TAB_STOP_SELECTION_FIT_VERSION,
    mappingVersion: input.mapping.version,
    results,
    observations,
    evidenceCeiling: 'static_tool',
  };
}
