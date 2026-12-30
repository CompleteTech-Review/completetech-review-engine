import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import { indexChangedLines, matchChange, type ChangedFile } from '../src/changed-lines.js';
import type { EvidenceRuntime } from '../src/runtime.js';
import { normalizeSarif, type NormalizedSarif } from '../src/sarif.js';
import { runThreatPack, type ThreatPackPorts, type ThreatPackResult } from '../src/threat-pack.js';
import type { ToolPackExecution } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

type Tool = 'semgrep' | 'gitleaks';
type ConfigSource = 'repository' | 'platform';
type ThreatExecution = Parameters<ThreatPackPorts['execute']>[0];
type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];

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
      readonly source: ConfigSource;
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
const expiresAt = '2030-01-01T00:00:00.000Z';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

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

function getConfiguration(input: ToolPackExecution): ThreatExecution['configuration'] {
  if (!('configuration' in input)) {
    throw new Error('Missing configuration selection on execution input');
  }
  const { configuration } = input as ThreatExecution;
  if (
    !configuration ||
    (configuration.source !== 'repository' && configuration.source !== 'platform') ||
    typeof configuration.configurationRef !== 'string'
  ) {
    throw new Error('Invalid configuration selection on execution input');
  }
  return configuration;
}

function caseBlobDigest(item: CorpusCase): string {
  return sha256(`threat-sentinel-corpus:v1:${item.id}`);
}

function runIdsFor(suffix: string) {
  const hex = suffix.padStart(12, '0');
  return {
    reviewRunId: `22222222-2222-2222-2222-${hex}`,
    snapshotId: `33333333-3333-3333-3333-${hex}`,
    semgrepArtifactId: `44444444-4444-4444-4444-${hex}`,
    gitleaksArtifactId: `55555555-5555-5555-5555-${hex}`,
  };
}

function makeRequest(
  corpus: Corpus,
  item: CorpusCase,
  options: {
    suffix: string;
    headSha?: string;
    blobDigest?: string;
    changedFiles?: readonly ChangedFile[];
    repositoryIdentity?: CorpusCase['repositoryIdentity'];
    repositoryConfigRef?: string;
    platformConfigRef?: string;
  },
) {
  const ids = runIdsFor(options.suffix);
  const headSha = options.headSha ?? item.headSha;
  return {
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
      reviewRunId: ids.reviewRunId,
      headSha,
      snapshotId: ids.snapshotId,
      contentHash: options.blobDigest ?? caseBlobDigest(item),
    },
    repositoryIdentity: { ...(options.repositoryIdentity ?? item.repositoryIdentity) },
    repositoryConfigRef: options.repositoryConfigRef ?? item.repositoryConfigRef,
    ...(options.platformConfigRef === undefined
      ? { platformConfigRef: item.platformConfigRef }
      : { platformConfigRef: options.platformConfigRef }),
    bindings: {
      semgrep: {
        tenantId,
        reviewRunId: ids.reviewRunId,
        artifactId: ids.semgrepArtifactId,
        headSha,
      },
      gitleaks: {
        tenantId,
        reviewRunId: ids.reviewRunId,
        artifactId: ids.gitleaksArtifactId,
        headSha,
      },
    },
    expiresAt,
    changedFiles: options.changedFiles ?? item.changedFiles,
  };
}

