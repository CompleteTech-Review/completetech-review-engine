import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import type { SpectralJsonObservation } from '../src/spectral-json-admission.js';
import {
  findSpectralSeverityTransitions,
  SPECTRAL_SEVERITY_TRANSITIONS_VERSION,
  type SpectralSeveritySnapshotInput,
  type SpectralSeverityTransitionsInput,
} from '../src/spectral-severity-transitions.js';

const INVENTORY = ['specs/api.yaml', 'specs/other.yaml'];
const CHANGED_BASE: readonly ChangedFile[] = [];
const CHANGED_HEAD: readonly ChangedFile[] = [
  { path: 'specs/api.yaml', lines: [{ start: 1, end: 50 }] },
];

const obs = (overrides: Record<string, unknown> = {}): SpectralJsonObservation =>
  ({
    source: 'specs/api.yaml',
    code: 'oas3-schema',
    path: ['components', 'schemas', 'Pet', 'properties', 'name'],
    range: { start: { line: 9, character: 2 }, end: { line: 9, character: 14 } },
    severity: 1,
    ...overrides,
  }) as SpectralJsonObservation;

const snapshot = (
  observations: readonly SpectralJsonObservation[],
  options: {
    readonly toolVersion?: string | undefined;
    readonly rulesetRevision?: string | undefined;
    readonly complete?: boolean | undefined;
    readonly reviewedDocuments?: readonly string[] | undefined;
    readonly changedFiles?: readonly ChangedFile[] | undefined;
    readonly repositoryRoot?: string | undefined;
  } = {},
): SpectralSeveritySnapshotInput => ({
  toolVersion: options.toolVersion ?? '6.14.1',
  rulesetRevision: options.rulesetRevision ?? 'ruleset-rev-1',
  complete: options.complete ?? true,
  reviewedDocuments: options.reviewedDocuments ?? INVENTORY,
  observations,
  changedFiles: options.changedFiles ?? CHANGED_HEAD,
  repositoryRoot: options.repositoryRoot,
});

const compare = (
  baseObs: readonly SpectralJsonObservation[],
  headObs: readonly SpectralJsonObservation[],
  options: {
    readonly baseComplete?: boolean;
    readonly headComplete?: boolean;
    readonly baseChanged?: readonly ChangedFile[];
    readonly headChanged?: readonly ChangedFile[];
    readonly baseRoot?: string;
    readonly headRoot?: string;
    readonly baseToolVersion?: string;
    readonly headToolVersion?: string;
    readonly baseRulesetRevision?: string;
    readonly headRulesetRevision?: string;
  } = {},
) =>
  findSpectralSeverityTransitions({
    base: snapshot(baseObs, {
      complete: options.baseComplete,
      changedFiles: options.baseChanged ?? CHANGED_BASE,
      repositoryRoot: options.baseRoot,
      toolVersion: options.baseToolVersion,
      rulesetRevision: options.baseRulesetRevision,
    }),
    head: snapshot(headObs, {
      complete: options.headComplete,
      changedFiles: options.headChanged ?? CHANGED_HEAD,
      repositoryRoot: options.headRoot,
      toolVersion: options.headToolVersion,
      rulesetRevision: options.headRulesetRevision,
    }),
  });

