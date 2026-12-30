import { describe, expect, it } from 'vitest';
import { evaluateFrontendTscDiagnostics } from '../src/frontend-tsc-diagnostics.js';
import { NormalizationError } from '../src/sarif.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const diagnostic = {
  code: 2304,
  category: 'error' as const,
  path: 'src/shared.ts',
  span: { startLine: 7, startColumn: 3, endLine: 7, endColumn: 10 },
};
const project = (id: string, changes: Record<string, unknown> = {}) => ({
  ...scope,
  id,
  status: 'succeeded' as const,
  pinnedVersion: '5.9.3',
  executedVersion: '5.9.3',
  configPath: 'tsconfig.json',
  diagnostics: [diagnostic],
  ...changes,
});
const findings = [
  { id: 'one', evidenceLevel: 'model_inferred' as const },
  { id: 'two', evidenceLevel: 'static_tool' as const },
  { id: 'strong', evidenceLevel: 'runtime_verified' as const },
];
const evaluate = (overrides: Record<string, unknown> = {}) =>
  evaluateFrontendTscDiagnostics({
    scope,
    complete: true,
    otherCiEvidencePresent: false,
    projects: [project('web'), project('admin')],
    findings,
    links: [
      { findingId: 'one', projectId: 'web', diagnosticIndex: 0, verified: true as const },
      { findingId: 'two', projectId: 'admin', diagnosticIndex: 0, verified: true as const },
    ],
    ...overrides,
  });

describe('FrontendForge TypeScript diagnostics projection', () => {
  it('binds identical file and line diagnostics to different projects and preserves stronger evidence', () => {
    const result = evaluate();
    expect(result.findings.map((finding) => finding.evidenceLevel)).toEqual([
      'static_tool',
      'static_tool',
      'runtime_verified',
    ]);
    expect(result.card).toBe('TypeScript diagnostics available.');
    expect(result.summary).toBe(result.card);
  });

  it('rejects stale heads, wrong repositories, conflicting pins and unverified or stale links', () => {
    for (const change of [{ headSha: 'b'.repeat(40) }, { repositoryId: 9 }])
      expect(() => evaluate({ projects: [project('web', change)] })).toThrow(NormalizationError);
    expect(() => evaluate({ projects: [project('web', { executedVersion: '5.8.4' })] })).toThrow();
    for (const link of [
      { findingId: 'one', projectId: 'missing', diagnosticIndex: 0, verified: true },
      { findingId: 'one', projectId: 'web', diagnosticIndex: 2, verified: true },
      { findingId: 'one', projectId: 'web', diagnosticIndex: 0, verified: false },
    ])
      expect(() => evaluate({ links: [link] })).toThrow();
  });

  it('allows project wide diagnostics without a source span and omits excerpts', () => {
    const wide = { code: 18003, category: 'error' as const };
    expect(evaluate({ projects: [project('web', { diagnostics: [wide] })], links: [] }).card).toBe(
      'TypeScript diagnostics available.',
    );
    expect(JSON.stringify(evaluate())).not.toContain('source excerpt');
  });

  it('distinguishes an empty successful compilation from missing output, failed setup and partial results', () => {
    const empty = evaluate({ projects: [project('web', { diagnostics: [] })], links: [] });
    expect(empty.card).toBe('TypeScript compilation succeeded with no diagnostics.');
    expect(
      evaluate({ projects: [project('web', { status: 'missing', diagnostics: [] })], links: [] })
        .card,
    ).toBe('TypeScript diagnostics unavailable: compiler output missing.');
    expect(
      evaluate({ projects: [project('web', { status: 'failed', diagnostics: [] })], links: [] })
        .card,
    ).toBe('TypeScript diagnostics unavailable: compiler setup failed.');
    expect(evaluate({ projects: [project('web', { status: 'partial' })], links: [] }).card).toBe(
      'TypeScript diagnostics availability is incomplete.',
    );
  });

  it('rejects malformed bounded snapshots and keeps unlinked errors from changing findings', () => {
    expect(() => evaluate({ complete: false })).toThrow();
    expect(() =>
      evaluate({ projects: Array.from({ length: 101 }, (_, index) => project(`p${index}`)) }),
    ).toThrow();
    const unlinked = evaluate({ links: [] });
    expect(unlinked.findings).toEqual(findings);
  });

  it('states when no CI evidence exists and accounts for other evidence', () => {
    expect(evaluate({ projects: [], findings: [], links: [] }).summary).toBe(
      'No CI evidence available.',
    );
    const other = evaluate({ projects: [], findings: [], links: [], otherCiEvidencePresent: true });
    expect(other.card).toBe('CI evidence available.');
    expect(other.summary).toBe(other.card);
  });
});
