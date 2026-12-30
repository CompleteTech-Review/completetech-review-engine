import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import {
  NormalizationError,
  SARIF_MAX_BYTES,
  SARIF_MAX_RESULTS,
  type TrustedToolProvenance,
} from '../src/sarif.js';
import {
  normalizeRuffChangeEvidence,
  type RuffChangeEvidence,
} from '../src/ruff-change-evidence.js';

const provenance: TrustedToolProvenance = {
  toolName: 'ruff',
  toolVersion: '0.11.4',
  tier: 0,
};

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));

const makeResult = (overrides: {
  ruleId?: string;
  level?: 'error' | 'warning' | 'note' | 'none';
  message?: string;
  path?: string;
  startLine?: number;
  endLine?: number;
}) => ({
  ruleId: overrides.ruleId ?? 'E501',
  level: overrides.level ?? 'warning',
  message: { text: overrides.message ?? 'Line too long' },
  locations: [
    {
      physicalLocation: {
        artifactLocation: { uri: overrides.path ?? 'src/app.py' },
        region: {
          startLine: overrides.startLine ?? 1,
          ...(overrides.endLine === undefined ? {} : { endLine: overrides.endLine }),
        },
      },
    },
  ],
});

const makeSarif = (
  results: ReturnType<typeof makeResult>[],
  driver: { name: string; version: string } = {
    name: provenance.toolName,
    version: provenance.toolVersion,
  },
) => ({
  version: '2.1.0',
  runs: [{ tool: { driver }, results }],
});

function expectFailure(
  input: Uint8Array,
  changedFiles: readonly ChangedFile[],
  trustedProvenance: TrustedToolProvenance,
  reason: NormalizationError['reason'],
): void {
  try {
    normalizeRuffChangeEvidence(input, trustedProvenance, changedFiles);
    expect.fail(`expected NormalizationError(${reason})`);
  } catch (error) {
    expect(error).toBeInstanceOf(NormalizationError);
    expect((error as NormalizationError).reason).toBe(reason);
    expect((error as Error).message).toBe(`Evidence normalization ${reason}`);
    expect((error as Error).cause).toBeUndefined();
  }
}

