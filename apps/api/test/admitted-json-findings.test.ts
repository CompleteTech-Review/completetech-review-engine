import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  createEvidenceRuntime,
  artifactObjectKey,
  type EvidenceRuntimeOptions,
} from '@ctr/evidence';
import type { EvidenceMetadataStore } from '@ctr/db';
import {
  createAdmittedEvidenceReportAdapter,
  type AdmittedReportBinding,
  type TrustedReportSelection,
} from '../src/admitted-evidence-report.js';

// The in-memory stores and key service mirror admitted-evidence-report.test.ts.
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
  onTestFinished(() => runtime.close());
  return { runtime, rows, objects };
}

const review = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'a'.repeat(40),
  installationId: '42',
  repository: 'owner/repo',
  repositoryId: '123',
  expiresAt: '2029-01-15T00:00:00.000Z',
};

// Both reports claim execution, even when the server has only a caller's claim.
const embeddedClaims = {
  origin: 'executed',
  evidenceLevel: 'runtime_verified',
  tier: 0,
  tool: { name: 'untrusted', version: '99.0.0' },
};

const reports = [
  {
    format: 'eslint-json',
    artifactId: '33333333-3333-4333-8333-333333333333',
    provenance: { toolName: 'eslint', toolVersion: '10.15.0', tier: 1 },
    report: JSON.stringify([
      {
        ...embeddedClaims,
        source: 'static_tool',
        filePath: '/checkout/src/total.ts',
        errorCount: 1,
        warningCount: 0,
        messages: [
          {
            evidenceLevel: 'static_tool',
            ruleId: 'no-debugger',
            message: "Unexpected 'debugger' statement.",
            severity: 2,
            line: 8,
            column: 3,
            endLine: 9,
            endColumn: 1,
          },
        ],
      },
    ]),
    executed: { source: 'static_tool', evidenceLevel: 'static_tool' },
    reportedSuccess: null,
    results: [
      {
        path: 'src/total.ts',
        ruleId: 'no-debugger',
        name: 'no-debugger',
        message: "Unexpected 'debugger' statement.",
        status: 'diagnostic',
        severity: 'high',
        startLine: 8,
        endLine: 8,
        change: 'changed_line',
      },
    ],
  },
  {
    format: 'vitest-json',
    artifactId: '44444444-4444-4444-8444-444444444444',
    provenance: { toolName: 'vitest', toolVersion: '5.1.2', tier: 2 },
    report: JSON.stringify({
      ...embeddedClaims,
      source: 'test',
      numTotalTestSuites: 1,
      numFailedTestSuites: 1,
      numPassedTestSuites: 0,
      numPendingTestSuites: 0,
      success: false,
      numTotalTests: 2,
      numPassedTests: 0,
      numFailedTests: 2,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: [
        {
          name: '/checkout/test/total.test.ts',
          status: 'failed',
          message: '',
          assertionResults: [
            {
              evidenceLevel: 'test_reproduced',
              fullName: 'total applies discounts',
              status: 'failed',
              failureMessages: ['expected 10 to equal 8'],
              location: { line: 17, column: 3 },
            },
            {
              fullName: 'total rejects negative quantities',
              status: 'failed',
              failureMessages: ['expected a RangeError'],
            },
          ],
        },
      ],
    }),
    executed: { source: 'test', evidenceLevel: 'test_reproduced' },
    reportedSuccess: false,
    results: [
      {
        path: 'test/total.test.ts',
        name: 'total applies discounts',
        message: 'expected 10 to equal 8',
        status: 'failed',
        severity: 'high',
        startLine: 17,
        endLine: 17,
        change: 'changed_line',
      },
      {
        path: 'test/total.test.ts',
        name: 'total rejects negative quantities',
        message: 'expected a RangeError',
        status: 'failed',
        severity: 'high',
        startLine: null,
        endLine: null,
        change: 'changed_file',
      },
    ],
  },
] as const;

describe.each(reports)('admitted $format findings', (sample) => {
  const binding: AdmittedReportBinding = { ...review, artifactId: sample.artifactId };
  const selection: TrustedReportSelection = {
    runId: binding.reviewRunId,
    repository: binding.repository,
    repositoryId: binding.repositoryId,
    installationId: binding.installationId,
    artifactId: binding.artifactId,
    headSha: binding.headSha,
    changedFilesHeadSha: binding.headSha,
    changedFiles: [
      { path: 'src/total.ts', lines: [{ start: 8, end: 8 }] },
      { path: 'test/total.test.ts', lines: [{ start: 17, end: 17 }] },
    ],
    repositoryRoot: '/checkout',
    format: sample.format,
    provenance: sample.provenance,
    origin: 'executed',
  };

  it.each([
    { origin: 'executed', ...sample.executed },
    { origin: 'caller_claimed', source: 'model', evidenceLevel: 'model_inferred' },
  ] as const)('uses the $origin selection despite embedded execution claims', async (authority) => {
    const { runtime, rows, objects } = fixture();
    const adapter = createAdmittedEvidenceReportAdapter(runtime);
    await adapter({
      binding,
      report: Buffer.from(sample.report),
      selections: [{ ...selection, origin: authority.origin }],
    });

    expect([...rows.values()]).toMatchObject([
      {
        status: 'ready',
        tenantId: binding.tenantId,
        reviewRunId: binding.reviewRunId,
        headSha: binding.headSha,
        artifactId: binding.artifactId,
        expiresAt: binding.expiresAt,
      },
    ]);
    expect([...objects.keys()]).toEqual([artifactObjectKey(binding)]);
    const url = await runtime.issueDownload(binding);
    const plaintext = await runtime.download(url, binding);
    try {
      expect(JSON.parse(new TextDecoder().decode(plaintext))).toStrictEqual({
        schemaVersion: 1,
        sourceDigest: createHash('sha256').update(sample.report).digest('hex'),
        format: sample.format,
        ...authority,
        tier: sample.provenance.tier,
        tool: { name: sample.provenance.toolName, version: sample.provenance.toolVersion },
        reportedSuccess: sample.reportedSuccess,
        results: sample.results,
      });
    } finally {
      plaintext.fill(0);
    }
  });

  it.each([
    { field: 'repositoryId', value: '456' },
    { field: 'runId', value: '55555555-5555-4555-8555-555555555555' },
    { field: 'headSha', value: 'b'.repeat(40) },
    { field: 'changedFilesHeadSha', value: 'b'.repeat(40) },
  ] as const)(
    'rejects the same bytes with a different $field before ingestion',
    async ({ field, value }) => {
      const { runtime, rows, objects } = fixture();
      const ingest = vi.spyOn(runtime, 'ingest');
      const adapter = createAdmittedEvidenceReportAdapter(runtime);
      await expect(
        adapter({
          binding,
          report: Buffer.from(sample.report),
          selections: [{ ...selection, [field]: value }],
        }),
      ).rejects.toMatchObject({ reason: 'invalid' });
      expect(ingest).not.toHaveBeenCalled();
      expect(rows.size).toBe(0);
      expect(objects.size).toBe(0);
    },
  );
});