function createHarness(
  reports: Readonly<Record<Tool, FakeReport>>,
  configDigestFor: (configuration: ThreatExecution['configuration']) => string = (configuration) =>
    sha256(`config:${configuration.source}:${configuration.configurationRef}`),
) {
  const store = new MemoryToolResultStore(1024 * 1024);
  const executeCounts: Record<Tool, number> = { semgrep: 0, gitleaks: 0 };
  const ingestInputs: IngestInput[] = [];

  const underlyingExecute = vi.fn(async (input: ThreatExecution, _signal?: AbortSignal) => {
    const tool = input.toolId as Tool;
    executeCounts[tool]++;
    const configured = reports[tool];
    if (configured.status === 'failed') return { status: 'failed' as const };
    if (configured.status === 'missing') {
      return { status: 'succeeded' as const, report: new Uint8Array(0) };
    }
    return {
      status: 'succeeded' as const,
      report: Buffer.from(JSON.stringify(configured.sarif)),
    };
  });

  const resolveDigests = vi.fn((input: ToolPackExecution) => ({
    configDigest: configDigestFor(getConfiguration(input)),
    blobDigest: input.snapshot.contentHash,
  }));

  const cachedExecute = createCachedToolPackExecutor({
    store,
    resolveDigests,
    execute: (input, signal) => underlyingExecute(input as ThreatExecution, signal),
  });

  const ingest = vi.fn(async (input: IngestInput) => {
    ingestInputs.push(input);
    if (!input.sarif) throw new Error('expected SARIF bytes');
    return normalizeSarif(input.sarif, input.provenance) as never;
  });

  const ports: ThreatPackPorts = {
    execute: cachedExecute,
    ingest,
  };

  return { store, executeCounts, underlyingExecute, resolveDigests, ingestInputs, ingest, ports };
}

function assertCaseResult(item: CorpusCase, result: ThreatPackResult) {
  expect(result.status, `${item.id}: pack status`).toBe(item.expected.packStatus);
  if (result.status === 'unavailable') {
    throw new Error(`${item.id}: unexpected unavailable result (${result.reason})`);
  }
  expect(result.configuration, `${item.id}: configuration`).toEqual(item.expected.configuration);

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

  if (item.id === 'missing-report-not-clean' || item.id === 'partial-gitleaks-failed') {
    expect(result.status).not.toBe('complete');
  }
}