describe('normalizeRuffChangeEvidence', () => {
  it('preserves multiple rules, duplicate coordinates, and exact inclusive ranges', () => {
    const sarif = makeSarif([
      makeResult({
        ruleId: 'F401',
        level: 'error',
        message: 'Unused import',
        path: 'src/app.py',
        startLine: 5,
        endLine: 5,
      }),
      makeResult({
        ruleId: 'I001',
        level: 'note',
        message: 'Import block is un-sorted',
        path: 'src/app.py',
        startLine: 5,
        endLine: 5,
      }),
      makeResult({
        ruleId: 'E501',
        level: 'warning',
        message: 'Line too long',
        path: 'src/app.py',
        startLine: 10,
        endLine: 20,
      }),
    ]);

    const changedFiles: ChangedFile[] = [{ path: 'src/app.py', lines: [{ start: 5, end: 5 }] }];

    const actual: RuffChangeEvidence = normalizeRuffChangeEvidence(
      bytes(sarif),
      provenance,
      changedFiles,
    );

    expect(actual).toEqual({
      format: 'sarif-2.1.0',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 0,
      tool: { name: 'ruff', version: '0.11.4' },
      observations: [
        {
          ruleId: 'F401',
          message: 'Unused import',
          severity: 'high',
          path: 'src/app.py',
          startLine: 5,
          endLine: 5,
          changeMatch: 'changed_line',
          overlapsChangedLines: true,
        },
        {
          ruleId: 'I001',
          message: 'Import block is un-sorted',
          severity: 'low',
          path: 'src/app.py',
          startLine: 5,
          endLine: 5,
          changeMatch: 'changed_line',
          overlapsChangedLines: true,
        },
        {
          ruleId: 'E501',
          message: 'Line too long',
          severity: 'medium',
          path: 'src/app.py',
          startLine: 10,
          endLine: 20,
          changeMatch: 'changed_file',
          overlapsChangedLines: false,
        },
      ],
      counts: {
        changedLine: 2,
        changedFile: 1,
        unchangedFile: 0,
        unmapped: 0,
      },
    });
  });

  it('classifies multiline overlap even when only the middle of a diagnostic changed', () => {
    const sarif = makeSarif([
      makeResult({
        ruleId: 'C901',
        level: 'warning',
        message: 'Function is too complex',
        path: 'src/service.py',
        startLine: 10,
        endLine: 30,
      }),
      makeResult({
        ruleId: 'B006',
        level: 'error',
        message: 'Do not use mutable data structures',
        path: 'src/service.py',
        startLine: 31,
        endLine: 40,
      }),
    ]);

    const changedFiles: ChangedFile[] = [
      {
        path: 'src/service.py',
        lines: [
          { start: 1, end: 5 },
          { start: 18, end: 20 },
          { start: 41, end: 45 },
        ],
      },
    ];

    const result = normalizeRuffChangeEvidence(bytes(sarif), provenance, changedFiles);
    expect(result.observations).toHaveLength(2);
    expect(result.observations[0]).toMatchObject({
      ruleId: 'C901',
      startLine: 10,
      endLine: 30,
      changeMatch: 'changed_line',
      overlapsChangedLines: true,
    });
    expect(result.observations[1]).toMatchObject({
      ruleId: 'B006',
      startLine: 31,
      endLine: 40,
      changeMatch: 'changed_file',
      overlapsChangedLines: false,
    });
  });

  it('keeps exact boundary touches as overlap and adjacent lines as non-overlap', () => {
    const sarif = makeSarif([
      makeResult({ ruleId: 'R1', path: 'a.py', startLine: 10, endLine: 12 }),
      makeResult({ ruleId: 'R2', path: 'a.py', startLine: 10, endLine: 12 }),
      makeResult({ ruleId: 'R3', path: 'a.py', startLine: 13, endLine: 15 }),
    ]);

    const result = normalizeRuffChangeEvidence(bytes(sarif), provenance, [
      { path: 'a.py', lines: [{ start: 12, end: 12 }] },
    ]);

    expect(
      result.observations.map((o) => [o.ruleId, o.changeMatch, o.overlapsChangedLines]),
    ).toEqual([
      ['R1', 'changed_line', true],
      ['R2', 'changed_line', true],
      ['R3', 'changed_file', false],
    ]);
  });

  it('distinguishes changed-file non-overlap from unrelated unchanged files', () => {
    const sarif = makeSarif([
      makeResult({ ruleId: 'F401', path: 'src/changed.py', startLine: 2, endLine: 2 }),
      makeResult({ ruleId: 'F841', path: 'src/unrelated.py', startLine: 2, endLine: 2 }),
    ]);

    const result = normalizeRuffChangeEvidence(bytes(sarif), provenance, [
      { path: 'src/changed.py', lines: [{ start: 50, end: 55 }] },
    ]);

    expect(result.observations.map((o) => [o.path, o.changeMatch, o.overlapsChangedLines])).toEqual(
      [
        ['src/changed.py', 'changed_file', false],
        ['src/unrelated.py', 'unchanged_file', false],
      ],
    );
    expect(result.counts).toEqual({
      changedLine: 0,
      changedFile: 1,
      unchangedFile: 1,
      unmapped: 0,
    });
  });

  it('does not promote report metadata to trusted provenance or claim whole-file cleanliness', () => {
    const sarif = {
      ...makeSarif([]),
      source: 'runtime',
      evidenceLevel: 'runtime_verified',
      tier: 2,
      toolVersion: '9.9.9',
      properties: { clean: true, version: '9.9.9' },
    };

    const result = normalizeRuffChangeEvidence(bytes(sarif), provenance, [
      { path: 'src/app.py', lines: [{ start: 1, end: 10 }] },
    ]);

    expect(result).toEqual({
      format: 'sarif-2.1.0',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 0,
      tool: { name: 'ruff', version: '0.11.4' },
      observations: [],
      counts: {
        changedLine: 0,
        changedFile: 0,
        unchangedFile: 0,
        unmapped: 0,
      },
    });
    expect(result).not.toHaveProperty('clean');
    expect(result).not.toHaveProperty('passed');
    expect(result).not.toHaveProperty('status');
    expect(result).not.toHaveProperty('properties');
  });

  it('ignores extra result-level metadata and returns frozen structures', () => {
    const sarif = makeSarif([makeResult({ ruleId: 'E501', path: 'src/app.py', startLine: 1 })]);
    Object.assign(sarif.runs[0]!.results[0]!, {
      evidenceLevel: 'runtime_verified',
      properties: { secret: 'do-not-leak' },
    });

    const trusted = { ...provenance };
    const result = normalizeRuffChangeEvidence(bytes(sarif), trusted, [
      { path: 'src/app.py', lines: [{ start: 1, end: 1 }] },
    ]);
    trusted.toolVersion = '0.0.0';

    expect(result.tool.version).toBe('0.11.4');
    expect(JSON.stringify(result)).not.toContain('do-not-leak');
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.tool)).toBe(true);
    expect(Object.isFrozen(result.observations)).toBe(true);
    expect(Object.isFrozen(result.observations[0])).toBe(true);
    expect(Object.isFrozen(result.counts)).toBe(true);
  });

  it.each([
    { toolName: 'eslint', toolVersion: '0.11.4', tier: 0 as const },
    { toolName: 'Ruff', toolVersion: '0.11.4', tier: 0 as const },
    { toolName: 'ruff', toolVersion: '0.11.4', tier: 1 as const },
    { toolName: 'ruff', toolVersion: '0.11.4', tier: 2 as const },
    { toolName: 'ruff', toolVersion: '', tier: 0 as const },
    { toolName: 'ruff', toolVersion: '0.11.4\nsecret', tier: 0 as const },
  ])('rejects mismatched or invalid provenance %j', (badProvenance) => {
    const sarif = makeSarif([makeResult({})]);
    expectFailure(bytes(sarif), [], badProvenance, 'invalid_provenance');
  });

  it.each([
    { name: 'eslint', version: '0.11.4' },
    { name: 'ruff', version: '0.12.0' },
  ])('rejects SARIF driver mismatch %j', (driver) => {
    const sarif = makeSarif([makeResult({})], driver);
    expectFailure(bytes(sarif), [], provenance, 'invalid_provenance');
  });

  it.each([
    '/etc/passwd',
    '../secret.py',
    'src/../secret.py',
    'src/./app.py',
    'src\\app.py',
    'file:///tmp/app.py',
    'src/%2e%2e/secret.py',
    'src/app.py?raw=1',
    'src/app.py#L1',
  ])('rejects invalid artifact path %s', (path) => {
    const sarif = makeSarif([makeResult({ path })]);
    expectFailure(bytes(sarif), [], provenance, 'invalid_sarif');
  });

  it.each(['', '{', '{"secret":"do-not-expose",}', 'null', '[]'])(
    'rejects malformed SARIF payload %s with content-free errors',
    (payload) => {
      try {
        normalizeRuffChangeEvidence(Buffer.from(payload), provenance, []);
        expect.fail('expected NormalizationError');
      } catch (error) {
        expect(error).toBeInstanceOf(NormalizationError);
        expect((error as Error).message).not.toContain('do-not-expose');
        expect((error as Error).cause).toBeUndefined();
      }
    },
  );

  it('preserves SARIF size, depth, and result bounds', () => {
    expectFailure(new Uint8Array(SARIF_MAX_BYTES + 1), [], provenance, 'size_limit');
    expectFailure(
      Buffer.from('['.repeat(25) + '0' + ']'.repeat(25)),
      [],
      provenance,
      'depth_limit',
    );
    const tooMany = makeSarif(Array.from({ length: SARIF_MAX_RESULTS + 1 }, () => makeResult({})));
    expectFailure(bytes(tooMany), [], provenance, 'invalid_sarif');
  });

  it('rejects invalid changed-lines input with stable error', () => {
    const sarif = makeSarif([makeResult({})]);
    expectFailure(
      bytes(sarif),
      [{ path: '../bad.py', lines: [{ start: 1, end: 1 }] }],
      provenance,
      'invalid_changed_lines',
    );
  });
});
