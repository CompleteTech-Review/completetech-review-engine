import { repositoryRelativePath } from './changed-lines.js';

/** Internal static comparison of explicit tab selection and effective panel visibility. */
export const ARIA_TAB_PANEL_VISIBILITY_VERSION = '1.0.0';
const MAX_DOCUMENTS = 200;
const MAX_NODES = 20_000;
const MAX_CHARACTERS = 1_000_000;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

export interface AriaTabPanelVisibilityLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export interface AriaTabPanelVisibilityNode {
  readonly treeScope: string;
  readonly location: AriaTabPanelVisibilityLocation;
  readonly id?: string;
  readonly role?: string;
  /** Normalized aria-multiselectable; true is outside this comparator. */
  readonly multiSelectable?: boolean;
  /** The explicit owning tablist identity for a tab. */
  readonly tablistId?: string;
  readonly ariaControls?: string;
  /** Explicit aria-selected state; absent is not inferred. */
  readonly selected?: boolean;
  /** Caller computed effective visibility, including hidden ancestors. */
  readonly visibility?: 'exposed' | 'hidden' | 'unknown';
}

export interface AriaTabPanelVisibilityDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaTabPanelVisibilityNode[];
}

export interface AriaTabPanelVisibilityInput {
  readonly mapping: {
    readonly version: string;
    readonly selectedPanelHidden: readonly string[];
    readonly unselectedPanelExposed: readonly string[];
  };
  readonly documents: readonly AriaTabPanelVisibilityDocument[];
}

export type AriaTabPanelVisibilityKind = 'selected_panel_hidden' | 'unselected_panel_exposed';
export interface AriaTabPanelVisibilityResult {
  readonly document: string;
  readonly treeScope: string;
  readonly tablist: string;
  readonly tab?: string;
  readonly panel?: string;
  readonly kind?: AriaTabPanelVisibilityKind;
  readonly tabLocation?: AriaTabPanelVisibilityLocation;
  readonly panelLocation?: AriaTabPanelVisibilityLocation;
  readonly status: 'consistent' | 'inconsistent' | 'unknown';
}

