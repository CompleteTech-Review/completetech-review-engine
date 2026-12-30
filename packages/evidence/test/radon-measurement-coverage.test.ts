import { describe, expect, it } from 'vitest';
import {
  projectRadonMeasurementCoverage,
  type RadonMeasurementCoverageInput,
} from '../src/radon-measurement-coverage.js';

const span = (line: number) => ({ line, column: 4, endLine: line + 3, endColumn: 1 });
const fn = (path: string, qualifiedName: string, status: 'retained' | 'removed' = 'retained') => ({
  path,
  qualifiedName,
  status,
  ...span(2),
});
const observation = (name: string, complexity: number, line = 10) => ({
  name,
  ...span(line),
  complexity,
});
const input = (
  overrides: Partial<RadonMeasurementCoverageInput> = {},
): RadonMeasurementCoverageInput => ({
  expectedRadonVersion: '6.0.1',
  radonVersion: '6.0.1',
  threshold: 5,
  inventory: [
    fn('src/a.py', 'module.outer'),
    fn('src/a.py', 'module.outer.inner'),
    fn('src/a.py', 'module.First.run'),
    fn('src/a.py', 'module.Second.run'),
  ],
  reports: [
    {
      path: 'src/a.py',
      status: 'measured',
      observations: [
        observation('module.outer', 9),
        observation('module.outer.inner', 3),
        observation('module.First.run', 7),
        observation('module.Second.run', 4),
      ],
    },
  ],
  ...overrides,
});

describe('Radon measurement coverage', () => {
  it('matches qualified nested and same-name method identities despite shifted spans', () => {
    const result = projectRadonMeasurementCoverage(input());
    expect(result.functions).toMatchObject([
      {
        qualifiedName: 'module.First.run',
        status: 'measured',
        expectedSource: { path: 'src/a.py', line: 2 },
        observedSource: { path: 'src/a.py', line: 10, endLine: 13 },
        complexity: 7,
      },
      { qualifiedName: 'module.outer', status: 'measured', complexity: 9 },
      { qualifiedName: 'module.outer.inner', status: 'below_threshold' },
      { qualifiedName: 'module.Second.run', status: 'below_threshold', complexity: 4 },
    ]);
  });

  it('distinguishes missing observations, removed functions and parse failures', () => {
    const result = projectRadonMeasurementCoverage(
      input({
        inventory: [
          fn('src/a.py', 'module.Service.run'),
          fn('src/a.py', 'module.gone', 'removed'),
          fn('src/b.py', 'module.unavailable'),
        ],
        reports: [
          { path: 'src/a.py', status: 'measured', observations: [] },
          { path: 'src/b.py', status: 'parsing_error', error: 'invalid syntax' },
        ],
      }),
    );
    expect(result.functions).toMatchObject([
      { qualifiedName: 'module.gone', status: 'removed', observedSource: null },
      {
        qualifiedName: 'module.Service.run',
        status: 'absent_measurement',
        observedSource: null,
      },
      { qualifiedName: 'module.unavailable', status: 'parsing_error', error: 'invalid syntax' },
    ]);
  });

  it('rejects duplicate observations and ambiguous inventory identities', () => {
    expect(() =>
      projectRadonMeasurementCoverage(
        input({
          reports: [
            {
              path: 'src/a.py',
              status: 'measured',
              observations: [observation('module.outer', 3), observation('module.outer', 4, 20)],
            },
          ],
        }),
      ),
    ).toThrow();
    expect(() =>
      projectRadonMeasurementCoverage(
        input({ inventory: [fn('src/a.py', 'module.outer'), fn('src/a.py', 'module.outer')] }),
      ),
    ).toThrow();
  });

  it('rejects pinned Radon version drift', () => {
    expect(() => projectRadonMeasurementCoverage(input({ radonVersion: '6.0.2' }))).toThrow();
  });

  it('returns a clean result when every retained function is measured below threshold', () => {
    const result = projectRadonMeasurementCoverage(
      input({
        inventory: [fn('src/a.py', 'module.clean')],
        reports: [
          { path: 'src/a.py', status: 'measured', observations: [observation('module.clean', 5)] },
        ],
      }),
    );
    expect(result.functions).toMatchObject([
      { qualifiedName: 'module.clean', status: 'below_threshold' },
    ]);
  });
});
