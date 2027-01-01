import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  artifactObjectKey,
  createEvidenceRuntime,
  EvidenceRuntimeError,
  type EvidenceRuntimeOptions,
  type NormalizedJunit,
} from '@ctr/evidence';
import type { EvidenceMetadataStore } from '@ctr/db';
import {
  createAdmittedEvidenceReportAdapter,
  type AdmittedReportBinding,
  type TrustedReportSelection,
} from '../src/admitted-evidence-report.js';

// The in-memory metadata, object and key doubles mirror admitted-evidence-report.test.ts.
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

const headA = 'a'.repeat(40);
const headB = 'b'.repeat(40);

const sharedIdentity = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  artifactId: '33333333-3333-4333-8333-333333333333',
  installationId: '42',
  repository: 'owner/repo',
  repositoryId: '123',
  expiresAt: '2029-01-15T00:00:00.000Z',
};

const provenance = { toolName: 'jest', toolVersion: '29.7.0', tier: 1 as const };

const nestedJunitXml = Buffer.from(
  [
    '<testsuites tests="6" failures="2" errors="1" skipped="1">',
    '  <testsuite name="checkout" file="/checkout/test/checkout.test.ts" tests="6" failures="2" errors="1" skipped="1">',
    '    <testcase classname="checkout.Pricing" name="handles empty cart" line="5"/>',
    '    <testcase classname="checkout.Pricing" name="skips legacy coupon" line="12">',
    '      <skipped message="pending migration"/>',
    '    </testcase>',
    '    <testcase classname="checkout.Pricing" name="rejects invalid input" line="20">',
    '      <failure message="expected 400"/>',
    '    </testcase>',
    '    <testsuite name="discounts" file="/checkout/test/discounts.test.ts" tests="3" failures="1" errors="1" skipped="0">',
    '      <testcase classname="checkout.Discounts" name="applies percent discount" line="10"/>',
    '      <testcase classname="checkout.Discounts" name="rejects invalid input" line="30">',
    '        <failure message="expected RangeError"/>',
    '      </testcase>',
    '      <testcase classname="checkout.Discounts" name="loads coupon table" file="/checkout/test/coupons.test.ts" line="42">',
    '        <error message="connection reset"/>',
    '      </testcase>',
    '    </testsuite>',
    '  </testsuite>',
    '</testsuites>',
  ].join('\n'),
);

const bindingA: AdmittedReportBinding = { ...sharedIdentity, headSha: headA };
const bindingB: AdmittedReportBinding = { ...sharedIdentity, headSha: headB };

const selectionA: TrustedReportSelection = {
  runId: sharedIdentity.reviewRunId,
  repository: sharedIdentity.repository,
  repositoryId: sharedIdentity.repositoryId,
  installationId: sharedIdentity.installationId,
  artifactId: sharedIdentity.artifactId,
  headSha: headA,
  changedFilesHeadSha: headA,
  changedFiles: [
    { path: 'test/checkout.test.ts', lines: [{ start: 12, end: 22 }] },
    { path: 'test/discounts.test.ts', lines: [{ start: 10, end: 15 }] },
  ],
  repositoryRoot: '/checkout',
  format: 'junit',
  origin: 'executed',
  provenance,
};

const selectionB: TrustedReportSelection = {
  ...selectionA,
  headSha: headB,
  changedFilesHeadSha: headB,
  changedFiles: [
    { path: 'test/discounts.test.ts', lines: [{ start: 28, end: 32 }] },
    { path: 'test/coupons.test.ts', lines: [{ start: 40, end: 45 }] },
  ],
};

type StoredJunit = NormalizedJunit & {
  readonly schemaVersion: 1;
  readonly sourceDigest: string;
};

async function downloadJunit(
  runtime: ReturnType<typeof fixture>['runtime'],
  binding: AdmittedReportBinding,
): Promise<StoredJunit> {
  const url = await runtime.issueDownload(binding);
  const plaintext = await runtime.download(url, binding);
  try {
    return JSON.parse(new TextDecoder().decode(plaintext)) as StoredJunit;
  } finally {
    plaintext.fill(0);
  }
}

