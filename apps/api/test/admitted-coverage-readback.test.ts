import { createCipheriv, createDecipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  artifactObjectKey,
  createEvidenceRuntime,
  EvidenceRuntimeError,
  type EvidenceRuntimeOptions,
  type NormalizedCoverage,
} from '@ctr/evidence';
import type { EvidenceMetadataStore } from '@ctr/db';
import {
  createAdmittedEvidenceReportAdapter,
  type AdmittedReportBinding,
  type TrustedReportSelection,
} from '../src/admitted-evidence-report.js';

const REPOSITORY_ROOT = '/ci/worktree';
const HEAD_SHA = 'a'.repeat(40);
const STALE_SHA = 'b'.repeat(40);
const LCOV_ARTIFACT_ID = '33333333-3333-4333-8333-333333333333';
const COBERTURA_ARTIFACT_ID = '44444444-4444-4444-8444-444444444444';
const REJECTED_ARTIFACT_ID = '55555555-5555-4555-8555-555555555555';

const changedFiles = [
  {
    path: 'src/a.ts',
    lines: [
      { start: 2, end: 4 },
      { start: 7, end: 8 },
    ],
  },
  { path: 'src/omitted.ts', lines: [{ start: 1, end: 2 }] },
] as const;

const baseBinding: Omit<AdmittedReportBinding, 'artifactId'> = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: HEAD_SHA,
  installationId: '42',
  repository: 'owner/repo',
  repositoryId: '123',
  expiresAt: '2029-01-15T00:00:00.000Z',
};

function bindingFor(artifactId: string): AdmittedReportBinding {
  return { ...baseBinding, artifactId };
}

function selectionFor(
  binding: AdmittedReportBinding,
  format: 'lcov' | 'cobertura-xml',
  overrides: Partial<TrustedReportSelection> = {},
): TrustedReportSelection {
  return {
    runId: binding.reviewRunId,
    repository: binding.repository,
    repositoryId: binding.repositoryId,
    installationId: binding.installationId,
    artifactId: binding.artifactId,
    headSha: binding.headSha,
    changedFilesHeadSha: binding.headSha,
    changedFiles,
    repositoryRoot: REPOSITORY_ROOT,
    format,
    origin: 'executed',
    provenance: { toolName: 'coverage-adapter', toolVersion: '2.4.1', tier: 1 },
    ...overrides,
  };
}

function lcovReport(options: { totalFound?: number; totalHit?: number } = {}): Buffer {
  const firstFound = options.totalFound ?? 2;
  const firstHit = options.totalHit ?? 0;
  return Buffer.from(
    [
      `SF:${REPOSITORY_ROOT}/src/a.ts`,
      'DA:2,0',
      'DA:3,0',
      `LF:${firstFound}`,
      `LH:${firstHit}`,
      'end_of_record',
      'SF:./src/a.ts',
      'DA:2,1',
      'DA:7,3',
      'DA:8,0',
      'LF:3',
      'LH:2',
      'end_of_record',
      'SF:src/unchanged.ts',
      'DA:1,1',
      'LF:1',
      'LH:1',
      'end_of_record',
      '',
    ].join('\n'),
  );
}

function coberturaClass(filename: string, entries: readonly [number, number][]): string {
  return `<class filename="${filename}"><lines>${entries
    .map(([number, count]) => `<line number="${number}" hits="${count}"/>`)
    .join('')}</lines></class>`;
}

function coberturaReport(
  options: { linesValid?: number; linesCovered?: number; lineRate?: string } = {},
): Buffer {
  const linesValid = options.linesValid ?? 5;
  const linesCovered = options.linesCovered ?? 3;
  const lineRate = options.lineRate ?? '0.6';
  return Buffer.from(
    `<coverage lines-valid="${linesValid}" lines-covered="${linesCovered}" line-rate="${lineRate}"><packages><package><classes>${coberturaClass(
      `${REPOSITORY_ROOT}/src/a.ts`,
      [
        [2, 0],
        [3, 0],
      ],
    )}${coberturaClass('./src/a.ts', [
      [2, 1],
      [7, 3],
      [8, 0],
    ])}${coberturaClass('src/unchanged.ts', [[1, 1]])}</classes></package></packages></coverage>`,
  );
}