export interface AriaTabPanelVisibilityObservation {
  readonly code: 'tab_panel_visibility_mismatch';
  readonly kind: AriaTabPanelVisibilityKind;
  readonly document: string;
  readonly treeScope: string;
  readonly tablist: string;
  readonly tab: string;
  readonly panel: string;
  readonly tabLocation: AriaTabPanelVisibilityLocation;
  readonly panelLocation: AriaTabPanelVisibilityLocation;
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

const label = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !hasForbiddenControl(value);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && IDENTIFIER.test(value);
function hasForbiddenControl(value: string, allowWhitespace = false): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 127 || (code < 32 && !(allowWhitespace && [9, 10, 12, 13].includes(code))))
      return true;
  }
  return false;
}
function invalid(): never {
  throw new Error('invalid normalized input');
}
function validLocation(value: unknown): value is AriaTabPanelVisibilityLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const location = value as AriaTabPanelVisibilityLocation;
  if (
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
const tokens = (value: string) => value.split(/[\t\n\f\r ]+/).filter(Boolean);

/** Compares only bounded normalized facts; it does not calculate browser visibility. */
export function inspectAriaTabPanelVisibility(input: AriaTabPanelVisibilityInput): {
  readonly validatorVersion: typeof ARIA_TAB_PANEL_VISIBILITY_VERSION;
  readonly mappingVersion: string;
  readonly results: readonly AriaTabPanelVisibilityResult[];
  readonly observations: readonly AriaTabPanelVisibilityObservation[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (
    !input ||
    !input.mapping ||
    !label(input.mapping.version) ||
    !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(input.mapping.version) ||
    !Array.isArray(input.mapping.selectedPanelHidden) ||
    !Array.isArray(input.mapping.unselectedPanelExposed) ||
    input.mapping.selectedPanelHidden.length > 20 ||
    input.mapping.unselectedPanelExposed.length > 20 ||
    [...input.mapping.selectedPanelHidden, ...input.mapping.unselectedPanelExposed].some(
      (item) => typeof item !== 'string' || item.length > 128 || !/^\d+\.\d+\.\d+$/.test(item),
    ) ||
    !Array.isArray(input.documents) ||
    input.documents.length > MAX_DOCUMENTS
  )
    invalid();

  let nodeCount = 0;
  let characters =
    input.mapping.version.length +
    [...input.mapping.selectedPanelHidden, ...input.mapping.unselectedPanelExposed].reduce(
      (sum, item) => sum + item.length,
      0,
    );
  const documents = new Set<string>();
  const results: AriaTabPanelVisibilityResult[] = [];
  const observations: AriaTabPanelVisibilityObservation[] = [];
  for (const document of input.documents as readonly AriaTabPanelVisibilityDocument[]) {
    if (
      !document ||
      !label(document.id) ||
      documents.has(document.id) ||
      typeof document.complete !== 'boolean' ||
      typeof document.dynamicContent !== 'boolean' ||
      !Array.isArray(document.nodes)
    )
      invalid();
    documents.add(document.id);
    nodeCount += document.nodes.length;
    if (nodeCount > MAX_NODES) invalid();
    characters += document.id.length;
    const ids = new Map<string, Map<string, AriaTabPanelVisibilityNode[]>>();
    for (const node of document.nodes) {
      if (
        !node ||
        !label(node.treeScope) ||
        !validLocation(node.location) ||
        (node.id !== undefined && !validId(node.id)) ||
        (node.role !== undefined && !label(node.role)) ||
        (node.tablistId !== undefined && !validId(node.tablistId)) ||
        (node.ariaControls !== undefined &&
          (typeof node.ariaControls !== 'string' ||
            node.ariaControls.length > 1024 ||
            hasForbiddenControl(node.ariaControls, true))) ||
        (node.selected !== undefined && typeof node.selected !== 'boolean') ||
        (node.visibility !== undefined &&
          !['exposed', 'hidden', 'unknown'].includes(node.visibility))
      )
        invalid();
      characters +=
        node.treeScope.length +
        node.location.path.length +
        (node.id?.length ?? 0) +
        (node.role?.length ?? 0) +
        (node.tablistId?.length ?? 0) +
        (node.ariaControls?.length ?? 0);
      if (characters > MAX_CHARACTERS) invalid();
      if (node.id !== undefined) {
        const scope = ids.get(node.treeScope) ?? new Map<string, AriaTabPanelVisibilityNode[]>();
        const matches = scope.get(node.id) ?? [];
        matches.push(node);
        scope.set(node.id, matches);
        ids.set(node.treeScope, scope);
      }
    }
    for (const list of document.nodes.filter((node) => node.role === 'tablist')) {
      const base = { document: document.id, treeScope: list.treeScope, tablist: list.id ?? '' };
      const tabs = document.nodes.filter(
        (node) =>
          node.role === 'tab' && node.treeScope === list.treeScope && node.tablistId === list.id,
      );
      if (
        !document.complete ||
        document.dynamicContent ||
        !list.id ||
        ids.get(list.treeScope)?.get(list.id)?.length !== 1 ||
        list.multiSelectable === true ||
        tabs.length === 0 ||
        tabs.some(
          (tab) =>
            tab.selected === undefined ||
            !tab.id ||
            ids.get(tab.treeScope)?.get(tab.id)?.length !== 1 ||
            tab.ariaControls === undefined ||
            tokens(tab.ariaControls).length !== 1,
        ) ||
        tabs.filter((tab) => tab.selected).length !== 1
      ) {
        results.push({ ...base, status: 'unknown' });
        continue;
      }
      const pairs = tabs.map((tab) => {
        const panelId = tokens(tab.ariaControls!)[0]!;
        const targets = ids.get(tab.treeScope)?.get(panelId);
        return {
          tab,
          panelId,
          panel: targets?.length === 1 && targets[0]?.role === 'tabpanel' ? targets[0] : undefined,
        };
      });
      if (
        pairs.some(({ panel }) => !panel) ||
        new Set(pairs.map(({ panelId }) => panelId)).size !== pairs.length
      ) {
        results.push({ ...base, status: 'unknown' });
        continue;
      }
      for (const { tab, panelId, panel } of pairs) {
        if (!panel || panel.visibility === undefined || panel.visibility === 'unknown') {
          results.push({
            ...base,
            tab: tab.id,
            panel: panelId,
            tabLocation: tab.location,
            ...(panel ? { panelLocation: panel.location } : {}),
            status: 'unknown',
          });
          continue;
        }
        const kind: AriaTabPanelVisibilityKind | undefined =
          tab.selected && panel.visibility === 'hidden'
            ? 'selected_panel_hidden'
            : !tab.selected && panel.visibility === 'exposed'
              ? 'unselected_panel_exposed'
              : undefined;
        const tabLocation = tab.location;
        const panelLocation = panel.location;
        const status = kind ? 'inconsistent' : 'consistent';
        results.push({
          ...base,
          tab: tab.id,
          panel: panelId,
          ...(kind ? { kind } : {}),
          tabLocation,
          panelLocation,
          status,
        });
        if (kind)
          observations.push({
            code: 'tab_panel_visibility_mismatch',
            kind,
            ...base,
            tab: tab.id!,
            panel: panelId,
            tabLocation,
            panelLocation,
            wcag: [
              ...(kind === 'selected_panel_hidden'
                ? input.mapping.selectedPanelHidden
                : input.mapping.unselectedPanelExposed),
            ],
            evidenceLevel: 'static_tool',
            evidence: { source: 'static_tool', tier: 0 },
          });
      }
    }
  }
  return {
    validatorVersion: ARIA_TAB_PANEL_VISIBILITY_VERSION,
    mappingVersion: input.mapping.version,
    results,
    observations,
    evidenceCeiling: 'static_tool',
  };
}
