import { describe, expect, it, vi } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import {
  compareEslintCleanCodeDelta,
  type EslintCleanCodeDelta,
  type EslintLineCorrespondence,
} from '../src/eslint-clean-code-delta.js';
import {
  selectToolConfigSource,
  type ToolConfigSelectionInput,
} from '../src/tool-config-source.js';
import {
  runToolPackReport,
  type ToolPackRunnerError,
  type ToolPackRequest,
} from '../src/tool-pack-runner.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const pinnedVersion = '10.15.0';
const baseRoot = '/work/base-checkout';
const headRoot = '/work/head-checkout';
const expiresAt = '2030-01-01T00:00:00.000Z';

const baseSnapshot = {
  tenantId,
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  headSha: 'a'.repeat(40),
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};
const baseBinding = {
  tenantId,
  reviewRunId: baseSnapshot.reviewRunId,
  artifactId: '33333333-3333-3333-3333-333333333333',
  headSha: baseSnapshot.headSha,
};

const headSnapshot = {
  tenantId,
  reviewRunId: '55555555-5555-5555-5555-555555555555',
  headSha: 'c'.repeat(40),
  snapshotId: '77777777-7777-7777-7777-777777777777',
  contentHash: 'd'.repeat(64),
};
const headBinding = {
  tenantId,
  reviewRunId: headSnapshot.reviewRunId,
  artifactId: '66666666-6666-6666-6666-666666666666',
  headSha: headSnapshot.headSha,
};

const sameRepoIdentity = { baseRepositoryId: '42', headRepositoryId: '42' };
const forkRepoIdentity = { baseRepositoryId: '42', headRepositoryId: '43' };

type IngestInput = Parameters<Parameters<typeof runToolPackReport>[1]['ingest']>[0];

interface CapturedHandoff {
  readonly input: IngestInput;
  readonly bytes: Uint8Array;
  readonly repositoryRoot: string | undefined;
}

function eslintReport(
  repositoryRoot: string,
  filePath: string,
  messages: readonly { ruleId: string | null; line: number; message?: string }[],
): Buffer {
  return Buffer.from(
    JSON.stringify([
      {
        filePath: `${repositoryRoot}/${filePath}`,
        messages: messages.map((item) => ({
          severity: 2,
          message: item.message ?? 'lint diagnostic',
          ...item,
        })),
        errorCount: messages.length,
        warningCount: 0,
      },
    ]),
  );
}

function makeRequest(options: {
  snapshot: typeof baseSnapshot;
  binding: typeof baseBinding;
  configurationRef: string;
  changedFiles: readonly ChangedFile[];
  toolId?: string;
  version?: string;
  packVersion?: string;
  normalizer?: 'eslint-json' | 'sarif';
}): ToolPackRequest {
  const toolId = options.toolId ?? 'eslint';
  const version = options.version ?? pinnedVersion;
  const packVersion = options.packVersion ?? pinnedVersion;
  const normalizer = options.normalizer ?? 'eslint-json';
  return {
    pack: {
      schemaVersion: 1,
      tools: {
        eslint: { version: packVersion, normalizer },
      },
    },
    toolId,
    version,
    configurationRef: options.configurationRef,
    snapshot: options.snapshot,
    binding: options.binding,
    expiresAt,
    changedFiles: options.changedFiles,
  };
}

function createHandoffRecorder() {
  const handoffs: CapturedHandoff[] = [];
  const ingest = vi.fn(async (input: IngestInput) => {
    if (input.report?.kind !== 'tool-json') {
      throw new Error('expected tool-json ingestion payload');
    }
    handoffs.push({
      input,
      bytes: input.report.bytes,
      repositoryRoot: input.report.options.repositoryRoot,
    });
    return {
      accepted: true,
      toolPack: input.toolPack,
      binding: input.binding,
    } as never;
  });
  return { handoffs, ingest };
}

