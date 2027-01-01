import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import {
  indexChangedLines,
  matchChange,
  type ChangedFile,
  type ChangeMatch,
} from '../src/changed-lines.js';
import { runPipelinePackReports, type PipelinePackRequest } from '../src/pipeline-pack.js';
import type { EvidenceRuntime } from '../src/runtime.js';
import { normalizeSarif, type NormalizedSarif } from '../src/sarif.js';
import type { ToolPackExecution, ToolPackPorts } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

const TOOL_IDS = ['actionlint', 'zizmor', 'hadolint'] as const;
type ToolId = (typeof TOOL_IDS)[number];

const TOOL_VERSIONS: Record<ToolId, string> = {
  actionlint: '1.7.7',
  zizmor: '1.12.1',
  hadolint: '2.12.0',
};

const TENANT_ID = '11111111-1111-1111-1111-111111111111';
const REVIEW_RUN_ID = '22222222-2222-2222-2222-222222222222';
const SNAPSHOT_ID = '44444444-4444-4444-4444-444444444444';
const HEAD_SHA = 'a'.repeat(40);
const CONTENT_HASH = 'b'.repeat(64);
const EXPIRES_AT = '2030-01-01T00:00:00.000Z';

const SHARED_SNAPSHOT = {
  tenantId: TENANT_ID,
  reviewRunId: REVIEW_RUN_ID,
  headSha: HEAD_SHA,
  snapshotId: SNAPSHOT_ID,
  contentHash: CONTENT_HASH,
} as const;

const CONFIG_REFS: Record<ToolId, string> = {
  actionlint: 'pipeline-guard-actionlint',
  zizmor: 'pipeline-guard-zizmor',
  hadolint: 'pipeline-guard-hadolint',
};

const TRUSTED_CONFIG_DIGESTS: Record<ToolId, string> = {
  actionlint: createHash('sha256').update('actionlint:trusted-synthetic-config').digest('hex'),
  zizmor: createHash('sha256').update('zizmor:trusted-synthetic-config').digest('hex'),
  hadolint: createHash('sha256').update('hadolint:trusted-synthetic-config').digest('hex'),
};

interface FindingSpec {
  readonly ruleId: string;
  readonly path: string;
  readonly line: number;
  readonly message: string;
}

const REPORT_SPECS: Record<ToolId, readonly FindingSpec[]> = {
  actionlint: [
    {
      ruleId: 'expression-syntax',
      path: '.github/workflows/ci.yml',
      line: 10,
      message: 'Synthetic actionlint finding at line 10',
    },
    {
      ruleId: 'shellcheck',
      path: '.github/workflows/ci.yml',
      line: 25,
      message: 'Synthetic actionlint finding at line 25',
    },
  ],
  zizmor: [
    {
      ruleId: 'unpinned-uses',
      path: '.github/workflows/ci.yml',
      line: 10,
      message: 'Synthetic zizmor finding at line 10',
    },
    {
      ruleId: 'template-injection',
      path: '.github/workflows/ci.yml',
      line: 25,
      message: 'Synthetic zizmor finding at line 25',
    },
  ],
  hadolint: [
    {
      ruleId: 'DL3008',
      path: 'Dockerfile',
      line: 5,
      message: 'Synthetic hadolint finding at line 5',
    },
    {
      ruleId: 'DL3018',
      path: 'Dockerfile',
      line: 20,
      message: 'Synthetic hadolint finding at line 20',
    },
  ],
};

function buildSarifReport(toolId: ToolId): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: toolId, version: TOOL_VERSIONS[toolId] } },
          results: REPORT_SPECS[toolId].map((finding) => ({
            ruleId: finding.ruleId,
            level: 'warning',
            message: { text: finding.message },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: finding.path },
                  region: { startLine: finding.line },
                },
              },
            ],
          })),
        },
      ],
    }),
  );
}

const REPORT_BYTES: Record<ToolId, Uint8Array> = {
  actionlint: buildSarifReport('actionlint'),
  zizmor: buildSarifReport('zizmor'),
  hadolint: buildSarifReport('hadolint'),
};

interface ClassifiedFinding {
  readonly toolId: ToolId;
  readonly ruleId: string;
  readonly path: string;
  readonly line: number;
  readonly change: ChangeMatch;
}

interface ReplayCase {
  readonly name: string;
  readonly artifactPrefix: string;
  readonly changedFiles: readonly ChangedFile[];
  readonly expected: readonly ClassifiedFinding[];
}

