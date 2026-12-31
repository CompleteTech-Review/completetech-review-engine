import { createCipheriv, createDecipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createEvidenceRuntime,
  EvidenceRuntimeError,
  artifactObjectKey,
  type EvidenceRuntimeOptions,
} from '@ctr/evidence';
import type { EvidenceMetadataStore } from '@ctr/db';
import {
  createAdmittedEvidenceReportAdapter,
  type AdmittedReportBinding,
  type TrustedReportSelection,
} from '../src/admitted-evidence-report.js';

const binding: AdmittedReportBinding = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  artifactId: '33333333-3333-4333-8333-333333333333',
  headSha: 'a'.repeat(40),
  installationId: '42',
  repository: 'owner/repo',
  repositoryId: '123',
  expiresAt: '2029-01-15T00:00:00.000Z',
};
const selection: TrustedReportSelection = {
  runId: binding.reviewRunId,
  repository: binding.repository,
  repositoryId: binding.repositoryId,
  installationId: binding.installationId,
  artifactId: binding.artifactId,
  headSha: binding.headSha,
  changedFilesHeadSha: binding.headSha,
  changedFiles: [{ path: 'src/a.ts', lines: [{ start: 2, end: 2 }] }],
  format: 'junit',
  origin: 'executed',
  provenance: { toolName: 'jest', toolVersion: '1.2.3', tier: 1 },
};

function fixture() {
  const rows = new Map<string, Awaited<ReturnType<EvidenceMetadataStore['reserve']>>>();
  const objects = new Map<string, Uint8Array>();
  const key = (b: { tenantId: string; reviewRunId: string; headSha: string; artifactId: string }) =>
    `${b.tenantId}/${b.reviewRunId}/${b.headSha}/${b.artifactId}`;
  const metadata: EvidenceMetadataStore = {
    async reserve(value) {
      const id = key(value);
      const row = rows.get(id);
      if (row) {
        if (row.plaintextDigest !== value.plaintextDigest) throw { reason: 'conflict' };
        return row;
      }
      const created = { ...value, status: 'pending' as const, cipherDigest: null };
      rows.set(id, created);
      return created;
    },
    async find(value) {
      return rows.get(key(value));
    },
    async finalize(value, cipherDigest) {
      const row = rows.get(key(value))!;
      const ready = { ...row, status: 'ready' as const, cipherDigest };
      rows.set(key(value), ready);
      return ready;
    },
  };
  const wrappingKey = Buffer.alloc(32, 5);
  const keys: EvidenceRuntimeOptions['keys'] = {
    async generate(context) {
      const plaintext = Buffer.alloc(32, 7);
      const nonce = Buffer.alloc(12, 8);
      const cipher = createCipheriv('aes-256-gcm', wrappingKey, nonce);
      cipher.setAAD(Buffer.from(JSON.stringify(context)));
      const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return {
        plaintext,
        wrapped: Buffer.concat([nonce, cipher.getAuthTag(), encrypted]),
        keyId: 'test',
      };
    },
    async unwrap(wrapped, keyId, context) {
      if (keyId !== 'test') throw Error('bad key');
      const bytes = Buffer.from(wrapped);
      const decipher = createDecipheriv('aes-256-gcm', wrappingKey, bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(JSON.stringify(context)));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    },
  };
  const runtime = createEvidenceRuntime({
    metadata,
    objects: {
      async putIfAbsent(k, bytes) {
        if (objects.has(k)) return 'exists';
        objects.set(k, Buffer.from(bytes));
        return 'created';
      },
      async read(k) {
        const value = objects.get(k);
        return value && Buffer.from(value);
      },
    },
    keys,
    capabilityKey: Buffer.alloc(32, 9),
    downloadOrigin: 'https://evidence.example.test',
    now: () => Date.parse('2029-01-01T00:00:00.000Z'),
  });
  return { runtime, rows, objects };
}

