import { createCipheriv, createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  artifactObjectKey,
  createEvidenceRuntime,
  EvidenceRuntimeError,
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
const report = Buffer.from(
  '<testsuite><testcase name="bad" file="src/a.ts" line="2"><failure message="broken"/></testcase></testsuite>',
);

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

async function downloadJson(
  runtime: ReturnType<typeof createEvidenceRuntime>,
  target: AdmittedReportBinding,
) {
  const url = await runtime.issueDownload(target);
  const plaintext = await runtime.download(url, target);
  try {
    return JSON.parse(Buffer.from(plaintext).toString());
  } finally {
    plaintext.fill(0);
  }
}

describe('admitted report replay and binding isolation', () => {
  it('accepts an identical JUnit replay and retains its original attribution', async () => {
    const f = fixture();
    const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
    await adapter({ binding, report, selections: [selection] });
    const originalRow = [...f.rows.values()][0];
    const originalObject = Buffer.from(f.objects.get(artifactObjectKey(binding))!);

    await expect(
      adapter({ binding, report: Buffer.from(report), selections: [selection] }),
    ).resolves.toBeUndefined();
    expect(f.rows.size).toBe(1);
    expect(f.objects.size).toBe(1);
    expect(f.rows.values().next().value).toEqual(originalRow);
    expect(f.objects.get(artifactObjectKey(binding))).toEqual(originalObject);
    expect(await downloadJson(f.runtime, binding)).toMatchObject({
      format: 'junit-xml',
      testCases: [{ change: 'changed_line', path: 'src/a.ts', line: 2, message: 'broken' }],
    });
  });

  it.each([
    ['bytes', Buffer.from(report.toString().replace('broken', 'different')), selection],
    [
      'format',
      readFileSync(new URL('../../../fixtures/evidence/coverage-cobertura.xml', import.meta.url)),
      { ...selection, format: 'cobertura-xml' as const },
    ],
    [
      'trusted changed-file scope',
      report,
      { ...selection, changedFiles: [{ path: 'src/other.ts', lines: [{ start: 2, end: 2 }] }] },
    ],
  ])(
    'conflicts on changed %s for an admitted artifact identity',
    async (_kind, changedReport, changedSelection) => {
      const f = fixture();
      const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
      await adapter({ binding, report, selections: [selection] });
      const key = artifactObjectKey(binding);
      const originalObject = Buffer.from(f.objects.get(key)!);

      await expect(
        adapter({ binding, report: changedReport, selections: [changedSelection] }),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expect(f.rows.size).toBe(1);
      expect(f.objects.size).toBe(1);
      expect(f.objects.get(key)).toEqual(originalObject);
      expect(await downloadJson(f.runtime, binding)).toMatchObject({
        format: 'junit-xml',
        testCases: [{ change: 'changed_line', path: 'src/a.ts', line: 2, message: 'broken' }],
      });
    },
  );

  it('isolates equal report contents across heads and repositories and denies cross-binding downloads', async () => {
    const f = fixture();
    const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
    const secondHead: AdmittedReportBinding = { ...binding, headSha: 'b'.repeat(40) };
    const secondHeadSelection: TrustedReportSelection = {
      ...selection,
      headSha: secondHead.headSha,
      changedFilesHeadSha: secondHead.headSha,
    };
    const otherRepository: AdmittedReportBinding = {
      ...binding,
      tenantId: '44444444-4444-4444-8444-444444444444',
      reviewRunId: '55555555-5555-4555-8555-555555555555',
      repository: 'elsewhere/repo',
      repositoryId: '456',
    };
    const otherSelection: TrustedReportSelection = {
      ...selection,
      runId: otherRepository.reviewRunId,
      repository: otherRepository.repository,
      repositoryId: otherRepository.repositoryId,
    };

    await adapter({ binding, report, selections: [selection] });
    await adapter({ binding: secondHead, report, selections: [secondHeadSelection] });
    await adapter({ binding: otherRepository, report, selections: [otherSelection] });
    expect(f.rows.size).toBe(3);
    expect(f.objects.size).toBe(3);
    expect(new Set([binding, secondHead, otherRepository].map(artifactObjectKey)).size).toBe(3);
    await expect(f.runtime.issueDownload(secondHead)).resolves.toBeTruthy();
    const firstUrl = await f.runtime.issueDownload(binding);
    await expect(f.runtime.download(firstUrl, secondHead)).rejects.toBeInstanceOf(
      EvidenceRuntimeError,
    );
    await expect(f.runtime.download(firstUrl, otherRepository)).rejects.toBeInstanceOf(
      EvidenceRuntimeError,
    );
    for (const admitted of [binding, secondHead, otherRepository]) {
      expect(await downloadJson(f.runtime, admitted)).toMatchObject({
        format: 'junit-xml',
        testCases: [{ change: 'changed_line', path: 'src/a.ts', line: 2 }],
      });
      expect(
        f.rows.get(
          `${admitted.tenantId}/${admitted.reviewRunId}/${admitted.headSha}/${admitted.artifactId}`,
        ),
      ).toMatchObject({ status: 'ready', headSha: admitted.headSha });
    }
  });

  it('rejects stale selections before reserving storage', async () => {
    const f = fixture();
    const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
    await expect(
      adapter({ binding, report, selections: [{ ...selection, repository: 'elsewhere/repo' }] }),
    ).rejects.toBeInstanceOf(EvidenceRuntimeError);
    expect(f.rows.size).toBe(0);
    expect(f.objects.size).toBe(0);
  });
});
