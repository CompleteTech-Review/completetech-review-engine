import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DESIGN_TOKEN_UNIT_CHANGES_VERSION,
  compareDesignTokenUnits,
  type DesignTokenUnitChangeDiagnostic,
  type DesignTokenUnitChangesInput,
  type DesignTokenUnitUnprovenCode,
  type DesignTokenUnitUnprovenDiagnostic,
} from '../src/design-token-unit-changes.js';

interface ExpectedUnitChange {
  readonly code: 'dimension-unit-changed';
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly beforeTheme: string;
  readonly beforeTerminalUnit: string;
  readonly afterTheme: string;
  readonly afterTerminalUnit: string;
}

interface ExpectedUnresolved {
  readonly code: DesignTokenUnitUnprovenCode;
  readonly side: 'before' | 'after';
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly reference?: string;
}

interface CorpusCase {
  readonly id: string;
  readonly kind: 'change' | 'clean' | 'unknown';
  readonly description: string;
  readonly input: DesignTokenUnitChangesInput;
  readonly expected: {
    readonly changes: readonly ExpectedUnitChange[];
    readonly unresolved: readonly ExpectedUnresolved[];
  };
}

interface Corpus {
  readonly version: number;
  readonly corpusId: string;
  readonly description: string;
  readonly cases: readonly CorpusCase[];
}

interface OutcomeScore {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/dimension-unit-corpus-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'deep-alias-and-stable-theme',
  'theme-rename-explicit-mapping',
  'two-distinct-source-usages',
  'unit-preserving-retargeting',
  'corrected-revision',
  'incomplete-and-unresolved-chains',
] as const;

const visualClaimPattern =
  /\b(pixel[-_ ]?(diff|match|level)|screenshot|rendered|rendering|layout[-_ ]?shift|visual[-_ ]?regression)\b/i;

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpusId).toBe('dimension-unit-corpus-v1');
  const ids = corpus.cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

function projectChange(
  item: DesignTokenUnitChangeDiagnostic | ExpectedUnitChange,
): ExpectedUnitChange {
  if ('before' in item) {
    return {
      code: item.code,
      theme: item.theme,
      file: item.file,
      line: item.line,
      key: item.key,
      beforeTheme: item.before.theme,
      beforeTerminalUnit: item.before.unit,
      afterTheme: item.after.theme,
      afterTerminalUnit: item.after.unit,
    };
  }
  return {
    code: item.code,
    theme: item.theme,
    file: item.file,
    line: item.line,
    key: item.key,
    beforeTheme: item.beforeTheme,
    beforeTerminalUnit: item.beforeTerminalUnit,
    afterTheme: item.afterTheme,
    afterTerminalUnit: item.afterTerminalUnit,
  };
}

function projectUnresolved(
  item: DesignTokenUnitUnprovenDiagnostic | ExpectedUnresolved,
): ExpectedUnresolved {
  return {
    code: item.code,
    side: item.side,
    theme: item.theme,
    file: item.file,
    line: item.line,
    key: item.key,
    ...(item.reference === undefined ? {} : { reference: item.reference }),
  };
}

function changeKey(item: ExpectedUnitChange): string {
  return JSON.stringify([
    item.code,
    item.theme,
    item.file,
    item.line,
    item.key,
    item.beforeTheme,
    item.beforeTerminalUnit,
    item.afterTheme,
    item.afterTerminalUnit,
  ]);
}

function unresolvedKey(item: ExpectedUnresolved): string {
  return JSON.stringify([
    item.code,
    item.side,
    item.theme,
    item.file,
    item.line,
    item.key,
    item.reference ?? null,
  ]);
}

