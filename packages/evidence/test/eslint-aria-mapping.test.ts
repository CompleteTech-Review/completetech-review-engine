import { describe, expect, it } from 'vitest';
import { mapExecutedEslintAriaEvidence } from '../src/eslint-aria-mapping.js';

const provenance = { toolName: 'eslint', toolVersion: '10.15.0', tier: 0 as const };
const mappings = {
  version: 'accessfirst-review-1',
  rules: [
    {
      tool: 'eslint',
      toolVersion: '10.15.0',
      rule: 'jsx-a11y/alt-text',
      findingType: 'semantics' as const,
      wcag: ['1.1.1'],
    },
  ],
};
const changes = [{ path: 'src/page.tsx', lines: [{ start: 4, end: 8 }] }];
const report = (message: Record<string, unknown> = {}) => [
  {
    filePath: '/checkout/src/page.tsx',
    messages: [
      {
        ruleId: 'jsx-a11y/alt-text',
        severity: 2,
        message: 'Image needs text alternative',
        line: 5,
        column: 3,
        ...message,
      },
    ],
    errorCount: 1,
    warningCount: 0,
  },
];
const run = (value: unknown, config = mappings) =>
  mapExecutedEslintAriaEvidence({
    provenance,
    repositoryRoot: '/checkout',
    changedFiles: changes,
    mappings: config,
    report: Buffer.from(JSON.stringify(value)),
  });

describe('executed ESLint AccessFirst mapping', () => {
  it('normalizes absolute paths under the authenticated checkout root and maps located diagnostics', () => {
    expect(run(report())).toMatchObject({
      status: 'complete',
      mappingVersion: 'accessfirst-review-1',
      diagnostics: [
        {
          rule: 'jsx-a11y/alt-text',
          location: { path: 'src/page.tsx', line: 5 },
          mapping: 'mapped',
          wcag: ['1.1.1'],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
      tier: 0,
    });
  });

  it('keeps unmapped rules distinct and requires an exact tool version', () => {
    const unknown = report({ ruleId: 'jsx-a11y/unknown' });
    expect(run(unknown).diagnostics[0]).toMatchObject({ mapping: 'unmapped', wcag: [] });
    const otherVersion = {
      ...mappings,
      rules: mappings.rules.map((rule) => ({ ...rule, toolVersion: '10.14.0' })),
    };
    expect(run(report(), otherVersion).diagnostics[0]).toMatchObject({
      mapping: 'unmapped',
      wcag: [],
    });
  });

  it('returns incomplete coverage for malformed JSON without emitting mapped evidence', () => {
    const result = mapExecutedEslintAriaEvidence({
      provenance,
      repositoryRoot: '/checkout',
      changedFiles: changes,
      mappings,
      report: Buffer.from('{'),
    });
    expect(result).toMatchObject({
      status: 'incomplete',
      reason: 'invalid_input',
      diagnostics: [],
      evidenceLevel: 'static_tool',
      tier: 0,
    });
    expect(result).not.toHaveProperty('success');
  });

  it('keeps diagnostics without a source line visible as incomplete and does not map them', () => {
    const result = run(report({ line: undefined, column: undefined }));
    expect(result).toMatchObject({
      status: 'incomplete',
      reason: 'unlocatable_results',
      diagnostics: [],
      unlocatableResults: 1,
    });
  });

  it('returns incomplete coverage when located diagnostics exceed the mapper limit', () => {
    const tooMany = [
      {
        filePath: '/checkout/src/page.tsx',
        messages: Array.from({ length: 1001 }, () => ({
          ruleId: 'jsx-a11y/alt-text',
          severity: 2,
          message: 'Image needs text alternative',
          line: 5,
          column: 3,
        })),
        errorCount: 1001,
        warningCount: 0,
      },
    ];
    expect(run(tooMany)).toMatchObject({
      status: 'incomplete',
      reason: 'too_many_results',
      diagnostics: [],
      unlocatableResults: 0,
      evidenceLevel: 'static_tool',
      tier: 0,
    });
  });

  it('uses caller provenance and rejects non ESLint or non Tier 0 attestations', () => {
    const forged = report();
    Object.assign(forged[0]!, {
      tool: { name: 'eslint', version: '10.15.0' },
      provenance: { status: 'executed', tier: 0 },
      evidenceLevel: 'runtime_verified',
    });
    expect(run(forged).diagnostics[0]).toMatchObject({ evidenceLevel: 'static_tool' });
    expect(() =>
      mapExecutedEslintAriaEvidence({
        provenance: { ...provenance, tier: 1 },
        repositoryRoot: '/checkout',
        changedFiles: changes,
        mappings,
        report: Buffer.from(JSON.stringify(forged)),
      }),
    ).toThrow('Evidence normalization invalid_provenance');
  });
});
