import { describe, expect, it } from 'vitest';
import {
  projectRadonComplexity,
  type RadonComplexityInput,
} from '../src/radon-complexity-evidence.js';

const observation = (name: string, complexity: number, line = 4) => ({
  name,
  line,
  column: 2,
  endLine: line + 2,
  endColumn: 1,
  complexity,
});
const input = (overrides: Partial<RadonComplexityInput> = {}): RadonComplexityInput => ({
  radonVersion: '6.0.1',
  threshold: 5,
  reviewedFiles: ['src/a.py', 'src/b.py'],
  changedFiles: [{ path: 'src/a.py', lines: [{ start: 4, end: 4 }] }],
  reports: [
    {
      path: 'src/a.py',
      status: 'measured',
      observations: [observation('outer', 5), observation('outer.inner', 8)],
    },
    { path: 'src/b.py', status: 'measured', observations: [] },
  ],
  ...overrides,
});

describe('Radon complexity evidence projector', () => {
  it('reports only scores above the caller threshold with coordinates, provenance and change class', () => {
    expect(projectRadonComplexity(input())).toMatchObject({
      tool: { name: 'radon', version: '6.0.1' },
      threshold: 5,
      evidenceLevel: 'static_tool',
      measuredFiles: ['src/a.py', 'src/b.py'],
      parsingErrors: [],
      violations: [
        {
          path: 'src/a.py',
          name: 'outer.inner',
          line: 4,
          column: 2,
          endLine: 6,
          endColumn: 1,
          complexity: 8,
          threshold: 5,
          toolVersion: '6.0.1',
          source: 'static_tool',
          evidenceLevel: 'static_tool',
          change: 'changed_line',
        },
      ],
    });
  });

  it('classifies a violation as changed_line when a changed line is inside its span', () => {
    const result = projectRadonComplexity(
      input({
        changedFiles: [{ path: 'src/a.py', lines: [{ start: 5, end: 5 }] }],
        reports: [
          {
            path: 'src/a.py',
            status: 'measured',
            observations: [{ ...observation('outer', 8), endLine: 8 }],
          },
          { path: 'src/b.py', status: 'measured', observations: [] },
        ],
      }),
    );

    expect(result.violations).toMatchObject([
      { path: 'src/a.py', line: 4, endLine: 8, change: 'changed_line' },
    ]);
  });

  it('separates parse errors from successfully measured files with no violations', () => {
    const result = projectRadonComplexity(
      input({
        reports: [
          { path: 'src/a.py', status: 'parsing_error', error: 'syntax error' },
          { path: 'src/b.py', status: 'measured', observations: [] },
        ],
      }),
    );
    expect(result).toMatchObject({
      measuredFiles: ['src/b.py'],
      parsingErrors: [{ path: 'src/a.py', error: 'syntax error' }],
      violations: [],
    });
  });

  it.each([
    { complexity: -1 },
    { complexity: 1.25 },
    { complexity: Number.NaN },
    { complexity: Number.MAX_SAFE_INTEGER },
  ])('rejects malformed scores ($complexity)', ({ complexity }) => {
    expect(() =>
      projectRadonComplexity(
        input({
          reports: [
            { path: 'src/a.py', status: 'measured', observations: [observation('f', complexity)] },
            { path: 'src/b.py', status: 'measured', observations: [] },
          ],
        }),
      ),
    ).toThrow();
  });

  it('rejects malformed names and coordinates', () => {
    for (const bad of [
      { ...observation('', 7) },
      { ...observation(' f', 7) },
      { ...observation('f', 7), line: 0 },
      { ...observation('f', 7), column: -1 },
      { ...observation('f', 7), endLine: 3 },
      { ...observation('f', 7), endColumn: -1 },
    ]) {
      expect(() =>
        projectRadonComplexity(
          input({
            reports: [
              { path: 'src/a.py', status: 'measured', observations: [bad] },
              { path: 'src/b.py', status: 'measured', observations: [] },
            ],
          }),
        ),
      ).toThrow();
    }
  });

  it('rejects unreviewed paths and incomplete or duplicate reports', () => {
    expect(() =>
      projectRadonComplexity(
        input({
          reports: [
            { path: 'src/private.py', status: 'measured', observations: [] },
            { path: 'src/b.py', status: 'measured', observations: [] },
          ],
        }),
      ),
    ).toThrow();
    expect(() =>
      projectRadonComplexity(
        input({ reports: [{ path: 'src/a.py', status: 'measured', observations: [] }] }),
      ),
    ).toThrow();
    expect(() =>
      projectRadonComplexity(
        input({
          reports: [
            { path: 'src/a.py', status: 'measured', observations: [] },
            { path: 'src/a.py', status: 'measured', observations: [] },
          ],
        }),
      ),
    ).toThrow();
  });

  it('requires a pinned version and valid explicit threshold', () => {
    expect(() => projectRadonComplexity(input({ radonVersion: 'latest' }))).toThrow();
    expect(() => projectRadonComplexity(input({ threshold: 1.5 }))).toThrow();
  });
});