function scoreOneToOne<T>(
  expected: readonly T[],
  actual: readonly T[],
  keyOf: (item: T) => string,
): OutcomeScore {
  const remaining = expected.map(keyOf);
  let truePositives = 0;
  for (const item of actual) {
    const key = keyOf(item);
    const index = remaining.indexOf(key);
    if (index === -1) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

describe('dimension unit change corpus v1', () => {
  it('replays every hand-labeled case and keeps unknown cases separate from clean ones', () => {
    const corpus = loadCorpus();
    const expectedChanges: ExpectedUnitChange[] = [];
    const actualChanges: ExpectedUnitChange[] = [];
    const expectedUnresolved: ExpectedUnresolved[] = [];
    const actualUnresolved: ExpectedUnresolved[] = [];

    const cleanCaseIds: string[] = [];
    const unknownCaseIds: string[] = [];
    const changeCaseIds: string[] = [];

    for (const item of corpus.cases) {
      const result = compareDesignTokenUnits(item.input);
      expect(result.comparatorVersion, `${item.id}: comparatorVersion`).toBe(
        DESIGN_TOKEN_UNIT_CHANGES_VERSION,
      );
      expect(JSON.stringify(result), `${item.id}: no visual or pixel-level claims`).not.toMatch(
        visualClaimPattern,
      );

      const projectedChanges = result.changes.map(projectChange);
      const projectedExpectedChanges = item.expected.changes.map(projectChange);
      const projectedUnresolved = result.unresolved.map(projectUnresolved);
      const projectedExpectedUnresolved = item.expected.unresolved.map(projectUnresolved);

      const changeScore = scoreOneToOne(projectedExpectedChanges, projectedChanges, changeKey);
      const unresolvedScore = scoreOneToOne(
        projectedExpectedUnresolved,
        projectedUnresolved,
        unresolvedKey,
      );

      expect(changeScore.falsePositives, `${item.id}: unexpected unit-change extras`).toBe(0);
      expect(changeScore.misses, `${item.id}: unexpected unit-change misses`).toBe(0);
      expect(unresolvedScore.falsePositives, `${item.id}: unexpected unresolved extras`).toBe(0);
      expect(unresolvedScore.misses, `${item.id}: unexpected unresolved misses`).toBe(0);

      if (item.kind === 'clean') {
        expect(projectedChanges, `${item.id}: clean case has no unit changes`).toEqual([]);
        expect(projectedUnresolved, `${item.id}: clean case has no unresolved entries`).toEqual([]);
        cleanCaseIds.push(item.id);
      } else if (item.kind === 'unknown') {
        expect(projectedChanges, `${item.id}: unknown case emits no unit changes`).toEqual([]);
        expect(
          projectedUnresolved.length,
          `${item.id}: unknown case stays separate with unresolved diagnostics`,
        ).toBeGreaterThan(0);
        unknownCaseIds.push(item.id);
      } else {
        expect(
          projectedChanges.length,
          `${item.id}: change case emits unit changes`,
        ).toBeGreaterThan(0);
        expect(projectedUnresolved, `${item.id}: change case has no unresolved entries`).toEqual(
          [],
        );
        changeCaseIds.push(item.id);
      }

      expectedChanges.push(...projectedExpectedChanges);
      actualChanges.push(...projectedChanges);
      expectedUnresolved.push(...projectedExpectedUnresolved);
      actualUnresolved.push(...projectedUnresolved);
    }

    expect(changeCaseIds.sort()).toEqual([
      'deep-alias-and-stable-theme',
      'theme-rename-explicit-mapping',
      'two-distinct-source-usages',
    ]);
    expect(cleanCaseIds.sort()).toEqual(['corrected-revision', 'unit-preserving-retargeting']);
    expect(unknownCaseIds).toEqual(['incomplete-and-unresolved-chains']);

    const unitChangeScore = scoreOneToOne(expectedChanges, actualChanges, changeKey);
    const unresolvedScore = scoreOneToOne(expectedUnresolved, actualUnresolved, unresolvedKey);

    console.info('dimension-unit-corpus-v1 changes', unitChangeScore);
    console.info('dimension-unit-corpus-v1 unresolved', unresolvedScore);

    expect(unitChangeScore).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(unresolvedScore).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
  });

  it('detects both extras and misses when a label is perturbed and handles duplicate observations', () => {
    const corpus = loadCorpus();
    const twoUsages = corpus.cases.find((item) => item.id === 'two-distinct-source-usages');
    expect(twoUsages).toBeDefined();

    const actual = compareDesignTokenUnits(twoUsages!.input).changes.map(projectChange);
    expect(actual).toHaveLength(2);

    const perturbed: ExpectedUnitChange[] = [
      { ...twoUsages!.expected.changes[0]!, afterTerminalUnit: 'rem' },
      twoUsages!.expected.changes[1]!,
    ];
    expect(scoreOneToOne(perturbed, actual, changeKey)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 0.5,
      recall: 0.5,
    });

    // Duplicate actual observation cannot consume the same label twice.
    expect(scoreOneToOne(twoUsages!.expected.changes, [...actual, actual[0]!], changeKey)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precisionDenominator: 3,
      recallDenominator: 2,
      precision: 2 / 3,
      recall: 1,
    });

    // Zero denominators return null rather than NaN.
    expect(scoreOneToOne([], [], changeKey)).toEqual({
      truePositives: 0,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 0,
      recallDenominator: 0,
      precision: null,
      recall: null,
    });
  });
});
