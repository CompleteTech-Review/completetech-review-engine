import { repositoryRelativePath } from './changed-lines.js';

export const ARIA_TABLIST_SELECTION_CARDINALITY_VERSION = '1.0.0';
const MAX_DOCUMENTS = 200;
const MAX_GROUPS = 2_000;
const MAX_TABS = 20_000;
const MAX_CHARACTERS = 1_000_000;

export interface AriaTablistSelectionLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaTablistSelectionGroup {
  readonly id: string;
  readonly treeScope: string;
  readonly role: string;
  readonly multiSelect: 'true' | 'false' | 'unknown';
  readonly stable: boolean;
  readonly membershipComplete: boolean;
  readonly location: AriaTablistSelectionLocation;
}
export interface AriaTablistSelectionTab {
  readonly id: string;
  readonly ownerId: string;
  readonly treeScope: string;
  readonly role: string;
  readonly selected: 'true' | 'false' | 'unknown';
  readonly location: AriaTablistSelectionLocation;
}
export interface AriaTablistSelectionDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly groups: readonly AriaTablistSelectionGroup[];
  readonly tabs: readonly AriaTablistSelectionTab[];
}
export interface AriaTablistSelectionCardinalityInput {
  readonly mapping: {
    readonly version: string;
    readonly multiple: readonly string[];
    readonly none: readonly string[];
  };
  readonly documents: readonly AriaTablistSelectionDocument[];
}
export type AriaTablistSelectionReason =
  | 'multiple_selected'
  | 'none_selected'
  | 'multiselect'
  | 'unknown_role'
  | 'incomplete_document'
  | 'incomplete_membership'
  | 'empty_membership'
  | 'unstable'
  | 'missing_selection_state';
