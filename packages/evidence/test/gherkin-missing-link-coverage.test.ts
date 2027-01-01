import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinMissingLinkCoverage,
  GHERKIN_MISSING_LINK_COVERAGE_VERSION,
  type GherkinMissingLinkCoverageInput,
} from '../src/gherkin-missing-link-coverage.js';
import type { GherkinScenarioOutline } from '../src/gherkin-outline-trace.js';
import type { RequirementTraceScenario } from '../src/requirement-trace-links.js';

const linkedScenario: RequirementTraceScenario = {
  path: 'features/checkout.feature',
  line: 8,
  name: 'pays with card',
  references: [{ kind: 'issue', identifier: 'acme/shop#10' }],
};

const unlinkedScenario: RequirementTraceScenario = {
  path: 'features/checkout.feature',
  line: 16,
  name: 'cancels an empty cart',
  references: [],
};

const sharedOutline: GherkinScenarioOutline = {
  path: 'features/billing.feature',
  line: 10,
  name: 'applies tax rules',
  references: [{ kind: 'issue', identifier: 'acme/shop#20' }],
  examples: [
    {
      line: 20,
      name: 'domestic',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      rows: [{ line: 22 }, { line: 23 }],
    },
    {
      line: 30,
      name: 'export',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
      rows: [{ line: 32 }],
    },
  ],
};

