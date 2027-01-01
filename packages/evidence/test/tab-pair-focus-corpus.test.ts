import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inspectAriaTabPanelPairing } from '../src/aria-tab-panel-pairing.js';
import { inspectAriaTabStopSelectionFit } from '../src/aria-tab-stop-selection-fit.js';

type CorpusCase = {
  id: string;
  description: string;
  document: string;
  relationship: 'reciprocal' | 'broken';
  selection: 'match' | 'disagree';
  activation: 'automatic' | 'manual';
  settled: boolean;
  nested?: boolean;
  secondDocument?: boolean;
  expected: {
    relationship: Array<'consistent' | 'inconsistent'>;
    focus: 'matching' | 'disagreement' | 'unknown';
    reason?: string;
    focusResults?: Array<'matching' | 'disagreement'>;
  };
};
const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL('../../../fixtures/evaluation/tab-pair-focus-corpus-v1/corpus.json', import.meta.url),
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

const panelMapping = { version: 'wcag-panel-2027.1', inconsistentPairing: ['1.3.1'] };
const focusMapping = { version: 'wcag-focus-2027.2', disagreement: ['2.1.1'] };
const path = 'fixtures/evaluation/tab-pair-focus-corpus-v1/widget.html';
const location = (line: number) => ({ path, line, column: 1 });

function project(caseItem: CorpusCase) {
  const documents = [
    caseItem.document,
    ...(caseItem.secondDocument ? [`${caseItem.document}-copy`] : []),
  ];
  const panelDocuments = documents.map((document) => {
    const scopes = caseItem.nested ? ['outer', 'inner'] : ['outer'];
    const nodes = scopes.flatMap((treeScope, scopeIndex) => {
      const offset = scopeIndex * 100;
      return [
        {
          treeScope,
          id: 'tab-a',
          role: 'tab',
          ariaControls: 'panel-a',
          location: location(10 + offset),
        },
        {
          treeScope,
          id: 'tab-b',
          role: 'tab',
          ariaControls: 'panel-b',
          location: location(20 + offset),
        },
        {
          treeScope,
          id: 'panel-a',
          role: 'tabpanel',
          ariaLabelledby: caseItem.relationship === 'reciprocal' ? 'tab-a' : 'tab-b',
          location: location(30 + offset),
        },
        {
          treeScope,
          id: 'panel-b',
          role: 'tabpanel',
          ariaLabelledby: caseItem.relationship === 'reciprocal' ? 'tab-b' : 'tab-a',
          location: location(40 + offset),
        },
      ];
    });
    return { id: document, complete: true, dynamicContent: false, nodes };
  });
  const focusDocuments = documents.map((document) => ({
    id: document,
    complete: true,
    tablists: (caseItem.nested ? ['outer', 'inner'] : ['outer']).map((listId, scopeIndex) => {
      const offset = scopeIndex * 100;
      return {
        id: listId,
        role: 'tablist' as const,
        activation: caseItem.activation,
        settled: caseItem.settled,
        membershipComplete: true,
        location: location(5 + offset),
        tabs: [
          {
            id: 'tab-a',
            tablistId: listId,
            role: 'tab' as const,
            selected: caseItem.selection === 'match' ? ('true' as const) : ('false' as const),
            enabled: 'true' as const,
            focusability: 'focusable' as const,
            sequentialFocusOrder: 0,
            location: location(10 + offset),
          },
          {
            id: 'tab-b',
            tablistId: listId,
            role: 'tab' as const,
            selected: caseItem.selection === 'disagree' ? ('true' as const) : ('false' as const),
            enabled: 'true' as const,
            focusability: 'focusable' as const,
            sequentialFocusOrder: 1,
            location: location(20 + offset),
          },
        ],
      };
    }),
  }));
  return { panelDocuments, focusDocuments };
}

