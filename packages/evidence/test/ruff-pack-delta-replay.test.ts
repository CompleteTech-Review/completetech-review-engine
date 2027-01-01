import { describe, expect, it, vi } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import { normalizeRuffChangeEvidence } from '../src/ruff-change-evidence.js';
import {
  compareRuffDiagnosticRegressions,
  type MappedFileCorrespondence,
  type RuffDiagnosticRegressionEntry,
  type RuffDiagnosticSnapshot,
  type RuffExecutionProvenance,
} from '../src/ruff-diagnostic-regressions.js';
import type { TrustedToolProvenance } from '../src/sarif.js';
import { runToolPackReport, type ToolPackRequest } from '../src/tool-pack-runner.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const version = '0.11.4';
const configDigest = `sha256:${'a'.repeat(64)}`;
const toolProvenance: TrustedToolProvenance = { toolName: 'ruff', toolVersion: version, tier: 0 };

type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];
type IngestResult = Awaited<ReturnType<EvidenceRuntime['ingest']>>;

function result(ruleId: string, path: string, line: number, message = 'Synthetic warning') {
  return {
    ruleId,
    level: 'warning',
    message: { text: message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: path },
          region: { startLine: line },
        },
      },
    ],
  };
}

function sarif(results: ReturnType<typeof result>[]) {
  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name: 'ruff', version } }, results }],
    }),
  );
}

function request(id: string, changedFiles: readonly ChangedFile[]): ToolPackRequest {
  const runId =
    id === 'base' ? '22222222-2222-2222-2222-222222222222' : '77777777-7777-7777-7777-777777777777';
  const headSha = id === 'base' ? 'b'.repeat(40) : 'c'.repeat(40);
  const snapshotId =
    id === 'base' ? '33333333-3333-3333-3333-333333333333' : '88888888-8888-8888-8888-888888888888';
  const artifactId =
    id === 'base' ? '44444444-4444-4444-4444-444444444444' : '99999999-9999-9999-9999-999999999999';
  return {
    pack: { schemaVersion: 1, tools: { ruff: { version, normalizer: 'sarif' } } },
    toolId: 'ruff',
    version,
    configurationRef: 'ruff-config-v1',
    snapshot: { tenantId, reviewRunId: runId, headSha, snapshotId, contentHash: 'd'.repeat(64) },
    binding: { tenantId, reviewRunId: runId, artifactId, headSha },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles,
  };
}

const correspondence: readonly MappedFileCorrespondence[] = [
  {
    basePath: 'src/old.py',
    headPath: 'src/new.py',
    lineRanges: [{ baseStart: 1, baseEnd: 100, headStart: 1, headEnd: 100 }],
  },
];

type Finding = Pick<RuffDiagnosticRegressionEntry, 'ruleId' | 'path' | 'startLine'>;
function score(expected: readonly Finding[], predicted: readonly Finding[]) {
  const used = new Set<number>();
  let truePositives = 0;
  for (const actual of predicted) {
    const index = expected.findIndex(
      (label, candidate) =>
        !used.has(candidate) &&
        label.ruleId === actual.ruleId &&
        label.path === actual.path &&
        label.startLine === actual.startLine,
    );
    if (index >= 0) {
      used.add(index);
      truePositives++;
    }
  }
  return {
    truePositives,
    falsePositives: predicted.length - truePositives,
    falseNegatives: expected.length - truePositives,
    precision: predicted.length === 0 ? 1 : truePositives / predicted.length,
    recall: expected.length === 0 ? 1 : truePositives / expected.length,
  };
}

async function replay(options: { headChangedFiles: readonly ChangedFile[]; config?: string }) {
  const baseRequest = request('base', []);
  const headRequest = request('head', options.headChangedFiles);
  const reports = new Map([
    [
      baseRequest.binding.reviewRunId,
      sarif([
        result('C901', 'src/old.py', 10, 'Surviving complexity warning'),
        result('F401', 'src/old.py', 50, 'Resolved unused import'),
      ]),
    ],
    [
      headRequest.binding.reviewRunId,
      sarif([
        result('C901', 'src/new.py', 10, 'Surviving complexity warning'),
        result('C901', 'src/new.py', 30, 'Second occurrence on changed line'),
      ]),
    ],
  ]);
  const changedLines = new Map([
    [baseRequest.binding.reviewRunId, baseRequest.changedFiles],
    [headRequest.binding.reviewRunId, headRequest.changedFiles],
  ]);
  const execute = vi.fn(async (input: { snapshot: { reviewRunId: string } }) => ({
    status: 'succeeded' as const,
    report: reports.get(input.snapshot.reviewRunId)!,
  }));
  const normalized: Array<{
    binding: IngestInput['binding'];
    evidence: ReturnType<typeof normalizeRuffChangeEvidence>;
  }> = [];
  const ingest = vi.fn(async (input: IngestInput) => {
    if (!('sarif' in input) || !input.sarif) throw new Error('expected handed-off SARIF bytes');
    normalized.push({
      binding: input.binding,
      evidence: normalizeRuffChangeEvidence(
        input.sarif,
        input.provenance,
        changedLines.get(input.binding.reviewRunId) ?? [],
      ),
    });
    return {} as IngestResult;
  });
  await runToolPackReport(baseRequest, { execute, ingest });
  await runToolPackReport(headRequest, { execute, ingest });

  const execution = (digest: string): RuffExecutionProvenance => ({
    toolName: 'ruff',
    toolVersion: version,
    tier: 0,
    configDigest: digest,
    executed: true,
  });
  const snapshot = (
    index: number,
    status: RuffDiagnosticSnapshot['status'] = 'complete',
    digest = configDigest,
  ): RuffDiagnosticSnapshot => ({
    report: normalized[index]!.evidence,
    status,
    provenance: execution(digest),
  });
  expect(execute).toHaveBeenCalledTimes(2);
  expect(ingest).toHaveBeenCalledTimes(2);
  expect(normalized.map(({ evidence }) => evidence.tool)).toEqual([
    { name: 'ruff', version },
    { name: 'ruff', version },
  ]);
  return { base: snapshot(0), head: snapshot(1), snapshot };
}

