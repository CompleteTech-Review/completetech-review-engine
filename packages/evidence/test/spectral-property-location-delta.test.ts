import { describe, expect, it } from 'vitest';
import {
  admitSpectralJsonObservations,
  SPECTRAL_JSON_ADMISSION_VERSION,
  type SpectralJsonObservation,
} from '../src/spectral-json-admission.js';
import type { ChangedFile } from '../src/changed-lines.js';
import {
  compareSpectralPropertyLocations,
  SPECTRAL_PROPERTY_LOCATION_DELTA_VERSION,
  type SpectralPropertyLocationDeltaInput,
} from '../src/spectral-property-location-delta.js';

const INVENTORY = ['specs/api.yaml', 'specs/other.yaml'];
const CHANGED_BEFORE: readonly ChangedFile[] = [];
const CHANGED_AFTER: readonly ChangedFile[] = [
  { path: 'specs/api.yaml', lines: [{ start: 1, end: 50 }] },
];

const obs = (overrides: Record<string, unknown> = {}): SpectralJsonObservation =>
  ({
    source: 'specs/api.yaml',
    code: 'oas3-schema',
    path: ['components', 'schemas', 'Pet', 'properties', 'name'],
    range: { start: { line: 9, character: 2 }, end: { line: 9, character: 14 } },
    severity: 0,
    ...overrides,
  }) as SpectralJsonObservation;

const snapshot = (
  observations: readonly SpectralJsonObservation[],
  options: {
    readonly toolVersion?: string | undefined;
    readonly rulesetRevision?: string | undefined;
    readonly complete?: boolean | undefined;
    readonly changedFiles?: readonly ChangedFile[] | undefined;
    readonly inventory?: readonly string[] | undefined;
  } = {},
) => {
  const toolVersion = options.toolVersion ?? '6.14.1';
  const rulesetRevision = options.rulesetRevision ?? 'ruleset-rev-1';
  const admission = admitSpectralJsonObservations(
    options.inventory ?? INVENTORY,
    toolVersion,
    observations,
    options.changedFiles ?? CHANGED_AFTER,
  );
  return {
    toolVersion,
    rulesetRevision,
    complete: options.complete ?? true,
    admission,
  };
};

const compare = (
  beforeObs: readonly SpectralJsonObservation[],
  afterObs: readonly SpectralJsonObservation[],
  options: {
    readonly beforeComplete?: boolean;
    readonly afterComplete?: boolean;
    readonly beforeChanged?: readonly ChangedFile[];
    readonly afterChanged?: readonly ChangedFile[];
    readonly toolVersion?: string;
    readonly rulesetRevision?: string;
  } = {},
) =>
  compareSpectralPropertyLocations({
    before: snapshot(beforeObs, {
      complete: options.beforeComplete,
      changedFiles: options.beforeChanged ?? CHANGED_BEFORE,
      toolVersion: options.toolVersion,
      rulesetRevision: options.rulesetRevision,
    }),
    after: snapshot(afterObs, {
      complete: options.afterComplete,
      changedFiles: options.afterChanged ?? CHANGED_AFTER,
      toolVersion: options.toolVersion,
      rulesetRevision: options.rulesetRevision,
    }),
  });

