import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareAriaLabelTargetTextLoss,
  type AriaLabelTargetTextObservation,
} from '../src/aria-label-target-text-loss.js';
import {
  evaluateAriaProgressbarNameLoss,
  type AriaProgressbarSnapshotElement,
} from '../src/aria-progressbar-name-loss.js';
import type { AriaRelationshipNode } from '../src/aria-relationship-targets.js';

type Case = {
  id: string;
  owner: { document: string; treeScope: string; path: string; line: number; reference: string };
  targets: {
    id: string;
    scope: string;
    path: string;
    line: number;
    before: 'nonempty' | 'empty' | 'unknown';
    after: 'nonempty' | 'empty' | 'unknown';
    observeAfter?: boolean;
  }[];
  progressbars: {
    id: string;
    before: 'resolved' | 'missing' | 'indeterminate' | 'unavailable' | 'unsupported';
    after: 'resolved' | 'missing' | 'indeterminate' | 'unavailable' | 'unsupported';
    beforeLine: number;
    afterLine: number;
    afterNamingEvidenceSupplied?: boolean;
    indeterminate?: boolean;
    afterNameTargets: NonNullable<AriaProgressbarSnapshotElement['nameTargets']>;
  }[];
  expected: {
    textLoss: {
      owner: { document: string; treeScope: string; location: { path: string; line: number } };
      referenceIds: string[];
      beforeTargets: { path: string; line: number }[];
      afterTargets: { path: string; line: number }[];
    }[];
    uncertainties: {
      reason: string;
      document: string;
      treeScope: string;
      location: { path: string; line: number };
    }[];
    nameLoss: {
      documentId: string;
      elementId: string;
      baselineLocation: { path: string; line: number };
      currentLocation: { path: string; line: number };
      lossReason: string;
      missingTargetIds: string[];
      labelCount: number;
    }[];
  };
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/accessible-label-contributors-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'multi-target-one-survives',
  'multi-target-all-lost',
  'duplicate-id-in-distinct-tree-scopes',
  'referenced-text-lost-other-name-source-survives',
  'unknown-text-and-missing-observation',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

function score(actual: readonly object[], expected: readonly object[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(item));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function loadCorpus(): Case[] {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { version: number; cases: Case[] };
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus.cases;
}

function evaluate(item: Case) {
  const owner = item.owner;
  const nodes: AriaRelationshipNode[] = [
    {
      location: { path: owner.path, line: owner.line },
      treeScope: owner.treeScope,
      ariaLabelledby: owner.reference,
    },
    ...item.targets.map((target) => ({
      location: { path: target.path, line: target.line },
      treeScope: target.scope,
      id: target.id,
    })),
  ];
  const toTarget = (
    textAlternative: AriaLabelTargetTextObservation['textAlternative'],
    target: Case['targets'][number],
  ): AriaLabelTargetTextObservation => ({
    document: owner.document,
    treeScope: target.scope,
    id: target.id,
    location: { path: target.path, line: target.line },
    textAlternative,
  });
  const targetResult = compareAriaLabelTargetTextLoss({
    before: {
      relationships: {
        documents: [{ id: owner.document, complete: true, dynamicContent: false, nodes }],
      },
      targets: item.targets.map((target) => toTarget(target.before, target)),
    },
    after: {
      relationships: {
        documents: [{ id: owner.document, complete: true, dynamicContent: false, nodes }],
      },
      targets: item.targets
        .filter((target) => target.observeAfter !== false)
        .map((target) => toTarget(target.after, target)),
    },
  });
  const progressbarElements = (current: boolean): AriaProgressbarSnapshotElement[] =>
    item.progressbars.map((progressbar) => ({
      documentId: owner.document,
      elementId: progressbar.id,
      elementKind: 'aria',
      role: 'progressbar',
      visibility: 'exposed',
      nameStatus: current ? progressbar.after : progressbar.before,
      namingEvidenceSupplied: current ? progressbar.afterNamingEvidenceSupplied !== false : true,
      location: {
        path: 'src/progress.tsx',
        line: current ? progressbar.afterLine : progressbar.beforeLine,
      },
      ...(current && progressbar.afterNameTargets.length > 0
        ? { nameTargets: progressbar.afterNameTargets }
        : {}),
      ...(progressbar.indeterminate ? { indeterminate: true } : {}),
    }));
  const nameResult = evaluateAriaProgressbarNameLoss(
    { snapshotId: 'baseline-1', complete: true, elements: progressbarElements(false) },
    { snapshotId: 'current-1', complete: true, elements: progressbarElements(true) },
  );

  return {
    textLoss: targetResult.findings.map(
      ({ owner: findingOwner, referenceIds, beforeTargets, afterTargets }) => ({
        owner: findingOwner,
        referenceIds,
        beforeTargets,
        afterTargets,
      }),
    ),
    uncertainties: targetResult.uncertainties,
    nameLoss: nameResult.findings.map(
      ({
        documentId,
        elementId,
        baselineLocation,
        currentLocation,
        lossReason,
        missingTargetIds,
        labelCount,
      }) => ({
        documentId,
        elementId,
        baselineLocation: { path: baselineLocation.path, line: baselineLocation.line },
        currentLocation: { path: currentLocation.path, line: currentLocation.line },
        lossReason,
        missingTargetIds,
        labelCount,
      }),
    ),
  };
}

describe('accessible label contributors corpus v1', () => {
  it('replays independent text-loss and accessible-name labels with exact attribution', () => {
    const cases = loadCorpus();
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let cleanFalsePositives = 0;
    for (const item of cases) {
      const actual = evaluate(item);
      for (const key of ['textLoss', 'uncertainties', 'nameLoss'] as const) {
        const measured = score(actual[key], item.expected[key]);
        expect(measured.extras, `${item.id}/${key}: extra or misattributed labels`).toBe(0);
        expect(measured.misses, `${item.id}/${key}: missed labels`).toBe(0);
        if (item.id === 'multi-target-one-survives') cleanFalsePositives += measured.extras;
        if (key !== 'uncertainties') {
          totals.truePositives += measured.truePositives;
          totals.extras += measured.extras;
          totals.misses += measured.misses;
        }
      }
    }
    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    expect(totals).toEqual({ truePositives: 4, extras: 0, misses: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
    expect(cleanFalsePositives).toBe(0);
  });

  it('counts exact owner and target locations once and rejects a wrong owner attribution', () => {
    const item = loadCorpus().find(({ id }) => id === 'multi-target-all-lost')!;
    const actual = evaluate(item).textLoss;
    const wrong = item.expected.textLoss.map((finding) => ({
      ...finding,
      owner: { ...finding.owner, location: { ...finding.owner.location, line: 999 } },
    }));
    expect(score(actual, wrong)).toEqual({ truePositives: 0, extras: 1, misses: 1 });
  });
});
