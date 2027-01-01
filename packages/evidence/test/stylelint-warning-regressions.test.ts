import { describe, expect, it } from 'vitest';
import { mapStylelintChangeEvidence as map } from '../src/stylelint-warning-regressions.js';

type Inputs = {
  baseExecution?: Parameters<typeof map>[0];
  headExecution?: Parameters<typeof map>[1];
  baseInventory?: Parameters<typeof map>[2];
  headInventory?: Parameters<typeof map>[3];
  correspondence?: Parameters<typeof map>[4];
  changedFiles?: Parameters<typeof map>[5];
  baseReport?: Parameters<typeof map>[6];
  headReport?: Parameters<typeof map>[7];
};
const run = (overrides: Inputs = {}) =>
  map(
    overrides.baseExecution ?? execution,
    overrides.headExecution ?? execution,
    overrides.baseInventory ?? inventory(['src/old.css']),
    overrides.headInventory ?? inventory(['src/new.css']),
    overrides.correspondence ?? [
      {
        basePath: 'src/old.css',
        headPath: 'src/new.css',
        lines: [{ baseStart: 1, headStart: 1, length: 100 }],
      },
    ],
    overrides.changedFiles ?? [{ path: 'src/new.css', lines: [{ start: 12, end: 12 }] }],
    overrides.baseReport ?? report([warning('color-no-hex', 'src/old.css', 10)]),
    overrides.headReport ?? report([warning('color-no-hex', 'src/new.css', 10)]),
  );

const execution = {
  status: 'executed' as const,
  tier: 0 as const,
  tool: 'stylelint' as const,
  toolVersion: '16.14.1',
  configHash: 'sha256:abc',
};
const inventory = (files: string[]) => ({ complete: true, files });
const warning = (rule: string, path: string, line: number, column = 1) => ({
  rule,
  location: { path, line, column },
});
const report = (
  warnings: ReturnType<typeof warning>[],
  status: 'complete' | 'incomplete' | 'parse_failure' = 'complete',
) => ({ status, warnings });

describe('mapStylelintChangeEvidence', () => {
  it('matches a renamed stylesheet and line-shifted warnings through caller correspondence', () => {
    const result = run({
      correspondence: [
        {
          basePath: 'src/old.css',
          headPath: 'src/new.css',
          lines: [{ baseStart: 1, headStart: 6, length: 100 }],
        },
      ],
      baseReport: report([warning('color-no-hex', 'src/old.css', 10)]),
      headReport: report([warning('color-no-hex', 'src/new.css', 15)]),
    });
    expect(result.added).toEqual([]);
    expect(result.persistent).toHaveLength(1);
    expect(result.persistent[0]?.base.location.path).toBe('src/old.css');
    expect(result.persistent[0]?.head.location.line).toBe(15);
  });

  it('retains duplicate counts and reports one of two identical warnings as added', () => {
    const result = run({
      baseReport: report([
        warning('color-no-hex', 'src/old.css', 10),
        warning('color-no-hex', 'src/old.css', 10),
      ]),
      headReport: report([warning('color-no-hex', 'src/new.css', 10)]),
    });
    expect(result.persistent).toHaveLength(1);
    expect(result.added).toHaveLength(0);
    expect(result.removed).toHaveLength(1);
  });

  it('reports a new rule with head-side change classification', () => {
    const result = run({
      headReport: report([
        warning('color-no-hex', 'src/new.css', 10),
        warning('selector-class-pattern', 'src/new.css', 12),
      ]),
    });
    expect(result.added).toMatchObject([
      { rule: 'selector-class-pattern', change: 'changed_line' },
    ]);
  });

  it('keeps coverage unknown for unmapped and incomplete files', () => {
    const result = run({
      baseInventory: inventory(['src/old.css', 'src/unmapped.css']),
      baseReport: report([
        warning('color-no-hex', 'src/old.css', 10),
        warning('color-no-hex', 'src/unmapped.css', 3),
      ]),
      headInventory: { complete: false, files: ['src/new.css'] },
    });
    expect(result.coverage).toBe('unknown');
    expect(result.removed).toEqual([]);
    expect(result.unknown).toHaveLength(1);
  });

  it('does not declare fixes when parsing failed', () => {
    const result = run({
      baseReport: report([warning('color-no-hex', 'src/old.css', 10)]),
      headReport: report([], 'parse_failure'),
    });
    expect(result.status).toBe('parse_failure');
    expect(result.removed).toEqual([]);
    expect(result.coverage).toBe('unknown');
  });

  it('keeps warnings outside supplied line correspondence unknown', () => {
    const result = run({
      headReport: report([warning('selector-class-pattern', 'src/new.css', 101)]),
    });
    expect(result.added).toEqual([]);
    expect(result.unknown).toHaveLength(1);
    expect(result.coverage).toBe('unknown');
  });

  it('rejects mismatched tool or configuration pins', () => {
    expect(() => run({ headExecution: { ...execution, toolVersion: '16.15.0' } })).toThrow(
      'invalid normalized input',
    );
    expect(() => run({ headExecution: { ...execution, configHash: 'sha256:different' } })).toThrow(
      'invalid normalized input',
    );
  });
});
