import { describe, expect, it } from 'vitest';
import {
  composeDocSmithFileBaseline,
  type BaselineFileStatus,
  type DocSmithBaselineInput,
  type DocSmithFileBaseline,
} from '../src/docsmith-file-baseline.js';

interface FindingKey {
  readonly tool: 'markdownlint' | 'vale';
  readonly ruleId: string;
  readonly path: string;
  readonly line: number;
}

interface CoverageSummary {
  readonly inventoryCount: number;
  readonly markdownlintReviewed: number;
  readonly valeReviewed: number;
  readonly bothReviewed: number;
  readonly eitherReviewed: number;
  readonly neitherReviewed: number;
  readonly neitherPaths: readonly string[];
  readonly evidenceComplete: boolean;
  readonly cleanCreditAllowed: boolean;
  readonly markdownlintStatus: DocSmithFileBaseline['markdownlint']['status'];
  readonly valeStatus: DocSmithFileBaseline['vale']['status'];
}

interface ScoreReport {
  readonly metrics: {
    readonly hits: number;
    readonly misses: number;
    readonly extras: number;
    readonly precision: number | null;
    readonly recall: number | null;
  };
  readonly completeness: CoverageSummary;
  readonly matched: readonly FindingKey[];
  readonly missed: readonly FindingKey[];
  readonly extra: readonly FindingKey[];
}

const INVENTORY = ['docs/alpha.md', 'docs/beta.md', 'docs/delta.md', 'docs/gamma.md'] as const;

const CHANGED_FILES = [
  { path: 'docs/alpha.md', lines: [{ start: 4, end: 4 }] },
  { path: 'docs/beta.md', lines: [{ start: 7, end: 7 }] },
  { path: 'docs/delta.md', lines: [{ start: 12, end: 12 }] },
  { path: 'docs/gamma.md', lines: [{ start: 9, end: 9 }] },
];

function keyOf(finding: FindingKey): string {
  return `${finding.tool}\0${finding.ruleId}\0${finding.path}\0${finding.line}`;
}