const expectedSummary: NormalizedCoverage['summary'] = {
  reportedFiles: 2,
  changedLines: 7,
  changedLinesCovered: 2,
  changedLinesUncovered: 2,
  changedLinesNotInstrumented: 3,
};

const expectedFiles: NormalizedCoverage['files'] = [
  {
    path: 'src/a.ts',
    reported: true,
    covered: [
      { start: 2, end: 2 },
      { start: 7, end: 7 },
    ],
    uncovered: [
      { start: 3, end: 3 },
      { start: 8, end: 8 },
    ],
    notInstrumented: [{ start: 4, end: 4 }],
  },
  {
    path: 'src/omitted.ts',
    reported: false,
    covered: [],
    uncovered: [],
    notInstrumented: [{ start: 1, end: 2 }],
  },
];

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

function snapshotStore(f: ReturnType<typeof fixture>) {
  return {
    rows: new Map(Array.from(f.rows.entries(), ([k, v]) => [k, { ...v }])),
    objects: new Map(Array.from(f.objects.entries(), ([k, v]) => [k, Buffer.from(v)])),
  };
}

async function downloadCoverage(
  runtime: ReturnType<typeof fixture>['runtime'],
  binding: AdmittedReportBinding,
): Promise<NormalizedCoverage> {
  const url = await runtime.issueDownload(binding);
  const plaintext = await runtime.download(url, binding);
  try {
    return JSON.parse(Buffer.from(plaintext).toString('utf8')) as NormalizedCoverage;
  } finally {
    plaintext.fill(0);
  }
}

