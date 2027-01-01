import { describe, expect, it } from 'vitest';
import { evaluateSchemathesisCheckEvidence } from '../src/schemathesis-check-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const snapshot = {
  scope,
  runId: 'run-1',
  complete: true as const,
  findings: [finding],
  observations: [
    {
      evidenceId: 'report-1',
      caseIdentity: 'case-1',
      operation: 'POST /widgets',
      checkName: 'status_code_conformance',
      headSha: scope.headSha,
      outcome: 'failed' as const,
    },
  ],
  findingLinks: [
    {
      findingId: finding.id,
      headSha: scope.headSha,
      caseIdentity: 'case-1',
      operation: 'POST /widgets',
      checkName: 'status_code_conformance',
    },
  ],
};

describe('Schemathesis check evidence adapter', () => {
  it('correlates by case, operation, check and exact head, keeping two checks on one operation distinct', () => {
    const result = evaluateSchemathesisCheckEvidence({
      ...snapshot,
      observations: [
        ...snapshot.observations,
        {
          ...snapshot.observations[0]!,
          evidenceId: 'report-2',
          caseIdentity: 'case-2',
          checkName: 'content_type_conformance',
        },
      ],
      findingLinks: [
        ...snapshot.findingLinks,
        {
          ...snapshot.findingLinks[0]!,
          caseIdentity: 'case-2',
          checkName: 'content_type_conformance',
        },
      ],
    });
    expect(result.findings[0]).toMatchObject({ evidenceLevel: 'test_reproduced' });
    expect(result.findings[0]?.evidenceIds).toEqual(['report-1', 'report-2']);
  });

  it('ignores an unrelated failed operation, generic errors and skipped examples', () => {
    const result = evaluateSchemathesisCheckEvidence({
      ...snapshot,
      observations: [
        { ...snapshot.observations[0]!, operation: 'GET /other' },
        {
          ...snapshot.observations[0]!,
          evidenceId: 'generic-error',
          caseIdentity: 'case-error',
          outcome: 'error',
        },
        {
          ...snapshot.observations[0]!,
          evidenceId: 'skipped',
          caseIdentity: 'case-skipped',
          outcome: 'skipped',
        },
      ],
      findingLinks: [
        ...snapshot.findingLinks,
        { ...snapshot.findingLinks[0]!, caseIdentity: 'case-error' },
        { ...snapshot.findingLinks[0]!, caseIdentity: 'case-skipped' },
      ],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(result.findings[0]?.evidenceIds).toEqual(['generic-error', 'skipped']);
  });

  it('rejects stale scope, conflicting duplicates and links outside the snapshot', () => {
    expect(() =>
      evaluateSchemathesisCheckEvidence({
        ...snapshot,
        observations: [{ ...snapshot.observations[0]!, headSha: 'b'.repeat(40) }],
      }),
    ).toThrow();
    expect(() =>
      evaluateSchemathesisCheckEvidence({
        ...snapshot,
        observations: [
          snapshot.observations[0]!,
          { ...snapshot.observations[0]!, outcome: 'passed' },
        ],
      }),
    ).toThrow(/Conflicting duplicate/u);
    expect(() =>
      evaluateSchemathesisCheckEvidence({
        ...snapshot,
        findingLinks: [{ ...snapshot.findingLinks[0]!, headSha: 'b'.repeat(40) }],
      }),
    ).toThrow();
  });

  it('reports absent evidence and preserves an already stronger finding', () => {
    const absent = evaluateSchemathesisCheckEvidence({
      ...snapshot,
      observations: [],
      findingLinks: [],
    });
    expect(absent.summary).toContain('No CI evidence');
    expect(absent.findings[0]?.card).toContain('No CI evidence');
    const strong = evaluateSchemathesisCheckEvidence({
      ...snapshot,
      findings: [{ ...finding, evidenceLevel: 'runtime_verified' }],
    });
    expect(strong.findings[0]?.evidenceLevel).toBe('runtime_verified');
  });

  it('requires a complete bounded run snapshot', () => {
    expect(() =>
      evaluateSchemathesisCheckEvidence({ ...snapshot, complete: false } as never),
    ).toThrow();
    expect(() =>
      evaluateSchemathesisCheckEvidence({
        ...snapshot,
        observations: Array.from({ length: 2001 }, (_, i) => ({
          ...snapshot.observations[0]!,
          evidenceId: `report-${i}`,
        })),
      }),
    ).toThrow();
  });
});
