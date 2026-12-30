import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { indexChangedLines, matchChange, type ChangedFile } from '../src/changed-lines.js';
import type { EvidenceRuntime } from '../src/runtime.js';
import { normalizeSarif, type NormalizedSarif } from '../src/sarif.js';
import { runThreatPack, type ThreatPackResult } from '../src/threat-pack.js';

type Tool = 'semgrep' | 'gitleaks';

interface Observation {
  readonly tool: Tool;
  readonly ruleId: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
}

type FakeReport =
  | { readonly status: 'succeeded'; readonly sarif: Record<string, unknown> }
  | { readonly status: 'failed' }
  | { readonly status: 'missing' };

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly headSha: string;
  readonly repositoryIdentity: {
    readonly baseRepositoryId: string;
    readonly headRepositoryId: string;
  };
  readonly repositoryConfigRef: string;
  readonly platformConfigRef: string;
  readonly changedFiles: readonly ChangedFile[];
  readonly reports: Readonly<Record<Tool, FakeReport>>;
  readonly expected: {
    readonly packStatus: 'complete' | 'partial';
    readonly configuration: {
      readonly source: 'repository' | 'platform';
      readonly configurationRef: string;
    };
    readonly toolStatuses: Readonly<Record<Tool, 'succeeded' | 'failed'>>;
    readonly toolReasons?: Readonly<Partial<Record<Tool, string>>>;
    readonly observations: readonly Observation[];
  };
}

interface Corpus {
  readonly version: number;
  readonly packVersions: Readonly<Record<Tool, string>>;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/threat-sentinel-baseline-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'mixed-both-tools',
  'clean-both-tools',
  'clean-changed-lines-only',
  'partial-gitleaks-failed',
  'missing-report-not-clean',
] as const;

const tools: readonly Tool[] = ['semgrep', 'gitleaks'];

const tenantId = '11111111-1111-1111-1111-111111111111';
const reviewRunId = '22222222-2222-2222-2222-222222222222';
const snapshotId = '33333333-3333-3333-3333-333333333333';
const semgrepArtifactId = '44444444-4444-4444-4444-444444444444';
const gitleaksArtifactId = '55555555-5555-5555-5555-555555555555';
const contentHash = 'a'.repeat(64);
const expiresAt = '2030-01-01T00:00:00.000Z';

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.length).toBeGreaterThan(0);
  const ids = corpus.cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

function observationKey(item: Observation): string {
  return JSON.stringify([item.tool, item.ruleId, item.path, item.startLine, item.endLine]);
}

function scoreObservations(expected: readonly Observation[], actual: readonly Observation[]) {
  const remaining = expected.map(observationKey);
  let truePositives = 0;
  for (const item of actual) {
    const key = observationKey(item);
    const index = remaining.indexOf(key);
    if (index === -1) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length > 0 ? truePositives / actual.length : null,
    recall: expected.length > 0 ? truePositives / expected.length : null,
  };
}

function overlapsChangedLine(
  index: ReturnType<typeof indexChangedLines>,
  path: string,
  startLine: number,
  endLine: number,
): boolean {
  for (let line = startLine; line <= endLine; line++) {
    if (matchChange(index, path, line) === 'changed_line') return true;
  }
  return false;
}

function collectChangedLineObservations(
  result: ThreatPackResult,
  changedFiles: readonly ChangedFile[],
): Observation[] {
  if (result.status === 'unavailable') return [];
  const index = indexChangedLines(changedFiles);
  const observations: Observation[] = [];
  for (const tool of tools) {
    const report = result.reports[tool];
    if (report.status !== 'succeeded') continue;
    const evidence = report.evidence as unknown as NormalizedSarif;
    for (const item of evidence.results) {
      if (overlapsChangedLine(index, item.path, item.startLine, item.endLine)) {
        observations.push({
          tool,
          ruleId: item.ruleId,
          path: item.path,
          startLine: item.startLine,
          endLine: item.endLine,
        });
      }
    }
  }
  return observations;
}