describe('gherkin missing-link coverage', () => {
  it('distinguishes completely unlinked scenarios from unresolved links and keeps exact identities', () => {
    const result = analyzeGherkinMissingLinkCoverage({
      scenarios: [
        linkedScenario,
        unlinkedScenario,
        {
          path: 'features/checkout.feature',
          line: 24,
          name: 'applies coupon',
          references: [{ kind: 'issue', identifier: 'acme/shop#999' }],
        },
        {
          path: 'features/checkout.feature',
          line: 32,
          name: 'applies ambiguous credit',
          references: [{ kind: 'issue', identifier: 'acme/shop#30' }],
        },
      ],
      outlines: [sharedOutline],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#10' },
        { kind: 'issue', identifier: 'acme/shop#20' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
        { kind: 'issue', identifier: 'acme/shop#30', source: 'issue-link' },
        { kind: 'issue', identifier: 'acme/shop#30', source: 'project-field' },
      ],
      inventoryComplete: true,
    });

    expect(result.version).toBe(GHERKIN_MISSING_LINK_COVERAGE_VERSION);
    expect(result.summary).toEqual({
      totalCases: 7,
      coveredCases: 4,
      missingReferenceCases: 1,
      outsideAuthorizedInventoryLinks: 1,
      unknownLinks: 0,
      ambiguousLinks: 1,
      unresolvedCases: 2,
      inventoryComplete: true,
      evidenceCeiling: 'model_inferred',
      testExecutionInferred: false,
    });

    expect(result.missingReferences).toEqual([
      {
        caseKind: 'scenario',
        path: 'features/checkout.feature',
        line: 16,
        scenario: 'cancels an empty cart',
      },
    ]);
    expect(result.outsideAuthorizedInventory).toEqual([
      {
        caseKind: 'scenario',
        path: 'features/checkout.feature',
        line: 24,
        scenario: 'applies coupon',
        kind: 'issue',
        identifier: 'acme/shop#999',
        status: 'missing',
      },
    ]);
    expect(result.unknown).toEqual([]);
    expect(result.ambiguousTargets).toEqual([
      {
        caseKind: 'scenario',
        path: 'features/checkout.feature',
        line: 32,
        scenario: 'applies ambiguous credit',
        kind: 'issue',
        identifier: 'acme/shop#30',
        candidates: [
          { kind: 'issue', identifier: 'acme/shop#30', source: 'issue-link' },
          { kind: 'issue', identifier: 'acme/shop#30', source: 'project-field' },
        ],
      },
    ]);

    expect(result.covered.map((entry) => [entry.caseKind, entry.path, entry.line])).toEqual([
      ['outline_row', 'features/billing.feature', 22],
      ['outline_row', 'features/billing.feature', 23],
      ['outline_row', 'features/billing.feature', 32],
      ['scenario', 'features/checkout.feature', 8],
    ]);
    expect(result.covered.every((entry) => entry.evidenceLevel === 'model_inferred')).toBe(true);
  });

  it('never credits a partially resolved case as coverage', () => {
    const result = analyzeGherkinMissingLinkCoverage({
      scenarios: [
        {
          path: 'features/checkout.feature',
          line: 12,
          name: 'mixed resolved and unauthorized',
          references: [
            { kind: 'issue', identifier: 'acme/shop#10' },
            { kind: 'issue', identifier: 'other/private#77' },
          ],
        },
        {
          path: 'features/checkout.feature',
          line: 20,
          name: 'mixed resolved and ambiguous',
          references: [
            { kind: 'issue', identifier: 'acme/shop#10' },
            { kind: 'issue', identifier: 'acme/shop#30' },
          ],
        },
      ],
      outlines: [],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#10' },
        { kind: 'issue', identifier: 'acme/shop#30', source: 'issue-link' },
        { kind: 'issue', identifier: 'acme/shop#30', source: 'project-field' },
        {
          kind: 'issue',
          identifier: 'acme/shop#99',
          body: 'PRIVATE AUTHORIZED BODY',
        } as never,
      ],
      inventoryComplete: true,
    });

    expect(result.covered).toEqual([]);
    expect(result.summary.coveredCases).toBe(0);
    expect(result.summary.unresolvedCases).toBe(2);
    expect(result.outsideAuthorizedInventory).toEqual([
      {
        caseKind: 'scenario',
        path: 'features/checkout.feature',
        line: 12,
        scenario: 'mixed resolved and unauthorized',
        kind: 'issue',
        identifier: 'other/private#77',
        status: 'missing',
      },
    ]);
    expect(result.ambiguousTargets).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('handles shared outline references and row groups with their own links', () => {
    const outline: GherkinScenarioOutline = {
      path: 'features/refunds.feature',
      line: 5,
      name: 'processes refund',
      references: [],
      examples: [
        {
          line: 10,
          name: 'linked group',
          references: [{ kind: 'issue', identifier: 'acme/shop#50' }],
          rows: [{ line: 12 }],
        },
        {
          line: 18,
          name: 'unlinked group',
          references: [],
          rows: [{ line: 20 }, { line: 21 }],
        },
        {
          line: 28,
          name: 'empty group',
          references: [{ kind: 'issue', identifier: 'acme/shop#51' }],
          rows: [],
        },
      ],
    };

    const result = analyzeGherkinMissingLinkCoverage({
      scenarios: [],
      outlines: [outline],
      linkedTargets: [{ kind: 'issue', identifier: 'acme/shop#50' }],
      inventoryComplete: true,
    });

    expect(result.summary.totalCases).toBe(3);
    expect(result.covered).toEqual([
      expect.objectContaining({
        caseKind: 'outline_row',
        path: 'features/refunds.feature',
        outlineLine: 5,
        examplesLine: 10,
        examplesName: 'linked group',
        line: 12,
        scenario: 'processes refund',
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(result.missingReferences).toEqual([
      {
        caseKind: 'outline_row',
        path: 'features/refunds.feature',
        outlineLine: 5,
        examplesLine: 18,
        examplesName: 'unlinked group',
        line: 20,
        scenario: 'processes refund',
      },
      {
        caseKind: 'outline_row',
        path: 'features/refunds.feature',
        outlineLine: 5,
        examplesLine: 18,
        examplesName: 'unlinked group',
        line: 21,
        scenario: 'processes refund',
      },
    ]);
    expect(result.outsideAuthorizedInventory).toEqual([]);
  });

  it('keeps duplicate scenario names in different files distinct', () => {
    const result = analyzeGherkinMissingLinkCoverage({
      scenarios: [
        {
          path: 'features/b.feature',
          line: 10,
          name: 'validates input',
          references: [],
        },
        {
          path: 'features/a.feature',
          line: 10,
          name: 'validates input',
          references: [{ kind: 'issue', identifier: 'acme/shop#10' }],
        },
      ],
      outlines: [],
      linkedTargets: [{ kind: 'issue', identifier: 'acme/shop#10' }],
      inventoryComplete: true,
    });

    expect(result.covered).toEqual([
      expect.objectContaining({
        path: 'features/a.feature',
        line: 10,
        scenario: 'validates input',
      }),
    ]);
    expect(result.missingReferences).toEqual([
      {
        caseKind: 'scenario',
        path: 'features/b.feature',
        line: 10,
        scenario: 'validates input',
      },
    ]);
  });

  it('reports unmatched links as unknown on partial inventories while still flagging unlinked cases', () => {
    const result = analyzeGherkinMissingLinkCoverage({
      scenarios: [
        unlinkedScenario,
        {
          path: 'features/checkout.feature',
          line: 24,
          name: 'checks partial target',
          references: [{ kind: 'issue', identifier: 'acme/shop#404' }],
        },
      ],
      outlines: [],
      linkedTargets: [{ kind: 'issue', identifier: 'acme/shop#10' }],
      inventoryComplete: false,
    });

    expect(result.summary.inventoryComplete).toBe(false);
    expect(result.summary.coveredCases).toBe(0);
    expect(result.summary.missingReferenceCases).toBe(1);
    expect(result.summary.outsideAuthorizedInventoryLinks).toBe(0);
    expect(result.summary.unknownLinks).toBe(1);
    expect(result.outsideAuthorizedInventory).toEqual([]);
    expect(result.unknown).toEqual([
      {
        caseKind: 'scenario',
        path: 'features/checkout.feature',
        line: 24,
        scenario: 'checks partial target',
        kind: 'issue',
        identifier: 'acme/shop#404',
        status: 'unknown',
      },
    ]);
    expect(result.missingReferences).toHaveLength(1);
  });

  it('rejects conflicting locations across scenarios and outline rows', () => {
    expect(() =>
      analyzeGherkinMissingLinkCoverage({
        scenarios: [
          { path: 'features/dup.feature', line: 10, name: 'first', references: [] },
          { path: 'features/dup.feature', line: 10, name: 'second', references: [] },
        ],
        outlines: [],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow(/conflicting scenario location/i);

    expect(() =>
      analyzeGherkinMissingLinkCoverage({
        scenarios: [{ path: 'features/dup.feature', line: 22, name: 'ordinary', references: [] }],
        outlines: [
          {
            path: 'features/dup.feature',
            line: 10,
            name: 'outline',
            references: [],
            examples: [{ line: 20, references: [], rows: [{ line: 22 }] }],
          },
        ],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow(/conflicting scenario location/i);
  });

  it('shows a corrected example moving from missing reference and unresolved to covered at model_inferred', () => {
    const before: GherkinMissingLinkCoverageInput = {
      scenarios: [
        {
          path: 'features/auth.feature',
          line: 6,
          name: 'locks account after failures',
          references: [],
        },
        {
          path: 'features/auth.feature',
          line: 14,
          name: 'resets lockout timer',
          references: [{ kind: 'issue', identifier: 'acme/auth#99' }],
        },
      ],
      outlines: [],
      linkedTargets: [{ kind: 'issue', identifier: 'acme/auth#12' }],
      inventoryComplete: true,
    };

    const beforeResult = analyzeGherkinMissingLinkCoverage(before);
    expect(beforeResult.summary.coveredCases).toBe(0);
    expect(beforeResult.summary.missingReferenceCases).toBe(1);
    expect(beforeResult.summary.outsideAuthorizedInventoryLinks).toBe(1);

    const afterResult = analyzeGherkinMissingLinkCoverage({
      scenarios: [
        {
          path: 'features/auth.feature',
          line: 6,
          name: 'locks account after failures',
          references: [{ kind: 'issue', identifier: 'acme/auth#12' }],
        },
        {
          path: 'features/auth.feature',
          line: 14,
          name: 'resets lockout timer',
          references: [{ kind: 'issue', identifier: 'acme/auth#13' }],
        },
      ],
      outlines: [],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/auth#12' },
        { kind: 'issue', identifier: 'acme/auth#13' },
      ],
      inventoryComplete: true,
    });

    expect(afterResult.summary).toEqual({
      totalCases: 2,
      coveredCases: 2,
      missingReferenceCases: 0,
      outsideAuthorizedInventoryLinks: 0,
      unknownLinks: 0,
      ambiguousLinks: 0,
      unresolvedCases: 0,
      inventoryComplete: true,
      evidenceCeiling: 'model_inferred',
      testExecutionInferred: false,
    });
    expect(afterResult.covered.every((entry) => entry.evidenceLevel === 'model_inferred')).toBe(
      true,
    );
  });

  it('produces deterministic output regardless of input ordering', () => {
    const forward = analyzeGherkinMissingLinkCoverage({
      scenarios: [linkedScenario, unlinkedScenario],
      outlines: [sharedOutline],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#10' },
        { kind: 'issue', identifier: 'acme/shop#20' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
      ],
      inventoryComplete: true,
    });

    const reversed = analyzeGherkinMissingLinkCoverage({
      scenarios: [unlinkedScenario, linkedScenario],
      outlines: [
        {
          ...sharedOutline,
          examples: [
            sharedOutline.examples[1]!,
            {
              ...sharedOutline.examples[0]!,
              rows: [{ line: 23 }, { line: 22 }],
            },
          ],
        },
      ],
      linkedTargets: [
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
        { kind: 'issue', identifier: 'acme/shop#20' },
        { kind: 'issue', identifier: 'acme/shop#10' },
      ],
      inventoryComplete: true,
    });

    expect(reversed).toEqual(forward);
  });

  it('rejects malformed or unbounded inputs without disclosing unauthorized target details', () => {
    expect(() =>
      analyzeGherkinMissingLinkCoverage({
        scenarios: [{ path: '../escape.feature', line: 1, name: 'bad path', references: [] }],
        outlines: [],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow();

    expect(() =>
      analyzeGherkinMissingLinkCoverage({
        scenarios: Array.from({ length: 10001 }, (_, index) => ({
          path: 'features/many.feature',
          line: index + 1,
          name: `case ${index}`,
          references: [],
        })),
        outlines: [],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow();

    expect(() =>
      analyzeGherkinMissingLinkCoverage({
        scenarios: [],
        outlines: [],
        linkedTargets: [],
        inventoryComplete: 'yes' as unknown as boolean,
      }),
    ).toThrow();

    const hiddenTarget = analyzeGherkinMissingLinkCoverage({
      scenarios: [
        {
          path: 'features/auth.feature',
          line: 4,
          name: 'secret reference check',
          references: [{ kind: 'issue', identifier: 'acme/secret#1' }],
        },
      ],
      outlines: [],
      linkedTargets: [
        {
          kind: 'issue',
          identifier: 'acme/public#1',
          source: 'authorized',
          title: 'CONFIDENTIAL TITLE',
          body: 'CONFIDENTIAL BODY',
        } as never,
      ],
      inventoryComplete: true,
    });
    expect(JSON.stringify(hiddenTarget)).not.toContain('CONFIDENTIAL');
  });
});