describe('compareSpectralPropertyLocations', () => {
  it('distinguishes a finding moved with its property from a different property at the same line', () => {
    const before = [
      obs({
        path: ['components', 'schemas', 'Pet', 'properties', 'name'],
        range: { start: { line: 9, character: 2 }, end: { line: 9, character: 14 } },
      }),
    ];
    const after = [
      // Same property moved to line 15 (1-based line 16)
      obs({
        path: ['components', 'schemas', 'Pet', 'properties', 'name'],
        range: { start: { line: 15, character: 2 }, end: { line: 15, character: 14 } },
      }),
      // Different property now occupying the old line 9 (1-based line 10)
      obs({
        path: ['components', 'schemas', 'Pet', 'properties', 'title'],
        range: { start: { line: 9, character: 2 }, end: { line: 9, character: 14 } },
      }),
    ];

    const result = compare(before, after);
    expect(result.validatorVersion).toBe(SPECTRAL_PROPERTY_LOCATION_DELTA_VERSION);
    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidence).toEqual({ source: 'static_tool', tier: 0 });
    expect(result.findings).toEqual([
      {
        status: 'moved',
        document: 'specs/api.yaml',
        rule: 'oas3-schema',
        propertyPath: ['components', 'schemas', 'Pet', 'properties', 'name'],
        before: {
          severity: 0,
          location: {
            path: 'specs/api.yaml',
            start: { line: 10, column: 3 },
            end: { line: 10, column: 15 },
          },
          change: 'unchanged_file',
        },
        after: {
          severity: 0,
          location: {
            path: 'specs/api.yaml',
            start: { line: 16, column: 3 },
            end: { line: 16, column: 15 },
          },
          change: 'changed_line',
        },
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        status: 'added',
        document: 'specs/api.yaml',
        rule: 'oas3-schema',
        propertyPath: ['components', 'schemas', 'Pet', 'properties', 'title'],
        before: null,
        after: {
          severity: 0,
          location: {
            path: 'specs/api.yaml',
            start: { line: 10, column: 3 },
            end: { line: 10, column: 15 },
          },
          change: 'changed_line',
        },
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('keeps numeric indexes separate from string keys in typed property paths', () => {
    const before = [obs({ path: ['paths', '/pets', 'get', 'parameters', 0, 'name'] })];
    const after = [obs({ path: ['paths', '/pets', 'get', 'parameters', '0', 'name'] })];

    const result = compare(before, after);
    expect(result.findings).toHaveLength(2);
    expect(result.findings.find((f) => f.status === 'removed')?.propertyPath).toEqual([
      'paths',
      '/pets',
      'get',
      'parameters',
      0,
      'name',
    ]);
    expect(result.findings.find((f) => f.status === 'added')?.propertyPath).toEqual([
      'paths',
      '/pets',
      'get',
      'parameters',
      '0',
      'name',
    ]);
  });

  it('handles reordered objects and line-only shifts while preserving changed-line context', () => {
    const propA = ['components', 'schemas', 'Pet', 'properties', 'alpha'];
    const propB = ['components', 'schemas', 'Pet', 'properties', 'beta'];
    const before = [
      obs({
        path: propA,
        range: { start: { line: 4, character: 2 }, end: { line: 4, character: 10 } },
      }),
      obs({
        path: propB,
        range: { start: { line: 10, character: 2 }, end: { line: 10, character: 10 } },
      }),
    ];
    const after = [
      // Swapped positions between alpha and beta
      obs({
        path: propB,
        range: { start: { line: 4, character: 2 }, end: { line: 4, character: 10 } },
      }),
      obs({
        path: propA,
        range: { start: { line: 10, character: 2 }, end: { line: 10, character: 10 } },
      }),
    ];

    const result = compare(before, after, {
      afterChanged: [{ path: 'specs/api.yaml', lines: [{ start: 11, end: 12 }] }],
    });
    expect(result.findings).toHaveLength(2);
    const alpha = result.findings.find((f) => f.propertyPath.at(-1) === 'alpha');
    const beta = result.findings.find((f) => f.propertyPath.at(-1) === 'beta');
    expect(alpha?.status).toBe('moved');
    expect(alpha?.after?.change).toBe('changed_line');
    expect(beta?.status).toBe('moved');
    expect(beta?.after?.change).toBe('changed_file');
  });

  it('compares multiplicities before using ranges for repeated identical rules', () => {
    const sharedPath = ['components', 'schemas', 'Pet', 'properties', 'tags'];
    const before = [
      obs({
        path: sharedPath,
        range: { start: { line: 2, character: 0 }, end: { line: 2, character: 5 } },
      }),
      obs({
        path: sharedPath,
        range: { start: { line: 8, character: 0 }, end: { line: 8, character: 5 } },
      }),
    ];
    const after = [
      obs({
        path: sharedPath,
        range: { start: { line: 3, character: 0 }, end: { line: 3, character: 5 } },
      }),
      obs({
        path: sharedPath,
        range: { start: { line: 9, character: 0 }, end: { line: 9, character: 5 } },
      }),
      obs({
        path: sharedPath,
        range: { start: { line: 20, character: 0 }, end: { line: 20, character: 5 } },
      }),
    ];

    const result = compare(before, after);
    expect(result.findings.filter((f) => f.status === 'moved')).toHaveLength(2);
    expect(result.findings.filter((f) => f.status === 'added')).toHaveLength(1);
    expect(result.findings.filter((f) => f.status === 'removed')).toHaveLength(0);
    expect(result.findings.find((f) => f.status === 'added')?.after?.location.start.line).toBe(21);
  });

  it('matches exact ranges before pairing moved duplicates', () => {
    const sharedPath = ['components', 'schemas', 'Pet', 'properties', 'tags'];
    const before = [
      obs({
        path: sharedPath,
        range: { start: { line: 2, character: 0 }, end: { line: 2, character: 5 } },
      }),
      obs({
        path: sharedPath,
        range: { start: { line: 8, character: 0 }, end: { line: 8, character: 5 } },
      }),
    ];
    const after = [
      obs({
        path: sharedPath,
        range: { start: { line: 8, character: 0 }, end: { line: 8, character: 5 } },
      }),
    ];

    const result = compare(before, after);
    expect(result.findings.map((f) => f.status).sort()).toEqual(['removed', 'unchanged']);
    expect(result.findings.find((f) => f.status === 'unchanged')?.after?.location.start.line).toBe(
      9,
    );
    expect(result.findings.find((f) => f.status === 'removed')?.before?.location.start.line).toBe(
      3,
    );
  });

  it('detects severity changes at the same range and combined move with severity change', () => {
    const sameRangePath = ['components', 'schemas', 'Pet', 'properties', 'id'];
    const movedPath = ['components', 'schemas', 'Pet', 'properties', 'code'];
    const before = [
      obs({ path: sameRangePath, severity: 1 }),
      obs({
        path: movedPath,
        severity: 2,
        range: { start: { line: 12, character: 0 }, end: { line: 12, character: 4 } },
      }),
    ];
    const after = [
      obs({ path: sameRangePath, severity: 0 }),
      obs({
        path: movedPath,
        severity: 0,
        range: { start: { line: 18, character: 0 }, end: { line: 18, character: 4 } },
      }),
    ];

    const result = compare(before, after);
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: 'severity_changed',
          propertyPath: sameRangePath,
          before: expect.objectContaining({ severity: 1 }),
          after: expect.objectContaining({ severity: 0 }),
        }),
        expect.objectContaining({
          status: 'moved_and_severity_changed',
          propertyPath: movedPath,
          before: expect.objectContaining({ severity: 2 }),
          after: expect.objectContaining({ severity: 0 }),
        }),
      ]),
    );
  });

  it('keeps identical rule and property path separate across documents', () => {
    const before = [
      obs({ source: 'specs/api.yaml', path: ['info', 'description'] }),
      obs({ source: 'specs/other.yaml', path: ['info', 'description'] }),
    ];
    const after = [obs({ source: 'specs/api.yaml', path: ['info', 'description'] })];

    const result = compare(before, after);
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'unchanged', document: 'specs/api.yaml' }),
        expect.objectContaining({ status: 'removed', document: 'specs/other.yaml' }),
      ]),
    );
  });

  it('returns incomplete status with no findings when either report lacks complete coverage', () => {
    const before = [obs()];
    const after: readonly SpectralJsonObservation[] = [];

    const afterIncomplete = compare(before, after, { afterComplete: false });
    expect(afterIncomplete).toEqual({
      validatorVersion: SPECTRAL_PROPERTY_LOCATION_DELTA_VERSION,
      status: 'incomplete',
      toolVersion: '6.14.1',
      rulesetRevision: 'ruleset-rev-1',
      incompleteSides: ['after'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
      findings: [],
    });

    const bothIncomplete = compare(before, after, {
      beforeComplete: false,
      afterComplete: false,
    });
    expect(bothIncomplete.status).toBe('incomplete');
    expect(bothIncomplete.incompleteSides).toEqual(['before', 'after']);
    expect(bothIncomplete.findings).toEqual([]);
  });

  it('never copies messages, examples, or source prose into output', () => {
    const dirtyBefore = snapshot([
      obs({
        message: 'secret schema prose before',
        example: { token: 'do-not-leak-before' },
      } as Record<string, unknown>),
    ]);
    const dirtyAfter = snapshot([
      obs({
        message: 'secret schema prose after',
        example: { token: 'do-not-leak-after' },
      } as Record<string, unknown>),
    ]);
    const result = compareSpectralPropertyLocations({
      before: {
        ...dirtyBefore,
        admission: {
          ...dirtyBefore.admission,
          diagnostics: dirtyBefore.admission.diagnostics.map((d) => ({
            ...d,
            message: 'injected prose before',
          })),
        },
      },
      after: {
        ...dirtyAfter,
        admission: {
          ...dirtyAfter.admission,
          diagnostics: dirtyAfter.admission.diagnostics.map((d) => ({
            ...d,
            message: 'injected prose after',
          })),
        },
      },
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('prose');
    expect(serialized).not.toContain('do-not-leak');
    expect(serialized).not.toContain('message');
    expect(serialized).not.toContain('example');
  });

  it('rejects mismatched tool versions, mismatched ruleset revisions, and malformed admission inputs', () => {
    const base = {
      before: snapshot([obs()]),
      after: snapshot([obs()]),
    };
    expect(() =>
      compareSpectralPropertyLocations({
        before: snapshot([obs()], { toolVersion: '6.14.0' }),
        after: snapshot([obs()], { toolVersion: '6.14.1' }),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareSpectralPropertyLocations({
        before: snapshot([obs()], { rulesetRevision: 'rev-a' }),
        after: snapshot([obs()], { rulesetRevision: 'rev-b' }),
      }),
    ).toThrow('invalid normalized input');

    // Also validates both sides even when coverage is incomplete
    expect(() =>
      compareSpectralPropertyLocations({
        before: snapshot([obs()], { complete: false, toolVersion: '6.14.0' }),
        after: snapshot([obs()], { complete: false, toolVersion: '6.14.1' }),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareSpectralPropertyLocations({
        before: {
          ...base.before,
          admission: {
            validatorVersion: '0.0.1' as typeof SPECTRAL_JSON_ADMISSION_VERSION,
            diagnostics: [],
          },
        },
        after: base.after,
      } as SpectralPropertyLocationDeltaInput),
    ).toThrow('invalid normalized input');

    // Diagnostic toolVersion must match its snapshot toolVersion
    expect(() =>
      compareSpectralPropertyLocations({
        before: {
          ...base.before,
          admission: {
            validatorVersion: SPECTRAL_JSON_ADMISSION_VERSION,
            diagnostics: base.before.admission.diagnostics.map((d) => ({
              ...d,
              toolVersion: '9.9.9',
            })),
          },
        },
        after: base.after,
      }),
    ).toThrow('invalid normalized input');

    // Rejects invalid path or range
    expect(() =>
      compareSpectralPropertyLocations({
        before: {
          ...base.before,
          admission: {
            validatorVersion: SPECTRAL_JSON_ADMISSION_VERSION,
            diagnostics: base.before.admission.diagnostics.map((d) => ({
              ...d,
              location: { ...d.location, path: '../escape.yaml' },
            })),
          },
        },
        after: base.after,
      }),
    ).toThrow('invalid normalized input');
  });
});
