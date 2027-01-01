import { describe, expect, it } from 'vitest';
import { compareEslintCleanCodeDelta } from '../src/eslint-clean-code-delta.js';
import { mapExecutedEslintAriaEvidence } from '../src/eslint-aria-mapping.js';

const provenance = { toolName: 'eslint', toolVersion: '10.15.0', tier: 0 as const };
const beforeRoot = '/agent/base';
const afterRoot = '/agent/head';
const sameRepositoryFork = { baseRepositoryId: '42', headRepositoryId: '43' };
const platformConfig = {
  snapshot: sameRepositoryFork,
  repositoryConfigRef: 'fork-controlled-config',
  platformConfigRef: 'platform-eslint-v1',
};
const changedFiles = [
  { path: 'src/page.tsx', lines: [{ start: 11, end: 14 }] },
  { path: 'src/broken.tsx', lines: [{ start: 1, end: 8 }] },
];
const mappings = {
  version: 'accessfirst-review-1',
  rules: [
    {
      tool: 'eslint',
      toolVersion: provenance.toolVersion,
      rule: 'jsx-a11y/alt-text',
      findingType: 'semantics' as const,
      wcag: ['1.1.1'],
    },
  ],
};

const eslintFile = (root: string, path: string, messages: readonly Record<string, unknown>[]) => ({
  filePath: `${root}/${path}`,
  messages,
  errorCount: messages.filter((message) => message.severity === 2).length,
  warningCount: messages.filter((message) => message.severity === 1).length,
  ...(messages.some((message) => message.fatal === true) ? { fatalErrorCount: 1 } : {}),
});
const diagnostic = (ruleId: string, line: number) => ({
  ruleId,
  severity: 2,
  message: `Synthetic ${ruleId}`,
  line,
  column: 1,
});
const beforeReport = Buffer.from(
  JSON.stringify([
    eslintFile(beforeRoot, 'src/page.tsx', [diagnostic('no-debugger', 10)]),
    eslintFile(beforeRoot, 'src/broken.tsx', []),
  ]),
);
const afterReport = Buffer.from(
  JSON.stringify([
    eslintFile(afterRoot, 'src/page.tsx', [
      diagnostic('no-debugger', 11),
      diagnostic('jsx-a11y/alt-text', 12),
      diagnostic('jsx-a11y/unmapped-rule', 13),
      { ruleId: 'jsx-a11y/alt-text', severity: 2, message: 'No source location' },
    ]),
    eslintFile(afterRoot, 'src/broken.tsx', [
      {
        ruleId: null,
        severity: 2,
        message: 'Synthetic parser failure',
        fatal: true,
        line: 1,
        column: 1,
      },
      diagnostic('jsx-a11y/alt-text', 5),
    ]),
  ]),
);

// These labels are authored independently from either normalizer's output.
const labelledHeadDiagnostics = [
  { ruleId: 'no-debugger', path: 'src/page.tsx', line: 11 },
  { ruleId: 'jsx-a11y/alt-text', path: 'src/page.tsx', line: 12 },
  { ruleId: 'jsx-a11y/unmapped-rule', path: 'src/page.tsx', line: 13 },
  { ruleId: 'jsx-a11y/alt-text', path: 'src/broken.tsx', line: 5 },
];

