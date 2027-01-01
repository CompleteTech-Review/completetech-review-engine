import { describe, expect, it } from 'vitest';
import { resolveSelectedApiContractReruns } from '../src/api-contract-selected-reruns.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const staleScope = { ...scope, headSha: 'b'.repeat(40) };
const inventory = {
  scope,
  findings: [
    { id: 'finding-newman', evidenceLevel: 'static_tool' as const },
    { id: 'finding-pact', evidenceLevel: 'model_inferred' as const },
    { id: 'finding-schema', evidenceLevel: 'static_tool' as const },
  ],
};

describe('API contract selected reruns', () => {
  it('replaces a failed Newman assertion that passes on retry while retaining a failing Pact case', () => {
    const result = resolveSelectedApiContractReruns({
      scope,
      complete: true,
      inventory,
      reports: [
        {
          scope,
          id: 'z-initial',
          tool: 'newman',
          cases: [{ id: 'orders-create', outcome: 'failed' }],
        },
        {
          scope,
          id: 'a-retry',
          tool: 'newman',
          cases: [{ id: 'orders-create', outcome: 'passed' }],
        },
        {
          scope,
          id: 'm-initial',
          tool: 'pact',
          cases: [{ id: 'provider-verify', outcome: 'failed' }],
        },
      ],
      selections: [
        {
          scope,
          logicalCaseId: 'orders-create',
          tool: 'newman',
          reportId: 'a-retry',
          caseId: 'orders-create',
        },
        {
          scope,
          logicalCaseId: 'provider-verify',
          tool: 'pact',
          reportId: 'm-initial',
          caseId: 'provider-verify',
        },
      ],
      associations: [
        {
          scope,
          tool: 'newman',
          reportId: 'a-retry',
          caseId: 'orders-create',
          findingId: 'finding-newman',
        },
        {
          scope,
          tool: 'pact',
          reportId: 'm-initial',
          caseId: 'provider-verify',
          findingId: 'finding-pact',
        },
      ],
    });

    expect(result.findings).toEqual([
      {
        id: 'finding-newman',
        evidenceLevel: 'static_tool',
        card: 'Matching CI evidence is available for this finding.',
      },
      {
        id: 'finding-pact',
        evidenceLevel: 'test_reproduced',
        card: 'Matching CI evidence is available for this finding.',
      },
      {
        id: 'finding-schema',
        evidenceLevel: 'static_tool',
        card: 'No matching CI evidence for this finding.',
      },
    ]);
    expect(result.summary).toContain('CI evidence matches at least one supplied finding.');
    expect(result.summary).toContain('only when matching CI evidence shows a failure.');
  });

  it('does not promote when the selected retry is skipped', () => {
    const result = resolveSelectedApiContractReruns({
      scope,
      complete: true,
      inventory,
      reports: [
        {
          scope,
          id: 'run-1',
          tool: 'newman',
          cases: [{ id: 'orders-delete', outcome: 'failed' }],
        },
        {
          scope,
          id: 'run-2',
          tool: 'newman',
          cases: [{ id: 'orders-delete', outcome: 'skipped' }],
        },
      ],
      selections: [
        {
          scope,
          logicalCaseId: 'orders-delete',
          tool: 'newman',
          reportId: 'run-2',
          caseId: 'orders-delete',
        },
      ],
      associations: [
        {
          scope,
          tool: 'newman',
          reportId: 'run-2',
          caseId: 'orders-delete',
          findingId: 'finding-newman',
        },
      ],
    });

    expect(result.findings[0]).toEqual({
      id: 'finding-newman',
      evidenceLevel: 'static_tool',
      card: 'Matching CI evidence is available for this finding.',
    });
  });

  it('keeps identical case names distinct across tools', () => {
    const result = resolveSelectedApiContractReruns({
      scope,
      complete: true,
      inventory,
      reports: [
        {
          scope,
          id: 'r-schema',
          tool: 'schemathesis',
          cases: [{ id: 'same', outcome: 'failed' }],
        },
        {
          scope,
          id: 'r-pact',
          tool: 'pact',
          cases: [{ id: 'same', outcome: 'passed' }],
        },
        {
          scope,
          id: 'r-newman',
          tool: 'newman',
          cases: [{ id: 'same', outcome: 'skipped' }],
        },
      ],
      selections: [
        {
          scope,
          logicalCaseId: 'same',
          tool: 'schemathesis',
          reportId: 'r-schema',
          caseId: 'same',
        },
        {
          scope,
          logicalCaseId: 'same',
          tool: 'pact',
          reportId: 'r-pact',
          caseId: 'same',
        },
        {
          scope,
          logicalCaseId: 'same',
          tool: 'newman',
          reportId: 'r-newman',
          caseId: 'same',
        },
      ],
      associations: [
        {
          scope,
          tool: 'schemathesis',
          reportId: 'r-schema',
          caseId: 'same',
          findingId: 'finding-schema',
        },
        {
          scope,
          tool: 'pact',
          reportId: 'r-pact',
          caseId: 'same',
          findingId: 'finding-pact',
        },
        {
          scope,
          tool: 'newman',
          reportId: 'r-newman',
          caseId: 'same',
          findingId: 'finding-newman',
        },
      ],
    });

    expect(result.findings).toEqual([
      {
        id: 'finding-newman',
        evidenceLevel: 'static_tool',
        card: 'Matching CI evidence is available for this finding.',
      },
      {
        id: 'finding-pact',
        evidenceLevel: 'model_inferred',
        card: 'Matching CI evidence is available for this finding.',
      },
      {
        id: 'finding-schema',
        evidenceLevel: 'test_reproduced',
        card: 'Matching CI evidence is available for this finding.',
      },
    ]);
  });

  it('does not promote when a selected failure has no independent association', () => {
    const result = resolveSelectedApiContractReruns({
      scope,
      complete: true,
      inventory,
      reports: [
        {
          scope,
          id: 'run-1',
          tool: 'newman',
          cases: [{ id: 'orphan', outcome: 'failed' }],
        },
      ],
      selections: [
        {
          scope,
          logicalCaseId: 'orphan',
          tool: 'newman',
          reportId: 'run-1',
          caseId: 'orphan',
        },
      ],
      associations: [],
    });

    expect(result.findings[0]).toEqual({
      id: 'finding-newman',
      evidenceLevel: 'static_tool',
      card: 'No matching CI evidence for this finding.',
    });
    expect(result.summary).toContain('matches none of the supplied findings');
  });

  it('preserves confirmed absence wording when no reports are selected', () => {
    const result = resolveSelectedApiContractReruns({
      scope,
      complete: true,
      inventory,
      reports: [],
      selections: [],
      associations: [],
    });

    expect(result.findings[0]?.card).toBe('No CI evidence is available for this head.');
    expect(result.summary).toBe('No CI evidence is available for this head.');
  });

  it('rejects a missing selected report or missing case', () => {
    expect(() =>
      resolveSelectedApiContractReruns({
        scope,
        complete: true,
        inventory,
        reports: [
          {
            scope,
            id: 'run-1',
            tool: 'newman',
            cases: [{ id: 'orders-create', outcome: 'failed' }],
          },
        ],
        selections: [
          {
            scope,
            logicalCaseId: 'orders-create',
            tool: 'newman',
            reportId: 'missing-retry',
            caseId: 'orders-create',
          },
        ],
        associations: [],
      }),
    ).toThrow('Selection references unknown report');

    expect(() =>
      resolveSelectedApiContractReruns({
        scope,
        complete: true,
        inventory,
        reports: [
          {
            scope,
            id: 'run-1',
            tool: 'newman',
            cases: [{ id: 'orders-create', outcome: 'failed' }],
          },
        ],
        selections: [
          {
            scope,
            logicalCaseId: 'orders-create',
            tool: 'newman',
            reportId: 'run-1',
            caseId: 'missing-case',
          },
        ],
        associations: [],
      }),
    ).toThrow('Selection references unknown report case');
  });

  it('rejects ambiguous selections, duplicate report case selections, and unselected associations', () => {
    const base = {
      scope,
      complete: true as const,
      inventory,
      reports: [
        {
          scope,
          id: 'run-1',
          tool: 'newman' as const,
          cases: [{ id: 'c1', outcome: 'failed' as const }],
        },
        {
          scope,
          id: 'run-2',
          tool: 'newman' as const,
          cases: [{ id: 'c1', outcome: 'passed' as const }],
        },
      ],
    };

    expect(() =>
      resolveSelectedApiContractReruns({
        ...base,
        selections: [
          { scope, logicalCaseId: 'c1', tool: 'newman', reportId: 'run-1', caseId: 'c1' },
          { scope, logicalCaseId: 'c1', tool: 'newman', reportId: 'run-2', caseId: 'c1' },
        ],
        associations: [],
      }),
    ).toThrow('Ambiguous logical case selection');

    expect(() =>
      resolveSelectedApiContractReruns({
        ...base,
        selections: [
          { scope, logicalCaseId: 'first', tool: 'newman', reportId: 'run-1', caseId: 'c1' },
          { scope, logicalCaseId: 'second', tool: 'newman', reportId: 'run-1', caseId: 'c1' },
        ],
        associations: [],
      }),
    ).toThrow('Duplicate selected report case');

    expect(() =>
      resolveSelectedApiContractReruns({
        ...base,
        selections: [
          { scope, logicalCaseId: 'c1', tool: 'newman', reportId: 'run-2', caseId: 'c1' },
        ],
        associations: [
          { scope, tool: 'newman', reportId: 'run-1', caseId: 'c1', findingId: 'finding-newman' },
        ],
      }),
    ).toThrow('Association must reference a selected report case');
  });

  it('rejects tool changes between selections, reports, and associations', () => {
    const reports = [
      {
        scope,
        id: 'run-1',
        tool: 'pact' as const,
        cases: [{ id: 'c1', outcome: 'failed' as const }],
      },
    ];

    expect(() =>
      resolveSelectedApiContractReruns({
        scope,
        complete: true,
        inventory,
        reports,
        selections: [
          { scope, logicalCaseId: 'c1', tool: 'newman', reportId: 'run-1', caseId: 'c1' },
        ],
        associations: [],
      }),
    ).toThrow('Selected report tool mismatch');

    expect(() =>
      resolveSelectedApiContractReruns({
        scope,
        complete: true,
        inventory,
        reports,
        selections: [{ scope, logicalCaseId: 'c1', tool: 'pact', reportId: 'run-1', caseId: 'c1' }],
        associations: [
          { scope, tool: 'newman', reportId: 'run-1', caseId: 'c1', findingId: 'finding-pact' },
        ],
      }),
    ).toThrow('Association tool mismatch');
  });

  it('rejects stale scopes across inventory, reports, selections, and associations', () => {
    const valid = {
      scope,
      complete: true as const,
      inventory,
      reports: [
        {
          scope,
          id: 'run-1',
          tool: 'pact' as const,
          cases: [{ id: 'c1', outcome: 'failed' as const }],
        },
      ],
      selections: [
        { scope, logicalCaseId: 'c1', tool: 'pact' as const, reportId: 'run-1', caseId: 'c1' },
      ],
      associations: [
        {
          scope,
          tool: 'pact' as const,
          reportId: 'run-1',
          caseId: 'c1',
          findingId: 'finding-pact',
        },
      ],
    };

    for (const bad of [
      { ...valid, inventory: { ...inventory, scope: staleScope } },
      { ...valid, reports: [{ ...valid.reports[0]!, scope: staleScope }] },
      { ...valid, selections: [{ ...valid.selections[0]!, scope: staleScope }] },
      { ...valid, associations: [{ ...valid.associations[0]!, scope: staleScope }] },
    ])
      expect(() => resolveSelectedApiContractReruns(bad)).toThrow(/scope mismatch/u);
  });

  it('rejects extra fields and incomplete inputs', () => {
    expect(() =>
      resolveSelectedApiContractReruns({
        scope,
        complete: false,
        inventory,
        reports: [],
        selections: [],
        associations: [],
      } as never),
    ).toThrow();

    expect(() =>
      resolveSelectedApiContractReruns({
        scope,
        complete: true,
        inventory,
        reports: [
          {
            scope,
            id: 'run-1',
            tool: 'newman',
            cases: [{ id: 'c1', outcome: 'failed' }],
            artifactUrl: 'https://example.invalid/report.json',
          },
        ],
        selections: [],
        associations: [],
      } as never),
    ).toThrow();
  });
});