describe('ThreatSentinel synthetic baseline corpus with tool result cache', () => {
  it('scores cold and warm normalized changed-line observations identically across all five cases', async () => {
    const corpus = loadCorpus();
    const expectedAll: Observation[] = [];
    const coldAll: Observation[] = [];
    const warmAll: Observation[] = [];

    for (const [index, item] of corpus.cases.entries()) {
      const h = createHarness(item.reports);

      // Cold run
      const coldRequest = makeRequest(corpus, item, { suffix: `${index + 1}01` });
      const coldResult = await runThreatPack(coldRequest, h.ports);
      assertCaseResult(item, coldResult);
      expect(h.executeCounts, `${item.id}: cold execute counts`).toEqual({
        semgrep: 1,
        gitleaks: 1,
      });
      const coldObserved = collectChangedLineObservations(coldResult, item.changedFiles);
      expect(scoreObservations(item.expected.observations, coldObserved).extras).toBe(0);
      expect(scoreObservations(item.expected.observations, coldObserved).misses).toBe(0);
      expectedAll.push(...item.expected.observations);
      coldAll.push(...coldObserved);

      // Warm replay with fresh run/snapshot/artifact IDs
      const warmIngestStart = h.ingestInputs.length;
      const warmRequest = makeRequest(corpus, item, { suffix: `${index + 1}02` });
      const warmResult = await runThreatPack(warmRequest, h.ports);
      assertCaseResult(item, warmResult);

      const expectedWarmExec: Record<Tool, number> = {
        semgrep: item.reports.semgrep.status === 'succeeded' ? 1 : 2,
        gitleaks: item.reports.gitleaks.status === 'succeeded' ? 1 : 2,
      };
      expect(h.executeCounts, `${item.id}: warm execute counts`).toEqual(expectedWarmExec);

      for (const tool of tools) {
        const isCached = item.reports[tool].status === 'succeeded';
        expect(h.store.metrics(tool), `${item.id}: ${tool} cache metrics`).toEqual({
          hits: isCached ? 1 : 0,
          misses: isCached ? 1 : 2,
          evictions: 0,
        });
      }

      const warmObserved = collectChangedLineObservations(warmResult, item.changedFiles);
      expect(warmObserved, `${item.id}: warm matches cold`).toEqual(coldObserved);
      expect(scoreObservations(item.expected.observations, warmObserved).extras).toBe(0);
      expect(scoreObservations(item.expected.observations, warmObserved).misses).toBe(0);
      warmAll.push(...warmObserved);

      // Every succeeded tool is freshly ingested with the warm run's binding and receipt.
      const warmIngested = h.ingestInputs.slice(warmIngestStart);
      const expectedSucceededTools = tools.filter(
        (tool) => item.expected.toolStatuses[tool] === 'succeeded',
      );
      expect(warmIngested).toHaveLength(expectedSucceededTools.length);
      if (warmResult.status !== 'unavailable') {
        for (const tool of expectedSucceededTools) {
          const toolReport = warmResult.reports[tool];
          if (toolReport.status !== 'succeeded') throw new Error(`expected ${tool} succeeded`);
          const matching = warmIngested.find(
            (entry) => entry.binding.artifactId === warmRequest.bindings[tool].artifactId,
          );
          expect(matching, `${item.id}: fresh ingestion for ${tool}`).toBeDefined();
          expect(matching?.binding).toEqual(warmRequest.bindings[tool]);
          expect(matching?.toolPack).toEqual(toolReport.receipt);
          expect(matching?.toolPack?.snapshot).toEqual(warmRequest.snapshot);
          expect(matching?.provenance).toEqual({
            toolName: tool,
            toolVersion: corpus.packVersions[tool],
            tier: 0,
          });
        }
      }
    }

    const expectedTotal = {
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    };
    expect(scoreObservations(expectedAll, coldAll)).toEqual(expectedTotal);
    expect(scoreObservations(expectedAll, warmAll)).toEqual(expectedTotal);
  });

  it('reuses cached report bytes on a second admitted run with different changed ranges and artifact IDs', async () => {
    const corpus = loadCorpus();
    const mixed = corpus.cases.find((item) => item.id === 'mixed-both-tools');
    if (!mixed) throw new Error('missing mixed-both-tools case');

    const h = createHarness(mixed.reports);

    const firstRequest = makeRequest(corpus, mixed, { suffix: '1001' });
    const firstResult = await runThreatPack(firstRequest, h.ports);
    assertCaseResult(mixed, firstResult);
    expect(h.executeCounts).toEqual({ semgrep: 1, gitleaks: 1 });
    expect(collectChangedLineObservations(firstResult, mixed.changedFiles)).toEqual(
      mixed.expected.observations,
    );

    // Shift changed ranges to cover the previously unchanged entries in the identical SARIF bytes.
    const shiftedChangedFiles: readonly ChangedFile[] = [
      { path: 'src/checkout/handler.ts', lines: [{ start: 2, end: 2 }] },
      { path: 'src/legacy/util.ts', lines: [{ start: 7, end: 7 }] },
      { path: 'docs/example.txt', lines: [{ start: 1, end: 1 }] },
    ];
    const secondRequest = makeRequest(corpus, mixed, {
      suffix: '1002',
      headSha: 'a'.repeat(40),
      changedFiles: shiftedChangedFiles,
    });
    const secondResult = await runThreatPack(secondRequest, h.ports);
    expect(secondResult.status).toBe('complete');
    if (secondResult.status !== 'complete') throw new Error('expected complete');

    // No additional tool executions: cached bytes were reused for both tools.
    expect(h.executeCounts).toEqual({ semgrep: 1, gitleaks: 1 });
    expect(h.store.metrics('semgrep')).toEqual({ hits: 1, misses: 1, evictions: 0 });
    expect(h.store.metrics('gitleaks')).toEqual({ hits: 1, misses: 1, evictions: 0 });

    // Both tools were freshly ingested with the second run's artifact IDs and receipts.
    expect(h.ingest).toHaveBeenCalledTimes(4);
    const secondIngested = h.ingestInputs.slice(2);
    for (const tool of tools) {
      const entry = secondIngested.find(
        (item) => item.binding.artifactId === secondRequest.bindings[tool].artifactId,
      );
      expect(entry).toBeDefined();
      expect(entry?.binding).toEqual(secondRequest.bindings[tool]);
      expect(entry?.binding.artifactId).not.toBe(firstRequest.bindings[tool].artifactId);
      expect(entry?.toolPack).toEqual(secondResult.reports[tool].receipt);
      expect(entry?.toolPack?.snapshot).toEqual(secondRequest.snapshot);
      expect(entry?.provenance).toEqual({
        toolName: tool,
        toolVersion: corpus.packVersions[tool],
        tier: 0,
      });
    }

    // Changed-line observations reflect the second run's changed ranges, not the first run's.
    expect(collectChangedLineObservations(secondResult, shiftedChangedFiles)).toEqual([
      {
        tool: 'semgrep',
        ruleId: 'synthetic.semgrep.old-note',
        path: 'src/checkout/handler.ts',
        startLine: 2,
        endLine: 2,
      },
      {
        tool: 'semgrep',
        ruleId: 'synthetic.semgrep.other-file',
        path: 'src/legacy/util.ts',
        startLine: 7,
        endLine: 7,
      },
      {
        tool: 'gitleaks',
        ruleId: 'synthetic.gitleaks.old-sample',
        path: 'docs/example.txt',
        startLine: 1,
        endLine: 1,
      },
    ]);
  });

  it('separates cache entries on a fork when the trusted configuration digest changes', async () => {
    const corpus = loadCorpus();
    const forkCase = corpus.cases.find((item) => item.id === 'clean-changed-lines-only');
    if (!forkCase) throw new Error('missing clean-changed-lines-only case');

    let platformPolicy = 'platform-policy-v1';
    const h = createHarness(forkCase.reports, (configuration) =>
      sha256(
        configuration.source === 'platform'
          ? `platform:${configuration.configurationRef}:${platformPolicy}`
          : `repository:${configuration.configurationRef}`,
      ),
    );

    // 1. Warm the fork under repository configuration identity (same repo ID).
    const sameRepoReq = makeRequest(corpus, forkCase, {
      suffix: '2001',
      repositoryIdentity: {
        baseRepositoryId: forkCase.repositoryIdentity.baseRepositoryId,
        headRepositoryId: forkCase.repositoryIdentity.baseRepositoryId,
      },
    });
    const sameRepoResult = await runThreatPack(sameRepoReq, h.ports);
    expect(sameRepoResult.status).toBe('complete');
    expect(h.executeCounts).toEqual({ semgrep: 1, gitleaks: 1 });

    // 2. Fork run with platform-policy-v1 must miss both tools (different namespace/digest).
    const forkReq1 = makeRequest(corpus, forkCase, { suffix: '2002' });
    const forkResult1 = await runThreatPack(forkReq1, h.ports);
    assertCaseResult(forkCase, forkResult1);
    expect(h.executeCounts).toEqual({ semgrep: 2, gitleaks: 2 });

    // 3. Repeating the fork with the same digest hits both entries.
    const forkReq2 = makeRequest(corpus, forkCase, { suffix: '2003' });
    const forkResult2 = await runThreatPack(forkReq2, h.ports);
    assertCaseResult(forkCase, forkResult2);
    expect(h.executeCounts).toEqual({ semgrep: 2, gitleaks: 2 });

    // 4. Changing the trusted platform configuration digest on the fork forces re-execution.
    platformPolicy = 'platform-policy-v2';
    const forkReq3 = makeRequest(corpus, forkCase, { suffix: '2004' });
    const forkResult3 = await runThreatPack(forkReq3, h.ports);
    assertCaseResult(forkCase, forkResult3);
    expect(h.executeCounts).toEqual({ semgrep: 3, gitleaks: 3 });
    expect(h.store.metrics('semgrep')).toEqual({ hits: 1, misses: 3, evictions: 0 });
    expect(h.store.metrics('gitleaks')).toEqual({ hits: 1, misses: 3, evictions: 0 });
  });

  it('never turns a failed, empty, or unavailable result into a clean result on replay', async () => {
    const corpus = loadCorpus();

    // Case A: empty report (missing-report-not-clean) stays partial/invalid_report and re-executes.
    const missing = corpus.cases.find((item) => item.id === 'missing-report-not-clean');
    if (!missing) throw new Error('missing missing-report-not-clean case');
    const missingHarness = createHarness(missing.reports);

    const m1 = await runThreatPack(
      makeRequest(corpus, missing, { suffix: '3001' }),
      missingHarness.ports,
    );
    const m2 = await runThreatPack(
      makeRequest(corpus, missing, { suffix: '3002' }),
      missingHarness.ports,
    );
    assertCaseResult(missing, m1);
    assertCaseResult(missing, m2);
    expect(m1.status).toBe('partial');
    expect(m2.status).toBe('partial');
    expect(missingHarness.executeCounts).toEqual({ semgrep: 1, gitleaks: 2 });
    expect(missingHarness.store.metrics('semgrep')).toEqual({ hits: 1, misses: 1, evictions: 0 });
    expect(missingHarness.store.metrics('gitleaks')).toEqual({ hits: 0, misses: 2, evictions: 0 });

    // Case B: failed report (partial-gitleaks-failed) stays partial/execution_failed and re-executes.
    const partial = corpus.cases.find((item) => item.id === 'partial-gitleaks-failed');
    if (!partial) throw new Error('missing partial-gitleaks-failed case');
    const partialHarness = createHarness(partial.reports);

    const p1 = await runThreatPack(
      makeRequest(corpus, partial, { suffix: '3003' }),
      partialHarness.ports,
    );
    const p2 = await runThreatPack(
      makeRequest(corpus, partial, { suffix: '3004' }),
      partialHarness.ports,
    );
    assertCaseResult(partial, p1);
    assertCaseResult(partial, p2);
    expect(p1.status).toBe('partial');
    expect(p2.status).toBe('partial');
    expect(partialHarness.executeCounts).toEqual({ semgrep: 1, gitleaks: 2 });
    expect(partialHarness.store.metrics('semgrep')).toEqual({ hits: 1, misses: 1, evictions: 0 });
    expect(partialHarness.store.metrics('gitleaks')).toEqual({ hits: 0, misses: 2, evictions: 0 });

    // Case C: unavailable fork run (missing platformConfigRef) stays unavailable even with warm cache.
    const clean = corpus.cases.find((item) => item.id === 'clean-both-tools');
    if (!clean) throw new Error('missing clean-both-tools case');
    const cleanHarness = createHarness(clean.reports);

    const warmOk = await runThreatPack(
      makeRequest(corpus, clean, { suffix: '3005' }),
      cleanHarness.ports,
    );
    expect(warmOk.status).toBe('complete');
    expect(cleanHarness.executeCounts).toEqual({ semgrep: 1, gitleaks: 1 });
    const resolveBefore = cleanHarness.resolveDigests.mock.calls.length;
    const ingestBefore = cleanHarness.ingest.mock.calls.length;

    const unavailable = await runThreatPack(
      makeRequest(corpus, clean, {
        suffix: '3006',
        repositoryIdentity: { baseRepositoryId: '1001', headRepositoryId: '2002' },
        platformConfigRef: '',
      }),
      cleanHarness.ports,
    );
    expect(unavailable).toEqual({
      status: 'unavailable',
      reason: 'platform_config_unavailable',
    });
    expect(cleanHarness.resolveDigests).toHaveBeenCalledTimes(resolveBefore);
    expect(cleanHarness.executeCounts).toEqual({ semgrep: 1, gitleaks: 1 });
    expect(cleanHarness.ingest).toHaveBeenCalledTimes(ingestBefore);
  });
});