describe('admitted nested JUnit attribution across heads', () => {
  it('changes stored case attribution and failingOnChangedLines only with admitted ranges', async () => {
    const f = fixture();
    const adapter = createAdmittedEvidenceReportAdapter(f.runtime);

    await adapter({ binding: bindingA, report: nestedJunitXml, selections: [selectionA] });
    await adapter({ binding: bindingB, report: nestedJunitXml, selections: [selectionB] });

    expect(f.rows.size).toBe(2);
    expect([...f.objects.keys()].sort()).toEqual(
      [artifactObjectKey(bindingA), artifactObjectKey(bindingB)].sort(),
    );

    const parsedA = await downloadJunit(f.runtime, bindingA);
    const parsedB = await downloadJunit(f.runtime, bindingB);

    expect(parsedA).toStrictEqual({
      schemaVersion: 1,
      sourceDigest: createHash('sha256').update(nestedJunitXml).digest('hex'),
      format: 'junit-xml',
      source: 'test',
      evidenceLevel: 'test_reproduced',
      tier: 1,
      tool: { name: 'jest', version: '29.7.0' },
      summary: {
        tests: 6,
        passed: 2,
        failed: 2,
        error: 1,
        skipped: 1,
        failingOnChangedLines: 1,
      },
      testCases: [
        {
          name: 'handles empty cart',
          classname: 'checkout.Pricing',
          status: 'passed',
          path: 'test/checkout.test.ts',
          line: 5,
          message: null,
          change: 'changed_file',
        },
        {
          name: 'skips legacy coupon',
          classname: 'checkout.Pricing',
          status: 'skipped',
          path: 'test/checkout.test.ts',
          line: 12,
          message: 'pending migration',
          change: 'changed_line',
        },
        {
          name: 'rejects invalid input',
          classname: 'checkout.Pricing',
          status: 'failed',
          path: 'test/checkout.test.ts',
          line: 20,
          message: 'expected 400',
          change: 'changed_line',
        },
        {
          name: 'applies percent discount',
          classname: 'checkout.Discounts',
          status: 'passed',
          path: 'test/discounts.test.ts',
          line: 10,
          message: null,
          change: 'changed_line',
        },
        {
          name: 'rejects invalid input',
          classname: 'checkout.Discounts',
          status: 'failed',
          path: 'test/discounts.test.ts',
          line: 30,
          message: 'expected RangeError',
          change: 'changed_file',
        },
        {
          name: 'loads coupon table',
          classname: 'checkout.Discounts',
          status: 'error',
          path: 'test/coupons.test.ts',
          line: 42,
          message: 'connection reset',
          change: 'unchanged_file',
        },
      ],
    });

    expect(parsedB).toStrictEqual({
      ...parsedA,
      summary: {
        ...parsedA.summary,
        failingOnChangedLines: 2,
      },
      testCases: [
        { ...parsedA.testCases[0]!, change: 'unchanged_file' },
        { ...parsedA.testCases[1]!, change: 'unchanged_file' },
        { ...parsedA.testCases[2]!, change: 'unchanged_file' },
        { ...parsedA.testCases[3]!, change: 'changed_file' },
        { ...parsedA.testCases[4]!, change: 'changed_line' },
        { ...parsedA.testCases[5]!, change: 'changed_line' },
      ],
    });

    const stripChange = (cases: NormalizedJunit['testCases']) =>
      cases.map(({ change: _change, ...rest }) => rest);
    expect(stripChange(parsedB.testCases)).toStrictEqual(stripChange(parsedA.testCases));
  });

  it('rejects crossed head selections while holding artifact and repository constant', async () => {
    const f = fixture();
    const adapter = createAdmittedEvidenceReportAdapter(f.runtime);

    await adapter({ binding: bindingA, report: nestedJunitXml, selections: [selectionA] });
    const storedRows = [...f.rows.keys()];
    const storedObjects = [...f.objects.keys()];

    const ingest = vi.spyOn(f.runtime, 'ingest');

    await expect(
      adapter({ binding: bindingA, report: nestedJunitXml, selections: [selectionB] }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof EvidenceRuntimeError && err.reason === 'invalid',
    );
    await expect(
      adapter({ binding: bindingB, report: nestedJunitXml, selections: [selectionA] }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof EvidenceRuntimeError && err.reason === 'invalid',
    );

    expect(ingest).not.toHaveBeenCalled();
    expect([...f.rows.keys()]).toStrictEqual(storedRows);
    expect([...f.objects.keys()]).toStrictEqual(storedObjects);
  });

  it.each([
    { label: 'changedFilesHeadSha', override: { changedFilesHeadSha: headB } },
    { label: 'installationId', override: { installationId: '43' } },
    { label: 'repository', override: { repository: 'other/repo' } },
    { label: 'repositoryId', override: { repositoryId: '456' } },
  ])(
    'rejects changing only $label and leaves no additional stored evidence',
    async ({ override }) => {
      const f = fixture();
      const adapter = createAdmittedEvidenceReportAdapter(f.runtime);

      await adapter({ binding: bindingA, report: nestedJunitXml, selections: [selectionA] });
      const storedRows = [...f.rows.keys()];
      const storedObjects = [...f.objects.keys()];

      const ingest = vi.spyOn(f.runtime, 'ingest');

      await expect(
        adapter({
          binding: bindingA,
          report: nestedJunitXml,
          selections: [{ ...selectionA, ...override }],
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof EvidenceRuntimeError && err.reason === 'invalid',
      );

      expect(ingest).not.toHaveBeenCalled();
      expect([...f.rows.keys()]).toStrictEqual(storedRows);
      expect([...f.objects.keys()]).toStrictEqual(storedObjects);
    },
  );
});
