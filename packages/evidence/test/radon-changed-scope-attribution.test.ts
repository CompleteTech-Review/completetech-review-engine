import { describe, expect, it } from 'vitest';
import {
  attributeRadonChangedScopes,
  RADON_CHANGED_SCOPE_ATTRIBUTION_VERSION,
} from '../src/radon-changed-scope-attribution.js';
import type {
  RadonComplexityInput,
  RadonComplexityObservation,
} from '../src/radon-complexity-evidence.js';

const obs = (
  name: string,
  line: number,
  endLine: number,
  complexity: number,
  column = 0,
  endColumn = 0,
): RadonComplexityObservation => ({
  name,
  line,
  column,
  endLine,
  endColumn,
  complexity,
});

const baseInput = (overrides: Partial<RadonComplexityInput> = {}): RadonComplexityInput => ({
  radonVersion: '6.0.1',
  threshold: 5,
  reviewedFiles: ['src/app.py'],
  changedFiles: [],
  reports: [
    {
      path: 'src/app.py',
      status: 'measured',
      observations: [],
    },
  ],
  ...overrides,
});

describe('Radon changed-scope attribution', () => {
  it('separates descendant-only changes from direct edits for nested functions', () => {
    const result = attributeRadonChangedScopes(
      baseInput({
        changedFiles: [{ path: 'src/app.py', lines: [{ start: 6, end: 7 }] }],
        reports: [
          {
            path: 'src/app.py',
            status: 'measured',
            observations: [obs('outer', 1, 12, 9), obs('outer.inner', 5, 8, 7, 4, 12)],
          },
        ],
      }),
    );

    expect(result.validatorVersion).toBe(RADON_CHANGED_SCOPE_ATTRIBUTION_VERSION);
    expect(result.tool).toEqual({ name: 'radon', version: '6.0.1' });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.baselineStatus).toBe('unavailable');
    expect(result.files).toHaveLength(1);

    const [file] = result.files;
    expect(file?.ambiguousRanges).toEqual([]);
    expect(file?.unattributedChangedRanges).toEqual([]);

    const outer = file?.scopes.find((scope) => scope.name === 'outer');
    const inner = file?.scopes.find((scope) => scope.name === 'outer.inner');

    expect(outer).toMatchObject({
      complexity: 9,
      threshold: 5,
      exceedsThreshold: true,
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      ownership: 'descendant_only',
      directChangedRanges: [],
      descendantChangedRanges: [{ start: 6, end: 7 }],
      ambiguousChangedRanges: [],
      baselineStatus: 'unavailable',
      complexityDeltaKnown: false,
    });
    expect(inner).toMatchObject({
      complexity: 7,
      threshold: 5,
      exceedsThreshold: true,
      ownership: 'direct',
      directChangedRanges: [{ start: 6, end: 7 }],
      descendantChangedRanges: [],
      ambiguousChangedRanges: [],
      baselineStatus: 'unavailable',
      complexityDeltaKnown: false,
    });
  });

  it('splits changes spanning both parent and child into direct and descendant ranges', () => {
    const result = attributeRadonChangedScopes(
      baseInput({
        changedFiles: [{ path: 'src/app.py', lines: [{ start: 3, end: 10 }] }],
        reports: [
          {
            path: 'src/app.py',
            status: 'measured',
            observations: [obs('outer', 1, 12, 8), obs('outer.inner', 5, 7, 4, 4, 8)],
          },
        ],
      }),
    );

    const [file] = result.files;
    const outer = file?.scopes.find((scope) => scope.name === 'outer');
    const inner = file?.scopes.find((scope) => scope.name === 'outer.inner');

    expect(outer).toMatchObject({
      ownership: 'direct',
      directChangedRanges: [
        { start: 3, end: 4 },
        { start: 8, end: 10 },
      ],
      descendantChangedRanges: [{ start: 5, end: 7 }],
      exceedsThreshold: true,
    });
    expect(inner).toMatchObject({
      ownership: 'direct',
      directChangedRanges: [{ start: 5, end: 7 }],
      descendantChangedRanges: [],
      exceedsThreshold: false,
    });
  });

  it('attributes sibling ranges independently under a shared parent', () => {
    const result = attributeRadonChangedScopes(
      baseInput({
        changedFiles: [
          {
            path: 'src/app.py',
            lines: [
              { start: 4, end: 4 },
              { start: 9, end: 10 },
            ],
          },
        ],
        reports: [
          {
            path: 'src/app.py',
            status: 'measured',
            observations: [
              obs('outer', 1, 14, 10),
              obs('outer.first', 3, 5, 3, 4, 8),
              obs('outer.second', 8, 11, 6, 4, 8),
            ],
          },
        ],
      }),
    );

    const [file] = result.files;
    expect(file?.ambiguousRanges).toEqual([]);
    expect(file?.scopes.find((scope) => scope.name === 'outer')).toMatchObject({
      ownership: 'descendant_only',
      directChangedRanges: [],
      descendantChangedRanges: [
        { start: 4, end: 4 },
        { start: 9, end: 10 },
      ],
    });
    expect(file?.scopes.find((scope) => scope.name === 'outer.first')).toMatchObject({
      ownership: 'direct',
      directChangedRanges: [{ start: 4, end: 4 }],
    });
    expect(file?.scopes.find((scope) => scope.name === 'outer.second')).toMatchObject({
      ownership: 'direct',
      directChangedRanges: [{ start: 9, end: 10 }],
    });
  });

  it('leaves same-line ambiguity explicit instead of guessing an owner', () => {
    const result = attributeRadonChangedScopes(
      baseInput({
        changedFiles: [{ path: 'src/app.py', lines: [{ start: 5, end: 5 }] }],
        reports: [
          {
            path: 'src/app.py',
            status: 'measured',
            observations: [
              obs('outer', 1, 10, 8),
              obs('outer.left', 5, 5, 6, 4, 16),
              obs('outer.right', 5, 5, 7, 20, 32),
            ],
          },
        ],
      }),
    );

    const [file] = result.files;
    expect(file?.ambiguousRanges).toHaveLength(1);
    expect(file?.ambiguousRanges[0]).toMatchObject({
      start: 5,
      end: 5,
      reason: 'same_line_span',
      candidateNames: ['outer.left', 'outer.right'],
    });
    expect(file?.scopes.find((scope) => scope.name === 'outer')).toMatchObject({
      ownership: 'descendant_only',
      directChangedRanges: [],
      descendantChangedRanges: [{ start: 5, end: 5 }],
      ambiguousChangedRanges: [],
    });
    expect(file?.scopes.find((scope) => scope.name === 'outer.left')).toMatchObject({
      ownership: 'ambiguous',
      directChangedRanges: [],
      ambiguousChangedRanges: [{ start: 5, end: 5 }],
    });
    expect(file?.scopes.find((scope) => scope.name === 'outer.right')).toMatchObject({
      ownership: 'ambiguous',
      directChangedRanges: [],
      ambiguousChangedRanges: [{ start: 5, end: 5 }],
    });
  });

  it('marks crossing spans ambiguous on overlap while keeping non-overlapping segments direct', () => {
    const result = attributeRadonChangedScopes(
      baseInput({
        changedFiles: [{ path: 'src/app.py', lines: [{ start: 2, end: 8 }] }],
        reports: [
          {
            path: 'src/app.py',
            status: 'measured',
            observations: [obs('alpha', 2, 6, 7), obs('beta', 4, 8, 9)],
          },
        ],
      }),
    );

    const [file] = result.files;
    expect(file?.ambiguousRanges).toHaveLength(1);
    expect(file?.ambiguousRanges[0]).toMatchObject({
      start: 4,
      end: 6,
      reason: 'crossing_spans',
      candidateNames: ['alpha', 'beta'],
    });
    expect(file?.scopes.find((scope) => scope.name === 'alpha')).toMatchObject({
      ownership: 'direct_and_ambiguous',
      directChangedRanges: [{ start: 2, end: 3 }],
      ambiguousChangedRanges: [{ start: 4, end: 6 }],
    });
    expect(file?.scopes.find((scope) => scope.name === 'beta')).toMatchObject({
      ownership: 'direct_and_ambiguous',
      directChangedRanges: [{ start: 7, end: 8 }],
      ambiguousChangedRanges: [{ start: 4, end: 6 }],
    });
  });

  it('keeps unrelated file edits, unattributed lines, and parsing errors separate', () => {
    const result = attributeRadonChangedScopes(
      baseInput({
        reviewedFiles: ['src/app.py', 'src/broken.py', 'src/untouched.py'],
        changedFiles: [
          { path: 'src/unrelated.py', lines: [{ start: 1, end: 20 }] },
          { path: 'src/app.py', lines: [{ start: 25, end: 26 }] },
        ],
        reports: [
          { path: 'src/app.py', status: 'measured', observations: [obs('fn', 1, 10, 6)] },
          { path: 'src/broken.py', status: 'parsing_error', error: 'unexpected indent' },
          { path: 'src/untouched.py', status: 'measured', observations: [obs('other', 1, 5, 8)] },
        ],
      }),
    );

    expect(result.measuredFiles).toEqual(['src/app.py', 'src/untouched.py']);
    expect(result.parsingErrors).toEqual([{ path: 'src/broken.py', error: 'unexpected indent' }]);
    expect(result.violations).toHaveLength(2);

    const app = result.files.find((file) => file.path === 'src/app.py');
    const untouched = result.files.find((file) => file.path === 'src/untouched.py');

    expect(app?.unattributedChangedRanges).toEqual([{ start: 25, end: 26 }]);
    expect(app?.scopes[0]).toMatchObject({
      name: 'fn',
      complexity: 6,
      ownership: 'unchanged',
      directChangedRanges: [],
      descendantChangedRanges: [],
      ambiguousChangedRanges: [],
    });
    expect(untouched?.unattributedChangedRanges).toEqual([]);
    expect(untouched?.scopes[0]).toMatchObject({
      name: 'other',
      complexity: 8,
      ownership: 'unchanged_file',
    });
  });

  it('produces identical results when reports, reviewed files, and observations are reordered', () => {
    const first = attributeRadonChangedScopes(
      baseInput({
        reviewedFiles: ['src/b.py', 'src/a.py'],
        changedFiles: [
          {
            path: 'src/a.py',
            lines: [
              { start: 6, end: 7 },
              { start: 2, end: 3 },
            ],
          },
          { path: 'src/b.py', lines: [{ start: 4, end: 4 }] },
        ],
        reports: [
          {
            path: 'src/b.py',
            status: 'measured',
            observations: [obs('b_fn', 1, 10, 6)],
          },
          {
            path: 'src/a.py',
            status: 'measured',
            observations: [
              obs('outer.inner', 5, 8, 7, 4, 12),
              obs('outer', 1, 12, 9),
              obs('outer.dup', 5, 5, 6, 2, 10),
              obs('outer.dup2', 5, 5, 8, 12, 20),
            ],
          },
        ],
      }),
    );

    const second = attributeRadonChangedScopes(
      baseInput({
        reviewedFiles: ['src/a.py', 'src/b.py'],
        changedFiles: [
          { path: 'src/b.py', lines: [{ start: 4, end: 4 }] },
          {
            path: 'src/a.py',
            lines: [
              { start: 2, end: 3 },
              { start: 6, end: 7 },
            ],
          },
        ],
        reports: [
          {
            path: 'src/a.py',
            status: 'measured',
            observations: [
              obs('outer.dup2', 5, 5, 8, 12, 20),
              obs('outer', 1, 12, 9),
              obs('outer.dup', 5, 5, 6, 2, 10),
              obs('outer.inner', 5, 8, 7, 4, 12),
            ],
          },
          {
            path: 'src/b.py',
            status: 'measured',
            observations: [obs('b_fn', 1, 10, 6)],
          },
        ],
      }),
    );

    expect(second).toEqual(first);
  });

  it('rejects invalid Radon inputs via projectRadonComplexity validation', () => {
    expect(() => attributeRadonChangedScopes(baseInput({ radonVersion: 'latest' }))).toThrow(
      'invalid Radon complexity evidence',
    );
    expect(() =>
      attributeRadonChangedScopes(
        baseInput({
          reviewedFiles: ['src/a.py', 'src/b.py'],
          reports: [{ path: 'src/a.py', status: 'measured', observations: [] }],
        }),
      ),
    ).toThrow('invalid Radon complexity evidence');
  });
});
