import { describe, expect, it, vi } from 'vitest';
import {
  EvidenceRuntimeError,
  type ChangedFile,
  type EvidenceRuntime,
  type JsonEvidenceOrigin,
  type TrustedToolProvenance,
} from '@ctr/evidence';
import {
  createAdmittedEvidenceReportAdapter,
  type AdmittedReportBinding,
  type AdmittedReportFormat,
  type TrustedReportSelection,
} from '../src/admitted-evidence-report.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const ARTIFACT_A = '33333333-3333-4333-8333-333333333333';
const ARTIFACT_B = '44444444-4444-4444-8444-444444444444';
const JUNIT_MAX_BYTES = 8 * 1024 * 1024;
const COVERAGE_MAX_BYTES = 16 * 1024 * 1024;

function sequenceGetter<T>(values: readonly T[]) {
  let index = 0;
  return {
    get(): T {
      const value = values[Math.min(index, values.length - 1)]!;
      index += 1;
      return value;
    },
    reads(): number {
      return index;
    },
  };
}

function baseBinding(): AdmittedReportBinding {
  return {
    tenantId: '11111111-1111-4111-8111-111111111111',
    reviewRunId: '22222222-2222-4222-8222-222222222222',
    artifactId: ARTIFACT_A,
    headSha: HEAD_A,
    installationId: '42',
    repository: 'owner/repo',
    repositoryId: '123',
    expiresAt: '2029-01-15T00:00:00.000Z',
  };
}

function baseSelection(
  changedFiles: readonly ChangedFile[],
  provenance: TrustedToolProvenance,
): TrustedReportSelection {
  return {
    runId: '22222222-2222-4222-8222-222222222222',
    repository: 'owner/repo',
    repositoryId: '123',
    installationId: '42',
    artifactId: ARTIFACT_A,
    headSha: HEAD_A,
    changedFilesHeadSha: HEAD_A,
    changedFiles,
    format: 'junit',
    origin: 'executed',
    provenance,
  };
}

function createRecordingRuntime() {
  const calls: Parameters<EvidenceRuntime['ingest']>[0][] = [];
  const ingest = vi.fn(async (request: Parameters<EvidenceRuntime['ingest']>[0]) => {
    calls.push(request);
    return {} as Awaited<ReturnType<EvidenceRuntime['ingest']>>;
  });
  return { runtime: { ingest }, ingest, calls };
}

