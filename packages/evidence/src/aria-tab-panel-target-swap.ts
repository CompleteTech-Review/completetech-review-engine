import {
  ARIA_TAB_PANEL_PAIRING_VERSION,
  inspectAriaTabPanelPairing,
  type AriaTabPanelDocument,
  type AriaTabPanelNode,
  type AriaTabPanelPairingInput,
  type AriaTabPanelPairingResult,
} from './aria-tab-panel-pairing.js';

export const ARIA_TAB_PANEL_TARGET_SWAP_VERSION = '1.0.0';

export interface AriaTabPanelTargetSwapInput {
  readonly mapping: AriaTabPanelPairingInput['mapping'];
  readonly before: readonly AriaTabPanelDocument[];
  readonly after: readonly AriaTabPanelDocument[];
}

export type AriaTabPanelTargetSwapUnknownReason =
  | 'incomplete_inventory'
  | 'dynamic_content'
  | 'ambiguous_id'
  | 'ambiguous_or_unresolved_pairing'
  | 'inconsistent_pairing'
  | 'unidirectional_pairing';

export type AriaTabPanelTargetSwapStatus =
  'unchanged' | 'target_swapped' | 'panel_replaced' | 'unknown';

export interface AriaTabPanelTargetSwapResult {
  readonly document: string;
  readonly treeScope: string;
  readonly tabId: string;
  readonly status: AriaTabPanelTargetSwapStatus;
  readonly reason?: AriaTabPanelTargetSwapUnknownReason;
  readonly previousPanelId?: string;
  readonly currentPanelId?: string;
  readonly location: AriaTabPanelNode['location'];
  readonly previousLocation: AriaTabPanelNode['location'];
}