describe('ESLint CleanCode delta and AccessFirst mapping parity', () => {
  it('preserves independently labelled located head diagnostics across relocated fork checkouts', () => {
    const delta = compareEslintCleanCodeDelta({
      beforeConfiguration: platformConfig,
      afterConfiguration: platformConfig,
      before: { report: beforeReport, provenance, repositoryRoot: beforeRoot },
      after: { report: afterReport, provenance, repositoryRoot: afterRoot },
      changedFiles,
      lineCorrespondence: [
        { path: 'src/page.tsx', beforeLine: 10, afterLine: 11 },
        { path: 'src/page.tsx', beforeLine: 12, afterLine: 12 },
        { path: 'src/page.tsx', beforeLine: 13, afterLine: 13 },
        { path: 'src/broken.tsx', beforeLine: 5, afterLine: 5 },
      ],
    });
    const accessFirst = mapExecutedEslintAriaEvidence({
      provenance,
      repositoryRoot: afterRoot,
      changedFiles,
      mappings,
      report: afterReport,
    });
    if (delta.status !== 'compared') throw new Error('Expected a CleanCode comparison');

    expect(delta).toMatchObject({
      status: 'compared',
      configuration: { source: 'platform', configurationRef: 'platform-eslint-v1' },
      existing: [
        { ruleId: 'no-debugger', path: 'src/page.tsx', startLine: 11, change: 'changed_line' },
      ],
      newlyObserved: [
        {
          ruleId: 'jsx-a11y/alt-text',
          path: 'src/page.tsx',
          startLine: 12,
          change: 'changed_line',
        },
        {
          ruleId: 'jsx-a11y/unmapped-rule',
          path: 'src/page.tsx',
          startLine: 13,
          change: 'changed_line',
        },
        {
          ruleId: 'jsx-a11y/alt-text',
          path: 'src/broken.tsx',
          startLine: 5,
          change: 'changed_line',
        },
      ],
      uncertain: [
        { side: 'after', reason: 'unmapped_location', result: { ruleId: 'jsx-a11y/alt-text' } },
        { side: 'after', reason: 'parse_error', result: { path: 'src/broken.tsx' } },
      ],
    });
    expect(accessFirst).toMatchObject({
      status: 'incomplete',
      reason: 'unlocatable_results',
      mappingVersion: 'accessfirst-review-1',
      unlocatableResults: 2,
      diagnostics: [
        {
          rule: 'no-debugger',
          location: { path: 'src/page.tsx', line: 11 },
          mapping: 'unmapped',
          wcag: [],
        },
        {
          rule: 'jsx-a11y/alt-text',
          location: { path: 'src/page.tsx', line: 12 },
          mapping: 'mapped',
          wcag: ['1.1.1'],
        },
        {
          rule: 'jsx-a11y/unmapped-rule',
          location: { path: 'src/page.tsx', line: 13 },
          mapping: 'unmapped',
          wcag: [],
        },
        {
          rule: 'jsx-a11y/alt-text',
          location: { path: 'src/broken.tsx', line: 5 },
          mapping: 'mapped',
          wcag: ['1.1.1'],
        },
      ],
    });

    const deltaDiagnostics = [...delta.existing, ...delta.newlyObserved].map(
      ({ ruleId, path, startLine }) => ({ ruleId, path, line: startLine }),
    );
    const mappedHeadDiagnostics = accessFirst.diagnostics.map(({ rule, location }) => ({
      ruleId: rule,
      path: location.path,
      line: location.line,
    }));
    expect(deltaDiagnostics).toEqual(labelledHeadDiagnostics);
    expect(mappedHeadDiagnostics).toEqual(labelledHeadDiagnostics);
  });

  it('does not turn an unknown location or a parser failure into a clean result', () => {
    const delta = compareEslintCleanCodeDelta({
      beforeConfiguration: platformConfig,
      afterConfiguration: platformConfig,
      before: { report: beforeReport, provenance, repositoryRoot: beforeRoot },
      after: { report: afterReport, provenance, repositoryRoot: afterRoot },
      changedFiles,
      lineCorrespondence: [
        { path: 'src/page.tsx', beforeLine: 10, afterLine: 11 },
        { path: 'src/page.tsx', beforeLine: 12, afterLine: 12 },
        { path: 'src/page.tsx', beforeLine: 13, afterLine: 13 },
        { path: 'src/broken.tsx', beforeLine: 5, afterLine: 5 },
      ],
    });
    const accessFirst = mapExecutedEslintAriaEvidence({
      provenance,
      repositoryRoot: afterRoot,
      changedFiles,
      mappings,
      report: afterReport,
    });

    expect(delta.status).toBe('compared');
    if (delta.status !== 'compared') return;
    expect(delta.uncertain).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ side: 'after', reason: 'parse_error' }),
        expect.objectContaining({ side: 'after', reason: 'unmapped_location' }),
      ]),
    );
    expect(accessFirst.status).toBe('incomplete');
    if (accessFirst.status !== 'incomplete') return;
    expect(accessFirst.reason).toBe('unlocatable_results');
    expect(accessFirst.unlocatableResults).toBe(2);
  });
});
