import { describe, expect, it } from 'vitest';
import {
  admitRadonNestedReport,
  type RadonNestedEntry,
  type RadonNestedReportInput,
} from '../src/radon-nested-report-admission.js';

const entry = (
  kind: RadonNestedEntry['kind'],
  name: string,
  complexity: number,
  entries?: RadonNestedEntry[],
): RadonNestedEntry => ({
  kind,
  name,
  line: 2,
  column: 0,
  endLine: 12,
  endColumn: 1,
  complexity,
  ...(entries ? { entries } : {}),
});
const input = (files: RadonNestedReportInput['files']): RadonNestedReportInput => ({
  radonVersion: '6.0.1',
  threshold: 5,
  reviewedFiles: ['src/a.py'],
  changedFiles: [{ path: 'src/a.py', lines: [{ start: 8, end: 8 }] }],
  files,
});

describe('nested Radon report admission', () => {
  it('traverses methods and closures, skips class aggregate scores, and projects changed lines', () => {
    const result = admitRadonNestedReport(
      input([
        {
          path: 'src/a.py',
          status: 'measured',
          entries: [
            entry('class', 'Box', 99, [entry('method', 'run', 8, [entry('closure', 'inner', 9)])]),
          ],
        },
      ]),
    );
    expect(result.violations.map(({ name, change }) => [name, change])).toEqual([
      ['Box.run', 'changed_line'],
      ['Box.run.inner', 'changed_line'],
    ]);
  });

  it('keeps equal method names in distinct classes and collapses exact duplicate representations', () => {
    const method = entry('method', 'run', 7);
    const result = admitRadonNestedReport(
      input([
        {
          path: 'src/a.py',
          status: 'measured',
          entries: [
            entry('class', 'One', 20, [method, method]),
            entry('class', 'Two', 20, [method]),
          ],
        },
      ]),
    );
    expect(result.violations.map(({ name }) => name)).toEqual(['One.run', 'Two.run']);
  });

  it('rejects conflicting duplicates, missing coordinates, and excessive nesting', () => {
    const conflicting = entry('function', 'f', 7);
    expect(() =>
      admitRadonNestedReport(
        input([
          {
            path: 'src/a.py',
            status: 'measured',
            entries: [conflicting, { ...conflicting, complexity: 8 }],
          },
        ]),
      ),
    ).toThrow();
    expect(() =>
      admitRadonNestedReport(
        input([
          {
            path: 'src/a.py',
            status: 'measured',
            entries: [{ ...conflicting, endLine: undefined } as unknown as RadonNestedEntry],
          },
        ]),
      ),
    ).toThrow();
    let nested: RadonNestedEntry = entry('closure', 'leaf', 1);
    for (let depth = 0; depth < 33; depth += 1) nested = entry('closure', `n${depth}`, 1, [nested]);
    expect(() =>
      admitRadonNestedReport(input([{ path: 'src/a.py', status: 'measured', entries: [nested] }])),
    ).toThrow();
  });

  it('preserves parse failures in the projected file inventory', () => {
    const result = admitRadonNestedReport({
      ...input([{ path: 'src/a.py', status: 'parsing_error', error: 'invalid syntax' }]),
    });
    expect(result).toMatchObject({
      measuredFiles: [],
      parsingErrors: [{ path: 'src/a.py', error: 'invalid syntax' }],
    });
  });
});
