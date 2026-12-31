import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import { projectFrameworkLintEvidence } from '../src/framework-lint-evidence.js';
import type { JsonEvidenceOrigin } from '../src/json-normalizer.js';

interface ObservationLabel {
  kind: 'diagnostic' | 'parser_failure';
  ruleId: string | null;
  name: string;
  status: 'diagnostic' | 'error';
  severity: 'high' | 'medium' | 'info';
  path: string;
  startLine: number | null;
  endLine: number | null;
  change: 'changed_line' | 'changed_file' | 'unchanged_file' | 'unmapped';
}

interface ExpectedAttribution {
  format: 'eslint-json';
  origin: JsonEvidenceOrigin;
  source: 'model' | 'static_tool';
  evidenceLevel: 'model_inferred' | 'static_tool';
  tier: 0;
  tool: { name: string; version: string };
  reportedSuccess: boolean | null;
}

interface CorpusCase {
  id: string;
  outcome: 'determinate' | 'unknown';
  origin: JsonEvidenceOrigin;
  report?: unknown;
  sharedReportKey?: string;
  expected: {
    attribution: ExpectedAttribution;
    observations: ObservationLabel[];
  };
}

interface Corpus {
  version: number;
  provenance: { toolName: 'eslint'; toolVersion: string; tier: 0 };
  selectedRuleIds: string[];
  changedFiles: ChangedFile[];
  sharedReports: Record<string, unknown>;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/framework-parse-attribution-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

const requiredCaseIds = [
  'mixed-same-line-executed',
  'trust-contrast-caller-claimed',
  'trust-contrast-executed',
  'clean-and-off-line-only-executed',
  'clean-files-no-diagnostics-executed',
  'parse-error-only-unknown',
];

function observationKey(label: ObservationLabel): string {
  return JSON.stringify([
    label.kind,
    label.ruleId,
    label.name,
    label.status,
    label.severity,
    label.path,
    label.startLine,
    label.endLine,
    label.change,
  ]);
}

function scoreOneToOne(expected: readonly ObservationLabel[], actual: readonly ObservationLabel[]) {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = observationKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let truePositives = 0;
  let falsePositives = 0;
  for (const item of actual) {
    const key = observationKey(item);
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      truePositives++;
      remaining.set(key, count - 1);
    } else {
      falsePositives++;
    }
  }
  const misses = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives > 0 ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses > 0 ? truePositives / (truePositives + misses) : null,
  };
}

function reportBytes(item: CorpusCase): Uint8Array {
  const payload =
    item.sharedReportKey === undefined ? item.report : corpus.sharedReports[item.sharedReportKey];
  if (payload === undefined) throw new Error(`missing report payload for ${item.id}`);
  return Buffer.from(JSON.stringify(payload), 'utf8');
}

function replay(item: CorpusCase): {
  attribution: ExpectedAttribution;
  observations: ObservationLabel[];
} {
  const projected = projectFrameworkLintEvidence(
    reportBytes(item),
    corpus.provenance,
    corpus.changedFiles,
    {
      origin: item.origin,
      ruleIds: corpus.selectedRuleIds,
    },
  );
  return {
    attribution: {
      format: projected.format as 'eslint-json',
      origin: projected.origin,
      source: projected.source as 'model' | 'static_tool',
      evidenceLevel: projected.evidenceLevel as 'model_inferred' | 'static_tool',
      tier: projected.tier as 0,
      tool: { name: projected.tool.name, version: projected.tool.version },
      reportedSuccess: projected.reportedSuccess,
    },
    observations: [
      ...projected.diagnostics.map((entry): ObservationLabel => ({
        kind: 'diagnostic',
        ruleId: entry.ruleId ?? null,
        name: entry.name,
        status: entry.status as 'diagnostic',
        severity: entry.severity,
        path: entry.path,
        startLine: entry.startLine,
        endLine: entry.endLine,
        change: entry.change,
      })),
      ...projected.parseErrors.map((entry): ObservationLabel => ({
        kind: 'parser_failure',
        ruleId: entry.ruleId ?? null,
        name: entry.name,
        status: entry.status as 'error',
        severity: entry.severity,
        path: entry.path,
        startLine: entry.startLine,
        endLine: entry.endLine,
        change: entry.change,
      })),
    ],
  };
}