function compareFindings(a: FindingKey, b: FindingKey): number {
  const ka = keyOf(a);
  const kb = keyOf(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

function extractAvailableFindings(result: DocSmithFileBaseline): readonly FindingKey[] {
  const markdownFindings: FindingKey[] = result.markdownlint.evidence.diagnostics.map((d) => ({
    tool: 'markdownlint',
    ruleId: d.ruleId,
    path: d.path,
    line: d.startLine,
  }));
  const valeFindings: FindingKey[] = result.vale.evidence.findings.map((f) => ({
    tool: 'vale',
    ruleId: f.check,
    path: f.path,
    line: f.line,
  }));
  return [...markdownFindings, ...valeFindings].sort(compareFindings);
}

function summarizeCoverage(result: DocSmithFileBaseline): CoverageSummary {
  let markdownlintReviewed = 0;
  let valeReviewed = 0;
  let bothReviewed = 0;
  let eitherReviewed = 0;
  const neitherPaths: string[] = [];

  for (const file of result.files) {
    const m = file.markdownlint === 'reviewed';
    const v = file.vale === 'reviewed';
    if (m) markdownlintReviewed += 1;
    if (v) valeReviewed += 1;
    if (m && v) bothReviewed += 1;
    if (m || v) eitherReviewed += 1;
    if (!m && !v) neitherPaths.push(file.path);
  }

  const markdownComplete =
    result.inventory === 'available' &&
    (result.markdownlint.status === 'clean' || result.markdownlint.status === 'findings') &&
    result.markdownlint.evidence.coverage === 'complete' &&
    result.markdownlint.evidence.evidenceLevel === 'static_tool';
  const valeComplete =
    result.inventory === 'available' &&
    (result.vale.status === 'clean' || result.vale.status === 'findings') &&
    result.vale.evidence.evidenceLevel === 'static_tool';
  const allFilesReviewed = result.files.length > 0 && bothReviewed === result.files.length;
  const evidenceComplete = markdownComplete && valeComplete && allFilesReviewed;
  const cleanCreditAllowed =
    evidenceComplete && result.markdownlint.status === 'clean' && result.vale.status === 'clean';

  return {
    inventoryCount: result.files.length,
    markdownlintReviewed,
    valeReviewed,
    bothReviewed,
    eitherReviewed,
    neitherReviewed: neitherPaths.length,
    neitherPaths,
    evidenceComplete,
    cleanCreditAllowed,
    markdownlintStatus: result.markdownlint.status,
    valeStatus: result.vale.status,
  };
}

/**
 * Local one-to-one scorer.
 * Reports exact finding precision and recall separately from evidence completeness.
 */
function scoreBaseline(result: DocSmithFileBaseline, expected: readonly FindingKey[]): ScoreReport {
  const predicted = extractAvailableFindings(result);
  const remainingExpected = new Map<string, FindingKey[]>();
  for (const item of expected) {
    const k = keyOf(item);
    const bucket = remainingExpected.get(k);
    if (bucket) bucket.push(item);
    else remainingExpected.set(k, [item]);
  }

  const matched: FindingKey[] = [];
  const extra: FindingKey[] = [];
  for (const item of predicted) {
    const k = keyOf(item);
    const bucket = remainingExpected.get(k);
    if (bucket && bucket.length > 0) {
      bucket.pop();
      matched.push(item);
    } else {
      extra.push(item);
    }
  }

  const missed: FindingKey[] = [];
  for (const bucket of remainingExpected.values()) {
    missed.push(...bucket);
  }
  missed.sort(compareFindings);

  const hits = matched.length;
  const misses = missed.length;
  const extras = extra.length;
  const precision = hits + extras === 0 ? null : hits / (hits + extras);
  const recall = hits + misses === 0 ? null : hits / (hits + misses);

  return {
    metrics: { hits, misses, extras, precision, recall },
    completeness: summarizeCoverage(result),
    matched,
    missed,
    extra,
  };
}

function makeInput(
  markdownStatuses: Readonly<Record<(typeof INVENTORY)[number], BaselineFileStatus>>,
  valeStatuses: Readonly<Record<(typeof INVENTORY)[number], BaselineFileStatus>>,
  findings: readonly FindingKey[],
): DocSmithBaselineInput {
  const markdownDiagnostics = findings
    .filter(
      (f) =>
        f.tool === 'markdownlint' &&
        markdownStatuses[f.path as (typeof INVENTORY)[number]] === 'reviewed',
    )
    .map((f) => ({ path: f.path, ruleId: f.ruleId, startLine: f.line }));

  const valeObservations = findings
    .filter(
      (f) => f.tool === 'vale' && valeStatuses[f.path as (typeof INVENTORY)[number]] === 'reviewed',
    )
    .map((f) => ({
      path: f.path,
      check: f.ruleId,
      severity: f.ruleId === 'Vale.Terms' ? ('error' as const) : ('warning' as const),
      line: f.line,
    }));

  return {
    inventory: [...INVENTORY],
    changedFiles: CHANGED_FILES,
    markdownlint: {
      execution: 'completed',
      provenance: { toolName: 'markdownlint', toolVersion: '0.35.0', tier: 0 },
      files: INVENTORY.map((path) => ({ path, status: markdownStatuses[path] })),
      diagnostics: markdownDiagnostics,
    },
    vale: {
      execution: 'completed',
      toolVersion: '3.9.5',
      files: INVENTORY.map((path) => ({ path, status: valeStatuses[path] })),
      observations: valeObservations,
    },
  };
}

// Independently labelled synthetic ground-truth findings for the base snapshot.
// Includes a shared coordinate (docs/alpha.md:4) with independent markdownlint and Vale diagnostics.
const BASE_TRUTH: readonly FindingKey[] = [
  { tool: 'markdownlint', ruleId: 'MD022', path: 'docs/alpha.md', line: 4 },
  { tool: 'vale', ruleId: 'Vale.Spelling', path: 'docs/alpha.md', line: 4 },
  { tool: 'markdownlint', ruleId: 'MD026', path: 'docs/beta.md', line: 7 },
  { tool: 'vale', ruleId: 'Vale.Terms', path: 'docs/gamma.md', line: 9 },
];

// Independently labelled synthetic ground-truth findings for the later snapshot
// where the markdownlint finding moves from docs/beta.md:7 to previously unmeasured docs/delta.md:12.
const MOVED_TRUTH: readonly FindingKey[] = [
  { tool: 'markdownlint', ruleId: 'MD022', path: 'docs/alpha.md', line: 4 },
  { tool: 'vale', ruleId: 'Vale.Spelling', path: 'docs/alpha.md', line: 4 },
  { tool: 'markdownlint', ruleId: 'MD032', path: 'docs/delta.md', line: 12 },
  { tool: 'vale', ruleId: 'Vale.Terms', path: 'docs/gamma.md', line: 9 },
];

describe('DocSmith complementary coverage replay', () => {
  it('compares aligned skips, complementary skips, neither-tool gap, and full measurement', () => {
    const aligned = composeDocSmithFileBaseline(
      makeInput(
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'skipped',
          'docs/delta.md': 'skipped',
        },
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'skipped',
          'docs/delta.md': 'skipped',
        },
        BASE_TRUTH,
      ),
    );

    const complementary = composeDocSmithFileBaseline(
      makeInput(
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'skipped',
          'docs/delta.md': 'skipped',
        },
        {
          'docs/alpha.md': 'skipped',
          'docs/beta.md': 'skipped',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'reviewed',
        },
        BASE_TRUTH,
      ),
    );

    const neitherGap = composeDocSmithFileBaseline(
      makeInput(
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'skipped',
          'docs/delta.md': 'skipped',
        },
        {
          'docs/alpha.md': 'skipped',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'skipped',
        },
        BASE_TRUTH,
      ),
    );

    const full = composeDocSmithFileBaseline(
      makeInput(
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'reviewed',
        },
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'reviewed',
        },
        BASE_TRUTH,
      ),
    );

    // Check individual file states against the admitted inventory.
    expect(aligned.files).toEqual([
      { path: 'docs/alpha.md', markdownlint: 'reviewed', vale: 'reviewed' },
      { path: 'docs/beta.md', markdownlint: 'reviewed', vale: 'reviewed' },
      { path: 'docs/delta.md', markdownlint: 'skipped', vale: 'skipped' },
      { path: 'docs/gamma.md', markdownlint: 'skipped', vale: 'skipped' },
    ]);
    expect(complementary.files).toEqual([
      { path: 'docs/alpha.md', markdownlint: 'reviewed', vale: 'skipped' },
      { path: 'docs/beta.md', markdownlint: 'reviewed', vale: 'skipped' },
      { path: 'docs/delta.md', markdownlint: 'skipped', vale: 'reviewed' },
      { path: 'docs/gamma.md', markdownlint: 'skipped', vale: 'reviewed' },
    ]);
    expect(neitherGap.files).toEqual([
      { path: 'docs/alpha.md', markdownlint: 'reviewed', vale: 'skipped' },
      { path: 'docs/beta.md', markdownlint: 'reviewed', vale: 'reviewed' },
      { path: 'docs/delta.md', markdownlint: 'skipped', vale: 'skipped' },
      { path: 'docs/gamma.md', markdownlint: 'skipped', vale: 'reviewed' },
    ]);
    expect(full.files).toEqual([
      { path: 'docs/alpha.md', markdownlint: 'reviewed', vale: 'reviewed' },
      { path: 'docs/beta.md', markdownlint: 'reviewed', vale: 'reviewed' },
      { path: 'docs/delta.md', markdownlint: 'reviewed', vale: 'reviewed' },
      { path: 'docs/gamma.md', markdownlint: 'reviewed', vale: 'reviewed' },
    ]);

    const alignedScore = scoreBaseline(aligned, BASE_TRUTH);
    const complementaryScore = scoreBaseline(complementary, BASE_TRUTH);
    const neitherScore = scoreBaseline(neitherGap, BASE_TRUTH);
    const fullScore = scoreBaseline(full, BASE_TRUTH);

    // Same per-tool count (2 each), changing intersection (2 -> 0 -> 1 -> 4).
    expect(alignedScore.completeness).toMatchObject({
      markdownlintReviewed: 2,
      valeReviewed: 2,
      bothReviewed: 2,
      eitherReviewed: 2,
      neitherReviewed: 2,
      neitherPaths: ['docs/delta.md', 'docs/gamma.md'],
      evidenceComplete: false,
      cleanCreditAllowed: false,
    });
    expect(complementaryScore.completeness).toMatchObject({
      markdownlintReviewed: 2,
      valeReviewed: 2,
      bothReviewed: 0,
      eitherReviewed: 4,
      neitherReviewed: 0,
      neitherPaths: [],
      evidenceComplete: false,
      cleanCreditAllowed: false,
    });
    expect(neitherScore.completeness).toMatchObject({
      markdownlintReviewed: 2,
      valeReviewed: 2,
      bothReviewed: 1,
      eitherReviewed: 3,
      neitherReviewed: 1,
      neitherPaths: ['docs/delta.md'],
      evidenceComplete: false,
      cleanCreditAllowed: false,
    });
    expect(fullScore.completeness).toMatchObject({
      markdownlintReviewed: 4,
      valeReviewed: 4,
      bothReviewed: 4,
      eitherReviewed: 4,
      neitherReviewed: 0,
      neitherPaths: [],
      evidenceComplete: true,
      cleanCreditAllowed: false,
    });

    // Shared coordinate (docs/alpha.md:4) retains independent markdownlint and Vale diagnostics.
    expect(alignedScore.matched).toEqual([
      { tool: 'markdownlint', ruleId: 'MD022', path: 'docs/alpha.md', line: 4 },
      { tool: 'markdownlint', ruleId: 'MD026', path: 'docs/beta.md', line: 7 },
      { tool: 'vale', ruleId: 'Vale.Spelling', path: 'docs/alpha.md', line: 4 },
    ]);
    expect(alignedScore.metrics).toEqual({
      hits: 3,
      misses: 1,
      extras: 0,
      precision: 1,
      recall: 0.75,
    });

    // Complementary skips cover docs/gamma.md via Vale, but lose docs/alpha.md from Vale.
    expect(complementaryScore.missed).toEqual([
      { tool: 'vale', ruleId: 'Vale.Spelling', path: 'docs/alpha.md', line: 4 },
    ]);
    expect(complementaryScore.metrics).toEqual({
      hits: 3,
      misses: 1,
      extras: 0,
      precision: 1,
      recall: 0.75,
    });

    // Neither-tool scenario reviews docs/gamma.md with Vale but still skips docs/alpha.md in Vale.
    expect(neitherScore.missed).toEqual([
      { tool: 'vale', ruleId: 'Vale.Spelling', path: 'docs/alpha.md', line: 4 },
    ]);
    expect(neitherScore.metrics).toEqual({
      hits: 3,
      misses: 1,
      extras: 0,
      precision: 1,
      recall: 0.75,
    });

    // Full replay recovers every independent finding on every file.
    expect(fullScore.metrics).toEqual({ hits: 4, misses: 0, extras: 0, precision: 1, recall: 1 });
    expect(fullScore.missed).toEqual([]);
    expect(fullScore.extra).toEqual([]);
  });

  it('catches a finding moving to a previously unmeasured file only once fully measured', () => {
    const partial = composeDocSmithFileBaseline(
      makeInput(
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'skipped',
          'docs/delta.md': 'skipped',
        },
        {
          'docs/alpha.md': 'skipped',
          'docs/beta.md': 'skipped',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'reviewed',
        },
        MOVED_TRUTH,
      ),
    );

    const full = composeDocSmithFileBaseline(
      makeInput(
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'reviewed',
        },
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'reviewed',
        },
        MOVED_TRUTH,
      ),
    );

    const partialScore = scoreBaseline(partial, MOVED_TRUTH);
    expect(partialScore.metrics).toEqual({
      hits: 2,
      misses: 2,
      extras: 0,
      precision: 1,
      recall: 0.5,
    });
    expect(partialScore.missed).toEqual([
      { tool: 'markdownlint', ruleId: 'MD032', path: 'docs/delta.md', line: 12 },
      { tool: 'vale', ruleId: 'Vale.Spelling', path: 'docs/alpha.md', line: 4 },
    ]);
    expect(partialScore.completeness.evidenceComplete).toBe(false);

    const fullScore = scoreBaseline(full, MOVED_TRUTH);
    expect(fullScore.metrics).toEqual({ hits: 4, misses: 0, extras: 0, precision: 1, recall: 1 });
    expect(fullScore.completeness.evidenceComplete).toBe(true);
  });

  it('prevents clean credit for an incomplete pair even when every file is reviewed by one tool', () => {
    const complementaryEmpty = composeDocSmithFileBaseline(
      makeInput(
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'skipped',
          'docs/delta.md': 'skipped',
        },
        {
          'docs/alpha.md': 'skipped',
          'docs/beta.md': 'skipped',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'reviewed',
        },
        [],
      ),
    );

    expect(complementaryEmpty.markdownlint.status).toBe('incomplete');
    expect(complementaryEmpty.markdownlint.evidence.status).toBe('unavailable');
    expect(complementaryEmpty.markdownlint.evidence.coverage).toBe('unavailable');
    expect(complementaryEmpty.markdownlint.evidence.reviewedFileCount).toBeNull();
    expect(complementaryEmpty.markdownlint.evidence).not.toHaveProperty('evidenceLevel');

    expect(complementaryEmpty.vale.status).toBe('incomplete');
    expect(complementaryEmpty.vale.evidence.evidenceLevel).toBeNull();

    const incompleteScore = scoreBaseline(complementaryEmpty, []);
    expect(incompleteScore.completeness).toMatchObject({
      eitherReviewed: 4,
      bothReviewed: 0,
      neitherReviewed: 0,
      evidenceComplete: false,
      cleanCreditAllowed: false,
    });
    expect(incompleteScore.metrics).toEqual({
      hits: 0,
      misses: 0,
      extras: 0,
      precision: null,
      recall: null,
    });

    const fullEmpty = composeDocSmithFileBaseline(
      makeInput(
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'reviewed',
        },
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'reviewed',
        },
        [],
      ),
    );

    expect(fullEmpty.markdownlint.status).toBe('clean');
    expect(fullEmpty.markdownlint.evidence.coverage).toBe('complete');
    expect(fullEmpty.markdownlint.evidence.evidenceLevel).toBe('static_tool');
    expect(fullEmpty.vale.status).toBe('clean');
    expect(fullEmpty.vale.evidence.evidenceLevel).toBe('static_tool');

    const fullEmptyScore = scoreBaseline(fullEmpty, []);
    expect(fullEmptyScore.completeness).toMatchObject({
      bothReviewed: 4,
      evidenceComplete: true,
      cleanCreditAllowed: true,
    });
  });

  it('scores a wrong-location control as one miss and one extra under exact one-to-one matching', () => {
    const expected: readonly FindingKey[] = [
      { tool: 'markdownlint', ruleId: 'MD022', path: 'docs/alpha.md', line: 4 },
      { tool: 'vale', ruleId: 'Vale.Spelling', path: 'docs/alpha.md', line: 4 },
    ];
    // Shifted markdownlint finding from line 4 to line 5 (wrong-location control).
    const shiftedObserved: readonly FindingKey[] = [
      { tool: 'markdownlint', ruleId: 'MD022', path: 'docs/alpha.md', line: 5 },
      { tool: 'vale', ruleId: 'Vale.Spelling', path: 'docs/alpha.md', line: 4 },
    ];

    const result = composeDocSmithFileBaseline(
      makeInput(
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'reviewed',
        },
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'reviewed',
        },
        shiftedObserved,
      ),
    );

    const score = scoreBaseline(result, expected);
    expect(score.metrics).toEqual({
      hits: 1,
      misses: 1,
      extras: 1,
      precision: 0.5,
      recall: 0.5,
    });
    expect(score.missed).toEqual([
      { tool: 'markdownlint', ruleId: 'MD022', path: 'docs/alpha.md', line: 4 },
    ]);
    expect(score.extra).toEqual([
      { tool: 'markdownlint', ruleId: 'MD022', path: 'docs/alpha.md', line: 5 },
    ]);
    expect(score.completeness.evidenceComplete).toBe(true);
    expect(score.completeness.cleanCreditAllowed).toBe(false);
  });

  it('keeps local precision and recall separate from incomplete evidence', () => {
    // Only findings present on the reviewed subset are expected here,
    // so local precision and recall are both 1 while evidence remains incomplete.
    const subsetTruth: readonly FindingKey[] = [
      { tool: 'markdownlint', ruleId: 'MD022', path: 'docs/alpha.md', line: 4 },
      { tool: 'vale', ruleId: 'Vale.Terms', path: 'docs/gamma.md', line: 9 },
    ];

    const result = composeDocSmithFileBaseline(
      makeInput(
        {
          'docs/alpha.md': 'reviewed',
          'docs/beta.md': 'reviewed',
          'docs/gamma.md': 'skipped',
          'docs/delta.md': 'skipped',
        },
        {
          'docs/alpha.md': 'skipped',
          'docs/beta.md': 'skipped',
          'docs/gamma.md': 'reviewed',
          'docs/delta.md': 'reviewed',
        },
        subsetTruth,
      ),
    );

    const score = scoreBaseline(result, subsetTruth);
    expect(score.metrics).toEqual({ hits: 2, misses: 0, extras: 0, precision: 1, recall: 1 });
    expect(score.completeness.evidenceComplete).toBe(false);
    expect(score.completeness.cleanCreditAllowed).toBe(false);
    expect(score.completeness.markdownlintStatus).toBe('incomplete');
    expect(score.completeness.valeStatus).toBe('incomplete');
  });
});