async function runCase(corpus: Corpus, item: CorpusCase) {
  const request = {
    pack: {
      schemaVersion: 1 as const,
      tools: {
        semgrep: { version: corpus.packVersions.semgrep, normalizer: 'sarif' as const },
        gitleaks: { version: corpus.packVersions.gitleaks, normalizer: 'sarif' as const },
      },
    },
    versions: { ...corpus.packVersions },
    snapshot: {
      tenantId,
      reviewRunId,
      headSha: item.headSha,
      snapshotId,
      contentHash,
    },
    repositoryIdentity: { ...item.repositoryIdentity },
    repositoryConfigRef: item.repositoryConfigRef,
    platformConfigRef: item.platformConfigRef,
    bindings: {
      semgrep: {
        tenantId,
        reviewRunId,
        artifactId: semgrepArtifactId,
        headSha: item.headSha,
      },
      gitleaks: {
        tenantId,
        reviewRunId,
        artifactId: gitleaksArtifactId,
        headSha: item.headSha,
      },
    },
    expiresAt,
    changedFiles: item.changedFiles,
  };

  const execute = vi.fn(async (input: { toolId: string }) => {
    const configured = item.reports[input.toolId as Tool];
    if (configured.status === 'failed') return { status: 'failed' as const };
    if (configured.status === 'missing') {
      return { status: 'succeeded' as const, report: new Uint8Array(0) };
    }
    return {
      status: 'succeeded' as const,
      report: Buffer.from(JSON.stringify(configured.sarif)),
    };
  });

  const ingest = vi.fn(async (input: Parameters<EvidenceRuntime['ingest']>[0]) => {
    if (!input.sarif) throw new Error('expected SARIF bytes');
    return normalizeSarif(input.sarif, input.provenance) as never;
  });

  const result = await runThreatPack(request, { execute, ingest });
  return { result, execute, ingest };
}

describe('ThreatSentinel synthetic baseline corpus v1', () => {
  it('runs every labeled case through runThreatPack with normalizeSarif and scores changed-line retention', async () => {
    const corpus = loadCorpus();
    const expectedAll: Observation[] = [];
    const actualAll: Observation[] = [];

    for (const item of corpus.cases) {
      const { result, execute } = await runCase(corpus, item);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(result.status, `${item.id}: pack status`).toBe(item.expected.packStatus);
      if (result.status === 'unavailable') {
        throw new Error(`${item.id}: unexpected unavailable result (${result.reason})`);
      }
      expect(result.configuration, `${item.id}: configuration`).toEqual(
        item.expected.configuration,
      );

      for (const tool of tools) {
        const report = result.reports[tool];
        expect(report.status, `${item.id}: ${tool} status`).toBe(item.expected.toolStatuses[tool]);
        const expectedReason = item.expected.toolReasons?.[tool];
        if (expectedReason !== undefined) {
          expect(report, `${item.id}: ${tool} reason`).toMatchObject({
            status: 'failed',
            reason: expectedReason,
          });
        }
      }

      if (item.id === 'missing-report-not-clean') {
        // A missing report must never produce a complete/clean pack status.
        expect(result.status).not.toBe('complete');
      }

      const observed = collectChangedLineObservations(result, item.changedFiles);
      const caseScore = scoreObservations(item.expected.observations, observed);
      expect(caseScore.extras, `${item.id}: unexpected extras`).toBe(0);
      expect(caseScore.misses, `${item.id}: unexpected misses`).toBe(0);

      expectedAll.push(...item.expected.observations);
      actualAll.push(...observed);
    }

    const total = scoreObservations(expectedAll, actualAll);
    console.info('threat-sentinel-baseline-v1 scores', total);
    expect(total).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a missing required case and proves a changed label fails scoring', async () => {
    const corpus = loadCorpus();
    const withoutOne = corpus.cases.filter((item) => item.id !== 'clean-both-tools');
    expect(() =>
      expect(withoutOne.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort()),
    ).toThrow();

    const mixed = corpus.cases.find((item) => item.id === 'mixed-both-tools');
    expect(mixed).toBeDefined();
    const { result } = await runCase(corpus, mixed!);
    const observed = collectChangedLineObservations(result, mixed!.changedFiles);
    expect(observed).toHaveLength(2);

    const changedLabels: Observation[] = [
      { ...mixed!.expected.observations[0]!, ruleId: 'synthetic.semgrep.changed-rule' },
      mixed!.expected.observations[1]!,
    ];
    expect(scoreObservations(changedLabels, observed)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });

    // A duplicate actual observation cannot consume the same label twice.
    expect(scoreObservations(mixed!.expected.observations, [...observed, observed[0]!])).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
