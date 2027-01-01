import { describe, expect, it } from 'vitest';
import {
  compareFrameworkLintSeverityDrift,
  type FrameworkLintEffectiveFile,
} from '../src/framework-lint-severity-drift.js';

const selection = {
  selection: {
    snapshot: { baseRepositoryId: '42', headRepositoryId: '43' },
    repositoryConfigRef: 'repo-v1',
    platformConfigRef: 'platform-v1',
  },
  inventory: [
    {
      source: 'platform' as const,
      configurationRef: 'platform-v1',
      ruleIds: ['react/hooks', 'react/no-unknown-property'],
    },
    { source: 'repository' as const, configurationRef: 'repo-v1', ruleIds: ['repo/rule'] },
  ],
  execution: { source: 'platform' as const, configurationRef: 'platform-v1' },
};
const file = (
  rules: Record<string, unknown>,
  overrides: Partial<FrameworkLintEffectiveFile> = {},
): FrameworkLintEffectiveFile => ({
  path: 'src/view.tsx',
  toolVersion: '9.8.0',
  pluginVersions: { react: '7.37.0' },
  rules,
  ...overrides,
});
const compare = (base: FrameworkLintEffectiveFile[], head: FrameworkLintEffectiveFile[]) =>
  compareFrameworkLintSeverityDrift({ ...selection, base, head });

describe('framework lint severity drift', () => {
  it('finds per-file error to warning changes across numeric and textual ESLint levels', () => {
    const result = compare(
      [
        file({
          'react/hooks': ['error', { allow: [] }],
          'react/no-unknown-property': 2,
          'other/rule': 2,
        }),
      ],
      [
        file({
          'react/hooks': [1, { allow: [] }],
          'react/no-unknown-property': 'warn',
          'other/rule': 2,
        }),
      ],
    );
    expect(result).toMatchObject({
      status: 'compared',
      evidenceLevel: 'static_tool',
      files: [
        {
          path: 'src/view.tsx',
          findings: [
            {
              ruleId: 'react/hooks',
              outcome: 'severity_downgrade',
              baseLevel: 'error',
              headLevel: 'warning',
              evidenceLevel: 'static_tool',
            },
            {
              ruleId: 'react/no-unknown-property',
              outcome: 'severity_downgrade',
              baseLevel: 'error',
              headLevel: 'warning',
            },
          ],
        },
      ],
    });
  });

  it('keeps disabled and missing rules separate and honors file-specific overrides', () => {
    const result = compare(
      [
        file({ 'react/hooks': 2, 'react/no-unknown-property': 2 }),
        file({ 'react/hooks': 'error', 'react/no-unknown-property': 2 }, { path: 'src/other.tsx' }),
      ],
      [
        file({ 'react/hooks': 'off' }),
        file({ 'react/hooks': 1, 'react/no-unknown-property': 0 }, { path: 'src/other.tsx' }),
      ],
    );
    expect(result).toMatchObject({
      status: 'compared',
      files: [
        {
          path: 'src/other.tsx',
          findings: [{ outcome: 'severity_downgrade' }, { outcome: 'disabled' }],
        },
        { path: 'src/view.tsx', findings: [{ outcome: 'disabled' }, { outcome: 'missing' }] },
      ],
    });
  });

  it('does not compare differing tool or plugin versions', () => {
    expect(
      compare(
        [file({ 'react/hooks': 2 })],
        [file({ 'react/hooks': 1 }, { toolVersion: '10.0.0' })],
      ),
    ).toMatchObject({ status: 'unavailable', reason: 'tool_version_mismatch', files: [] });
    expect(
      compare(
        [file({ 'react/hooks': 2 })],
        [file({ 'react/hooks': 1 }, { pluginVersions: { react: '8.0.0' } })],
      ),
    ).toMatchObject({ status: 'unavailable', reason: 'plugin_versions_mismatch' });
  });

  it('refuses unavailable provenance, duplicate paths and mismatched file sets', () => {
    expect(
      compare(
        [file({ 'react/hooks': 2 })],
        [file({ 'react/hooks': 1 }, { path: 'src/other.tsx' })],
      ),
    ).toMatchObject({ status: 'unavailable', reason: 'file_set_mismatch' });
    expect(
      compare(
        [file({ 'react/hooks': 2 }), file({ 'react/hooks': 2 })],
        [file({ 'react/hooks': 1 }), file({ 'react/hooks': 1 })],
      ),
    ).toMatchObject({ status: 'unavailable', reason: 'duplicate_file' });
    expect(
      compareFrameworkLintSeverityDrift({
        ...selection,
        execution: { source: 'repository' },
        base: [file({})],
        head: [file({})],
      }),
    ).toMatchObject({ status: 'unavailable', reason: 'rule_selection_unavailable' });
  });

  it('uses platform selected rules for a fork and rejects malformed bounded maps', () => {
    const result = compare(
      [file({ 'react/hooks': 2, 'repo/rule': 2 })],
      [file({ 'react/hooks': 1, 'repo/rule': 1 })],
    );
    expect(result).toMatchObject({
      status: 'compared',
      files: [
        {
          findings: [
            { ruleId: 'react/hooks', outcome: 'severity_downgrade' },
            { ruleId: 'react/no-unknown-property', outcome: 'missing' },
          ],
        },
      ],
    });
    expect(
      compare([file({ 'react/hooks': 'sometimes' })], [file({ 'react/hooks': 1 })]),
    ).toMatchObject({ status: 'unavailable', reason: 'invalid_input' });
  });
});
