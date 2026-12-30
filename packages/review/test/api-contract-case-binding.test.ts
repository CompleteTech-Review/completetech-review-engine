import { describe, expect, it } from 'vitest';
import { bindApiContractCases } from '../src/api-contract-case-binding.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const inventory = {
  scope,
  findings: [
    { id: 'finding-1', evidenceLevel: 'static_tool' as const },
    { id: 'finding-2', evidenceLevel: 'model_inferred' as const },
  ],
};
const input = {
  scope,
  inventory,
  snapshot: {
    scope,
    complete: true as const,
    reports: [
      {
        id: 'run-1',
        tool: 'schemathesis' as const,
        cases: [{ id: 'same', outcome: 'failed' as const }],
      },
      { id: 'run-2', tool: 'pact' as const, cases: [{ id: 'same', outcome: 'passed' as const }] },
      {
        id: 'run-3',
        tool: 'newman' as const,
        cases: [{ id: 'skip', outcome: 'skipped' as const }],
      },
    ],
  },
  associations: [
    { scope, reportId: 'run-1', caseId: 'same', findingId: 'finding-1' },
    { scope, reportId: 'run-2', caseId: 'same', findingId: 'finding-2' },
    { scope, reportId: 'run-3', caseId: 'skip', findingId: 'finding-1' },
  ],
};

describe('API contract case binding', () => {
  it('joins repeated case names by report identity and promotes only associated failures', () => {
    const result = bindApiContractCases(input);
    expect(result.findings).toEqual([
      {
        id: 'finding-1',
        evidenceLevel: 'test_reproduced',
        card: 'Matching CI evidence is available for this finding.',
      },
      {
        id: 'finding-2',
        evidenceLevel: 'model_inferred',
        card: 'Matching CI evidence is available for this finding.',
      },
    ]);
    expect(result.summary).toContain('CI evidence matches at least one supplied finding.');
    expect(result.summary).toContain('only when matching CI evidence shows a failure.');
  });

  it('does not let unlinked failures establish reproduction and rejects report text', () => {
    const result = bindApiContractCases({
      ...input,
      snapshot: {
        ...input.snapshot,
        reports: [{ id: 'run', tool: 'newman', cases: [{ id: 'orphan', outcome: 'failed' }] }],
      },
      associations: [],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(result.findings[0]?.card).toBe('No matching CI evidence for this finding.');
    expect(result.summary).toContain('matches none of the supplied findings');
    expect(() =>
      bindApiContractCases({
        ...input,
        snapshot: {
          ...input.snapshot,
          reports: [
            {
              id: 'run',
              tool: 'newman',
              cases: [{ id: 'orphan', outcome: 'failed' }],
              text: 'finding-1 reproduced',
              annotation: 'finding-1',
            },
          ],
        } as never,
      }),
    ).toThrow();
  });

  it('reports confirmed absence in both card and summary', () => {
    const result = bindApiContractCases({
      ...input,
      snapshot: { ...input.snapshot, reports: [] },
      associations: [],
    });
    expect(result.findings[0]?.card).toBe('No CI evidence is available for this head.');
    expect(result.summary).toBe('No CI evidence is available for this head.');
  });

  it('rejects stale inventory, snapshot, and association scopes', () => {
    for (const bad of [
      { ...input, inventory: { ...inventory, scope: { ...scope, headSha: 'b'.repeat(40) } } },
      { ...input, snapshot: { ...input.snapshot, scope: { ...scope, headSha: 'b'.repeat(40) } } },
      {
        ...input,
        associations: [{ ...input.associations[0]!, scope: { ...scope, headSha: 'b'.repeat(40) } }],
      },
    ])
      expect(() => bindApiContractCases(bad)).toThrow();
  });

  it('rejects duplicate cases, duplicate reports, conflicting associations, and dangling references', () => {
    const report = input.snapshot.reports[0]!;
    const badInputs = [
      {
        ...input,
        snapshot: {
          ...input.snapshot,
          reports: [{ ...report, cases: [...report.cases, ...report.cases] }],
        },
      },
      { ...input, snapshot: { ...input.snapshot, reports: [report, report] } },
      {
        ...input,
        associations: [
          input.associations[0]!,
          { ...input.associations[0]!, findingId: 'finding-2' },
        ],
      },
      { ...input, associations: [{ ...input.associations[0]!, caseId: 'missing' }] },
      { ...input, associations: [{ ...input.associations[0]!, findingId: 'missing' }] },
    ];
    for (const bad of badInputs) expect(() => bindApiContractCases(bad)).toThrow();
  });

  it('rejects incomplete snapshots and unknown fields instead of interpreting annotations', () => {
    expect(() =>
      bindApiContractCases({ ...input, snapshot: { ...input.snapshot, complete: false } } as never),
    ).toThrow();
    expect(() => bindApiContractCases({ ...input, annotation: 'finding-1' } as never)).toThrow();
  });

  it('rejects snapshots with more than 2000 cases across reports', () => {
    const cases = Array.from({ length: 1001 }, (_, index) => ({
      id: `case-${index}`,
      outcome: 'passed' as const,
    }));
    const oversized = {
      ...input,
      snapshot: {
        ...input.snapshot,
        reports: [
          { id: 'run-large-1', tool: 'schemathesis' as const, cases },
          { id: 'run-large-2', tool: 'pact' as const, cases },
        ],
      },
      associations: [],
    };

    expect(() => bindApiContractCases(oversized)).toThrow('Snapshot exceeds 2000 total cases');
  });
});