const REPLAY_CASES: readonly ReplayCase[] = [
  {
    name: 'initial-window',
    artifactPrefix: '00000000001',
    changedFiles: [
      { path: '.github/workflows/ci.yml', lines: [{ start: 9, end: 12 }] },
      { path: 'Dockerfile', lines: [{ start: 5, end: 5 }] },
    ],
    expected: [
      {
        toolId: 'actionlint',
        ruleId: 'expression-syntax',
        path: '.github/workflows/ci.yml',
        line: 10,
        change: 'changed_line',
      },
      {
        toolId: 'actionlint',
        ruleId: 'shellcheck',
        path: '.github/workflows/ci.yml',
        line: 25,
        change: 'changed_file',
      },
      {
        toolId: 'zizmor',
        ruleId: 'unpinned-uses',
        path: '.github/workflows/ci.yml',
        line: 10,
        change: 'changed_line',
      },
      {
        toolId: 'zizmor',
        ruleId: 'template-injection',
        path: '.github/workflows/ci.yml',
        line: 25,
        change: 'changed_file',
      },
      {
        toolId: 'hadolint',
        ruleId: 'DL3008',
        path: 'Dockerfile',
        line: 5,
        change: 'changed_line',
      },
      {
        toolId: 'hadolint',
        ruleId: 'DL3018',
        path: 'Dockerfile',
        line: 20,
        change: 'changed_file',
      },
    ],
  },
  {
    name: 'moved-window-same-counts',
    artifactPrefix: '00000000002',
    changedFiles: [
      { path: '.github/workflows/ci.yml', lines: [{ start: 24, end: 26 }] },
      { path: 'Dockerfile', lines: [{ start: 19, end: 21 }] },
    ],
    expected: [
      {
        toolId: 'actionlint',
        ruleId: 'expression-syntax',
        path: '.github/workflows/ci.yml',
        line: 10,
        change: 'changed_file',
      },
      {
        toolId: 'actionlint',
        ruleId: 'shellcheck',
        path: '.github/workflows/ci.yml',
        line: 25,
        change: 'changed_line',
      },
      {
        toolId: 'zizmor',
        ruleId: 'unpinned-uses',
        path: '.github/workflows/ci.yml',
        line: 10,
        change: 'changed_file',
      },
      {
        toolId: 'zizmor',
        ruleId: 'template-injection',
        path: '.github/workflows/ci.yml',
        line: 25,
        change: 'changed_line',
      },
      {
        toolId: 'hadolint',
        ruleId: 'DL3008',
        path: 'Dockerfile',
        line: 5,
        change: 'changed_file',
      },
      {
        toolId: 'hadolint',
        ruleId: 'DL3018',
        path: 'Dockerfile',
        line: 20,
        change: 'changed_line',
      },
    ],
  },
  {
    name: 'dockerfile-removed-from-diff',
    artifactPrefix: '00000000003',
    changedFiles: [{ path: '.github/workflows/ci.yml', lines: [{ start: 9, end: 12 }] }],
    expected: [
      {
        toolId: 'actionlint',
        ruleId: 'expression-syntax',
        path: '.github/workflows/ci.yml',
        line: 10,
        change: 'changed_line',
      },
      {
        toolId: 'actionlint',
        ruleId: 'shellcheck',
        path: '.github/workflows/ci.yml',
        line: 25,
        change: 'changed_file',
      },
      {
        toolId: 'zizmor',
        ruleId: 'unpinned-uses',
        path: '.github/workflows/ci.yml',
        line: 10,
        change: 'changed_line',
      },
      {
        toolId: 'zizmor',
        ruleId: 'template-injection',
        path: '.github/workflows/ci.yml',
        line: 25,
        change: 'changed_file',
      },
      {
        toolId: 'hadolint',
        ruleId: 'DL3008',
        path: 'Dockerfile',
        line: 5,
        change: 'unchanged_file',
      },
      {
        toolId: 'hadolint',
        ruleId: 'DL3018',
        path: 'Dockerfile',
        line: 20,
        change: 'unchanged_file',
      },
    ],
  },
  {
    name: 'empty-diff',
    artifactPrefix: '00000000004',
    changedFiles: [],
    expected: [
      {
        toolId: 'actionlint',
        ruleId: 'expression-syntax',
        path: '.github/workflows/ci.yml',
        line: 10,
        change: 'unchanged_file',
      },
      {
        toolId: 'actionlint',
        ruleId: 'shellcheck',
        path: '.github/workflows/ci.yml',
        line: 25,
        change: 'unchanged_file',
      },
      {
        toolId: 'zizmor',
        ruleId: 'unpinned-uses',
        path: '.github/workflows/ci.yml',
        line: 10,
        change: 'unchanged_file',
      },
      {
        toolId: 'zizmor',
        ruleId: 'template-injection',
        path: '.github/workflows/ci.yml',
        line: 25,
        change: 'unchanged_file',
      },
      {
        toolId: 'hadolint',
        ruleId: 'DL3008',
        path: 'Dockerfile',
        line: 5,
        change: 'unchanged_file',
      },
      {
        toolId: 'hadolint',
        ruleId: 'DL3018',
        path: 'Dockerfile',
        line: 20,
        change: 'unchanged_file',
      },
    ],
  },
];

