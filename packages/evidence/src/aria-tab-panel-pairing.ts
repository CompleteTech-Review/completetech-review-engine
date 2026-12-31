import { repositoryRelativePath } from './changed-lines.js';

export const ARIA_TAB_PANEL_PAIRING_VERSION = '1.0.0';
const MAX_DOCUMENTS = 200;
const MAX_NODES = 20_000;
const MAX_TOKENS = 20_000;

export interface AriaTabPanelNode {
  readonly location: { readonly path: string; readonly line: number; readonly column?: number };
  readonly treeScope: string;
  readonly id?: string;
  readonly role?: string;
  readonly ariaControls?: string;
  readonly ariaLabelledby?: string;
}
export interface AriaTabPanelDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaTabPanelNode[];
}
export interface AriaTabPanelPairingInput {
  readonly mapping: {
    readonly version: string;
    readonly inconsistentPairing: readonly string[];
  };
  readonly documents: readonly AriaTabPanelDocument[];
}
export interface AriaTabPanelPairingResult {
  readonly document: string;
  readonly treeScope: string;
  readonly controllingTab?: string;
  readonly panel?: string;
  readonly location: AriaTabPanelNode['location'];
  readonly status: 'consistent' | 'inconsistent' | 'unknown';
}
export interface AriaTabPanelPairingObservation {
  readonly code: 'inconsistent_tab_panel_pairing';
  readonly controllingTab: string;
  readonly panel: string;
  readonly location: AriaTabPanelNode['location'];
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

function hasControl(value: string, allowRelationshipWhitespace: boolean): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (
      code === 127 ||
      (code < 32 && !(allowRelationshipWhitespace && [9, 10, 12, 13].includes(code)))
    )
      return true;
  }
  return false;
}
const label = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 && !hasControl(value, false);
const reference = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 100_000 && !hasControl(value, true);
function invalid(): never {
  throw new Error('invalid normalized input');
}
function validLocation(location: AriaTabPanelNode['location']): boolean {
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
const tokens = (value: string) => value.split(/[\t\n\f\r ]+/).filter(Boolean);

/** Checks only explicit role and ID-reference facts from a bounded normalized snapshot. */
export function inspectAriaTabPanelPairing(input: AriaTabPanelPairingInput): {
  readonly validatorVersion: typeof ARIA_TAB_PANEL_PAIRING_VERSION;
  readonly mappingVersion: string;
  readonly results: readonly AriaTabPanelPairingResult[];
  readonly observations: readonly AriaTabPanelPairingObservation[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (
    !input ||
    !input.mapping ||
    typeof input.mapping.version !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(input.mapping.version) ||
    !Array.isArray(input.mapping.inconsistentPairing) ||
    input.mapping.inconsistentPairing.length > 20 ||
    input.mapping.inconsistentPairing.some(
      (item) => typeof item !== 'string' || item.length > 128 || !/^\d+\.\d+\.\d+$/.test(item),
    ) ||
    new Set(input.mapping.inconsistentPairing).size !== input.mapping.inconsistentPairing.length ||
    !Array.isArray(input.documents) ||
    input.documents.length > MAX_DOCUMENTS
  )
    invalid();

  let nodeCount = 0;
  let tokenCount = 0;
  let characters =
    input.mapping.version.length +
    input.mapping.inconsistentPairing.reduce((total, criterion) => total + criterion.length, 0);
  const documentIds = new Set<string>();
  const results: AriaTabPanelPairingResult[] = [];
  const observations: AriaTabPanelPairingObservation[] = [];
  for (const document of input.documents) {
    if (
      !document ||
      !label(document.id) ||
      documentIds.has(document.id) ||
      typeof document.complete !== 'boolean' ||
      typeof document.dynamicContent !== 'boolean' ||
      !Array.isArray(document.nodes)
    )
      invalid();
    documentIds.add(document.id);
    characters += document.id.length;
    if (characters > 1_000_000) invalid();
    nodeCount += document.nodes.length;
    if (nodeCount > MAX_NODES) invalid();
    const ids = new Map<string, Map<string, AriaTabPanelNode[]>>();
    for (const item of document.nodes) {
      if (
        !item ||
        !label(item.treeScope) ||
        !validLocation(item.location) ||
        (item.id !== undefined && !label(item.id)) ||
        (item.role !== undefined && !label(item.role)) ||
        (item.ariaControls !== undefined && !reference(item.ariaControls)) ||
        (item.ariaLabelledby !== undefined && !reference(item.ariaLabelledby))
      )
        invalid();
      characters +=
        item.treeScope.length +
        item.location.path.length +
        (item.id?.length ?? 0) +
        (item.role?.length ?? 0) +
        (item.ariaControls?.length ?? 0) +
        (item.ariaLabelledby?.length ?? 0);
      if (characters > 1_000_000) invalid();
      if (item.id !== undefined) {
        const scope = ids.get(item.treeScope) ?? new Map<string, AriaTabPanelNode[]>();
        const matches = scope.get(item.id) ?? [];
        matches.push(item);
        scope.set(item.id, matches);
        ids.set(item.treeScope, scope);
      }
      tokenCount +=
        (item.ariaControls === undefined ? 0 : tokens(item.ariaControls).length) +
        (item.ariaLabelledby === undefined ? 0 : tokens(item.ariaLabelledby).length);
      if (tokenCount > MAX_TOKENS) invalid();
    }

    for (const tab of document.nodes) {
      if (tab.role !== 'tab' || tab.ariaControls === undefined) continue;
      const controlTokens = tokens(tab.ariaControls);
      if (controlTokens.length !== 1) {
        results.push({
          document: document.id,
          treeScope: tab.treeScope,
          location: tab.location,
          status: 'unknown',
        });
        continue;
      }
      const controlId = controlTokens[0]!;
      const target = ids.get(tab.treeScope)?.get(controlId);
      if (!target || target.length !== 1 || target[0]?.role !== 'tabpanel') {
        results.push({
          document: document.id,
          treeScope: tab.treeScope,
          controllingTab: tab.id,
          panel: controlId,
          location: tab.location,
          status: 'unknown',
        });
        continue;
      }
      const panel = target[0];
      const panelId = controlId;
      if (panel.ariaLabelledby === undefined) continue;
      const labels = tokens(panel.ariaLabelledby);
      const base = {
        document: document.id,
        treeScope: tab.treeScope,
        controllingTab: tab.id,
        panel: panelId,
        location: tab.location,
      };
      if (
        !document.complete ||
        document.dynamicContent ||
        !tab.id ||
        ids.get(tab.treeScope)?.get(tab.id)?.length !== 1 ||
        labels.length === 0 ||
        labels.some((id) => ids.get(tab.treeScope)?.get(id)?.length !== 1)
      ) {
        results.push({ ...base, status: 'unknown' });
        continue;
      }
      const includesController = labels.includes(tab.id);
      const labelsAnotherTab = labels.some(
        (id) => ids.get(tab.treeScope)?.get(id)?.[0]?.role === 'tab' && id !== tab.id,
      );
      const status = !includesController && labelsAnotherTab ? 'inconsistent' : 'consistent';
      results.push({ ...base, status });
      if (status === 'inconsistent')
        observations.push({
          code: 'inconsistent_tab_panel_pairing',
          controllingTab: tab.id,
          panel: panelId,
          location: tab.location,
          wcag: [...input.mapping.inconsistentPairing],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
    }
  }
  return {
    validatorVersion: ARIA_TAB_PANEL_PAIRING_VERSION,
    mappingVersion: input.mapping.version,
    results,
    observations,
    evidenceCeiling: 'static_tool',
  };
}