export interface AriaTablistSelectionResult {
  readonly document: string;
  readonly group: string;
  readonly treeScope: string;
  readonly status: 'consistent' | 'contradiction' | 'inconclusive' | 'skipped';
  readonly reason?: AriaTablistSelectionReason;
  readonly selectedTabs?: readonly string[];
}
export interface AriaTablistSelectionObservation {
  readonly code: 'multiple_explicit_tab_selections' | 'no_explicit_tab_selection';
  readonly document: string;
  readonly group: string;
  readonly treeScope: string;
  readonly selectedTabs: readonly {
    readonly id: string;
    readonly location: AriaTablistSelectionLocation;
  }[];
  readonly location: AriaTablistSelectionLocation;
  readonly mappingVersion: string;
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
function validLocation(location: AriaTablistSelectionLocation): boolean {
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
const key = (scope: string, id: string) => JSON.stringify([scope, id]);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Checks explicit selection cardinality using only caller-resolved, direct ownership. */
export function inspectAriaTablistSelectionCardinality(
  input: AriaTablistSelectionCardinalityInput,
): {
  readonly validatorVersion: typeof ARIA_TABLIST_SELECTION_CARDINALITY_VERSION;
  readonly mappingVersion: string;
  readonly results: readonly AriaTablistSelectionResult[];
  readonly observations: readonly AriaTablistSelectionObservation[];
  readonly evidenceCeiling: 'static_tool';
} {
  const mapping = input?.mapping;
  if (
    !mapping ||
    typeof mapping.version !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/u.test(mapping.version) ||
    !Array.isArray(mapping.multiple) ||
    !Array.isArray(mapping.none) ||
    !Array.isArray(input.documents) ||
    input.documents.length > MAX_DOCUMENTS
  )
    invalid();
  for (const refs of [mapping.multiple, mapping.none]) {
    if (
      refs.length > 20 ||
      refs.some(
        (ref) => typeof ref !== 'string' || ref.length > 128 || !/^\d+\.\d+\.\d+$/u.test(ref),
      ) ||
      new Set(refs).size !== refs.length
    )
      invalid();
  }
  let chars =
    mapping.version.length +
    [...mapping.multiple, ...mapping.none].reduce((sum, x) => sum + x.length, 0);
  let groupCount = 0;
  let tabCount = 0;
  const documentIds = new Set<string>();
  const results: AriaTablistSelectionResult[] = [];
  const observations: AriaTablistSelectionObservation[] = [];
  for (const document of input.documents) {
    if (
      !document ||
      !label(document.id) ||
      documentIds.has(document.id) ||
      typeof document.complete !== 'boolean' ||
      !Array.isArray(document.groups) ||
      !Array.isArray(document.tabs)
    )
      invalid();
    documentIds.add(document.id);
    chars += document.id.length;
    groupCount += document.groups.length;
    tabCount += document.tabs.length;
    if (chars > MAX_CHARACTERS || groupCount > MAX_GROUPS || tabCount > MAX_TABS) invalid();
    const groups = new Map<string, AriaTablistSelectionGroup>();
    for (const group of document.groups) {
      if (
        !group ||
        !label(group.id) ||
        !label(group.treeScope) ||
        !label(group.role) ||
        !['true', 'false', 'unknown'].includes(group.multiSelect) ||
        typeof group.stable !== 'boolean' ||
        typeof group.membershipComplete !== 'boolean' ||
        !validLocation(group.location)
      )
        invalid();
      const groupKey = key(group.treeScope, group.id);
      if (groups.has(groupKey)) invalid();
      groups.set(groupKey, group);
      chars +=
        group.id.length + group.treeScope.length + group.role.length + group.location.path.length;
      if (chars > MAX_CHARACTERS) invalid();
    }
    const owned = new Map<string, AriaTablistSelectionTab[]>();
    for (const tab of document.tabs) {
      if (
        !tab ||
        !label(tab.id) ||
        !label(tab.ownerId) ||
        !label(tab.treeScope) ||
        !label(tab.role) ||
        !['true', 'false', 'unknown'].includes(tab.selected) ||
        !validLocation(tab.location)
      )
        invalid();
      chars +=
        tab.id.length +
        tab.ownerId.length +
        tab.treeScope.length +
        tab.role.length +
        tab.location.path.length;
      if (chars > MAX_CHARACTERS) invalid();
      const ownerKey = key(tab.treeScope, tab.ownerId);
      if (!groups.has(ownerKey)) continue;
      const list = owned.get(ownerKey) ?? [];
      list.push(tab);
      owned.set(ownerKey, list);
    }
    for (const [groupKey, group] of groups) {
      const base = { document: document.id, group: group.id, treeScope: group.treeScope };
      const finish = (
        status: AriaTablistSelectionResult['status'],
        reason?: AriaTablistSelectionReason,
        selectedTabs?: readonly string[],
      ) => {
        results.push({
          ...base,
          status,
          ...(reason ? { reason } : {}),
          ...(selectedTabs ? { selectedTabs } : {}),
        });
      };
      const tabs = owned.get(groupKey) ?? [];
      if (group.role !== 'tablist') {
        finish('skipped', 'unknown_role');
        continue;
      }
      if (group.multiSelect === 'true') {
        finish('skipped', 'multiselect');
        continue;
      }
      if (group.multiSelect === 'unknown') {
        finish('inconclusive', 'missing_selection_state');
        continue;
      }
      if (!document.complete) {
        finish('inconclusive', 'incomplete_document');
        continue;
      }
      if (!group.membershipComplete) {
        finish('inconclusive', 'incomplete_membership');
        continue;
      }
      if (!group.stable) {
        finish('inconclusive', 'unstable');
        continue;
      }
      if (tabs.length === 0) {
        finish('inconclusive', 'empty_membership');
        continue;
      }
      if (tabs.some((tab) => tab.role !== 'tab' || tab.selected === 'unknown')) {
        finish('inconclusive', 'missing_selection_state');
        continue;
      }
      const selected = tabs
        .filter((tab) => tab.selected === 'true')
        .sort((a, b) => cmp(a.id, b.id));
      if (selected.length > 1) {
        finish(
          'contradiction',
          'multiple_selected',
          selected.map((tab) => tab.id),
        );
        observations.push({
          code: 'multiple_explicit_tab_selections',
          ...base,
          selectedTabs: selected.map(({ id, location }) => ({ id, location })),
          location: group.location,
          mappingVersion: mapping.version,
          wcag: mapping.multiple.slice(),
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
      } else if (selected.length === 0) {
        finish('contradiction', 'none_selected', []);
        observations.push({
          code: 'no_explicit_tab_selection',
          ...base,
          selectedTabs: [],
          location: group.location,
          mappingVersion: mapping.version,
          wcag: mapping.none.slice(),
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
      } else finish('consistent', undefined, [selected[0]!.id]);
    }
  }
  results.sort(
    (a, b) => cmp(a.document, b.document) || cmp(a.treeScope, b.treeScope) || cmp(a.group, b.group),
  );
  observations.sort(
    (a, b) =>
      cmp(a.document, b.document) ||
      cmp(a.treeScope, b.treeScope) ||
      cmp(a.group, b.group) ||
      cmp(a.code, b.code),
  );
  return {
    validatorVersion: ARIA_TABLIST_SELECTION_CARDINALITY_VERSION,
    mappingVersion: mapping.version,
    results,
    observations,
    evidenceCeiling: 'static_tool',
  };
}