type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];

function makeRequest(entry: ReplayCase): PipelinePackRequest {
  return {
    pack: {
      schemaVersion: 1,
      tools: Object.fromEntries(
        TOOL_IDS.map((toolId) => [
          toolId,
          { version: TOOL_VERSIONS[toolId], normalizer: 'sarif' as const },
        ]),
      ),
    },
    snapshot: SHARED_SNAPSHOT,
    expiresAt: EXPIRES_AT,
    changedFiles: entry.changedFiles,
    tools: TOOL_IDS.map((toolId, index) => ({
      toolId,
      version: TOOL_VERSIONS[toolId],
      configurationRef: CONFIG_REFS[toolId],
      binding: {
        tenantId: TENANT_ID,
        reviewRunId: REVIEW_RUN_ID,
        headSha: HEAD_SHA,
        artifactId: `33333333-3333-3333-3333-${entry.artifactPrefix}${index}`,
      },
    })),
  };
}

function classifyOutcomes(
  outcomes: Awaited<ReturnType<typeof runPipelinePackReports>>,
  changedFiles: readonly ChangedFile[],
): ClassifiedFinding[] {
  const index = indexChangedLines(changedFiles);
  const findings: ClassifiedFinding[] = [];
  for (const outcome of outcomes) {
    expect(outcome.status).toBe('succeeded');
    if (outcome.status !== 'succeeded') continue;
    const evidence = outcome.evidence as unknown as NormalizedSarif;
    for (const item of evidence.results) {
      findings.push({
        toolId: outcome.toolId as ToolId,
        ruleId: item.ruleId,
        path: item.path,
        line: item.startLine,
        change: matchChange(index, item.path, item.startLine),
      });
    }
  }
  return findings;
}

function countByChange(findings: readonly ClassifiedFinding[]) {
  return {
    changed_line: findings.filter((item) => item.change === 'changed_line').length,
    changed_file: findings.filter((item) => item.change === 'changed_file').length,
    unchanged_file: findings.filter((item) => item.change === 'unchanged_file').length,
    unmapped: findings.filter((item) => item.change === 'unmapped').length,
  };
}

function createHarness(options: {
  readonly cached: boolean;
  readonly configDigestFor?: (input: ToolPackExecution) => string;
}) {
  const store = new MemoryToolResultStore(1024 * 1024);
  const executed: ToolId[] = [];
  const ingested: IngestInput[] = [];
  const execute = vi.fn<ToolPackPorts['execute']>(async (input) => {
    const toolId = input.toolId as ToolId;
    executed.push(toolId);
    return { status: 'succeeded' as const, report: REPORT_BYTES[toolId].slice() };
  });
  const resolveDigests = vi.fn((input: ToolPackExecution) => ({
    configDigest: options.configDigestFor
      ? options.configDigestFor(input)
      : TRUSTED_CONFIG_DIGESTS[input.toolId as ToolId],
    blobDigest: input.snapshot.contentHash,
  }));
  const ingest = vi.fn<ToolPackPorts['ingest']>(async (input) => {
    ingested.push(input);
    return normalizeSarif(input.sarif!, input.provenance) as never;
  });
  const ports: ToolPackPorts = {
    execute: options.cached
      ? createCachedToolPackExecutor({
          store,
          resolveDigests,
          execute: (input, signal) => execute(input, signal),
        })
      : (input, signal) => execute(input, signal),
    ingest,
  };
  return { store, execute, resolveDigests, ingest, executed, ingested, ports };
}

function expectedReceipts() {
  return TOOL_IDS.map((toolId) => ({
    toolId,
    version: TOOL_VERSIONS[toolId],
    normalizer: 'sarif' as const,
    configurationRef: CONFIG_REFS[toolId],
    snapshot: SHARED_SNAPSHOT,
  }));
}

