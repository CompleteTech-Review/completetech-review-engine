import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinRowLinkRetargeting,
  GHERKIN_ROW_LINK_RETARGETING_VERSION,
  type GherkinRowCorrespondence,
  type GherkinRowLinkRevision,
} from '../src/gherkin-row-link-retargeting.js';
import type { GherkinExampleBindingOutline } from '../src/gherkin-example-bindings.js';

const baseOutline: GherkinExampleBindingOutline = {
  path: 'features/billing.feature',
  line: 10,
  name: 'charges an order',
  references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
  steps: [
    {
      line: 11,
      text: 'Given an order in <currency> for <amount>',
      placeholders: ['currency', 'amount'],
    },
  ],
  examples: [
    {
      line: 20,
      name: 'card payments',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      headers: ['currency', 'amount'],
      rows: [
        { line: 22, cells: ['USD', '10.00'] },
        { line: 23, cells: ['EUR', '25.50'] },
      ],
    },
  ],
};

function revision(
  outlines: readonly GherkinExampleBindingOutline[],
  overrides: Partial<Pick<GherkinRowLinkRevision, 'authorizedTargets' | 'inventoryComplete'>> = {},
): GherkinRowLinkRevision {
  return {
    outlines,
    authorizedTargets: overrides.authorizedTargets ?? [
      { kind: 'issue', identifier: 'acme/shop#42' },
      { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
      { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' },
    ],
    inventoryComplete: overrides.inventoryComplete ?? true,
  };
}

describe('gherkin row link retargeting', () => {
  it('detects a requirement that keeps usable rows but loses a demonstrating example', () => {
    const before = revision([baseOutline]);
    const after = revision([
      {
        ...baseOutline,
        examples: [
          {
            line: 20,
            name: 'card payments',
            references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
            headers: ['currency', 'amount'],
            rows: [{ line: 22, cells: ['USD', '10.00'] }],
          },
          {
            line: 30,
            name: 'wallet payments',
            references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
            headers: ['currency', 'amount'],
            rows: [{ line: 32, cells: ['EUR', '25.50'] }],
          },
        ],
      },
    ]);
    const correspondences: GherkinRowCorrespondence[] = [
      {
        before: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 20,
          rowLine: 22,
        },
        after: { path: 'features/billing.feature', outlineLine: 10, examplesLine: 20, rowLine: 22 },
      },
      {
        before: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 20,
          rowLine: 23,
        },
        after: { path: 'features/billing.feature', outlineLine: 10, examplesLine: 30, rowLine: 32 },
      },
    ];

    const result = analyzeGherkinRowLinkRetargeting({ before, after, correspondences });

    expect(result.version).toBe(GHERKIN_ROW_LINK_RETARGETING_VERSION);
    expect(result.ambiguousMappings).toEqual([]);
    expect(result.unmatchedCorrespondences).toEqual([]);
    expect(result.removedTargets).toEqual([
      {
        kind: 'project_requirement',
        identifier: 'acme/roadmap/REQ-1',
        beforeOrigin: 'examples_block',
        before: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 20,
          rowLine: 23,
          scenario: 'charges an order',
          examplesName: 'card payments',
        },
        after: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 30,
          rowLine: 32,
          scenario: 'charges an order',
          examplesName: 'wallet payments',
        },
        beforeTargetStatus: 'resolved',
        afterTargetStatus: 'resolved',
        afterHasUsableRows: true,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.addedTargets).toEqual([
      {
        kind: 'project_requirement',
        identifier: 'acme/roadmap/REQ-2',
        afterOrigin: 'examples_block',
        before: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 20,
          rowLine: 23,
          scenario: 'charges an order',
          examplesName: 'card payments',
        },
        after: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 30,
          rowLine: 32,
          scenario: 'charges an order',
          examplesName: 'wallet payments',
        },
        beforeTargetStatus: 'resolved',
        afterTargetStatus: 'resolved',
        beforeHasUsableRows: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.lostExampleRequirements).toEqual([
      {
        kind: 'project_requirement',
        identifier: 'acme/roadmap/REQ-1',
        beforeUsableRowCount: 2,
        afterUsableRowCount: 1,
        beforeCoverageStatus: 'referenced',
        afterCoverageStatus: 'referenced',
        lostExamples: [result.removedTargets[0]],
        gainedExamples: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/\b(executed|passed|failed|verified)\b/i);
  });

  it('distinguishes identical rows under different blocks using explicit correspondence', () => {
    const before = revision([
      {
        ...baseOutline,
        examples: [
          {
            line: 20,
            name: 'block a',
            references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
            headers: ['currency', 'amount'],
            rows: [{ line: 22, cells: ['USD', '10.00'] }],
          },
          {
            line: 30,
            name: 'block b',
            references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
            headers: ['currency', 'amount'],
            rows: [{ line: 32, cells: ['USD', '10.00'] }],
          },
        ],
      },
    ]);
    const after = revision([
      {
        ...baseOutline,
        examples: [
          {
            line: 20,
            name: 'block a',
            references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
            headers: ['currency', 'amount'],
            rows: [{ line: 22, cells: ['USD', '10.00'] }],
          },
          {
            line: 30,
            name: 'block b',
            references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
            headers: ['currency', 'amount'],
            rows: [{ line: 32, cells: ['USD', '10.00'] }],
          },
        ],
      },
    ]);

    const result = analyzeGherkinRowLinkRetargeting({
      before,
      after,
      correspondences: [
        {
          before: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
          after: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
        },
        {
          before: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 30,
            rowLine: 32,
          },
          after: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 30,
            rowLine: 32,
          },
        },
      ],
    });

    expect(result.removedTargets).toHaveLength(1);
    expect(result.removedTargets[0]).toMatchObject({
      identifier: 'acme/roadmap/REQ-2',
      before: { examplesLine: 30, rowLine: 32 },
      after: { examplesLine: 30, rowLine: 32 },
      afterHasUsableRows: false,
    });
    expect(result.addedTargets).toHaveLength(1);
    expect(result.addedTargets[0]).toMatchObject({
      identifier: 'acme/roadmap/REQ-1',
      before: { examplesLine: 30, rowLine: 32 },
      after: { examplesLine: 30, rowLine: 32 },
      beforeHasUsableRows: true,
    });
    // REQ-2 has 0 usable rows in after, so it is not in lostExampleRequirements
    expect(result.lostExampleRequirements).toEqual([]);
  });

  it('tracks moved examples across files and blocks without false removals', () => {
    const before = revision([baseOutline]);
    const after = revision([
      {
        ...baseOutline,
        path: 'features/payments/billing.feature',
        line: 50,
        name: 'renamed outline title',
        examples: [
          {
            line: 60,
            name: 'moved card payments',
            references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
            headers: ['currency', 'amount'],
            rows: [
              { line: 65, cells: ['USD', '10.00'] },
              { line: 66, cells: ['EUR', '25.50'] },
            ],
          },
        ],
      },
    ]);

    const result = analyzeGherkinRowLinkRetargeting({
      before,
      after,
      correspondences: [
        {
          before: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
          after: {
            path: 'features/payments/billing.feature',
            outlineLine: 50,
            examplesLine: 60,
            rowLine: 65,
          },
        },
        {
          before: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 23,
          },
          after: {
            path: 'features/payments/billing.feature',
            outlineLine: 50,
            examplesLine: 60,
            rowLine: 66,
          },
        },
      ],
    });

    expect(result.removedTargets).toEqual([]);
    expect(result.addedTargets).toEqual([]);
    expect(result.lostExampleRequirements).toEqual([]);
    expect(result.comparisons).toHaveLength(2);
    expect(result.comparisons[0]?.before.path).toBe('features/billing.feature');
    expect(result.comparisons[0]?.after.path).toBe('features/payments/billing.feature');
  });

  it('separates outline-inherited references from block-level references when outline refs are retained', () => {
    const before = revision([
      {
        ...baseOutline,
        references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
        examples: [
          {
            line: 20,
            name: 'card payments',
            references: [
              { kind: 'issue', identifier: 'acme/shop#42' },
              { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
            ],
            headers: ['currency', 'amount'],
            rows: [{ line: 22, cells: ['USD', '10.00'] }],
          },
        ],
      },
    ]);
    const after = revision([
      {
        ...baseOutline,
        references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
        examples: [
          {
            line: 20,
            name: 'card payments',
            references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
            headers: ['currency', 'amount'],
            rows: [{ line: 22, cells: ['USD', '10.00'] }],
          },
        ],
      },
    ]);

    const result = analyzeGherkinRowLinkRetargeting({
      before,
      after,
      correspondences: [
        {
          before: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
          after: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
        },
      ],
    });

    const retained = result.comparisons[0]?.retained ?? [];
    expect(retained).toEqual([
      expect.objectContaining({
        kind: 'issue',
        identifier: 'acme/shop#42',
        beforeOrigin: 'both',
        afterOrigin: 'outline',
        originChanged: true,
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(result.removedTargets.map((t) => [t.identifier, t.beforeOrigin])).toEqual([
      ['acme/roadmap/REQ-1', 'examples_block'],
    ]);
    expect(result.addedTargets.map((t) => [t.identifier, t.afterOrigin])).toEqual([
      ['acme/roadmap/REQ-2', 'examples_block'],
    ]);
  });

  it('never infers identity from row order or titles when correspondences are omitted', () => {
    const before = revision([baseOutline]);
    const after = revision([
      {
        ...baseOutline,
        examples: [
          {
            line: 20,
            name: 'card payments',
            references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
            headers: ['currency', 'amount'],
            rows: [
              { line: 22, cells: ['USD', '10.00'] },
              { line: 23, cells: ['EUR', '25.50'] },
            ],
          },
        ],
      },
    ]);

    const result = analyzeGherkinRowLinkRetargeting({ before, after, correspondences: [] });

    expect(result.comparisons).toEqual([]);
    expect(result.removedTargets).toEqual([]);
    expect(result.addedTargets).toEqual([]);
    expect(result.lostExampleRequirements).toEqual([]);
    expect(result.unmatchedCorrespondences).toEqual([]);
    expect(result.ambiguousMappings).toEqual([]);
  });

  it('reports ambiguous correspondence mappings and ambiguous authorized targets', () => {
    const before = revision([baseOutline], {
      authorizedTargets: [
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1', source: 'issue-link' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1', source: 'project-field' },
      ],
    });
    const after = revision([baseOutline], {
      authorizedTargets: [
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1', source: 'issue-link' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1', source: 'project-field' },
      ],
    });

    const result = analyzeGherkinRowLinkRetargeting({
      before,
      after,
      correspondences: [
        {
          before: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
          after: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
        },
        {
          before: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
          after: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 23,
          },
        },
      ],
    });

    expect(result.comparisons).toEqual([]);
    expect(result.ambiguousMappings).toEqual([
      {
        side: 'before',
        location: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 20,
          rowLine: 22,
        },
        candidates: [
          {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
          {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 23,
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.beforeCoverage.targets[0]?.status).toBe('ambiguous');
  });

  it('excludes malformed rows and reports them as unmatched correspondences', () => {
    const before = revision([baseOutline]);
    const after = revision([
      {
        ...baseOutline,
        examples: [
          {
            line: 20,
            name: 'card payments',
            references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
            headers: ['currency', 'amount'],
            rows: [
              { line: 22, cells: ['USD', '10.00'] },
              { line: 23, cells: ['EUR'] }, // ragged row
            ],
          },
        ],
      },
    ]);

    const result = analyzeGherkinRowLinkRetargeting({
      before,
      after,
      correspondences: [
        {
          before: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
          after: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
        },
        {
          before: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 23,
          },
          after: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 23,
          },
        },
      ],
    });

    expect(result.comparisons).toHaveLength(1);
    expect(result.unmatchedCorrespondences).toEqual([
      {
        before: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 20,
          rowLine: 23,
        },
        after: { path: 'features/billing.feature', outlineLine: 10, examplesLine: 20, rowLine: 23 },
        beforeUsable: true,
        afterUsable: false,
        beforeDiagnosticCodes: [],
        afterDiagnosticCodes: ['ragged_row'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.removedTargets).toEqual([]);
  });

  it('keeps target statuses unknown when target inventory is unavailable', () => {
    const before = revision([baseOutline], { authorizedTargets: [], inventoryComplete: false });
    const after = revision(
      [
        {
          ...baseOutline,
          examples: [
            {
              line: 20,
              name: 'card payments',
              references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
              headers: ['currency', 'amount'],
              rows: [{ line: 22, cells: ['USD', '10.00'] }],
            },
            {
              line: 30,
              name: 'other block',
              references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
              headers: ['currency', 'amount'],
              rows: [{ line: 32, cells: ['EUR', '25.50'] }],
            },
          ],
        },
      ],
      { authorizedTargets: [], inventoryComplete: false },
    );

    const result = analyzeGherkinRowLinkRetargeting({
      before,
      after,
      correspondences: [
        {
          before: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
          after: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 22,
          },
        },
        {
          before: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 20,
            rowLine: 23,
          },
          after: {
            path: 'features/billing.feature',
            outlineLine: 10,
            examplesLine: 30,
            rowLine: 32,
          },
        },
      ],
    });

    expect(result.beforeInventoryComplete).toBe(false);
    expect(result.afterInventoryComplete).toBe(false);
    expect(result.removedTargets[0]).toMatchObject({
      identifier: 'acme/roadmap/REQ-1',
      beforeTargetStatus: 'unknown',
      afterTargetStatus: 'unknown',
      afterHasUsableRows: true,
    });
    expect(result.addedTargets[0]).toMatchObject({
      identifier: 'acme/roadmap/REQ-2',
      beforeTargetStatus: 'unknown',
      afterTargetStatus: 'unknown',
      beforeHasUsableRows: false,
    });
    expect(result.lostExampleRequirements[0]).toMatchObject({
      identifier: 'acme/roadmap/REQ-1',
      beforeCoverageStatus: 'unknown',
      afterCoverageStatus: 'unknown',
    });
  });

  it('produces identical output regardless of correspondence ordering and strips extra fields', () => {
    const before = revision([baseOutline], {
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42', body: 'SECRET BODY' } as never,
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
      ],
    });
    const after = revision([baseOutline]);
    const pairs: GherkinRowCorrespondence[] = [
      {
        before: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 20,
          rowLine: 22,
        },
        after: { path: 'features/billing.feature', outlineLine: 10, examplesLine: 20, rowLine: 22 },
      },
      {
        before: {
          path: 'features/billing.feature',
          outlineLine: 10,
          examplesLine: 20,
          rowLine: 23,
        },
        after: { path: 'features/billing.feature', outlineLine: 10, examplesLine: 20, rowLine: 23 },
      },
    ];

    const a = analyzeGherkinRowLinkRetargeting({ before, after, correspondences: pairs });
    const b = analyzeGherkinRowLinkRetargeting({
      before,
      after,
      correspondences: [...pairs].reverse(),
    });

    expect(b).toEqual(a);
    expect(JSON.stringify(a)).not.toContain('SECRET');
  });

  it('rejects malformed correspondence inputs and deduplicates exact duplicate pairs', () => {
    const before = revision([baseOutline]);
    const after = revision([baseOutline]);
    const pair: GherkinRowCorrespondence = {
      before: { path: 'features/billing.feature', outlineLine: 10, examplesLine: 20, rowLine: 22 },
      after: { path: 'features/billing.feature', outlineLine: 10, examplesLine: 20, rowLine: 22 },
    };

    const deduped = analyzeGherkinRowLinkRetargeting({
      before,
      after,
      correspondences: [pair, pair],
    });
    expect(deduped.ambiguousMappings).toEqual([]);
    expect(deduped.comparisons).toHaveLength(1);

    expect(() =>
      analyzeGherkinRowLinkRetargeting({
        before,
        after,
        correspondences: [
          {
            before: {
              path: '../escape.feature',
              outlineLine: 10,
              examplesLine: 20,
              rowLine: 22,
            },
            after: pair.after,
          },
        ],
      }),
    ).toThrow('Invalid gherkin row link retargeting input');

    expect(() =>
      analyzeGherkinRowLinkRetargeting({
        before,
        after,
        correspondences: [
          {
            before: {
              path: 'features/billing.feature',
              outlineLine: 0,
              examplesLine: 20,
              rowLine: 22,
            },
            after: pair.after,
          },
        ],
      }),
    ).toThrow('Invalid gherkin row link retargeting input');
  });
});