describe('admitted evidence report adapter', () => {
  it('dispatches through the real runtime and stores normalized JUnit with changed-line attribution', async () => {
    const f = fixture();
    const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
    const junit = Buffer.from(
      '<testsuite><testcase name="bad" file="src/a.ts" line="2"><failure message="broken"/></testcase></testsuite>',
    );
    await adapter({ binding, report: junit, selections: [selection] });
    expect(f.rows.values().next().value).toMatchObject({
      status: 'ready',
      headSha: binding.headSha,
    });
    expect(f.objects.has(artifactObjectKey(binding))).toBe(true);
    const url = await f.runtime.issueDownload(binding);
    const plaintext = await f.runtime.download(url, binding);
    expect(JSON.parse(Buffer.from(plaintext).toString())).toMatchObject({
      format: 'junit-xml',
      testCases: [{ change: 'changed_line' }],
    });
    plaintext.fill(0);
  });

  it.each([
    {
      format: 'eslint-json' as const,
      report: '[]',
      toolName: 'eslint',
    },
    {
      format: 'vitest-json' as const,
      report: JSON.stringify({
        numTotalTestSuites: 0,
        numFailedTestSuites: 0,
        numPassedTestSuites: 0,
        numPendingTestSuites: 0,
        success: true,
        numTotalTests: 0,
        numPassedTests: 0,
        numFailedTests: 0,
        numPendingTests: 0,
        numTodoTests: 0,
        testResults: [],
      }),
      toolName: 'vitest',
    },
  ])('uses the selected origin for $format evidence', async ({ format, report, toolName }) => {
    const f = fixture();
    const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
    await adapter({
      binding,
      report: Buffer.from(report),
      selections: [
        {
          ...selection,
          format,
          origin: 'caller_claimed',
          provenance: {
            toolName,
            toolVersion: '1.0.0',
            tier: 1,
          },
        },
      ],
    });
    const url = await f.runtime.issueDownload(binding);
    const plaintext = await f.runtime.download(url, binding);
    expect(JSON.parse(Buffer.from(plaintext).toString())).toMatchObject({
      origin: 'caller_claimed',
      evidenceLevel: 'model_inferred',
    });
    plaintext.fill(0);
  });

  it('rejects an invalid selected origin before storage', async () => {
    const f = fixture();
    const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
    await expect(
      adapter({
        binding,
        report: Buffer.from('[]'),
        selections: [{ ...selection, format: 'eslint-json', origin: 'executed-ish' as never }],
      }),
    ).rejects.toBeInstanceOf(EvidenceRuntimeError);
    expect(f.rows.size).toBe(0);
    expect(f.objects.size).toBe(0);
  });

  it.each([
    ['absent', []],
    ['ambiguous', [selection, selection]],
  ])('rejects %s selection before storage', async (_label, selections) => {
    const f = fixture();
    const ingest = vi.spyOn(f.runtime, 'ingest');
    const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
    await expect(
      adapter({ binding, report: Buffer.from('<testsuite/>'), selections }),
    ).rejects.toBeInstanceOf(EvidenceRuntimeError);
    expect(ingest).not.toHaveBeenCalled();
    expect(f.rows.size).toBe(0);
    expect(f.objects.size).toBe(0);
  });

  it.each([
    { ...selection, headSha: 'b'.repeat(40) },
    { ...selection, repository: 'other/repo' },
    { ...selection, installationId: '43' },
    { ...selection, artifactId: '44444444-4444-4444-8444-444444444444' },
    { ...selection, changedFilesHeadSha: 'b'.repeat(40) },
  ])('rejects stale or mismatched selection before storage', async (stale) => {
    const f = fixture();
    const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
    await expect(
      adapter({ binding, report: Buffer.from('<testsuite/>'), selections: [stale] }),
    ).rejects.toBeInstanceOf(EvidenceRuntimeError);
    expect(f.rows.size).toBe(0);
    expect(f.objects.size).toBe(0);
  });

  it('rejects oversized and malformed reports without storing an artifact', async () => {
    const f = fixture();
    const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
    await expect(
      adapter({ binding, report: Buffer.from('<testsuite'), selections: [selection] }),
    ).rejects.toMatchObject({ reason: 'invalid' });
    await expect(
      adapter({ binding, report: Buffer.alloc(8 * 1024 * 1024 + 1), selections: [selection] }),
    ).rejects.toMatchObject({ reason: 'invalid' });
    expect(f.rows.size).toBe(0);
    expect(f.objects.size).toBe(0);
  });
});
