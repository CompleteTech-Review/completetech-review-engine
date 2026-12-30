import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import {
  baselineCostEvidenceReport,
  type BaselineCostEvidenceInput,
  type BaselineCostEvidenceReport,
} from '../src/baseline-cost-evidence.js';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { formatM1BaselineMarkdown, renderM1BaselineMarkdown } from '../src/m1-baseline-markdown.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);

const baseConfig: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

function caseResult(
  caseId: string,
  overrides: Partial<EvaluationCaseResult> = {},
): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: hash(caseId),
    headDigest: hash('head'),
    resultDigest: hash('result'),
    status: 'completed',
    truePositives: 1,
    falsePositives: 0,
    falseNegatives: 0,
    blockingTruePositives: 1,
    blockingFalsePositives: 0,
    expectedFindings: 1,
    actualFindings: 1,
    clean: false,
    falseBlock: false,
    inlineComments: 1,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
    ...overrides,
  };
}

function receipt(
  id: number,
  results: EvaluationCaseResult[],
  config: Config = baseConfig,
  options: { failed?: boolean; replayed?: boolean } = {},
): EvaluationReceipt {
  const status = options.failed ? ('failed' as const) : ('completed' as const);
  const outcome = {
    status,
    metrics: options.failed ? null : aggregateEvaluationScores(results),
  };
  const ordered = [...results].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus-m1'),
    configurationDigest: evaluationDocumentDigest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
    replayed: options.replayed ?? false,
  };
}

const evaluation = (r: EvaluationReceipt, c: Config = baseConfig) => ({
  receipt: r,
  configuration: c,
});

const mapping = (
  runId: string,
  caseId: string,
  preset = baseConfig.preset,
  repository = 'private-org/secret-repo',
  pullRequestNumber = 42,
) => ({
  evaluationRunId: runId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});

const observation = (
  runId: string,
  caseId: string,
  reviewRunId: string,
  actualMicros: number,
  extra: { committedMicros?: number; reservedMicros?: number } = {},
) => ({
  evaluationRunId: runId,
  caseId,
  reviewRunId,
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros,
  ...extra,
});