describe('admitted report selection consistency', () => {
  it('captures binding identity once across changing head and artifact accessors', async () => {
    const { runtime, calls } = createRecordingRuntime();
    const adapter = createAdmittedEvidenceReportAdapter(runtime);
    const changedFiles: readonly ChangedFile[] = [
      { path: 'src/a.ts', lines: [{ start: 2, end: 2 }] },
    ];
    const provenance: TrustedToolProvenance = { toolName: 'jest', toolVersion: '1.2.3', tier: 1 };

    const headSha = sequenceGetter([HEAD_A, HEAD_B]);
    const artifactId = sequenceGetter([ARTIFACT_A, ARTIFACT_B]);
    const binding = baseBinding();
    Object.defineProperties(binding, {
      headSha: { get: () => headSha.get(), enumerable: true },
      artifactId: { get: () => artifactId.get(), enumerable: true },
    });

    const selection = baseSelection(changedFiles, provenance);
    const changedFilesGetter = sequenceGetter([
      changedFiles,
      [{ path: 'src/other.ts', lines: [{ start: 1, end: 1 }] }],
    ]);
    const provenanceGetter = sequenceGetter([
      provenance,
      { toolName: 'other', toolVersion: '9.9.9', tier: 2 },
    ]);
    Object.defineProperties(selection, {
      changedFiles: { get: () => changedFilesGetter.get(), enumerable: true },
      provenance: { get: () => provenanceGetter.get(), enumerable: true },
    });

    await adapter({
      binding,
      report: Buffer.from('<testsuite/>'),
      selections: [selection],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.binding).toEqual({
      tenantId: binding.tenantId,
      reviewRunId: binding.reviewRunId,
      artifactId: ARTIFACT_A,
      headSha: HEAD_A,
    });
    expect(calls[0]!.report?.changedFiles).toBe(changedFiles);
    expect(calls[0]!.provenance).toBe(provenance);
    expect(headSha.reads()).toBe(1);
    expect(artifactId.reads()).toBe(1);
    expect(changedFilesGetter.reads()).toBe(1);
    expect(provenanceGetter.reads()).toBe(1);
  });

  it('rejects a mismatched initial head SHA before ingestion even if later reads match', async () => {
    const { runtime, ingest } = createRecordingRuntime();
    const adapter = createAdmittedEvidenceReportAdapter(runtime);
    const changedFiles: readonly ChangedFile[] = [
      { path: 'src/a.ts', lines: [{ start: 1, end: 1 }] },
    ];
    const provenance: TrustedToolProvenance = { toolName: 'jest', toolVersion: '1.0.0', tier: 1 };

    const headSha = sequenceGetter([HEAD_B, HEAD_A]);
    const binding = baseBinding();
    Object.defineProperty(binding, 'headSha', { get: () => headSha.get(), enumerable: true });

    await expect(
      adapter({
        binding,
        report: Buffer.from('<testsuite/>'),
        selections: [baseSelection(changedFiles, provenance)],
      }),
    ).rejects.toBeInstanceOf(EvidenceRuntimeError);

    expect(ingest).not.toHaveBeenCalled();
    expect(headSha.reads()).toBe(1);
  });

  it('rejects a mismatched initial repository before ingestion even if later reads match', async () => {
    const { runtime, ingest } = createRecordingRuntime();
    const adapter = createAdmittedEvidenceReportAdapter(runtime);
    const changedFiles: readonly ChangedFile[] = [
      { path: 'src/a.ts', lines: [{ start: 1, end: 1 }] },
    ];
    const provenance: TrustedToolProvenance = { toolName: 'jest', toolVersion: '1.0.0', tier: 1 };

    const repository = sequenceGetter(['other/repo', 'owner/repo']);
    const binding = baseBinding();
    Object.defineProperty(binding, 'repository', {
      get: () => repository.get(),
      enumerable: true,
    });

    await expect(
      adapter({
        binding,
        report: Buffer.from('<testsuite/>'),
        selections: [baseSelection(changedFiles, provenance)],
      }),
    ).rejects.toBeInstanceOf(EvidenceRuntimeError);

    expect(ingest).not.toHaveBeenCalled();
    expect(repository.reads()).toBe(1);
  });

  it.each([
    { initialFormat: 'lcov' as const, mutatedFormat: 'junit' as const },
    { initialFormat: 'cobertura-xml' as const, mutatedFormat: 'eslint-json' as const },
  ])(
    'keeps $initialFormat byte limit, parser selection, head and repository root consistent',
    async ({ initialFormat, mutatedFormat }) => {
      const { runtime, calls } = createRecordingRuntime();
      const adapter = createAdmittedEvidenceReportAdapter(runtime);
      const changedFiles: readonly ChangedFile[] = [
        { path: 'src/coverage.ts', lines: [{ start: 1, end: 3 }] },
      ];
      const provenance: TrustedToolProvenance = {
        toolName: initialFormat === 'lcov' ? 'lcov' : 'cobertura',
        toolVersion: '2.0.0',
        tier: 1,
      };

      const format = sequenceGetter<AdmittedReportFormat>([initialFormat, mutatedFormat]);
      const headSha = sequenceGetter([HEAD_A, HEAD_B]);
      const repositoryRoot = sequenceGetter<string | undefined>(['packages/app', 'packages/other']);

      const binding = baseBinding();
      Object.defineProperty(binding, 'headSha', { get: () => headSha.get(), enumerable: true });

      const selection = baseSelection(changedFiles, provenance);
      Object.defineProperties(selection, {
        format: { get: () => format.get(), enumerable: true },
        repositoryRoot: { get: () => repositoryRoot.get(), enumerable: true },
      });

      // Larger than JUnit's 8 MiB cap, within coverage's 16 MiB cap.
      const report = Buffer.alloc(JUNIT_MAX_BYTES + 1, 0x20);
      await adapter({ binding, report, selections: [selection] });

      expect(calls).toHaveLength(1);
      expect(calls[0]!.binding.headSha).toBe(HEAD_A);
      expect(calls[0]!.report).toMatchObject({
        kind: 'coverage',
        options: {
          format: initialFormat,
          repositoryRoot: 'packages/app',
        },
      });
      expect(calls[0]!.report?.changedFiles).toBe(changedFiles);
      expect(calls[0]!.provenance).toBe(provenance);
      expect(format.reads()).toBe(1);
      expect(headSha.reads()).toBe(1);
      expect(repositoryRoot.reads()).toBe(1);

      // Oversized coverage report is rejected without ingestion.
      const { runtime: rejectRuntime, ingest: rejectIngest } = createRecordingRuntime();
      const rejectAdapter = createAdmittedEvidenceReportAdapter(rejectRuntime);
      await expect(
        rejectAdapter({
          binding: baseBinding(),
          report: Buffer.alloc(COVERAGE_MAX_BYTES + 1),
          selections: [{ ...baseSelection(changedFiles, provenance), format: initialFormat }],
        }),
      ).rejects.toMatchObject({ reason: 'invalid' });
      expect(rejectIngest).not.toHaveBeenCalled();
    },
  );

  it('captures JSON origin, format and repository root once as a control', async () => {
    const { runtime, calls } = createRecordingRuntime();
    const adapter = createAdmittedEvidenceReportAdapter(runtime);
    const changedFiles: readonly ChangedFile[] = [
      { path: 'src/lint.ts', lines: [{ start: 4, end: 4 }] },
    ];
    const provenance: TrustedToolProvenance = { toolName: 'eslint', toolVersion: '9.0.0', tier: 1 };

    const format = sequenceGetter<AdmittedReportFormat>(['eslint-json', 'junit']);
    const origin = sequenceGetter<JsonEvidenceOrigin>(['caller_claimed', 'executed']);
    const repositoryRoot = sequenceGetter<string | undefined>(['apps/api', undefined]);

    const selection = baseSelection(changedFiles, provenance);
    Object.defineProperties(selection, {
      format: { get: () => format.get(), enumerable: true },
      origin: { get: () => origin.get(), enumerable: true },
      repositoryRoot: { get: () => repositoryRoot.get(), enumerable: true },
    });

    await adapter({
      binding: baseBinding(),
      report: Buffer.from('[]'),
      selections: [selection],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.report).toMatchObject({
      kind: 'tool-json',
      options: {
        format: 'eslint-json',
        origin: 'caller_claimed',
        repositoryRoot: 'apps/api',
      },
    });
    expect(calls[0]!.report?.changedFiles).toBe(changedFiles);
    expect(calls[0]!.provenance).toBe(provenance);
    expect(format.reads()).toBe(1);
    expect(origin.reads()).toBe(1);
    expect(repositoryRoot.reads()).toBe(1);
  });

  it('enforces the JUnit byte limit against the initial format accessor as a control', async () => {
    const { runtime, ingest } = createRecordingRuntime();
    const adapter = createAdmittedEvidenceReportAdapter(runtime);
    const changedFiles: readonly ChangedFile[] = [
      { path: 'src/test.ts', lines: [{ start: 1, end: 1 }] },
    ];
    const provenance: TrustedToolProvenance = { toolName: 'vitest', toolVersion: '5.0.0', tier: 1 };

    const format = sequenceGetter<AdmittedReportFormat>(['junit', 'lcov']);
    const selection = baseSelection(changedFiles, provenance);
    Object.defineProperty(selection, 'format', { get: () => format.get(), enumerable: true });

    await expect(
      adapter({
        binding: baseBinding(),
        report: Buffer.alloc(JUNIT_MAX_BYTES + 1),
        selections: [selection],
      }),
    ).rejects.toMatchObject({ reason: 'invalid' });

    expect(ingest).not.toHaveBeenCalled();
    expect(format.reads()).toBe(1);
  });
});