describe('Ruff two-revision CleanCode replay', () => {
  it('replays recorded SARIF bytes through normalization and compares renamed, new, and resolved findings', async () => {
    const { base, head } = await replay({
      headChangedFiles: [{ path: 'src/new.py', lines: [{ start: 30, end: 30 }] }],
    });
    const compared = compareRuffDiagnosticRegressions({ base, head, correspondence });
    expect(compared.comparable).toBe(true);
    if (!compared.comparable) return;

    expect(compared.shiftedPreExisting).toMatchObject([
      {
        ruleId: 'C901',
        basePath: 'src/old.py',
        path: 'src/new.py',
        baseStartLine: 10,
        startLine: 10,
      },
    ]);
    expect(compared.newlyIntroducedChangedLine).toMatchObject([
      {
        ruleId: 'C901',
        path: 'src/new.py',
        startLine: 30,
        occurrenceIndex: 1,
      },
    ]);
    expect(compared.resolvedFromBase).toMatchObject([
      { ruleId: 'F401', path: 'src/old.py', startLine: 50 },
    ]);
    expect(compared.counts).toMatchObject({
      newlyIntroducedChangedLine: 1,
      shiftedPreExisting: 1,
      resolvedFromBase: 1,
    });

    const labelledCase = 'synthetic-renamed-file-second-occurrence';
    const expected: Finding[] = [{ ruleId: 'C901', path: 'src/new.py', startLine: 30 }];
    const predicted: Finding[] = compared.newlyIntroducedChangedLine.map(
      ({ ruleId, path, startLine }) => ({ ruleId, path, startLine }),
    );
    expect(labelledCase).toBe('synthetic-renamed-file-second-occurrence');
    expect(score(expected, predicted)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(expected, [{ ruleId: 'C901', path: 'src/new.py', startLine: 31 }])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('keeps partial evidence inconclusive and reports config digest mismatch separately', async () => {
    const { base, snapshot } = await replay({
      headChangedFiles: [{ path: 'src/new.py', lines: [{ start: 30, end: 30 }] }],
    });
    const partial = compareRuffDiagnosticRegressions({
      base,
      head: snapshot(1, 'partial'),
      correspondence,
    });
    expect(partial).toMatchObject({
      comparable: false,
      status: 'inconclusive',
      reason: 'partial_report',
    });
    const changedConfig = compareRuffDiagnosticRegressions({
      base,
      head: snapshot(1, 'complete', `${'sha256:'}${'b'.repeat(64)}`),
      correspondence,
    });
    expect(changedConfig).toMatchObject({
      comparable: false,
      status: 'inconclusive',
      reason: 'provenance_mismatch',
    });
  });

  it('does not treat a failed SARIF normalization as comparable evidence', async () => {
    const head = request('head', []);
    const execute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: Buffer.from('{"version":"2.1.0","runs":[]}'),
    }));
    const ingest = vi.fn(async (input: IngestInput) => {
      if (!('sarif' in input) || !input.sarif) throw new Error('expected SARIF bytes');
      normalizeRuffChangeEvidence(input.sarif, toolProvenance, []);
      return {} as IngestResult;
    });
    await expect(runToolPackReport(head, { execute, ingest })).rejects.toThrow();
    expect(execute).toHaveBeenCalledOnce();
    expect(ingest).toHaveBeenCalledOnce();
    // No normalization result exists to pass to the comparator after rejection.
    expect(
      compareRuffDiagnosticRegressions({
        base: {
          report: normalizeRuffChangeEvidence(
            sarif([result('C901', 'src/old.py', 10)]),
            toolProvenance,
            [],
          ),
          status: 'complete',
          provenance: {
            toolName: 'ruff',
            toolVersion: version,
            tier: 0,
            configDigest,
            executed: true,
          },
        },
        head: {
          report: normalizeRuffChangeEvidence(
            sarif([result('C901', 'src/new.py', 10)]),
            toolProvenance,
            [],
          ),
          status: 'failed',
          provenance: {
            toolName: 'ruff',
            toolVersion: version,
            tier: 0,
            configDigest,
            executed: true,
          },
        },
        correspondence,
      }),
    ).toMatchObject({ comparable: false, reason: 'failed_report' });
  });
});
