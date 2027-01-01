import { describe, expect, it } from 'vitest';
import {
  evaluateStylelintFileCoverage as evaluate,
  type StylelintFileCoverageInput,
  type StylelintFileObservation,
} from '../src/stylelint-file-coverage.js';

const pin = {
  runId: 'run-17',
  tool: 'stylelint' as const,
  toolVersion: '16.14.1',
  tier: 0 as const,
};
const observation = (
  path: string,
  status: StylelintFileObservation['status'],
  warningCount?: number,
  overrides: Partial<StylelintFileObservation> = {},
): StylelintFileObservation => ({
  ...pin,
  path,
  status,
  ...(warningCount === undefined ? {} : { warningCount }),
  ...overrides,
});
const input = (
  overrides: Partial<StylelintFileCoverageInput> = {},
): StylelintFileCoverageInput => ({
  pin,
  files: ['src/a/theme.css', 'src/b/theme.css', 'src/c/theme.css', 'src/d/theme.css'],
  inventoryComplete: true,
  observations: [
    observation('src/a/theme.css', 'completed'),
    observation('src/b/theme.css', 'completed', 2),
    observation('src/c/theme.css', 'parse_failure'),
    observation('src/d/theme.css', 'skipped'),
  ],
  ...overrides,
});

describe('evaluateStylelintFileCoverage', () => {
  it('distinguishes clean, warning, parse failure, skip, and missing results by exact path', () => {
    const result = evaluate(
      input({
        files: [
          'src/b/theme.css',
          'src/a/theme.css',
          'src/e/theme.css',
          'src/d/theme.css',
          'src/c/theme.css',
        ],
      }),
    );
    expect(result.files).toEqual([
      { path: 'src/a/theme.css', state: 'clean' },
      { path: 'src/b/theme.css', state: 'warnings' },
      { path: 'src/c/theme.css', state: 'parse_failure' },
      { path: 'src/d/theme.css', state: 'skipped' },
      { path: 'src/e/theme.css', state: 'missing' },
    ]);
    expect(result.inventory).toBe('complete');
  });

  it('keeps incomplete inventories and mismatched pins unknown', () => {
    const incomplete = evaluate(input({ inventoryComplete: false }));
    expect(incomplete.inventory).toBe('unknown');
    expect(incomplete.files.every((file) => file.state === 'unknown')).toBe(true);

    const mismatch = evaluate(
      input({
        observations: [observation('src/a/theme.css', 'completed', 0, { runId: 'different-run' })],
      }),
    );
    expect(mismatch.inventory).toBe('unknown');
    expect(mismatch.files.every((file) => file.state === 'unknown')).toBe(true);
  });

  it('rejects duplicate inventory and observation rows', () => {
    expect(() => evaluate(input({ files: ['src/a.css', 'src/a.css'] }))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      evaluate(
        input({
          observations: [
            observation('src/a.css', 'completed'),
            observation('src/a.css', 'skipped'),
          ],
        }),
      ),
    ).toThrow('invalid normalized input');
  });

  it('rejects invalid pins, paths, statuses, counts, and oversized input', () => {
    expect(() => evaluate(input({ pin: { ...pin, runId: '../run' } } as never))).toThrow(
      'invalid normalized input',
    );
    expect(() => evaluate(input({ files: ['../secret.css'] }))).toThrow('invalid normalized input');
    expect(() =>
      evaluate(
        input({
          observations: [observation('a.css', 'completed', -1)],
        }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      evaluate(
        input({
          observations: [{ ...pin, path: 'a.css', status: 'skipped', warningCount: 1 } as never],
        }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      evaluate(input({ files: Array.from({ length: 1_001 }, (_, i) => `${i}.css`) })),
    ).toThrow('invalid normalized input');
  });

  it('sorts deterministically and excludes messages and CSS from output', () => {
    const raw = observation('src/b.css', 'completed', 1) as StylelintFileObservation & {
      message: string;
      css: string;
    };
    raw.message = 'private warning text';
    raw.css = '.secret { color: red }';
    const first = evaluate(input({ files: ['z.css', 'a.css'], observations: [raw] }));
    const second = evaluate(input({ files: ['a.css', 'z.css'], observations: [raw] }));
    expect(first).toEqual(second);
    expect(first.files).toEqual([
      { path: 'a.css', state: 'missing' },
      { path: 'z.css', state: 'missing' },
    ]);
    expect(JSON.stringify(first)).not.toContain('private warning text');
    expect(JSON.stringify(first)).not.toContain('.secret');
    expect(JSON.stringify(first)).not.toContain('render');
  });
});