function compareCapturedHandoffs(
  before: CapturedHandoff,
  after: CapturedHandoff,
  beforeConfiguration: ToolConfigSelectionInput,
  afterConfiguration: ToolConfigSelectionInput,
  changedFiles: readonly ChangedFile[],
  lineCorrespondence: readonly EslintLineCorrespondence[],
): EslintCleanCodeDelta {
  return compareEslintCleanCodeDelta({
    beforeConfiguration,
    afterConfiguration,
    before: {
      report: before.bytes,
      provenance: before.input.provenance,
      ...(before.repositoryRoot === undefined ? {} : { repositoryRoot: before.repositoryRoot }),
    },
    after: {
      report: after.bytes,
      provenance: after.input.provenance,
      ...(after.repositoryRoot === undefined ? {} : { repositoryRoot: after.repositoryRoot }),
    },
    changedFiles,
    lineCorrespondence,
  });
}

describe('CleanCode ESLint tool-pack comparison', () => {
  it('connects two runToolPackReport handoffs and separates moved existing from new diagnostics', async () => {
    const beforeConfigInput: ToolConfigSelectionInput = {
      snapshot: sameRepoIdentity,
      repositoryConfigRef: 'clean-code-rules-v1',
      platformConfigRef: 'platform-clean-code-v1',
    };
    const afterConfigInput: ToolConfigSelectionInput = {
      snapshot: sameRepoIdentity,
      repositoryConfigRef: 'clean-code-rules-v1',
      platformConfigRef: 'platform-clean-code-v1',
    };
    const beforeSelection = selectToolConfigSource(beforeConfigInput);
    const afterSelection = selectToolConfigSource(afterConfigInput);
    expect(beforeSelection).toEqual({
      status: 'selected',
      source: 'repository',
      configurationRef: 'clean-code-rules-v1',
    });
    expect(afterSelection).toEqual({
      status: 'selected',
      source: 'repository',
      configurationRef: 'clean-code-rules-v1',
    });
    if (beforeSelection.status !== 'selected' || afterSelection.status !== 'selected') {
      throw new Error('expected selected configuration');
    }

    const baseChangedFiles: readonly ChangedFile[] = [];
    const headChangedFiles: readonly ChangedFile[] = [
      { path: 'src/service.ts', lines: [{ start: 11, end: 12 }] },
    ];
    const baseReport = eslintReport(baseRoot, 'src/service.ts', [
      { ruleId: 'no-debugger', line: 10, message: 'Unexpected debugger statement.' },
    ]);
    const headReport = eslintReport(headRoot, 'src/service.ts', [
      { ruleId: 'no-debugger', line: 11, message: 'Unexpected debugger statement.' },
      { ruleId: 'no-alert', line: 12, message: 'Unexpected alert.' },
    ]);

    const baseExecute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: baseReport,
      repositoryRoot: baseRoot,
    }));
    const headExecute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: headReport,
      repositoryRoot: headRoot,
    }));
    const recorder = createHandoffRecorder();

    const baseRun = await runToolPackReport(
      makeRequest({
        snapshot: baseSnapshot,
        binding: baseBinding,
        configurationRef: beforeSelection.configurationRef,
        changedFiles: baseChangedFiles,
      }),
      { execute: baseExecute, ingest: recorder.ingest },
    );
    const headRun = await runToolPackReport(
      makeRequest({
        snapshot: headSnapshot,
        binding: headBinding,
        configurationRef: afterSelection.configurationRef,
        changedFiles: headChangedFiles,
      }),
      { execute: headExecute, ingest: recorder.ingest },
    );

    expect(baseExecute).toHaveBeenCalledTimes(1);
    expect(baseExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        toolId: 'eslint',
        version: pinnedVersion,
        configurationRef: 'clean-code-rules-v1',
        snapshot: baseSnapshot,
      }),
      undefined,
    );
    expect(headExecute).toHaveBeenCalledTimes(1);
    expect(headExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        toolId: 'eslint',
        version: pinnedVersion,
        configurationRef: 'clean-code-rules-v1',
        snapshot: headSnapshot,
      }),
      undefined,
    );
    expect(recorder.handoffs).toHaveLength(2);

    const [baseHandoff, headHandoff] = recorder.handoffs as [CapturedHandoff, CapturedHandoff];
    expect(baseHandoff.input.binding).toEqual(baseBinding);
    expect(headHandoff.input.binding).toEqual(headBinding);
    expect(baseHandoff.input.toolPack).toEqual(baseRun.receipt);
    expect(baseHandoff.input.toolPack?.snapshot).toEqual(baseSnapshot);
    expect(headHandoff.input.toolPack).toEqual(headRun.receipt);
    expect(headHandoff.input.toolPack?.snapshot).toEqual(headSnapshot);
    expect(baseHandoff.input.toolPack?.snapshot.snapshotId).not.toBe(
      headHandoff.input.toolPack?.snapshot.snapshotId,
    );
    expect(baseHandoff.input.toolPack?.snapshot.headSha).not.toBe(
      headHandoff.input.toolPack?.snapshot.headSha,
    );
    expect(baseHandoff.input.provenance).toEqual({
      toolName: 'eslint',
      toolVersion: pinnedVersion,
      tier: 0,
    });
    expect(headHandoff.input.provenance).toEqual({
      toolName: 'eslint',
      toolVersion: pinnedVersion,
      tier: 0,
    });
    expect(baseHandoff.repositoryRoot).toBe(baseRoot);
    expect(headHandoff.repositoryRoot).toBe(headRoot);
    expect(Array.from(baseHandoff.bytes)).toEqual(Array.from(baseReport));
    expect(Array.from(headHandoff.bytes)).toEqual(Array.from(headReport));

    const delta = compareCapturedHandoffs(
      baseHandoff,
      headHandoff,
      beforeConfigInput,
      afterConfigInput,
      headChangedFiles,
      [
        { path: 'src/service.ts', beforeLine: 10, afterLine: 11 },
        { path: 'src/service.ts', beforeLine: 11, afterLine: 12 },
      ],
    );

    expect(delta).toMatchObject({
      status: 'compared',
      configuration: {
        source: 'repository',
        configurationRef: 'clean-code-rules-v1',
      },
      existing: [
        {
          path: 'src/service.ts',
          ruleId: 'no-debugger',
          startLine: 11,
          change: 'changed_line',
        },
      ],
      newlyObserved: [
        {
          path: 'src/service.ts',
          ruleId: 'no-alert',
          startLine: 12,
          change: 'changed_line',
        },
      ],
      uncertain: [],
    });
    if (delta.status === 'compared') {
      expect(delta.existing).toHaveLength(1);
      expect(delta.newlyObserved).toHaveLength(1);
    }
  });

  it('keeps diagnostics uncertain when line correspondence is absent', async () => {
    const configInput: ToolConfigSelectionInput = {
      snapshot: sameRepoIdentity,
      repositoryConfigRef: 'clean-code-rules-v1',
      platformConfigRef: 'platform-clean-code-v1',
    };
    const selection = selectToolConfigSource(configInput);
    if (selection.status !== 'selected') throw new Error('expected selected configuration');

    const headChangedFiles: readonly ChangedFile[] = [
      { path: 'src/service.ts', lines: [{ start: 11, end: 11 }] },
    ];
    const recorder = createHandoffRecorder();

    await runToolPackReport(
      makeRequest({
        snapshot: baseSnapshot,
        binding: baseBinding,
        configurationRef: selection.configurationRef,
        changedFiles: [],
      }),
      {
        execute: async () => ({
          status: 'succeeded',
          report: eslintReport(baseRoot, 'src/service.ts', [{ ruleId: 'no-debugger', line: 10 }]),
          repositoryRoot: baseRoot,
        }),
        ingest: recorder.ingest,
      },
    );
    await runToolPackReport(
      makeRequest({
        snapshot: headSnapshot,
        binding: headBinding,
        configurationRef: selection.configurationRef,
        changedFiles: headChangedFiles,
      }),
      {
        execute: async () => ({
          status: 'succeeded',
          report: eslintReport(headRoot, 'src/service.ts', [{ ruleId: 'no-debugger', line: 11 }]),
          repositoryRoot: headRoot,
        }),
        ingest: recorder.ingest,
      },
    );

    const [baseHandoff, headHandoff] = recorder.handoffs as [CapturedHandoff, CapturedHandoff];
    const delta = compareCapturedHandoffs(
      baseHandoff,
      headHandoff,
      configInput,
      configInput,
      headChangedFiles,
      [],
    );

    expect(delta).toMatchObject({
      status: 'compared',
      existing: [],
      newlyObserved: [],
      uncertain: [
        {
          side: 'after',
          reason: 'unmapped_line',
          result: { ruleId: 'no-debugger', startLine: 11 },
        },
        {
          side: 'before',
          reason: 'unmapped_line',
          result: { ruleId: 'no-debugger', startLine: 10 },
        },
      ],
    });
  });

  it('rejects comparison when base and head resolve to different configurations', async () => {
    const beforeConfigInput: ToolConfigSelectionInput = {
      snapshot: sameRepoIdentity,
      repositoryConfigRef: 'clean-code-rules-v1',
      platformConfigRef: 'platform-clean-code-v1',
    };
    const afterConfigInput: ToolConfigSelectionInput = {
      snapshot: sameRepoIdentity,
      repositoryConfigRef: 'clean-code-rules-v2',
      platformConfigRef: 'platform-clean-code-v1',
    };
    const beforeSelection = selectToolConfigSource(beforeConfigInput);
    const afterSelection = selectToolConfigSource(afterConfigInput);
    if (beforeSelection.status !== 'selected' || afterSelection.status !== 'selected') {
      throw new Error('expected selected configuration');
    }

    const headChangedFiles: readonly ChangedFile[] = [
      { path: 'src/service.ts', lines: [{ start: 11, end: 11 }] },
    ];
    const recorder = createHandoffRecorder();

    await runToolPackReport(
      makeRequest({
        snapshot: baseSnapshot,
        binding: baseBinding,
        configurationRef: beforeSelection.configurationRef,
        changedFiles: [],
      }),
      {
        execute: async () => ({
          status: 'succeeded',
          report: eslintReport(baseRoot, 'src/service.ts', []),
          repositoryRoot: baseRoot,
        }),
        ingest: recorder.ingest,
      },
    );
    await runToolPackReport(
      makeRequest({
        snapshot: headSnapshot,
        binding: headBinding,
        configurationRef: afterSelection.configurationRef,
        changedFiles: headChangedFiles,
      }),
      {
        execute: async () => ({
          status: 'succeeded',
          report: eslintReport(headRoot, 'src/service.ts', [{ ruleId: 'no-alert', line: 11 }]),
          repositoryRoot: headRoot,
        }),
        ingest: recorder.ingest,
      },
    );

    const [baseHandoff, headHandoff] = recorder.handoffs as [CapturedHandoff, CapturedHandoff];
    const delta = compareCapturedHandoffs(
      baseHandoff,
      headHandoff,
      beforeConfigInput,
      afterConfigInput,
      headChangedFiles,
      [{ path: 'src/service.ts', beforeLine: 10, afterLine: 11 }],
    );

    expect(delta).toEqual({
      status: 'unavailable',
      reason: 'configuration_mismatch',
    });
  });

  it('retains platform configuration on fork snapshots and ignores untrusted repository refs', async () => {
    const forkConfigInput: ToolConfigSelectionInput = {
      snapshot: forkRepoIdentity,
      repositoryConfigRef: 'fork-untrusted-rules',
      platformConfigRef: 'platform-clean-code-v1',
    };
    const selection = selectToolConfigSource(forkConfigInput);
    expect(selection).toEqual({
      status: 'selected',
      source: 'platform',
      configurationRef: 'platform-clean-code-v1',
    });
    if (selection.status !== 'selected') throw new Error('expected platform configuration');

    const headChangedFiles: readonly ChangedFile[] = [
      { path: 'src/service.ts', lines: [{ start: 11, end: 11 }] },
    ];
    const baseExecute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: eslintReport(baseRoot, 'src/service.ts', [{ ruleId: 'no-debugger', line: 10 }]),
      repositoryRoot: baseRoot,
    }));
    const headExecute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: eslintReport(headRoot, 'src/service.ts', [
        { ruleId: 'no-debugger', line: 11 },
        { ruleId: 'no-alert', line: 11 },
      ]),
      repositoryRoot: headRoot,
    }));
    const recorder = createHandoffRecorder();

    await runToolPackReport(
      makeRequest({
        snapshot: baseSnapshot,
        binding: baseBinding,
        configurationRef: selection.configurationRef,
        changedFiles: [],
      }),
      { execute: baseExecute, ingest: recorder.ingest },
    );
    await runToolPackReport(
      makeRequest({
        snapshot: headSnapshot,
        binding: headBinding,
        configurationRef: selection.configurationRef,
        changedFiles: headChangedFiles,
      }),
      { execute: headExecute, ingest: recorder.ingest },
    );

    expect(baseExecute).toHaveBeenCalledWith(
      expect.objectContaining({ configurationRef: 'platform-clean-code-v1' }),
      undefined,
    );
    expect(headExecute).toHaveBeenCalledWith(
      expect.objectContaining({ configurationRef: 'platform-clean-code-v1' }),
      undefined,
    );

    const [baseHandoff, headHandoff] = recorder.handoffs as [CapturedHandoff, CapturedHandoff];
    const delta = compareCapturedHandoffs(
      baseHandoff,
      headHandoff,
      forkConfigInput,
      forkConfigInput,
      headChangedFiles,
      [{ path: 'src/service.ts', beforeLine: 10, afterLine: 11 }],
    );

    expect(delta).toMatchObject({
      status: 'compared',
      configuration: {
        source: 'platform',
        configurationRef: 'platform-clean-code-v1',
      },
      existing: [{ ruleId: 'no-debugger', startLine: 11 }],
      newlyObserved: [{ ruleId: 'no-alert', startLine: 11 }],
      uncertain: [],
    });

    const unavailableFork = {
      snapshot: forkRepoIdentity,
      repositoryConfigRef: 'fork-untrusted-rules',
    };
    expect(
      compareCapturedHandoffs(
        baseHandoff,
        headHandoff,
        unavailableFork,
        unavailableFork,
        headChangedFiles,
        [{ path: 'src/service.ts', beforeLine: 10, afterLine: 11 }],
      ),
    ).toEqual({
      status: 'unavailable',
      reason: 'platform_config_unavailable',
    });
  });

  it('never executes or ingests when pack selection is invalid', async () => {
    const execute = vi.fn();
    const ingest = vi.fn();

    await expect(
      runToolPackReport(
        makeRequest({
          snapshot: headSnapshot,
          binding: headBinding,
          configurationRef: 'platform-clean-code-v1',
          changedFiles: [],
          version: '10.14.0',
          packVersion: pinnedVersion,
        }),
        { execute, ingest },
      ),
    ).rejects.toMatchObject({
      name: 'ToolPackRunnerError',
      reason: 'invalid',
    } satisfies Partial<ToolPackRunnerError>);

    await expect(
      runToolPackReport(
        makeRequest({
          snapshot: headSnapshot,
          binding: headBinding,
          configurationRef: 'platform-clean-code-v1',
          changedFiles: [],
          toolId: 'custom-eslint',
        }),
        { execute, ingest },
      ),
    ).rejects.toMatchObject({
      name: 'ToolPackRunnerError',
      reason: 'invalid',
    } satisfies Partial<ToolPackRunnerError>);

    await expect(
      runToolPackReport(
        makeRequest({
          snapshot: headSnapshot,
          binding: headBinding,
          configurationRef: '../escape',
          changedFiles: [],
        }),
        { execute, ingest },
      ),
    ).rejects.toMatchObject({
      name: 'ToolPackRunnerError',
      reason: 'invalid',
    } satisfies Partial<ToolPackRunnerError>);

    expect(execute).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
  });
});
