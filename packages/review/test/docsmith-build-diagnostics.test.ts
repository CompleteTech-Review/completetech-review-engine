import { describe, expect, it } from 'vitest';
import { evaluateDocSmithBuildDiagnostics } from '../src/docsmith-build-diagnostics.js';

const scope = { installationId: 7, repositoryId: 9, headSha: 'a'.repeat(40) };
const findings = [
  {
    id: 'api-doc',
    evidenceLevel: 'model_inferred' as const,
    document: 'docs/api/index.rst',
    line: 12,
    column: 4,
  },
  {
    id: 'guide-doc',
    evidenceLevel: 'static_tool' as const,
    document: 'guides/api/index.rst',
    line: 12,
    column: 4,
  },
];
const diagnostic = {
  tool: 'sphinx-build' as const,
  document: 'docs/api/index.rst',
  line: 12,
  column: 4,
  code: 'xref.missing',
};
const input = {
  scope,
  reviewedScope: scope,
  buildId: 'run-123',
  collection: 'complete' as const,
  findings,
  diagnostics: [diagnostic],
};

describe('DocSmith build diagnostics', () => {
  it('matches the full repository path so identical filenames in different roots stay distinct', () => {
    const result = evaluateDocSmithBuildDiagnostics({
      ...input,
      diagnostics: [
        diagnostic,
        { ...diagnostic, document: 'guides/api/index.rst', tool: 'typedoc-build' },
      ],
    });
    expect(result.cards.map(({ evidenceLevel }) => evidenceLevel)).toEqual([
      'model_inferred',
      'static_tool',
    ]);
    expect(result.cards.map(({ ciEvidence }) => ciEvidence)).toEqual([
      'Matching CI evidence available.',
      'Matching CI evidence available.',
    ]);
  });

  it('rejects diagnostics from a stale build head', () => {
    expect(() =>
      evaluateDocSmithBuildDiagnostics({
        ...input,
        reviewedScope: { ...scope, headSha: 'b'.repeat(40) },
      }),
    ).toThrow(/scope mismatch/);
  });

  it('accepts mixed tools and deduplicates identical diagnostics without promoting evidence', () => {
    const result = evaluateDocSmithBuildDiagnostics({
      ...input,
      diagnostics: [diagnostic, diagnostic, { ...diagnostic, tool: 'typedoc-build' }],
    });
    expect(result.cards[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.cards[0]?.ciEvidence).toBe('Matching CI evidence available.');
  });

  it('preserves unmatched diagnostics as scoped static evidence without linking them', () => {
    const unmatched = { ...diagnostic, document: 'docs/other/index.rst', line: 99 };
    const result = evaluateDocSmithBuildDiagnostics({ ...input, diagnostics: [unmatched] });
    expect(result.cards[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.cards[0]?.ciEvidence).toBe('No matching CI evidence for this finding.');
    expect(result.unmatchedDiagnostics).toEqual([unmatched]);
  });

  it('distinguishes failed collection from a complete clean build', () => {
    const failed = evaluateDocSmithBuildDiagnostics({ ...input, collection: 'failed' });
    expect(failed.summary).toBe('CI evidence availability is unknown.');
    expect(failed.cards.every(({ ciEvidence }) => ciEvidence.includes('unknown'))).toBe(true);

    const clean = evaluateDocSmithBuildDiagnostics({ ...input, diagnostics: [] });
    expect(clean.summary).toBe('No CI evidence available.');
    expect(clean.cards.every(({ ciEvidence }) => ciEvidence.includes('No CI evidence'))).toBe(true);
  });
});