export interface AriaTabPanelTargetSwapObservation {
  readonly code: 'tab_panel_target_swapped';
  readonly document: string;
  readonly treeScope: string;
  readonly tabId: string;
  readonly previousPanelId: string;
  readonly currentPanelId: string;
  readonly location: AriaTabPanelNode['location'];
  readonly previousLocation: AriaTabPanelNode['location'];
  readonly wcagViolation: false;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaTabPanelTargetSwapReport {
  readonly validatorVersion: typeof ARIA_TAB_PANEL_TARGET_SWAP_VERSION;
  readonly pairingValidatorVersion: typeof ARIA_TAB_PANEL_PAIRING_VERSION;
  readonly mappingVersion: string;
  readonly results: readonly AriaTabPanelTargetSwapResult[];
  readonly observations: readonly AriaTabPanelTargetSwapObservation[];
  readonly evidenceCeiling: 'static_tool';
}

interface IndexedSnapshot {
  readonly documents: Map<string, AriaTabPanelDocument>;
  readonly nodesById: Map<string, AriaTabPanelNode[]>;
  readonly pairingsByTab: Map<string, AriaTabPanelPairingResult[]>;
}

const tokens = (value: string): string[] => value.split(/[\t\n\f\r ]+/).filter(Boolean);
const key = (...parts: readonly string[]): string => JSON.stringify(parts);
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function copyLocation(location: AriaTabPanelNode['location']): AriaTabPanelNode['location'] {
  return {
    path: location.path,
    line: location.line,
    ...(location.column === undefined ? {} : { column: location.column }),
  };
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function indexSnapshot(
  mapping: AriaTabPanelPairingInput['mapping'],
  documents: readonly AriaTabPanelDocument[],
): IndexedSnapshot {
  const pairingReport = inspectAriaTabPanelPairing({ mapping, documents });
  const docs = new Map<string, AriaTabPanelDocument>();
  const nodesById = new Map<string, AriaTabPanelNode[]>();
  const pairingsByTab = new Map<string, AriaTabPanelPairingResult[]>();

  for (const document of documents) {
    docs.set(document.id, document);
    for (const node of document.nodes) {
      if (node.id === undefined) continue;
      const nodeKey = key(document.id, node.treeScope, node.id);
      const list = nodesById.get(nodeKey) ?? [];
      list.push(node);
      nodesById.set(nodeKey, list);
    }
  }

  for (const result of pairingReport.results) {
    if (result.controllingTab === undefined) continue;
    const tabKey = key(result.document, result.treeScope, result.controllingTab);
    const list = pairingsByTab.get(tabKey) ?? [];
    list.push(result);
    pairingsByTab.set(tabKey, list);
  }

  return { documents: docs, nodesById, pairingsByTab };
}

function hasBackReference(snapshot: IndexedSnapshot, result: AriaTabPanelPairingResult): boolean {
  if (!result.controllingTab || !result.panel) return false;
  const matches = snapshot.nodesById.get(key(result.document, result.treeScope, result.panel));
  if (!matches || matches.length !== 1) return false;
  const panelNode = matches[0];
  if (!panelNode || panelNode.role !== 'tabpanel' || panelNode.ariaLabelledby === undefined)
    return false;
  return tokens(panelNode.ariaLabelledby).includes(result.controllingTab);
}

/**
 * Compares two caller-resolved ARIA tab inventories for retained tabs whose
 * aria-controls target switches to a different retained tabpanel while both
 * directions of the tab and panel relationships remain internally consistent.
 *
 * Reuses inspectAriaTabPanelPairing for pairing validity and bounds checks.
 * Applies the static_tool evidence ceiling and does not claim a WCAG violation
 * solely from retargeting.
 */
export function compareAriaTabPanelTargetSwaps(
  input: AriaTabPanelTargetSwapInput,
): AriaTabPanelTargetSwapReport {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();

  const before = indexSnapshot(input.mapping, input.before);
  const after = indexSnapshot(input.mapping, input.after);

  const retainedKeys = [...before.pairingsByTab.keys()]
    .filter((tabKey) => after.pairingsByTab.has(tabKey))
    .sort(compareStrings);

  const results: AriaTabPanelTargetSwapResult[] = [];
  const observations: AriaTabPanelTargetSwapObservation[] = [];

  for (const tabKey of retainedKeys) {
    const beforeMatches = before.pairingsByTab.get(tabKey)!;
    const afterMatches = after.pairingsByTab.get(tabKey)!;
    const beforeResult = beforeMatches[0]!;
    const afterResult = afterMatches[0]!;
    const base = {
      document: afterResult.document,
      treeScope: afterResult.treeScope,
      tabId: afterResult.controllingTab!,
      ...(beforeResult.panel === undefined ? {} : { previousPanelId: beforeResult.panel }),
      ...(afterResult.panel === undefined ? {} : { currentPanelId: afterResult.panel }),
      location: copyLocation(afterResult.location),
      previousLocation: copyLocation(beforeResult.location),
    };

    const beforeDoc = before.documents.get(beforeResult.document)!;
    const afterDoc = after.documents.get(afterResult.document)!;

    if (beforeMatches.length !== 1 || afterMatches.length !== 1) {
      results.push({ ...base, status: 'unknown', reason: 'ambiguous_id' });
      continue;
    }

    if (!beforeDoc.complete || !afterDoc.complete) {
      results.push({ ...base, status: 'unknown', reason: 'incomplete_inventory' });
      continue;
    }

    if (beforeDoc.dynamicContent || afterDoc.dynamicContent) {
      results.push({ ...base, status: 'unknown', reason: 'dynamic_content' });
      continue;
    }

    if (beforeResult.status === 'unknown' || afterResult.status === 'unknown') {
      results.push({ ...base, status: 'unknown', reason: 'ambiguous_or_unresolved_pairing' });
      continue;
    }

    if (beforeResult.status === 'inconsistent' || afterResult.status === 'inconsistent') {
      results.push({ ...base, status: 'unknown', reason: 'inconsistent_pairing' });
      continue;
    }

    if (!hasBackReference(before, beforeResult) || !hasBackReference(after, afterResult)) {
      results.push({ ...base, status: 'unknown', reason: 'unidirectional_pairing' });
      continue;
    }

    const previousPanelId = beforeResult.panel!;
    const currentPanelId = afterResult.panel!;

    if (previousPanelId === currentPanelId) {
      results.push({ ...base, status: 'unchanged' });
      continue;
    }

    const previousPanelInAfter =
      after.nodesById.get(key(afterResult.document, afterResult.treeScope, previousPanelId)) ?? [];
    const currentPanelInBefore =
      before.nodesById.get(key(beforeResult.document, beforeResult.treeScope, currentPanelId)) ??
      [];

    if (previousPanelInAfter.length > 1 || currentPanelInBefore.length > 1) {
      results.push({ ...base, status: 'unknown', reason: 'ambiguous_id' });
      continue;
    }

    if (
      previousPanelInAfter.length !== 1 ||
      previousPanelInAfter[0]?.role !== 'tabpanel' ||
      currentPanelInBefore.length !== 1 ||
      currentPanelInBefore[0]?.role !== 'tabpanel'
    ) {
      results.push({ ...base, status: 'panel_replaced' });
      continue;
    }

    results.push({ ...base, status: 'target_swapped' });
    observations.push({
      code: 'tab_panel_target_swapped',
      document: afterResult.document,
      treeScope: afterResult.treeScope,
      tabId: afterResult.controllingTab!,
      previousPanelId,
      currentPanelId,
      location: copyLocation(afterResult.location),
      previousLocation: copyLocation(beforeResult.location),
      wcagViolation: false,
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }

  return {
    validatorVersion: ARIA_TAB_PANEL_TARGET_SWAP_VERSION,
    pairingValidatorVersion: ARIA_TAB_PANEL_PAIRING_VERSION,
    mappingVersion: input.mapping.version,
    results,
    observations,
    evidenceCeiling: 'static_tool',
  };
}
