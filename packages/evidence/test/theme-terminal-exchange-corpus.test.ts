import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenAliasRetargeting,
  type DesignTokenAliasRetargetingInput,
  type DesignTokenAliasRetargetingDiagnostic,
  type DesignTokenAliasRetargetedDiagnostic,
  type DesignTokenAliasUnresolvedDiagnostic,
} from '../src/design-token-alias-retargeting.js';

type Retargeted = DesignTokenAliasRetargetedDiagnostic;
type Unresolved = DesignTokenAliasUnresolvedDiagnostic;
interface CorpusCase extends DesignTokenAliasRetargetingInput {
  id: string;
  expected: Retargeted[];
  unresolved: Unresolved[];
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/theme-terminal-exchange-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredCaseIds = [
  'seeded-terminal-exchange-and-unresolved-paths',
  'clean-stable-terminal-identities',
];

function sameRetarget(left: Retargeted, right: Retargeted): boolean {
  return (
    left.code === right.code &&
    left.theme === right.theme &&
    left.themeFile === right.themeFile &&
    left.file === right.file &&
    left.line === right.line &&
    left.key === right.key &&
    left.beforeTerminalKey === right.beforeTerminalKey &&
    left.afterTerminalKey === right.afterTerminalKey
  );
}

function sameUnresolved(left: Unresolved, right: Unresolved): boolean {
  return (
    left.code === right.code &&
    left.reason === right.reason &&
    left.side === right.side &&
    left.theme === right.theme &&
    left.themeFile === right.themeFile &&
    left.file === right.file &&
    left.line === right.line &&
    left.key === right.key &&
    left.reference === right.reference
  );
}

function score(expected: readonly Retargeted[], actual: readonly Retargeted[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => sameRetarget(label, observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus;
}

function retargets(diagnostics: readonly DesignTokenAliasRetargetingDiagnostic[]): Retargeted[] {
  return diagnostics.filter((item): item is Retargeted => item.code === 'terminal-retargeted');
}

function unresolved(diagnostics: readonly DesignTokenAliasRetargetingDiagnostic[]): Unresolved[] {
  return diagnostics.filter((item): item is Unresolved => item.code === 'unresolved-chain');
}

describe('VisualGuard terminal exchange corpus v1', () => {
  it('matches hand labels one to one per case and keeps unresolved paths out of retarget scores', () => {
    const corpus = loadCorpus();
    const expected: Retargeted[] = [];
    const actual: Retargeted[] = [];

    for (const item of corpus.cases) {
      const result = compareDesignTokenAliasRetargeting(item);
      const observations = retargets(result.diagnostics);
      const unresolvedObservations = unresolved(result.diagnostics);
      const caseScore = score(item.expected, observations);
      expect(caseScore.falsePositives, `${item.id}: unexpected retargets`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing retargets`).toBe(0);
      expect(unresolvedObservations).toHaveLength(item.unresolved.length);
      for (const label of item.unresolved) {
        const index = unresolvedObservations.findIndex((observation) =>
          sameUnresolved(label, observation),
        );
        expect(index, `${item.id}: unresolved identity not observed`).toBeGreaterThanOrEqual(0);
        unresolvedObservations.splice(index, 1);
      }
      expect(unresolvedObservations, `${item.id}: unexpected unresolved observations`).toEqual([]);
      expected.push(...item.expected);
      actual.push(...observations);
    }

    const measured = score(expected, actual);
    console.info('supported terminal retargets', measured);
    expect(measured).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('demonstrates scoring failure when one expected usage label is perturbed', () => {
    const item = loadCorpus().cases.find(
      (candidate) => candidate.id === 'seeded-terminal-exchange-and-unresolved-paths',
    )!;
    const actual = retargets(compareDesignTokenAliasRetargeting(item).diagnostics);
    const wrongLabels = item.expected.map((label, index) =>
      index === 0 ? { ...label, key: 'wrong-token' } : label,
    );
    expect(score(wrongLabels, actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('keeps the seeded exchange terminal key set and unaffected theme stable', () => {
    const item = loadCorpus().cases[0]!;
    const inventoryKeys = (side: 'before' | 'after', themeName: string) =>
      item[side].themes
        .find((theme) => theme.name === themeName)!
        .tokens.map((token) => token.key)
        .sort();
    for (const theme of ['light', 'dark']) {
      expect(inventoryKeys('before', theme)).toEqual(inventoryKeys('after', theme));
    }
    expect(
      retargets(compareDesignTokenAliasRetargeting(item).diagnostics).map((item) => item.theme),
    ).toEqual(['light', 'light']);
  });
});