describe('admitted coverage report readback', () => {
  it('stores equivalent LCOV and Cobertura reports under independent artifact IDs and reads back matching changed-line coverage', async () => {
    const f = fixture();
    const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
    const lcovBinding = bindingFor(LCOV_ARTIFACT_ID);
    const coberturaBinding = bindingFor(COBERTURA_ARTIFACT_ID);

    await adapter({
      binding: lcovBinding,
      report: lcovReport(),
      selections: [selectionFor(lcovBinding, 'lcov')],
    });
    await adapter({
      binding: coberturaBinding,
      report: coberturaReport(),
      selections: [selectionFor(coberturaBinding, 'cobertura-xml')],
    });

    expect(f.rows.size).toBe(2);
    expect(f.objects.size).toBe(2);
    expect(f.objects.has(artifactObjectKey(lcovBinding))).toBe(true);
    expect(f.objects.has(artifactObjectKey(coberturaBinding))).toBe(true);
    expect(artifactObjectKey(lcovBinding)).not.toBe(artifactObjectKey(coberturaBinding));
    for (const row of f.rows.values()) {
      expect(row).toMatchObject({ status: 'ready', headSha: HEAD_SHA });
    }

    const lcov = await downloadCoverage(f.runtime, lcovBinding);
    const cobertura = await downloadCoverage(f.runtime, coberturaBinding);

    expect(lcov.format).toBe('lcov');
    expect(cobertura.format).toBe('cobertura-xml');
    for (const result of [lcov, cobertura]) {
      expect(result.source).toBe('test');
      expect(result.evidenceLevel).toBe('test_reproduced');
      expect(result.tier).toBe(1);
      expect(result.tool).toEqual({ name: 'coverage-adapter', version: '2.4.1' });
      expect(result.summary).toEqual(expectedSummary);
      expect(result.files).toEqual(expectedFiles);
    }
    expect(lcov.summary).toEqual(cobertura.summary);
    expect(lcov.files).toEqual(cobertura.files);
    expect(lcov.files.map((file) => file.path)).toEqual(cobertura.files.map((file) => file.path));
    expect(lcov.files.map((file) => ({ path: file.path, uncovered: file.uncovered }))).toEqual(
      cobertura.files.map((file) => ({ path: file.path, uncovered: file.uncovered })),
    );
  });

  const rejectedCases = [
    {
      name: 'wrong repository',
      format: 'lcov' as const,
      report: () => lcovReport(),
      selections: (binding: AdmittedReportBinding) => [
        selectionFor(binding, 'lcov', { repository: 'other/repo' }),
      ],
      errorClass: EvidenceRuntimeError,
      callsIngest: false,
    },
    {
      name: 'stale changedFilesHeadSha',
      format: 'cobertura-xml' as const,
      report: () => coberturaReport(),
      selections: (binding: AdmittedReportBinding) => [
        selectionFor(binding, 'cobertura-xml', { changedFilesHeadSha: STALE_SHA }),
      ],
      errorClass: EvidenceRuntimeError,
      callsIngest: false,
    },
    {
      name: 'contradictory selected format (Cobertura bytes as LCOV)',
      format: 'lcov' as const,
      report: () => coberturaReport(),
      selections: (binding: AdmittedReportBinding) => [selectionFor(binding, 'lcov')],
      errorClass: EvidenceRuntimeError,
      callsIngest: true,
    },
    {
      name: 'contradictory selected format (LCOV bytes as Cobertura)',
      format: 'cobertura-xml' as const,
      report: () => lcovReport(),
      selections: (binding: AdmittedReportBinding) => [selectionFor(binding, 'cobertura-xml')],
      errorClass: EvidenceRuntimeError,
      callsIngest: true,
    },
    {
      name: 'invalid LCOV totals',
      format: 'lcov' as const,
      report: () => lcovReport({ totalFound: 3 }),
      selections: (binding: AdmittedReportBinding) => [selectionFor(binding, 'lcov')],
      errorClass: EvidenceRuntimeError,
      callsIngest: true,
    },
    {
      name: 'invalid Cobertura totals',
      format: 'cobertura-xml' as const,
      report: () => coberturaReport({ linesCovered: 4, lineRate: '0.8' }),
      selections: (binding: AdmittedReportBinding) => [selectionFor(binding, 'cobertura-xml')],
      errorClass: EvidenceRuntimeError,
      callsIngest: true,
    },
    {
      name: 'duplicate selection',
      format: 'lcov' as const,
      report: () => lcovReport(),
      selections: (binding: AdmittedReportBinding) => {
        const selected = selectionFor(binding, 'lcov');
        return [selected, selected];
      },
      errorClass: EvidenceRuntimeError,
      callsIngest: false,
    },
  ];

  it.each(rejectedCases)(
    'rejects $name with no metadata or object created',
    async ({ report, selections, errorClass, callsIngest }) => {
      const f = fixture();
      const ingest = vi.spyOn(f.runtime, 'ingest');
      const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
      const binding = bindingFor(REJECTED_ARTIFACT_ID);

      await expect(
        adapter({ binding, report: report(), selections: selections(binding) }),
      ).rejects.toBeInstanceOf(errorClass);

      if (callsIngest) expect(ingest).toHaveBeenCalledTimes(1);
      else expect(ingest).not.toHaveBeenCalled();
      expect(f.rows.size).toBe(0);
      expect(f.objects.size).toBe(0);
    },
  );

  it.each(rejectedCases)(
    'rejects $name without changing a previously stored result',
    async ({ report, selections, errorClass }) => {
      const f = fixture();
      const adapter = createAdmittedEvidenceReportAdapter(f.runtime);
      const storedBinding = bindingFor(LCOV_ARTIFACT_ID);

      await adapter({
        binding: storedBinding,
        report: lcovReport(),
        selections: [selectionFor(storedBinding, 'lcov')],
      });
      const before = snapshotStore(f);
      const beforeReadback = await downloadCoverage(f.runtime, storedBinding);

      const newBinding = bindingFor(REJECTED_ARTIFACT_ID);
      await expect(
        adapter({ binding: newBinding, report: report(), selections: selections(newBinding) }),
      ).rejects.toBeInstanceOf(errorClass);
      await expect(
        adapter({
          binding: storedBinding,
          report: report(),
          selections: selections(storedBinding),
        }),
      ).rejects.toBeInstanceOf(errorClass);

      expect(f.rows).toEqual(before.rows);
      expect(f.objects).toEqual(before.objects);
      const afterReadback = await downloadCoverage(f.runtime, storedBinding);
      expect(afterReadback).toEqual(beforeReadback);
    },
  );
});
