import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareDesignTokenAliasRetargeting } from '../src/design-token-alias-retargeting.js';
import { compareDesignTokenUnits } from '../src/design-token-unit-changes.js';

type Consumer = { theme: string; file: string; line: number; key: string };
type Scored = Consumer & { caseId: string; kind: 'terminal-retargeted' | 'dimension-unit-changed' };
type Unavailable = Consumer & {
  caseId: string;
  kind: 'unresolved-chain' | 'alias-cycle';
  side: 'before' | 'after';
  reason?: string;
};
type CorpusCase = {
  id: string;
  before: Parameters<typeof compareDesignTokenUnits>[0]['before'];
  after: Parameters<typeof compareDesignTokenUnits>[0]['after'];
  usages: Parameters<typeof compareDesignTokenUnits>[0]['usages'];
  expected: Omit<Scored, 'caseId'>[];
  unavailable: Omit<Unavailable, 'caseId'>[];
};
type Corpus = { schemaVersion: number; corpusId: string; scope: string; cases: CorpusCase[] };

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/theme-unit-retarget-corpus-v1/corpus.json', import.meta.url),
);

function identity(item: Scored): string {
  return JSON.stringify([item.caseId, item.theme, item.file, item.line, item.key, item.kind]);
}

function unavailableIdentity(item: Unavailable): string {
  return JSON.stringify([
    item.caseId,
    item.theme,
    item.file,
    item.line,
    item.key,
    item.kind,
    item.side,
    item.reason ?? null,
  ]);
}

function score(expected: readonly Scored[], actual: readonly Scored[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(identity(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function observe(entry: CorpusCase) {
  const input = { before: entry.before, after: entry.after, usages: entry.usages };
  const aliases = compareDesignTokenAliasRetargeting(input);
  const units = compareDesignTokenUnits(input);
  const scored: Scored[] = [
    ...aliases.diagnostics
      .filter((item) => item.code === 'terminal-retargeted')
      .map(({ theme, file, line, key, code }) => ({
        caseId: entry.id,
        theme,
        file,
        line,
        key,
        kind: code,
      })),
    ...units.changes.map(({ theme, file, line, key, code }) => ({
      caseId: entry.id,
      theme,
      file,
      line,
      key,
      kind: code,
    })),
  ];
  const unavailable: Unavailable[] = [
    ...aliases.diagnostics
      .filter((item) => item.code === 'unresolved-chain')
      .map(({ theme, file, line, key, code, side, reason }) => ({
        caseId: entry.id,
        theme,
        file,
        line,
        key,
        kind: code,
        side,
        reason,
      })),
    ...units.unresolved.map(({ theme, file, line, key, code, side }) => ({
      caseId: entry.id,
      theme,
      file,
      line,
      key,
      kind: code === 'alias-cycle' ? ('alias-cycle' as const) : ('unresolved-chain' as const),
      side,
      reason: code,
    })),
  ];
  return { scored, unavailable };
}

describe('VisualGuard paired theme unit and retarget corpus v1', () => {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

  it('matches independent theme, consumer and diagnostic-kind labels one to one', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('theme-unit-retarget-corpus-v1');
    expect(corpus.scope).toMatch(/synthetic/i);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'cycle-repaired-with-clean-head',
      'paired-retarget-and-unit-edits',
    ]);
    const allExpected: Scored[] = [];
    const allActual: Scored[] = [];
    const unavailableExpected: Unavailable[] = [];
    const unavailableActual: Unavailable[] = [];
    for (const entry of corpus.cases) {
      const actual = observe(entry);
      const expected = entry.expected.map((item) => ({ caseId: entry.id, ...item }));
      const unavailable = entry.unavailable.map((item) => ({ caseId: entry.id, ...item }));
      expect(score(expected, actual.scored), entry.id).toEqual({
        truePositives: expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: expected.length,
        recallDenominator: expected.length,
        precision: expected.length ? 1 : null,
        recall: expected.length ? 1 : null,
      });
      const missingUnavailable = unavailable.map(unavailableIdentity);
      expect(actual.unavailable.map(unavailableIdentity).sort()).toEqual(missingUnavailable.sort());
      allExpected.push(...expected);
      allActual.push(...actual.scored);
      unavailableExpected.push(...unavailable);
      unavailableActual.push(...actual.unavailable);
    }
    expect(score(allExpected, allActual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(unavailableExpected).toHaveLength(2);
    expect(unavailableActual.map(({ kind, side, reason }) => [kind, side, reason])).toEqual([
      ['unresolved-chain', 'before', 'alias-cycle'],
      ['alias-cycle', 'before', 'alias-cycle'],
    ]);
    for (const kind of ['terminal-retargeted', 'dimension-unit-changed'] as const) {
      const expected = allExpected.filter((item) => item.kind === kind);
      const actual = allActual.filter((item) => item.kind === kind);
      expect(score(expected, actual)).toMatchObject({
        truePositives: 2,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: 2,
        recallDenominator: 2,
        precision: 1,
        recall: 1,
      });
    }
    expect(
      allActual.filter((item) => item.theme === 'light' && item.key === 'layout-space'),
    ).toHaveLength(2);
    expect(allActual.some((item) => item.theme === 'dark')).toBe(false);
  });

  it('counts a perturbed independent label as one extra and one miss', () => {
    const entry = corpus.cases.find(({ id }) => id === 'paired-retarget-and-unit-edits');
    if (!entry) throw new Error('required paired case missing');
    const actual = observe(entry).scored;
    const expected = entry.expected.map((item) => ({ caseId: entry.id, ...item }));
    const perturbed = expected.map((item, index) =>
      index === 0 ? { ...item, theme: 'dark' } : item,
    );
    expect(score(perturbed, actual)).toMatchObject({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