describe('framework parse attribution evaluation corpus v1', () => {
  it('replays every case with exact labels, evidence attribution and separate unknown accounting', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const determinateExpected: ObservationLabel[] = [];
    const determinateActual: ObservationLabel[] = [];
    const unknownCases: string[] = [];

    for (const item of corpus.cases) {
      const actual = replay(item);
      expect(actual.attribution, `${item.id}: evidence attribution`).toEqual(
        item.expected.attribution,
      );
      expect(
        scoreOneToOne(item.expected.observations, actual.observations),
        `${item.id}: exact one-to-one observation match`,
      ).toMatchObject({
        truePositives: item.expected.observations.length,
        falsePositives: 0,
        misses: 0,
      });

      if (item.outcome === 'unknown') {
        unknownCases.push(item.id);
      } else {
        determinateExpected.push(...item.expected.observations);
        determinateActual.push(...actual.observations);
      }
    }

    expect(
      scoreOneToOne(
        determinateExpected.filter(({ kind }) => kind === 'diagnostic'),
        determinateActual.filter(({ kind }) => kind === 'diagnostic'),
      ),
    ).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    expect(
      scoreOneToOne(
        determinateExpected.filter(({ kind }) => kind === 'parser_failure'),
        determinateActual.filter(({ kind }) => kind === 'parser_failure'),
      ),
    ).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    expect(unknownCases).toEqual(['parse-error-only-unknown']);
  });

  it('contrasts caller-claimed and executed origins on identical bytes without promoting trust from text', () => {
    const claimedCase = corpus.cases.find(({ id }) => id === 'trust-contrast-caller-claimed');
    const executedCase = corpus.cases.find(({ id }) => id === 'trust-contrast-executed');
    if (!claimedCase || !executedCase) throw new Error('required trust contrast cases missing');

    const claimedBytes = reportBytes(claimedCase);
    const executedBytes = reportBytes(executedCase);
    expect(Buffer.compare(claimedBytes, executedBytes)).toBe(0);

    const claimed = replay(claimedCase);
    const executed = replay(executedCase);

    expect(claimed.attribution).toMatchObject({
      origin: 'caller_claimed',
      source: 'model',
      evidenceLevel: 'model_inferred',
    });
    expect(executed.attribution).toMatchObject({
      origin: 'executed',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
    });
    expect(claimed.observations).toEqual(executed.observations);
  });

  it('demonstrates that a missed positive or spurious result fails the score check', () => {
    const caseItem = corpus.cases.find(({ id }) => id === 'mixed-same-line-executed');
    if (!caseItem) throw new Error('required corpus case missing');

    const actual = replay(caseItem).observations;

    // Missed positive: drop one expected diagnostic.
    const missedPositive = actual.slice(1);
    expect(scoreOneToOne(caseItem.expected.observations, missedPositive)).toMatchObject({
      truePositives: caseItem.expected.observations.length - 1,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: (caseItem.expected.observations.length - 1) / caseItem.expected.observations.length,
    });

    // Spurious result: inject an extra unrelated diagnostic.
    const spuriousResult: ObservationLabel[] = [
      ...actual,
      {
        kind: 'diagnostic',
        ruleId: 'no-console',
        name: 'no-console',
        status: 'diagnostic',
        severity: 'high',
        path: 'src/components/Panel.tsx',
        startLine: 10,
        endLine: 10,
        change: 'changed_line',
      },
    ];
    expect(scoreOneToOne(caseItem.expected.observations, spuriousResult)).toMatchObject({
      truePositives: caseItem.expected.observations.length,
      falsePositives: 1,
      misses: 0,
      precision:
        caseItem.expected.observations.length / (caseItem.expected.observations.length + 1),
      recall: 1,
    });
  });
});
