import { describe, expect, it } from 'vitest';
import { projectFrameworkLintEvidence } from '../src/framework-lint-evidence.js';
import { TOOL_JSON_MAX_BYTES } from '../src/json-normalizer.js';

const provenance = { toolName: 'eslint', toolVersion: '10.0', tier: 0 as const };
const changes = [{ path: 'src/a.tsx', lines: [{ start: 3, end: 3 }] }];
const options = { origin: 'executed' as const, ruleIds: ['react/hooks', '@scope/plugin/hooks'] };
const message = (ruleId: string | null, line: number, fatal = false) => ({
  ruleId,
  line,
  severity: 2,
  message: 'synthetic diagnostic',
  ...(fatal ? { fatal: true } : {}),
});
const file = (filePath: string, messages: ReturnType<typeof message>[]) => ({
  filePath,
  messages,
  errorCount: messages.length,
  warningCount: 0,
  fatalErrorCount: messages.filter((m) => m.fatal).length,
});
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const project = (value: unknown) =>
  projectFrameworkLintEvidence(bytes(value), provenance, changes, options);

describe('framework lint projection', () => {
  it('selects exact configured rules across files and preserves line classifications', () => {
    const result = project([
      file('src/a.tsx', [
        message('react/hooks', 3),
        message('other/hooks', 3),
        message('no-unused-vars', 3),
        message('@scope/plugin/hooks', 7),
      ]),
      file('src/b.tsx', [message('react/hooks', 1)]),
    ]);
    expect(result).toMatchObject({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 0,
      parseErrors: [],
    });
    expect(result.diagnostics.map(({ name, change }) => [name, change])).toEqual([
      ['react/hooks', 'changed_line'],
      ['@scope/plugin/hooks', 'changed_file'],
      ['react/hooks', 'unchanged_file'],
    ]);
    expect(Object.isFrozen(result.diagnostics)).toBe(true);
  });
  it('matches a literal eslint rule ID but skips warnings with no rule ID', () => {
    const report = [
      {
        filePath: 'src/a.tsx',
        messages: [
          { ...message(null, 1), severity: 1 },
          { ...message('eslint', 3), severity: 1 },
        ],
        errorCount: 0,
        warningCount: 2,
      },
    ];
    const result = projectFrameworkLintEvidence(bytes(report), provenance, changes, {
      ...options,
      ruleIds: ['eslint'],
    });
    expect(result.diagnostics.map((item) => item.startLine)).toEqual([3]);
  });
  it('keeps parse errors visible even without selected rules and does not claim success for clean output', () => {
    const result = project([file('src/a.tsx', [message(null, 3, true), message('other/rule', 1)])]);
    expect(result.diagnostics).toEqual([]);
    expect(result.parseErrors).toHaveLength(1);
    expect(result.parseErrors[0]).toMatchObject({ status: 'error', change: 'changed_line' });
    expect(project([file('src/a.tsx', [])])).toMatchObject({
      diagnostics: [],
      parseErrors: [],
      reportedSuccess: null,
    });
  });
  it.each(['caller_claimed', 'model_inferred'] as const)(
    'does not elevate %s reports',
    (origin) => {
      const result = projectFrameworkLintEvidence(
        bytes([file('src/a.tsx', [message('react/hooks', 3)])]),
        provenance,
        changes,
        { ...options, origin },
      );
      expect(result).toMatchObject({ source: 'model', evidenceLevel: 'model_inferred', origin });
    },
  );
  it('rejects wrong tool, tier and invalid origin', () => {
    for (const bad of [
      { ...provenance, toolName: 'other' },
      { ...provenance, tier: 1 as const },
      { ...provenance, toolVersion: '' },
    ])
      expect(() => projectFrameworkLintEvidence(bytes([]), bad, changes, options)).toThrow(
        'invalid_provenance',
      );
    expect(() =>
      projectFrameworkLintEvidence(bytes([]), provenance, changes, {
        ...options,
        origin: 'forged' as never,
      }),
    ).toThrow('invalid_provenance');
  });
  it('rejects bad configuration and validates the entire report before filtering', () => {
    for (const ruleIds of [
      [],
      [''],
      ['react/hooks', 'react/hooks'],
      ['x\n'],
      Array(2001).fill('x'),
    ])
      expect(() =>
        projectFrameworkLintEvidence(bytes([]), provenance, changes, { ...options, ruleIds }),
      ).toThrow();
    expect(() =>
      project([{ ...file('src/a.tsx', [message('other/rule', 3)]), errorCount: 0 }]),
    ).toThrow('invalid_json');
    expect(() =>
      projectFrameworkLintEvidence(
        new Uint8Array(TOOL_JSON_MAX_BYTES + 1),
        provenance,
        changes,
        options,
      ),
    ).toThrow('size_limit');
    expect(() =>
      projectFrameworkLintEvidence(
        Buffer.from('{"secret":"private",}'),
        provenance,
        changes,
        options,
      ),
    ).toThrow('invalid_input');
  });
});