describe('PipelineGuard cache diff reattribution', () => {
  it('reclassifies cached SARIF findings against each run diff while keeping earlier results unchanged', async () => {
    const cached = createHarness({ cached: true });
    const control = createHarness({ cached: false });

    const cachedRuns: Array<{
      name: string;
      request: PipelinePackRequest;
      outcomes: Awaited<ReturnType<typeof runPipelinePackReports>>;
      classifications: ClassifiedFinding[];
    }> = [];
    const savedSnapshots: Array<{
      outcomes: unknown;
      classifications: ClassifiedFinding[];
      ingestedBindings: unknown;
      ingestedToolPacks: unknown;
    }> = [];
    const controlRuns: Array<{
      name: string;
      outcomes: Awaited<ReturnType<typeof runPipelinePackReports>>;
      classifications: ClassifiedFinding[];
    }> = [];

    for (const [runIndex, entry] of REPLAY_CASES.entries()) {
      const request = makeRequest(entry);
      const cachedOutcomes = await runPipelinePackReports(request, cached.ports);
      const cachedClassifications = classifyOutcomes(cachedOutcomes, entry.changedFiles);
      expect(cachedClassifications).toEqual(entry.expected);

      const expectedRunReceipts = expectedReceipts();
      const succeededCached = cachedOutcomes.map((outcome) => {
        if (outcome.status !== 'succeeded')
          throw new Error(`expected success for ${outcome.toolId}`);
        return outcome.receipt;
      });
      expect(succeededCached).toEqual(expectedRunReceipts);

      const runIngested = cached.ingested.slice(runIndex * TOOL_IDS.length);
      expect(runIngested.map((item) => item.binding)).toEqual(
        request.tools.map((tool) => tool.binding),
      );
      expect(runIngested.map((item) => item.toolPack)).toEqual(expectedRunReceipts);
      expect(runIngested.map((item) => item.provenance)).toEqual(
        TOOL_IDS.map((toolId) => ({
          toolName: toolId,
          toolVersion: TOOL_VERSIONS[toolId],
          tier: 0,
        })),
      );

      // Tool execution happens only on the first run; subsequent runs hit the cache.
      expect(cached.execute).toHaveBeenCalledTimes(TOOL_IDS.length);
      expect(cached.ingest).toHaveBeenCalledTimes((runIndex + 1) * TOOL_IDS.length);
      for (const toolId of TOOL_IDS) {
        expect(cached.store.metrics(toolId)).toEqual({
          hits: runIndex,
          misses: 1,
          evictions: 0,
        });
      }

      // Run the uncached control on the same request and assert identical classifications and receipts.
      const controlRequest = makeRequest(entry);
      const controlOutcomes = await runPipelinePackReports(controlRequest, control.ports);
      const controlClassifications = classifyOutcomes(controlOutcomes, entry.changedFiles);
      expect(controlClassifications).toEqual(cachedClassifications);
      expect(controlOutcomes).toEqual(cachedOutcomes);
      expect(control.execute).toHaveBeenCalledTimes((runIndex + 1) * TOOL_IDS.length);
      expect(control.ingest).toHaveBeenCalledTimes((runIndex + 1) * TOOL_IDS.length);

      cachedRuns.push({
        name: entry.name,
        request,
        outcomes: cachedOutcomes,
        classifications: cachedClassifications,
      });
      savedSnapshots.push({
        outcomes: structuredClone(cachedOutcomes),
        classifications: structuredClone(cachedClassifications),
        ingestedBindings: structuredClone(runIngested.map((item) => item.binding)),
        ingestedToolPacks: structuredClone(runIngested.map((item) => item.toolPack)),
      });
      controlRuns.push({
        name: entry.name,
        outcomes: controlOutcomes,
        classifications: controlClassifications,
      });
    }

    // Confirm the moved window keeps identical category counts while changing exact locations.
    const initialRun = cachedRuns[0]!;
    const movedRun = cachedRuns[1]!;
    expect(countByChange(initialRun.classifications)).toEqual({
      changed_line: 3,
      changed_file: 3,
      unchanged_file: 0,
      unmapped: 0,
    });
    expect(countByChange(movedRun.classifications)).toEqual({
      changed_line: 3,
      changed_file: 3,
      unchanged_file: 0,
      unmapped: 0,
    });
    expect(movedRun.classifications).not.toEqual(initialRun.classifications);

    // Confirm the removed-file run marks Dockerfile findings as unchanged_file.
    const removedRun = cachedRuns[2]!;
    expect(countByChange(removedRun.classifications)).toEqual({
      changed_line: 2,
      changed_file: 2,
      unchanged_file: 2,
      unmapped: 0,
    });
    expect(
      removedRun.classifications
        .filter((item) => item.path === 'Dockerfile')
        .map((item) => item.change),
    ).toEqual(['unchanged_file', 'unchanged_file']);

    // Verify earlier results, bindings, and receipts remain unchanged after all later replays.
    for (let i = 0; i < cachedRuns.length; i++) {
      const saved = savedSnapshots[i]!;
      const run = cachedRuns[i]!;
      expect(run.outcomes).toEqual(saved.outcomes);
      expect(run.classifications).toEqual(saved.classifications);
      const runIngested = cached.ingested.slice(i * TOOL_IDS.length, (i + 1) * TOOL_IDS.length);
      expect(runIngested.map((item) => item.binding)).toEqual(saved.ingestedBindings);
      expect(runIngested.map((item) => item.toolPack)).toEqual(saved.ingestedToolPacks);
      expect(controlRuns[i]!.classifications).toEqual(saved.classifications);
    }

    // Final execution totals: 3 cached executions vs 12 uncached control executions.
    expect(cached.executed).toEqual([...TOOL_IDS]);
    expect(control.executed).toHaveLength(REPLAY_CASES.length * TOOL_IDS.length);
  });

  it('invalidates only the tool whose trusted config digest changes on replay', async () => {
    let activeZizmorDigest = TRUSTED_CONFIG_DIGESTS.zizmor;
    const h = createHarness({
      cached: true,
      configDigestFor: (input) =>
        input.toolId === 'zizmor'
          ? activeZizmorDigest
          : TRUSTED_CONFIG_DIGESTS[input.toolId as ToolId],
    });

    const firstEntry = REPLAY_CASES[0]!;
    const firstOutcomes = await runPipelinePackReports(makeRequest(firstEntry), h.ports);
    const firstClassifications = classifyOutcomes(firstOutcomes, firstEntry.changedFiles);
    expect(h.execute).toHaveBeenCalledTimes(3);

    activeZizmorDigest = createHash('sha256')
      .update('zizmor:updated-trusted-synthetic-config')
      .digest('hex');

    const secondEntry = REPLAY_CASES[1]!;
    const secondOutcomes = await runPipelinePackReports(makeRequest(secondEntry), h.ports);
    const secondClassifications = classifyOutcomes(secondOutcomes, secondEntry.changedFiles);

    expect(secondClassifications).toEqual(secondEntry.expected);
    expect(firstClassifications).toEqual(firstEntry.expected);
    expect(h.executed).toEqual(['actionlint', 'zizmor', 'hadolint', 'zizmor']);
    expect(h.store.metrics('actionlint')).toEqual({ hits: 1, misses: 1, evictions: 0 });
    expect(h.store.metrics('zizmor')).toEqual({ hits: 0, misses: 2, evictions: 0 });
    expect(h.store.metrics('hadolint')).toEqual({ hits: 1, misses: 1, evictions: 0 });
  });

  it('does not let later caller mutation of changedFiles alter earlier classifications', async () => {
    const h = createHarness({ cached: true });
    const mutableLines = [{ start: 9, end: 12 }];
    const mutableChangedFiles: ChangedFile[] = [
      { path: '.github/workflows/ci.yml', lines: mutableLines },
      { path: 'Dockerfile', lines: [{ start: 5, end: 5 }] },
    ];
    const request = makeRequest({
      ...REPLAY_CASES[0]!,
      changedFiles: mutableChangedFiles,
    });
    const outcomes = await runPipelinePackReports(request, h.ports);
    const beforeMutation = classifyOutcomes(outcomes, mutableChangedFiles);

    // Mutate the caller-owned array after the run.
    mutableLines[0] = { start: 999, end: 999 };
    mutableChangedFiles.pop();

    const replayAfterMutation = await runPipelinePackReports(
      makeRequest(REPLAY_CASES[1]!),
      h.ports,
    );
    expect(classifyOutcomes(replayAfterMutation, REPLAY_CASES[1]!.changedFiles)).toEqual(
      REPLAY_CASES[1]!.expected,
    );
    expect(beforeMutation).toEqual(REPLAY_CASES[0]!.expected);
    expect(h.execute).toHaveBeenCalledTimes(3);
  });
});