describe('m1-baseline-markdown', () => {
  it('renders two preset versions separately, preserves zero spend, and omits raw secrets/repos/payloads', () => {
    const v1Config = { ...baseConfig, preset: 'standard', presetVersion: '1' };
    const v2Config = { ...baseConfig, preset: 'standard', presetVersion: '2' };
    const r1 = receipt(
      1,
      [
        caseResult('case-a', {
          truePositives: 3,
          falsePositives: 1,
          expectedFindings: 3,
          actualFindings: 4,
          inlineComments: 4,
        }),
      ],
      v1Config,
    );
    const r2 = receipt(
      2,
      [caseResult('case-b', { truePositives: 1, falsePositives: 0 })],
      v2Config,
    );

    const input: BaselineCostEvidenceInput = {
      evaluations: [evaluation(r1, v1Config), evaluation(r2, v2Config)],
      mappings: [
        mapping(r1.runId, 'case-a', 'standard', 'acme/private-billing-repo', 101),
        mapping(r2.runId, 'case-b', 'standard', 'acme/private-billing-repo', 102),
      ],
      observations: [
        observation(r1.runId, 'case-a', 'review-secret-001', 250, {
          committedMicros: 999999,
          reservedMicros: 888888,
        }),
        observation(r2.runId, 'case-b', 'review-secret-002', 0),
      ],
    };

    const markdown = renderM1BaselineMarkdown(input);

    // Corpus digest and both configuration digests appear.
    expect(markdown).toContain(hash('corpus-m1'));
    expect(markdown).toContain(evaluationDocumentDigest(v1Config));
    expect(markdown).toContain(evaluationDocumentDigest(v2Config));

    // Versioned agent, preset and model identities appear.
    expect(markdown).toContain('reviewer (1)');
    expect(markdown).toContain('standard (1)');
    expect(markdown).toContain('standard (2)');
    expect(markdown).toContain('model (1)');

    // Precision numerator/denominator and ratio.
    expect(markdown).toContain('0.7500 (3/4)');
    expect(markdown).toContain('1.0000 (1/1)');

    // Measured cost including preserved zero spend.
    expect(markdown).toContain(
      '| 1/1 | 1/1 | 250 (median 250, p95 250, 1 PRs, 1 runs) | 250 | measured |',
    );
    expect(markdown).toContain('| 1/1 | 1/1 | 0 (median 0, p95 0, 1 PRs, 1 runs) | 0 | measured |');

    // Allowlisted output excludes repository names, observation IDs, timestamps,
    // committed/reserved amounts, and case IDs.
    expect(markdown).not.toContain('acme/private-billing-repo');
    expect(markdown).not.toContain('review-secret-001');
    expect(markdown).not.toContain('review-secret-002');
    expect(markdown).not.toContain('2026-01-02T03:04:05Z');
    expect(markdown).not.toContain('999999');
    expect(markdown).not.toContain('888888');
    expect(markdown).not.toContain('case-a');
    expect(markdown).not.toContain('case-b');

    // Scope disclaimer is present.
    expect(markdown).toContain('outside the scope of this report');
  });

  it('counts an exact replayed receipt once', () => {
    const original = receipt(1, [caseResult('a')], baseConfig, { replayed: false });
    const replayed = receipt(1, [caseResult('a')], baseConfig, { replayed: true });

    const single = renderM1BaselineMarkdown({
      evaluations: [evaluation(original)],
      mappings: [mapping(original.runId, 'a')],
      observations: [observation(original.runId, 'a', 'review-1', 120)],
    });

    const withReplay = renderM1BaselineMarkdown({
      evaluations: [evaluation(original), evaluation(replayed)],
      mappings: [mapping(original.runId, 'a')],
      observations: [observation(original.runId, 'a', 'review-1', 120)],
    });

    expect(withReplay).toBe(single);
    expect(withReplay).toContain('| 1 | 0 | 1 | 1.0000 (1/1) | 1/1 | 1/1 |');
  });

  it('reports partial mapping and missing observations as not_measured instead of zero', () => {
    const r = receipt(1, [caseResult('a'), caseResult('b')]);

    const markdown = renderM1BaselineMarkdown({
      evaluations: [evaluation(r)],
      mappings: [mapping(r.runId, 'a')],
      observations: [observation(r.runId, 'a', 'review-a', 50)],
    });

    expect(markdown).toContain('| 1/2 | 1/2 | Not measured | Not measured | not_measured |');
  });

  it('separates failed runs from completed metrics and handles groups with only failed runs', () => {
    const failed = receipt(1, [caseResult('a')], baseConfig, { failed: true });

    const markdown = renderM1BaselineMarkdown({
      evaluations: [evaluation(failed)],
      mappings: [],
      observations: [],
    });

    expect(markdown).toContain('| 0 | 1 (failed: 1) | 0 | Not available (no completed cases) |');
    expect(markdown).toContain('| 0/0 | 0/0 | Not measured | Not measured | not_measured |');
  });

  it('distinguishes undefined precision on all-clean runs from zero precision', () => {
    const clean = receipt(1, [
      caseResult('clean-1', {
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        expectedFindings: 0,
        actualFindings: 0,
        clean: true,
        inlineComments: 0,
      }),
    ]);

    const markdown = renderM1BaselineMarkdown({
      evaluations: [evaluation(clean)],
      mappings: [mapping(clean.runId, 'clean-1')],
      observations: [observation(clean.runId, 'clean-1', 'review-clean', 0)],
    });

    expect(markdown).toContain('Undefined (0/0)');
    expect(markdown).toContain('| 1/1 | 1/1 | 0 (median 0, p95 0, 1 PRs, 1 runs) | 0 | measured |');
  });

  it('produces byte-identical output for reordered evaluations, mappings, and observations', () => {
    const v1Config = { ...baseConfig, preset: 'alpha', presetVersion: '1' };
    const v2Config = { ...baseConfig, preset: 'beta', presetVersion: '2' };
    const r1 = receipt(1, [caseResult('a'), caseResult('b')], v1Config);
    const r2 = receipt(2, [caseResult('c')], v2Config);

    const forward = renderM1BaselineMarkdown({
      evaluations: [evaluation(r1, v1Config), evaluation(r2, v2Config)],
      mappings: [
        mapping(r1.runId, 'a', 'alpha', 'org/repo', 1),
        mapping(r1.runId, 'b', 'alpha', 'org/repo', 2),
        mapping(r2.runId, 'c', 'beta', 'org/repo', 3),
      ],
      observations: [
        observation(r1.runId, 'a', 'rev-1', 100),
        observation(r1.runId, 'b', 'rev-2', 200),
        observation(r2.runId, 'c', 'rev-3', 50),
      ],
    });

    const reversed = renderM1BaselineMarkdown({
      evaluations: [evaluation(r2, v2Config), evaluation(r1, v1Config)],
      mappings: [
        mapping(r2.runId, 'c', 'beta', 'org/repo', 3),
        mapping(r1.runId, 'b', 'alpha', 'org/repo', 2),
        mapping(r1.runId, 'a', 'alpha', 'org/repo', 1),
      ],
      observations: [
        observation(r2.runId, 'c', 'rev-3', 50),
        observation(r1.runId, 'b', 'rev-2', 200),
        observation(r1.runId, 'a', 'rev-1', 100),
      ],
    });

    expect(reversed).toBe(forward);
  });

  it('escapes unsafe display text and excludes unexpected extra fields when formatting a report', () => {
    const cleanReceipt = receipt(1, [caseResult('a')]);
    const baseReport = baselineCostEvidenceReport({
      evaluations: [evaluation(cleanReceipt)],
      mappings: [mapping(cleanReceipt.runId, 'a')],
      observations: [observation(cleanReceipt.runId, 'a', 'rev-1', 10)],
    });

    const unsafeReport = {
      ...baseReport,
      rawFindings: ['should-never-appear'],
      repository: 'secret-org/hidden-repo',
      groups: baseReport.groups.map((group) => ({
        ...group,
        configuration: {
          ...group.configuration,
          preset: 'std|pipe\n<script>alert(1)</script> @attacker [evil](https://example.invalid)',
        },
        configurationDigests: ['digest-b|injected', 'digest-a\nsecond-line'],
        observationPayload: { secret: 'must-not-leak' },
      })),
    } as unknown as BaselineCostEvidenceReport;

    const markdown = formatM1BaselineMarkdown(unsafeReport);
    const tableLines = markdown.split('\n').filter((line) => line.startsWith('|'));

    // Header + separator + 1 data row (no injected newlines or extra rows).
    expect(tableLines).toHaveLength(3);
    expect(markdown).not.toContain('<script>');
    expect(markdown).not.toContain('https://example.invalid');
    expect(markdown).not.toContain('should-never-appear');
    expect(markdown).not.toContain('secret-org/hidden-repo');
    expect(markdown).not.toContain('must-not-leak');
    // Unescaped pipe delimiter count stays fixed (14 columns = 15 unescaped pipes).
    const unescapedPipes = tableLines[2]!.match(/(?<!\\)\|/g) ?? [];
    expect(unescapedPipes).toHaveLength(15);
    // Configuration digests are sorted deterministically.
    expect(markdown.indexOf('digest-a')).toBeLessThan(markdown.indexOf('digest-b'));
  });
});
