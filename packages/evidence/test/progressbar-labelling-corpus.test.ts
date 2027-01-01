import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  evaluateAriaProgressbarNameLoss,
  type AriaProgressbarNameLossFinding as Finding,
  type AriaProgressbarSnapshot,
} from '../src/aria-progressbar-name-loss.js';

type Control = Pick<
  Finding,
  'documentId' | 'elementId' | 'elementKind' | 'baselineLocation' | 'currentLocation'
>;

interface CorpusCase {
  id: string;
  baseline: AriaProgressbarSnapshot;
  current: AriaProgressbarSnapshot;
  expected: {
    verified: Finding[];
    unresolved: Finding[];
    retained: Control[];
    hidden: Control[];
    inconclusive: Control[];
  };
}

const path = new URL(
  '../../../fixtures/evaluation/progressbar-labelling-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: CorpusCase[] };
const runs = corpus.cases.map((item) => {
  const result = evaluateAriaProgressbarNameLoss(item.baseline, item.current);
  return {
    ...item,
    result,
    verified: result.findings.filter((f) => f.lossReason !== 'unresolved_input'),
    unresolved: result.findings.filter((f) => f.lossReason === 'unresolved_input'),
  };
});

type ScoredFinding = { caseId: string; finding: Finding };

function score(actual: readonly ScoredFinding[], expected: readonly ScoredFinding[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const entry of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, entry));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

const actual = runs.flatMap(({ id, verified }) =>
  verified.map((finding) => ({ caseId: id, finding })),
);
const labels = runs.flatMap(({ id, expected }) =>
  expected.verified.map((finding) => ({ caseId: id, finding })),
);

describe('AccessFirst progressbar labelling corpus v1', () => {
  it('covers the upload steps, controls and evidence gaps exactly once', () => {
    expect(corpus.version).toBe(1);
    expect(runs.map(({ id }) => id).sort()).toEqual([
      'clean-hidden-scan',
      'clean-upload-with-fallback',
      'seeded-native-finalization',
      'seeded-reused-transfer-id',
      'seeded-upload-and-scan',
      'uncertain-partial-upload',
      'uncertain-scan-target',
    ]);
  });

  it('pairs each seeded loss with the same step retaining a fallback or becoming hidden', () => {
    const seeded = runs.find(({ id }) => id === 'seeded-upload-and-scan')!;
    const clean = runs.find(({ id }) => id === 'clean-upload-with-fallback')!;
    const hidden = runs.find(({ id }) => id === 'clean-hidden-scan')!;
    for (const phase of ['baseline', 'current'] as const) {
      const { elements } = seeded[phase];
      const transfer = elements.find((e) => e.elementId === 'file-transfer');
      const target = {
        source: 'aria-labelledby',
        targetId: 'transfer-label',
        status: phase === 'baseline' ? 'present' : 'missing',
      };
      expect(transfer).toMatchObject({
        indeterminate: false,
        value: 64,
        valueText: '64% uploaded',
        nameTargets: [target],
      });
      expect(clean[phase].elements).toEqual([
        {
          ...transfer,
          nameStatus: 'resolved',
          nameTargets: [target, { source: 'aria-label', status: 'present' }],
        },
      ]);

      const scan = elements.find((e) => e.elementId === 'safety-scan');
      expect(scan).toMatchObject({
        indeterminate: true,
        nameTargets: phase === 'baseline' ? [{ source: 'aria-label', status: 'present' }] : [],
      });
      expect(hidden[phase].elements).toEqual([
        { ...scan, visibility: phase === 'baseline' ? 'exposed' : 'hidden' },
      ]);
    }
  });

  it.each(runs)(
    'matches each control and separates uncertainty in $id',
    ({ baseline, current, expected, result, verified, unresolved }) => {
      const controls = Object.values(expected).flat();
      expect(new Set(controls.map((c) => JSON.stringify([c.documentId, c.elementId]))).size).toBe(
        controls.length,
      );
      expect(baseline.elements).toHaveLength(controls.length);
      expect(current.elements).toHaveLength(controls.length);
      for (const {
        documentId,
        elementId,
        elementKind,
        baselineLocation,
        currentLocation,
      } of controls) {
        const identity = { documentId, elementId, elementKind };
        expect(baseline.elements).toContainEqual(
          expect.objectContaining({ ...identity, location: baselineLocation }),
        );
        expect(current.elements).toContainEqual(
          expect.objectContaining({ ...identity, location: currentLocation }),
        );
      }

      expect(verified).toStrictEqual(expected.verified);
      expect(unresolved).toStrictEqual(expected.unresolved);
      expect(result).toMatchObject({
        rule: 'accessfirst/progressbar-name-loss',
        validatorVersion: '1.0.0',
        baselineSnapshotId: baseline.snapshotId,
        currentSnapshotId: current.snapshotId,
        retained: expected.retained.length,
        hidden: expected.hidden.length,
        inconclusive: expected.inconclusive.length,
        removed: 0,
        roleChanged: 0,
        evidenceClaims: { conformance: false, browserExecuted: false, liveExecution: false },
      });
    },
  );

  it('scores only verified losses one to one across all cases', () => {
    const measured = score(actual, labels);
    const unresolved = runs.flatMap((run) => run.unresolved).length;
    const inconclusive = runs.reduce((sum, run) => sum + run.result.inconclusive, 0);
    console.info('Progressbar labelling corpus v1', { ...measured, unresolved, inconclusive });
    expect(measured).toEqual({ truePositives: 4, extras: 0, misses: 0, precision: 1, recall: 1 });
    expect(unresolved).toBe(2);
    expect(inconclusive).toBe(3);
  });

  it('counts an extra and a miss for the same transfer ID in the wrong document', () => {
    const reused = runs.find(({ id }) => id === 'seeded-reused-transfer-id')!;
    const retained = reused.expected.retained[0]!;
    expect(retained).toMatchObject({ documentId: 'upload-form', elementId: 'file-transfer' });
    expect(reused.verified).toMatchObject([{ ...retained, documentId: 'attachment-frame' }]);
    const wrong = labels.map(({ caseId, finding }) => ({
      caseId,
      finding: caseId === reused.id ? { ...finding, documentId: retained.documentId } : finding,
    }));
    expect(wrong).toHaveLength(actual.length);
    expect(score(actual, wrong)).toEqual({
      truePositives: 3,
      extras: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