describe('findSpectralSeverityTransitions', () => {
  it('detects severity increases using Spectral ordering (0 error > 1 warning > 2 info > 3 hint)', () => {
    const base = [
      obs({
        path: ['info', 'description'],
        severity: 3,
        range: { start: { line: 2, character: 0 }, end: { line: 2, character: 10 } },
      }),
      obs({
        path: ['info', 'contact'],
        severity: 1,
        range: { start: { line: 4, character: 0 }, end: { line: 4, character: 10 } },
      }),
      obs({
        path: ['info', 'license'],
        severity: 0,
        range: { start: { line: 6, character: 0 }, end: { line: 6, character: 10 } },
      }),
    ];
    const head = [
      // hint (3) -> warning (1): increased
      obs({
        path: ['info', 'description'],
        severity: 1,
        range: { start: { line: 2, character: 0 }, end: { line: 2, character: 10 } },
      }),
      // warning (1) -> error (0): increased and moved
      obs({
        path: ['info', 'contact'],
        severity: 0,
        range: { start: { line: 12, character: 2 }, end: { line: 12, character: 12 } },
      }),
      // error (0) -> information (2): decreased
      obs({
        path: ['info', 'license'],
        severity: 2,
        range: { start: { line: 6, character: 0 }, end: { line: 6, character: 10 } },
      }),
    ];

    const result = compare(base, head);
    expect(result.validatorVersion).toBe(SPECTRAL_SEVERITY_TRANSITIONS_VERSION);
    expect(result.status).toBe('complete');
    expect(result.toolVersion).toBe('6.14.1');
    expect(result.rulesetRevision).toBe('ruleset-rev-1');
    expect(result.incompleteSides).toEqual([]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidence).toEqual({ source: 'static_tool', tier: 0 });

    expect(result.increased).toEqual([
      {
        document: 'specs/api.yaml',
        rule: 'oas3-schema',
        propertyPath: ['info', 'contact'],
        severityDirection: 'increased',
        moved: true,
        base: {
          severity: 1,
          location: {
            path: 'specs/api.yaml',
            start: { line: 5, column: 1 },
            end: { line: 5, column: 11 },
          },
          change: 'unchanged_file',
        },
        head: {
          severity: 0,
          location: {
            path: 'specs/api.yaml',
            start: { line: 13, column: 3 },
            end: { line: 13, column: 13 },
          },
          change: 'changed_line',
        },
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        document: 'specs/api.yaml',
        rule: 'oas3-schema',
        propertyPath: ['info', 'description'],
        severityDirection: 'increased',
        moved: false,
        base: {
          severity: 3,
          location: {
            path: 'specs/api.yaml',
            start: { line: 3, column: 1 },
            end: { line: 3, column: 11 },
          },
          change: 'unchanged_file',
        },
        head: {
          severity: 1,
          location: {
            path: 'specs/api.yaml',
            start: { line: 3, column: 1 },
            end: { line: 3, column: 11 },
          },
          change: 'changed_line',
        },
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);

    expect(result.decreased).toHaveLength(1);
    expect(result.decreased[0]).toMatchObject({
      document: 'specs/api.yaml',
      rule: 'oas3-schema',
      propertyPath: ['info', 'license'],
      severityDirection: 'decreased',
      moved: false,
      base: { severity: 0 },
      head: { severity: 2 },
    });
    expect(result.unchangedOrMoved).toEqual([]);
    expect(result.added).toEqual([]);
    expect(result.removed).toEqual([]);
    expect(result.ambiguous).toEqual([]);
  });

  it('separates severity changes from mere line movements and newly introduced diagnostics', () => {
    const base = [
      obs({
        path: ['components', 'schemas', 'Pet', 'properties', 'name'],
        severity: 2,
        range: { start: { line: 5, character: 2 }, end: { line: 5, character: 10 } },
      }),
      obs({
        path: ['components', 'schemas', 'Pet', 'properties', 'id'],
        severity: 1,
        range: { start: { line: 9, character: 2 }, end: { line: 9, character: 10 } },
      }),
    ];
    const head = [
      // Mere line movement (same severity 2)
      obs({
        path: ['components', 'schemas', 'Pet', 'properties', 'name'],
        severity: 2,
        range: { start: { line: 15, character: 2 }, end: { line: 15, character: 10 } },
      }),
      // Unchanged
      obs({
        path: ['components', 'schemas', 'Pet', 'properties', 'id'],
        severity: 1,
        range: { start: { line: 9, character: 2 }, end: { line: 9, character: 10 } },
      }),
      // Newly introduced error
      obs({
        path: ['components', 'schemas', 'Pet', 'properties', 'status'],
        severity: 0,
        range: { start: { line: 20, character: 2 }, end: { line: 20, character: 10 } },
      }),
    ];

    const result = compare(base, head, {
      headChanged: [{ path: 'specs/api.yaml', lines: [{ start: 16, end: 22 }] }],
    });
    expect(result.increased).toEqual([]);
    expect(result.decreased).toEqual([]);
    expect(result.unchangedOrMoved).toHaveLength(2);
    expect(result.unchangedOrMoved.find((e) => e.propertyPath.at(-1) === 'name')).toMatchObject({
      status: 'moved',
      base: { severity: 2, location: { start: { line: 6, column: 3 } }, change: 'unchanged_file' },
      head: { severity: 2, location: { start: { line: 16, column: 3 } }, change: 'changed_line' },
    });
    expect(result.unchangedOrMoved.find((e) => e.propertyPath.at(-1) === 'id')).toMatchObject({
      status: 'unchanged',
      head: { change: 'changed_file' },
    });
    expect(result.added).toEqual([
      {
        document: 'specs/api.yaml',
        rule: 'oas3-schema',
        propertyPath: ['components', 'schemas', 'Pet', 'properties', 'status'],
        occurrence: {
          severity: 0,
          location: {
            path: 'specs/api.yaml',
            start: { line: 21, column: 3 },
            end: { line: 21, column: 11 },
          },
          change: 'changed_line',
        },
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect(result.removed).toEqual([]);
    expect(result.ambiguous).toEqual([]);
  });

  it('keeps numeric array indexes distinct from string object keys', () => {
    const base = [obs({ path: ['paths', '/pets', 'get', 'parameters', 0, 'name'], severity: 2 })];
    const head = [obs({ path: ['paths', '/pets', 'get', 'parameters', '0', 'name'], severity: 0 })];

    const result = compare(base, head);
    expect(result.increased).toEqual([]);
    expect(result.removed).toHaveLength(1);
    expect(result.removed[0]?.propertyPath).toEqual([
      'paths',
      '/pets',
      'get',
      'parameters',
      0,
      'name',
    ]);
    expect(result.added).toHaveLength(1);
    expect(result.added[0]?.propertyPath).toEqual([
      'paths',
      '/pets',
      'get',
      'parameters',
      '0',
      'name',
    ]);
  });

  it('matches diagnostics across relocated checkout roots and keeps documents separate', () => {
    const base = [
      obs({
        source: '/runner/work/base-repo/specs/api.yaml',
        path: ['info', 'title'],
        severity: 2,
      }),
      obs({
        source: '/runner/work/base-repo/specs/other.yaml',
        path: ['info', 'title'],
        severity: 2,
      }),
    ];
    const head = [
      obs({
        source: '/tmp/checkout-head/specs/api.yaml',
        path: ['info', 'title'],
        severity: 0,
      }),
    ];

    const result = compare(base, head, {
      baseRoot: '/runner/work/base-repo',
      headRoot: '/tmp/checkout-head',
    });
    expect(result.increased).toHaveLength(1);
    expect(result.increased[0]).toMatchObject({
      document: 'specs/api.yaml',
      propertyPath: ['info', 'title'],
      base: { severity: 2, location: { path: 'specs/api.yaml' } },
      head: { severity: 0, location: { path: 'specs/api.yaml' } },
    });
    expect(result.removed).toHaveLength(1);
    expect(result.removed[0]?.document).toBe('specs/other.yaml');
  });

  it('produces identical output regardless of input report order', () => {
    const obsA = obs({
      path: ['info', 'alpha'],
      severity: 2,
      range: { start: { line: 2, character: 0 }, end: { line: 2, character: 5 } },
    });
    const obsB = obs({
      path: ['info', 'beta'],
      severity: 1,
      range: { start: { line: 6, character: 0 }, end: { line: 6, character: 5 } },
    });
    const obsAHead = obs({
      path: ['info', 'alpha'],
      severity: 0,
      range: { start: { line: 2, character: 0 }, end: { line: 2, character: 5 } },
    });
    const obsBHead = obs({
      path: ['info', 'beta'],
      severity: 0,
      range: { start: { line: 6, character: 0 }, end: { line: 6, character: 5 } },
    });

    const first = compare([obsA, obsB], [obsAHead, obsBHead]);
    const second = compare([obsB, obsA], [obsBHead, obsAHead]);
    expect(second).toEqual(first);
  });

  it('reports multiple occurrences that cannot be unambiguously paired in ambiguous', () => {
    const sharedPath = ['components', 'schemas', 'Pet', 'properties', 'tags'];
    const base = [
      obs({
        path: sharedPath,
        severity: 2,
        range: { start: { line: 2, character: 0 }, end: { line: 2, character: 5 } },
      }),
      obs({
        path: sharedPath,
        severity: 1,
        range: { start: { line: 8, character: 0 }, end: { line: 8, character: 5 } },
      }),
    ];
    const head = [
      obs({
        path: sharedPath,
        severity: 0,
        range: { start: { line: 12, character: 0 }, end: { line: 12, character: 5 } },
      }),
      obs({
        path: sharedPath,
        severity: 0,
        range: { start: { line: 18, character: 0 }, end: { line: 18, character: 5 } },
      }),
    ];

    const result = compare(base, head);
    expect(result.increased).toEqual([]);
    expect(result.ambiguous).toHaveLength(1);
    expect(result.ambiguous[0]).toMatchObject({
      document: 'specs/api.yaml',
      rule: 'oas3-schema',
      propertyPath: sharedPath,
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
    expect(result.ambiguous[0]?.base).toHaveLength(2);
    expect(result.ambiguous[0]?.head).toHaveLength(2);
  });

  it('flags exact-range duplicate occurrences with multiple severities as ambiguous', () => {
    const sharedPath = ['components', 'schemas', 'Pet', 'properties', 'tags'];
    const sameRange = { start: { line: 5, character: 0 }, end: { line: 5, character: 5 } };
    const base = [
      obs({ path: sharedPath, severity: 2, range: sameRange }),
      obs({ path: sharedPath, severity: 1, range: sameRange }),
    ];
    const head = [
      obs({ path: sharedPath, severity: 0, range: sameRange }),
      obs({ path: sharedPath, severity: 0, range: sameRange }),
    ];

    const result = compare(base, head);
    expect(result.increased).toEqual([]);
    expect(result.ambiguous).toHaveLength(1);
    expect(result.ambiguous[0]?.base.map((e) => e.severity)).toEqual([1, 2]);
    expect(result.ambiguous[0]?.head.map((e) => e.severity)).toEqual([0, 0]);
  });

  it('resolves exact matches before flagging remaining multiplicity ambiguity', () => {
    const sharedPath = ['components', 'schemas', 'Pet', 'properties', 'tags'];
    const base = [
      obs({
        path: sharedPath,
        severity: 1,
        range: { start: { line: 2, character: 0 }, end: { line: 2, character: 5 } },
      }),
      obs({
        path: sharedPath,
        severity: 2,
        range: { start: { line: 8, character: 0 }, end: { line: 8, character: 5 } },
      }),
    ];
    const head = [
      // Exact unchanged match at line 2 sev 1
      obs({
        path: sharedPath,
        severity: 1,
        range: { start: { line: 2, character: 0 }, end: { line: 2, character: 5 } },
      }),
      // Single remaining pair: line 8 sev 2 -> line 15 sev 0 (unambiguous)
      obs({
        path: sharedPath,
        severity: 0,
        range: { start: { line: 15, character: 0 }, end: { line: 15, character: 5 } },
      }),
    ];

    const result = compare(base, head);
    expect(result.unchangedOrMoved).toHaveLength(1);
    expect(result.unchangedOrMoved[0]?.status).toBe('unchanged');
    expect(result.increased).toHaveLength(1);
    expect(result.increased[0]).toMatchObject({
      moved: true,
      base: { severity: 2, location: { start: { line: 9, column: 1 } } },
      head: { severity: 0, location: { start: { line: 16, column: 1 } } },
    });
    expect(result.ambiguous).toEqual([]);
  });

  it('returns incomplete status with no findings when either snapshot is incomplete', () => {
    const base = [obs({ severity: 2 })];
    const head = [obs({ severity: 0 })];

    const headIncomplete = compare(base, head, { headComplete: false });
    expect(headIncomplete).toEqual({
      validatorVersion: SPECTRAL_SEVERITY_TRANSITIONS_VERSION,
      status: 'incomplete',
      toolVersion: '6.14.1',
      rulesetRevision: 'ruleset-rev-1',
      incompleteSides: ['head'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
      increased: [],
      decreased: [],
      unchangedOrMoved: [],
      added: [],
      removed: [],
      ambiguous: [],
    });

    const bothIncomplete = compare(base, head, { baseComplete: false, headComplete: false });
    expect(bothIncomplete.status).toBe('incomplete');
    expect(bothIncomplete.incompleteSides).toEqual(['base', 'head']);
  });

  it('never copies message prose, examples, or extra payload fields into output', () => {
    const result = compare(
      [
        obs({
          severity: 2,
          message: 'secret base prose',
          example: { token: 'base-secret' },
        }),
      ],
      [
        obs({
          severity: 0,
          message: 'secret head prose',
          example: { token: 'head-secret' },
        }),
      ],
    );
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('prose');
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('message');
    expect(serialized).not.toContain('example');
  });

  it('rejects mismatched tool versions, mismatched ruleset revisions, and invalid inputs even when incomplete', () => {
    expect(() =>
      compare([obs()], [obs()], { baseToolVersion: '6.14.0', headToolVersion: '6.14.1' }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare([obs()], [obs()], {
        baseRulesetRevision: 'rev-1',
        headRulesetRevision: 'rev-2',
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare([obs()], [obs()], {
        baseComplete: false,
        headComplete: false,
        baseToolVersion: '6.14.0',
        headToolVersion: '6.14.1',
      }),
    ).toThrow('invalid normalized input');

    expect(() => compare([obs({ source: '../escape.yaml' })], [obs()])).toThrow(
      'invalid normalized input',
    );

    expect(() => findSpectralSeverityTransitions({} as SpectralSeverityTransitionsInput)).toThrow(
      'invalid normalized input',
    );

    expect(() => compare([obs({ severity: 4 })], [obs()])).toThrow('invalid normalized input');
  });
});