const score = (expected: readonly string[], actual: readonly string[]) => {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = unmatched.indexOf(item);
    if (index >= 0) {
      unmatched.splice(index, 1);
      truePositives++;
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
};

describe('AccessFirst paired tab and focus corpus v1', () => {
  it('projects one normalized widget into both validators and checks exact independent labels', () => {
    expect(corpus.version).toBe(1);
    const expectedIds = [
      'reciprocal-and-selection-match',
      'broken-reciprocity-and-selection-match',
      'reciprocal-and-selection-disagrees',
      'broken-reciprocity-and-selection-disagrees',
      'manual-activation-valid-links',
      'nested-lists',
      'duplicate-local-ids-isolated-documents',
      'unsettled-activation-preserves-relationships',
    ];
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(expectedIds.sort());

    const expectedRelationships: string[] = [];
    const actualRelationships: string[] = [];
    const expectedFocus: string[] = [];
    const actualFocus: string[] = [];
    const unknown: Array<{ id: string; reason: string }> = [];

    for (const item of corpus.cases) {
      const { panelDocuments, focusDocuments } = project(item);
      const pairing = inspectAriaTabPanelPairing({
        mapping: panelMapping,
        documents: panelDocuments,
      });
      const focus = inspectAriaTabStopSelectionFit({
        mapping: focusMapping,
        documents: focusDocuments,
      });
      expect(pairing.mappingVersion, `${item.id}: pairing mapping version`).toBe(
        panelMapping.version,
      );
      expect(focus.mappingVersion, `${item.id}: focus mapping version`).toBe(focusMapping.version);
      expect(pairing.validatorVersion).toBe('1.0.0');
      expect(focus.validatorVersion).toBe('1.0.0');

      const relationshipLabels = panelDocuments.flatMap((_doc) =>
        (item.nested ? ['outer', 'inner'] : ['outer']).flatMap(() => item.expected.relationship),
      );
      expect(
        pairing.results.map(({ status }) => status),
        item.id,
      ).toEqual(relationshipLabels);
      expect(
        pairing.results.map(({ location: resultLocation }) => resultLocation),
        `${item.id}: controlling tab locations`,
      ).toEqual(
        panelDocuments.flatMap(() =>
          (item.nested ? [0, 100] : [0]).flatMap((offset) => [
            location(10 + offset),
            location(20 + offset),
          ]),
        ),
      );
      const expectedPairObservations = panelDocuments.flatMap((_doc) =>
        item.expected.relationship.flatMap((status, index) =>
          status === 'inconsistent'
            ? [
                {
                  code: 'inconsistent_tab_panel_pairing',
                  controllingTab: index === 0 ? 'tab-a' : 'tab-b',
                  panel: index === 0 ? 'panel-a' : 'panel-b',
                  location: location(index === 0 ? 10 : 20),
                  wcag: ['1.3.1'],
                  evidenceLevel: 'static_tool',
                  evidence: { source: 'static_tool', tier: 0 },
                },
              ]
            : [],
        ),
      );
      expect(pairing.observations, `${item.id}: exact pairing diagnostics`).toEqual(
        expectedPairObservations,
      );

      const focusStatuses = focus.results.map(({ status }) => status);
      if (item.expected.focus === 'unknown') {
        expect(focusStatuses, `${item.id}: focus unknown`).toEqual(
          (item.nested ? ['unknown', 'unknown'] : ['unknown']).flatMap((status) =>
            item.secondDocument ? [status, status] : [status],
          ),
        );
        expect(focus.results.every((result) => result.reason === item.expected.reason)).toBe(true);
        expect(focus.observations).toEqual([]);
        unknown.push({ id: item.id, reason: item.expected.reason! });
      } else {
        const perDocument = item.expected.focusResults ?? [item.expected.focus];
        const expectedStatuses = focusDocuments.flatMap(() => perDocument);
        expect(focusStatuses, `${item.id}: focus status`).toEqual(expectedStatuses);
        const expectedFocusObservations = focus.results.flatMap((result) =>
          result.status === 'disagreement'
            ? [
                {
                  code: 'tab_selection_focus_order_disagreement',
                  document: result.document,
                  tablist: result.tablist,
                  selectedTab: 'tab-b',
                  focusedTab: 'tab-a',
                  selectedLocation: location(result.tablist === 'inner' ? 120 : 20),
                  focusedLocation: location(result.tablist === 'inner' ? 110 : 10),
                  wcag: ['2.1.1'],
                  evidenceLevel: 'static_tool',
                  evidence: { source: 'static_tool', tier: 0 },
                },
              ]
            : [],
        );
        expect(focus.observations, `${item.id}: exact focus diagnostics`).toEqual(
          expectedFocusObservations,
        );
      }

      for (const [index, status] of pairing.results.map(({ status }) => status).entries()) {
        expectedRelationships.push(
          JSON.stringify([
            item.id,
            index,
            item.expected.relationship[index % item.expected.relationship.length],
          ]),
        );
        actualRelationships.push(JSON.stringify([item.id, index, status]));
      }
      for (const [index, status] of focusStatuses.entries()) {
        if (status === 'unknown') continue;
        const label =
          item.expected.focusResults?.[index % item.expected.focusResults.length] ??
          item.expected.focus;
        expectedFocus.push(JSON.stringify([item.id, index, label]));
        actualFocus.push(JSON.stringify([item.id, index, status]));
      }
    }

    expect(score(expectedRelationships, actualRelationships)).toEqual({
      truePositives: 20,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(expectedFocus, actualFocus)).toEqual({
      truePositives: 8,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknown).toEqual([
      { id: 'manual-activation-valid-links', reason: 'manual_activation' },
      { id: 'unsettled-activation-preserves-relationships', reason: 'transient_state' },
    ]);
  });
});
