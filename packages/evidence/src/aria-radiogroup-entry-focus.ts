import { repositoryRelativePath } from './changed-lines.js';

export const ARIA_RADIOGROUP_ENTRY_FOCUS_VERSION = '1.0.0';
const MAX_DOCUMENTS = 200;
const MAX_GROUPS = 2_000;
const MAX_RADIOS = 20_000;
const MAX_CHARACTERS = 1_000_000;

export interface AriaRadiogroupLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaRadiogroupRadio {
  readonly id: string;
  readonly groupId: string;
  readonly role: string;
  readonly checked: 'true' | 'false' | 'unknown';
  readonly enabled: 'true' | 'false' | 'unknown';
  readonly focusability: 'focusable' | 'nonfocusable' | 'unknown';
  /** Zero-based sequential focus order within the document; null means unknown. */
  readonly sequentialFocusOrder: number | null;
  readonly location: AriaRadiogroupLocation;
}
export interface AriaRadiogroup {
  readonly id: string;
  readonly role: string;
  readonly toolbar: 'true' | 'false' | 'unknown';
  readonly selectionModel: 'single' | 'multiple' | 'unknown';
  readonly rovingTabindex: 'true' | 'false' | 'unknown';
  readonly activeDescendant: 'absent' | 'present' | 'unknown';
  readonly settled: boolean;
  readonly membership: 'complete' | 'incomplete' | 'uncertain';
  readonly radios: readonly AriaRadiogroupRadio[];
  readonly location: AriaRadiogroupLocation;
}
export interface AriaRadiogroupDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly groups: readonly AriaRadiogroup[];
}
export interface AriaRadiogroupEntryFocusInput {
  readonly mapping: { readonly version: string; readonly disagreement: readonly string[] };
  readonly documents: readonly AriaRadiogroupDocument[];
}
export type AriaRadiogroupEntryFocusResult = {
  readonly document: string;
  readonly group: string;
  readonly status: 'matching' | 'disagreement' | 'unknown';
  readonly reason?:
    | 'toolbar_behavior'
    | 'active_descendant_management'
    | 'transient_state'
    | 'incomplete_membership'
    | 'uncertain_membership'
    | 'multiple_selection'
    | 'no_selection'
    | 'ambiguous_selection'
    | 'unresolved_state'
    | 'unknown_focus_state';
  readonly checkedRadio?: string;
  readonly entryRadio?: string;
  readonly checkedLocation?: AriaRadiogroupLocation;
  readonly entryLocation?: AriaRadiogroupLocation;
};
export interface AriaRadiogroupEntryFocusObservation {
  readonly code: 'radiogroup_checked_entry_focus_disagreement';
  readonly document: string;
  readonly group: string;
  readonly checkedRadio: string;
  readonly entryRadio: string;
  readonly checkedLocation: AriaRadiogroupLocation;
  readonly entryLocation: AriaRadiogroupLocation;
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

const label = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  return true;
};
function validLocation(location: AriaRadiogroupLocation): boolean {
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

/** Compares a checked radio with the unique sequential focus entry in a settled roving group. */
export function inspectAriaRadiogroupEntryFocus(input: AriaRadiogroupEntryFocusInput): {
  readonly validatorVersion: typeof ARIA_RADIOGROUP_ENTRY_FOCUS_VERSION;
  readonly mappingVersion: string;
  readonly results: readonly AriaRadiogroupEntryFocusResult[];
  readonly observations: readonly AriaRadiogroupEntryFocusObservation[];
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
  let groupCount = 0,
    radioCount = 0;
  const documentIds = new Set<string>();
  const results: AriaRadiogroupEntryFocusResult[] = [];
  const observations: AriaRadiogroupEntryFocusObservation[] = [];
  for (const doc of input.documents) {
    if (
      !doc ||
      !label(doc.id) ||
      documentIds.has(doc.id) ||
      typeof doc.complete !== 'boolean' ||
      !Array.isArray(doc.groups)
    )
      invalid();
    documentIds.add(doc.id);
    chars += doc.id.length;
    groupCount += doc.groups.length;
    if (chars > MAX_CHARACTERS || groupCount > MAX_GROUPS) invalid();
    const groupIds = new Set<string>();
    for (const group of doc.groups) {
      if (
        !group ||
        !label(group.id) ||
        groupIds.has(group.id) ||
        !label(group.role) ||
        !['true', 'false', 'unknown'].includes(group.toolbar) ||
        !['single', 'multiple', 'unknown'].includes(group.selectionModel) ||
        !['true', 'false', 'unknown'].includes(group.rovingTabindex) ||
        !['absent', 'present', 'unknown'].includes(group.activeDescendant) ||
        typeof group.settled !== 'boolean' ||
        !['complete', 'incomplete', 'uncertain'].includes(group.membership) ||
        !Array.isArray(group.radios) ||
        !validLocation(group.location)
      )
        invalid();
      groupIds.add(group.id);
      chars += group.id.length + group.role.length + group.location.path.length;
      radioCount += group.radios.length;
      if (chars > MAX_CHARACTERS || radioCount > MAX_RADIOS) invalid();
      const radioIds = new Set<string>();
      for (const radio of group.radios) {
        if (
          !radio ||
          !label(radio.id) ||
          radioIds.has(radio.id) ||
          radio.groupId !== group.id ||
          !label(radio.role) ||
          !['true', 'false', 'unknown'].includes(radio.checked) ||
          !['true', 'false', 'unknown'].includes(radio.enabled) ||
          !['focusable', 'nonfocusable', 'unknown'].includes(radio.focusability) ||
          (radio.sequentialFocusOrder !== null &&
            (!Number.isSafeInteger(radio.sequentialFocusOrder) ||
              radio.sequentialFocusOrder < 0)) ||
          !validLocation(radio.location)
        )
          invalid();
        radioIds.add(radio.id);
        chars +=
          radio.id.length + radio.groupId.length + radio.role.length + radio.location.path.length;
        if (chars > MAX_CHARACTERS) invalid();
      }
      const base = { document: doc.id, group: group.id };
      const unknown = (reason: NonNullable<AriaRadiogroupEntryFocusResult['reason']>) =>
        results.push({ ...base, status: 'unknown', reason });
      const radios = group.radios as readonly AriaRadiogroupRadio[];
      if (group.role !== 'radiogroup') continue;
      if (group.toolbar === 'true') {
        unknown('toolbar_behavior');
        continue;
      }
      if (group.toolbar === 'unknown') {
        unknown('unresolved_state');
        continue;
      }
      if (group.activeDescendant === 'present') {
        unknown('active_descendant_management');
        continue;
      }
      if (group.activeDescendant === 'unknown') {
        unknown('unresolved_state');
        continue;
      }
      if (!doc.complete || !group.settled) {
        unknown('transient_state');
        continue;
      }
      if (group.membership === 'incomplete') {
        unknown('incomplete_membership');
        continue;
      }
      if (group.membership === 'uncertain') {
        unknown('uncertain_membership');
        continue;
      }
      if (group.selectionModel === 'multiple') {
        unknown('multiple_selection');
        continue;
      }
      if (
        group.selectionModel !== 'single' ||
        group.rovingTabindex !== 'true' ||
        radios.some(
          (r) =>
            r.role !== 'radio' ||
            r.checked === 'unknown' ||
            r.enabled === 'unknown' ||
            r.focusability === 'unknown',
        )
      ) {
        unknown('unresolved_state');
        continue;
      }
      const checked = radios.filter((r) => r.checked === 'true');
      if (checked.length === 0) {
        unknown('no_selection');
        continue;
      }
      if (checked.length !== 1) {
        unknown('ambiguous_selection');
        continue;
      }
      const candidates = radios.filter(
        (r) => r.enabled === 'true' && r.focusability === 'focusable',
      );
      if (candidates.some((r) => r.sequentialFocusOrder === null)) {
        unknown('unknown_focus_state');
        continue;
      }
      const ordered = [...candidates].sort(
        (a, b) => a.sequentialFocusOrder! - b.sequentialFocusOrder!,
      );
      if (
        ordered.length === 0 ||
        ordered[0]!.sequentialFocusOrder === ordered[1]?.sequentialFocusOrder
      ) {
        unknown('unknown_focus_state');
        continue;
      }
      if (checked[0]!.enabled !== 'true' || checked[0]!.focusability !== 'focusable') {
        unknown('unresolved_state');
        continue;
      }
      const entry = ordered[0]!;
      if (entry.id === checked[0]!.id)
        results.push({ ...base, status: 'matching', checkedRadio: entry.id, entryRadio: entry.id });
      else {
        results.push({
          ...base,
          status: 'disagreement',
          checkedRadio: checked[0]!.id,
          entryRadio: entry.id,
          checkedLocation: checked[0]!.location,
          entryLocation: entry.location,
        });
        observations.push({
          code: 'radiogroup_checked_entry_focus_disagreement',
          ...base,
          checkedRadio: checked[0]!.id,
          entryRadio: entry.id,
          checkedLocation: checked[0]!.location,
          entryLocation: entry.location,
          wcag: input.mapping.disagreement.slice(),
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
      }
    }
  }
  const compare = (
    a: { document: string; group: string },
    b: { document: string; group: string },
  ) =>
    a.document < b.document
      ? -1
      : a.document > b.document
        ? 1
        : a.group < b.group
          ? -1
          : a.group > b.group
            ? 1
            : 0;
  results.sort(compare);
  observations.sort(
    (a, b) =>
      compare(a, b) ||
      (a.checkedRadio < b.checkedRadio ? -1 : a.checkedRadio > b.checkedRadio ? 1 : 0),
  );
  return {
    validatorVersion: ARIA_RADIOGROUP_ENTRY_FOCUS_VERSION,
    mappingVersion: input.mapping.version,
    results,
    observations,
    evidenceCeiling: 'static_tool',
  };
}
