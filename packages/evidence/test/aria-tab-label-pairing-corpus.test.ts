import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  inspectAriaTabPanelPairing,
  type AriaTabPanelDocument,
  type AriaTabPanelPairingInput,
  type AriaTabPanelPairingObservation,
  type AriaTabPanelPairingResult,
} from '../src/aria-tab-panel-pairing.js';

type Association = AriaTabPanelPairingObservation & {
  document: string;
  treeScope: string;
  panelLocation: AriaTabPanelPairingObservation['location'];
  mappingVersion: string;
};

interface Corpus {
  version: number;
  validatorVersion: string;
  mapping: AriaTabPanelPairingInput['mapping'];
  cases: {
    document: AriaTabPanelDocument;
    expectedResults: AriaTabPanelPairingResult[];
    expectedObservations: Association[];
  }[];
}

const fixture = new URL(
  '../../../fixtures/evaluation/aria-tab-label-pairing-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as Corpus;

// Observations carry only the tab location. Resolve both endpoints from the
// input, independently of the expected labels, before matching a prediction.
function attribute(
  document: AriaTabPanelDocument,
  observation: AriaTabPanelPairingObservation,
  mappingVersion: string,
): Association {
  const tabs = document.nodes.filter(
    (node) =>
      node.role === 'tab' &&
      node.id === observation.controllingTab &&
      isDeepStrictEqual(node.location, observation.location),
  );
  expect(tabs).toHaveLength(1);
  expect(tabs[0]!.ariaControls).toBe(observation.panel);
  const { treeScope } = tabs[0]!;
  const panels = document.nodes.filter(
    (node) => node.treeScope === treeScope && node.id === observation.panel,
  );
  expect(panels).toHaveLength(1);
  expect(panels[0]!.role).toBe('tabpanel');
  return {
    ...observation,
    document: document.id,
    treeScope,
    panelLocation: panels[0]!.location,
    mappingVersion,
  };
}

function score(predictions: Association[], labels: Association[]) {
  const remaining = [...labels];
  for (const prediction of predictions) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(prediction, label));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = labels.length - remaining.length;
  return {
    truePositives,
    extras: predictions.length - truePositives,
    misses: remaining.length,
    precision: predictions.length ? truePositives / predictions.length : null,
    recall: labels.length ? truePositives / labels.length : null,
  };
}

describe('AccessFirst ARIA tab label pairing corpus v1', () => {
  it('replays exact results and scores definite observations one to one', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.validatorVersion).toBe('1.0.0');
    expect(corpus.mapping).toEqual({ version: 'wcag-2026.1', inconsistentPairing: ['1.3.1'] });
    expect(corpus.cases.map(({ document }) => document.id)).toEqual([
      'swapped-and-mixed-siblings',
      'omitted-controls',
      'omitted-labelledby',
      'ambiguous-panel',
      'dynamic-document',
      'incomplete-document',
    ]);

    const predictions: Association[] = [];
    const labels: Association[] = [];
    const counts = { inconsistent: 0, consistent: 0, unknown: 0, omitted: 0 };
    for (const { document, expectedResults, expectedObservations } of corpus.cases) {
      const actual = inspectAriaTabPanelPairing({ mapping: corpus.mapping, documents: [document] });
      expect(actual.validatorVersion).toBe(corpus.validatorVersion);
      expect(actual.mappingVersion).toBe(corpus.mapping.version);
      expect(actual.evidenceCeiling).toBe('static_tool');
      expect(actual.results, document.id).toStrictEqual(expectedResults);
      if (!actual.results.length) counts.omitted++;
      for (const result of actual.results) counts[result.status]++;
      if (!expectedObservations.length) expect(actual.observations, document.id).toEqual([]);
      for (const observation of actual.observations) {
        predictions.push(attribute(document, observation, actual.mappingVersion));
      }
      labels.push(...expectedObservations);
    }

    const measured = score(predictions, labels);
    console.info('ARIA tab label pairing v1', {
      ...counts,
      predicted: predictions.length,
      labelled: labels.length,
      ...measured,
    });
    expect(counts).toEqual({ inconsistent: 2, consistent: 2, unknown: 3, omitted: 2 });
    expect(measured).toEqual({ truePositives: 2, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it('charges an extra and a miss for the same IDs moved to the clean sibling scope', () => {
    const { document, expectedObservations } = corpus.cases[0]!;
    const actual = inspectAriaTabPanelPairing({ mapping: corpus.mapping, documents: [document] });
    const predictions = actual.observations.map((o) =>
      attribute(document, o, actual.mappingVersion),
    );
    const first = predictions[0]!;
    const sibling = actual.results.find(
      (result) =>
        result.status === 'consistent' &&
        result.treeScope !== first.treeScope &&
        result.controllingTab === first.controllingTab &&
        result.panel === first.panel,
    )!;
    const moved = attribute(
      document,
      { ...first, location: sibling.location },
      actual.mappingVersion,
    );
    expect(moved.treeScope).toBe(sibling.treeScope);
    expect(moved.panelLocation).not.toEqual(first.panelLocation);
    const penalty = { truePositives: 1, extras: 1, misses: 1, precision: 0.5, recall: 0.5 };
    for (const replacement of [
      moved,
      { ...first, treeScope: moved.treeScope },
      { ...first, location: moved.location },
      { ...first, panelLocation: moved.panelLocation },
      { ...first, wcag: [] },
      predictions[1]!, // A duplicate cannot use the same label twice.
    ]) {
      const changed = [replacement, ...predictions.slice(1)];
      expect(changed).toHaveLength(expectedObservations.length);
      expect(score(changed, expectedObservations)).toEqual(penalty);
    }
  });
});
