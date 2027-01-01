import { describe, expect, it } from 'vitest';
import type { GherkinExampleBindingOutline } from '../src/gherkin-example-bindings.js';
import {
  analyzeGherkinExampleDomainContractions,
  GHERKIN_EXAMPLE_DOMAIN_CONTRACTION_VERSION,
} from '../src/gherkin-example-domain-contraction.js';

const baseOutline: GherkinExampleBindingOutline = {
  path: 'features/billing.feature',
  line: 10,
  name: 'charges an order',
  references: [{ kind: 'issue', identifier: 'acme/shop#42' }],
  steps: [
    {
      line: 11,
      text: 'Given an order in <currency> for <tier>',
      placeholders: ['currency', 'tier'],
    },
  ],
  examples: [
    {
      line: 20,
      name: 'standard tiers',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      headers: ['currency', 'tier', 'note'],
      rows: [
        { line: 22, cells: ['USD', 'free', 'case 1'] },
        { line: 23, cells: ['EUR', 'pro', 'case 2'] },
        { line: 24, cells: ['GBP', 'enterprise', 'case 3'] },
      ],
    },
  ],
};

const baseCorrespondences = {
  outlineCorrespondences: [
    {
      id: 'outline-1',
      before: { path: 'features/billing.feature', line: 10 },
      after: { path: 'features/billing.feature', line: 10 },
    },
  ],
  blockCorrespondences: [
    {
      id: 'block-1',
      outlineId: 'outline-1',
      beforeExamplesLine: 20,
      afterExamplesLine: 20,
    },
  ],
};

const baseTargets = [
  { kind: 'issue' as const, identifier: 'acme/shop#42', source: 'github' },
  { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1', source: 'projects' },
];

describe('gherkin example domain contraction detection', () => {
  it('reports lost distinct values when duplicate rows replace a unique case at constant row count', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['USD', 'free', 'case 1'] },
            { line: 23, cells: ['EUR', 'pro', 'case 2'] },
            { line: 24, cells: ['USD', 'enterprise', 'case 3'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.version).toBe(GHERKIN_EXAMPLE_DOMAIN_CONTRACTION_VERSION);
    expect(result.summary).toEqual({
      comparedBlockCount: 1,
      contractionCount: 1,
      incompleteMappingCount: 0,
      bindingBlockedCount: 0,
      evidenceLevel: 'model_inferred',
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'domain_contraction',
        scope: 'block',
        outlineId: 'outline-1',
        blockId: 'block-1',
        beforePath: 'features/billing.feature',
        afterPath: 'features/billing.feature',
        beforeOutlineLine: 10,
        afterOutlineLine: 10,
        beforeExamplesLine: 20,
        afterExamplesLine: 20,
        scenario: 'charges an order',
        examplesName: 'standard tiers',
        placeholder: 'currency',
        beforeRowCount: 3,
        afterRowCount: 3,
        beforeDistinctCount: 3,
        afterDistinctCount: 2,
        lostValues: [{ value: 'GBP', beforeRowLines: [24] }],
        affectedRequirements: [
          { kind: 'issue', identifier: 'acme/shop#42', source: 'github' },
          { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1', source: 'projects' },
        ],
        message:
          'Placeholder "currency" kept 3 row(s) but dropped from 3 to 2 distinct exact value(s).',
        evidenceLevel: 'model_inferred',
      },
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toMatch(/\b(executed|passed|failed|verified|equivalent|equivalence)\b/i);
  });

  it('reports all contributing before row lines for each lost value', () => {
    const beforeOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['USD', 'free', 'a'] },
            { line: 23, cells: ['JPY', 'pro', 'b'] },
            { line: 24, cells: ['JPY', 'enterprise', 'c'] },
          ],
        },
      ],
    };
    const afterOutline: GherkinExampleBindingOutline = {
      ...beforeOutline,
      examples: [
        {
          ...beforeOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['USD', 'free', 'a'] },
            { line: 23, cells: ['USD', 'pro', 'b'] },
            { line: 24, cells: ['USD', 'enterprise', 'c'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleDomainContractions({
      before: [beforeOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'domain_contraction',
      placeholder: 'currency',
      beforeDistinctCount: 2,
      afterDistinctCount: 1,
      lostValues: [{ value: 'JPY', beforeRowLines: [23, 24] }],
    });
  });

  it('reports a contraction within one block even when the lost value survives in a different block', () => {
    const beforeOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        baseOutline.examples[0]!,
        {
          line: 30,
          name: 'legacy tiers',
          headers: ['currency', 'tier', 'note'],
          rows: [
            { line: 32, cells: ['GBP', 'free', 'legacy 1'] },
            { line: 33, cells: ['EUR', 'pro', 'legacy 2'] },
          ],
        },
      ],
    };
    const afterOutline: GherkinExampleBindingOutline = {
      ...beforeOutline,
      examples: [
        {
          ...beforeOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['USD', 'free', 'case 1'] },
            { line: 23, cells: ['EUR', 'pro', 'case 2'] },
            { line: 24, cells: ['USD', 'enterprise', 'case 3'] },
          ],
        },
        beforeOutline.examples[1]!,
      ],
    };

    const result = analyzeGherkinExampleDomainContractions({
      before: [beforeOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      outlineCorrespondences: baseCorrespondences.outlineCorrespondences,
      blockCorrespondences: [
        ...baseCorrespondences.blockCorrespondences,
        {
          id: 'block-2',
          outlineId: 'outline-1',
          beforeExamplesLine: 30,
          afterExamplesLine: 30,
        },
      ],
    });

    expect(result.summary.comparedBlockCount).toBe(2);
    expect(result.summary.contractionCount).toBe(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'domain_contraction',
      blockId: 'block-1',
      placeholder: 'currency',
      lostValues: [{ value: 'GBP', beforeRowLines: [24] }],
    });
  });

  it('ignores harmless header reordering when values move with their headers', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['tier', 'note', 'currency'],
          rows: [
            { line: 22, cells: ['free', 'case 1', 'USD'] },
            { line: 23, cells: ['pro', 'case 2', 'EUR'] },
            { line: 24, cells: ['enterprise', 'case 3', 'GBP'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.affectedRequirements).toEqual([]);
    expect(result.summary.comparedBlockCount).toBe(1);
  });

  it('ignores row shuffling when distinct values are preserved', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['GBP', 'enterprise', 'case 3'] },
            { line: 23, cells: ['USD', 'free', 'case 1'] },
            { line: 24, cells: ['EUR', 'pro', 'case 2'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.summary.comparedBlockCount).toBe(1);
  });

  it('still detects domain contraction when rows are also shuffled', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['EUR', 'pro', 'case 2'] },
            { line: 23, cells: ['USD', 'enterprise', 'case 3'] },
            { line: 24, cells: ['USD', 'free', 'case 1'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'domain_contraction',
      placeholder: 'currency',
      lostValues: [{ value: 'GBP', beforeRowLines: [24] }],
    });
  });

  it('ignores unused columns that lose distinct values', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['USD', 'free', 'same'] },
            { line: 23, cells: ['EUR', 'pro', 'same'] },
            { line: 24, cells: ['GBP', 'enterprise', 'same'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.summary.comparedBlockCount).toBe(1);
  });

  it('does not report contraction when a unique value is replaced by another distinct value', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['USD', 'free', 'case 1'] },
            { line: 23, cells: ['EUR', 'pro', 'case 2'] },
            { line: 24, cells: ['CAD', 'enterprise', 'case 3'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.summary.comparedBlockCount).toBe(1);
  });

  it('skips contraction reporting when the row count changes', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['USD', 'free', 'case 1'] },
            { line: 23, cells: ['USD', 'pro', 'case 2'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.summary.comparedBlockCount).toBe(1);
    expect(result.summary.contractionCount).toBe(0);
  });

  it('blocks comparison on duplicate columns, missing placeholder bindings, empty examples, and ragged rows', () => {
    const duplicateColumnAfter: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['currency', 'currency', 'tier'],
        },
      ],
    };

    const dupResult = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [duplicateColumnAfter],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });
    expect(dupResult.summary.contractionCount).toBe(0);
    expect(dupResult.diagnostics).toMatchObject([
      {
        code: 'binding_blocked',
        scope: 'block',
        bindingCodes: ['duplicate_column'],
      },
    ]);

    const missingBindingAfter: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          headers: ['currency', 'note'],
          rows: [
            { line: 22, cells: ['USD', 'case 1'] },
            { line: 23, cells: ['USD', 'case 2'] },
            { line: 24, cells: ['USD', 'case 3'] },
          ],
        },
      ],
    };

    const missingResult = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [missingBindingAfter],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });
    expect(missingResult.summary.contractionCount).toBe(0);
    expect(missingResult.diagnostics).toMatchObject([
      {
        code: 'binding_blocked',
        scope: 'block',
        bindingCodes: ['missing_placeholder_binding'],
      },
    ]);

    const emptyAfter: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [],
        },
      ],
    };

    const emptyResult = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [emptyAfter],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });
    expect(emptyResult.summary.contractionCount).toBe(0);
    expect(emptyResult.diagnostics).toMatchObject([
      {
        code: 'binding_blocked',
        scope: 'block',
        bindingCodes: ['empty_examples'],
      },
    ]);

    const raggedAfter: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['USD', 'free', 'case 1'] },
            { line: 23, cells: ['USD', 'pro', 'case 2'] },
            { line: 24, cells: ['USD'] },
          ],
        },
      ],
    };

    const raggedResult = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [raggedAfter],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      ...baseCorrespondences,
    });
    expect(raggedResult.summary.contractionCount).toBe(0);
    expect(raggedResult.summary.bindingBlockedCount).toBe(1);
    expect(raggedResult.diagnostics).toMatchObject([
      {
        code: 'binding_blocked',
        scope: 'row',
        afterRowLine: 24,
        bindingCodes: ['ragged_row'],
      },
    ]);
  });

  it('filters unauthorized and ambiguous trace targets and strips extra fields', () => {
    const afterOutline: GherkinExampleBindingOutline = {
      ...baseOutline,
      references: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'issue', identifier: 'acme/shop#99' },
      ],
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['USD', 'free', 'case 1'] },
            { line: 23, cells: ['EUR', 'pro', 'case 2'] },
            { line: 24, cells: ['USD', 'enterprise', 'case 3'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [afterOutline],
      authorizedTargets: [
        {
          kind: 'issue',
          identifier: 'acme/shop#42',
          source: 'github',
          ...({ title: 'PRIVATE ISSUE TITLE' } as Record<string, unknown>),
        },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1', source: 'source-a' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1', source: 'source-b' },
      ],
      inventoryComplete: false,
      ...baseCorrespondences,
    });

    expect(result.affectedRequirements).toEqual([
      { kind: 'issue', identifier: 'acme/shop#42', source: 'github' },
    ]);
    expect(JSON.stringify(result)).not.toContain('PRIVATE ISSUE TITLE');
    expect(JSON.stringify(result)).not.toContain('acme/shop#99');
    expect(JSON.stringify(result)).not.toContain('acme/roadmap/REQ-1');
  });

  it('reports incomplete mappings for missing or unmapped outlines and blocks', () => {
    const result = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      outlineCorrespondences: baseCorrespondences.outlineCorrespondences,
      blockCorrespondences: baseCorrespondences.blockCorrespondences,
    });

    expect(result.summary.incompleteMappingCount).toBe(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'incomplete_mapping',
      scope: 'outline',
      outlineId: 'outline-1',
      beforePath: 'features/billing.feature',
      beforeOutlineLine: 10,
      evidenceLevel: 'model_inferred',
    });

    const unmappedResult = analyzeGherkinExampleDomainContractions({
      before: [baseOutline],
      after: [baseOutline],
      authorizedTargets: baseTargets,
      inventoryComplete: true,
      outlineCorrespondences: baseCorrespondences.outlineCorrespondences,
      blockCorrespondences: [],
    });
    expect(unmappedResult.summary.incompleteMappingCount).toBe(2);
    expect(unmappedResult.diagnostics.every((d) => d.code === 'incomplete_mapping')).toBe(true);
  });

  it('rejects duplicate correspondence IDs, unknown outline IDs, and malformed targets', () => {
    expect(() =>
      analyzeGherkinExampleDomainContractions({
        before: [baseOutline],
        after: [baseOutline],
        authorizedTargets: baseTargets,
        inventoryComplete: true,
        outlineCorrespondences: [
          ...baseCorrespondences.outlineCorrespondences,
          ...baseCorrespondences.outlineCorrespondences,
        ],
        blockCorrespondences: [],
      }),
    ).toThrow('Invalid gherkin example domain contraction input');

    expect(() =>
      analyzeGherkinExampleDomainContractions({
        before: [baseOutline],
        after: [baseOutline],
        authorizedTargets: baseTargets,
        inventoryComplete: true,
        outlineCorrespondences: baseCorrespondences.outlineCorrespondences,
        blockCorrespondences: [
          {
            id: 'block-1',
            outlineId: 'missing-outline',
            beforeExamplesLine: 20,
            afterExamplesLine: 20,
          },
        ],
      }),
    ).toThrow('Invalid gherkin example domain contraction input');

    expect(() =>
      analyzeGherkinExampleDomainContractions({
        before: [baseOutline],
        after: [baseOutline],
        authorizedTargets: [{ kind: 'issue', identifier: 'no-slash' }],
        inventoryComplete: true,
        ...baseCorrespondences,
      }),
    ).toThrow();
  });

  it('emits deterministic output regardless of input ordering', () => {
    const secondOutline: GherkinExampleBindingOutline = {
      path: 'features/refund.feature',
      line: 5,
      name: 'refunds an order',
      references: [{ kind: 'issue', identifier: 'acme/shop#43' }],
      steps: [{ line: 6, text: 'Given reason <reason>', placeholders: ['reason'] }],
      examples: [
        {
          line: 10,
          name: 'reasons',
          headers: ['reason'],
          rows: [
            { line: 12, cells: ['damaged'] },
            { line: 13, cells: ['late'] },
          ],
        },
      ],
    };
    const secondAfter: GherkinExampleBindingOutline = {
      ...secondOutline,
      examples: [
        {
          ...secondOutline.examples[0]!,
          rows: [
            { line: 12, cells: ['damaged'] },
            { line: 13, cells: ['damaged'] },
          ],
        },
      ],
    };
    const firstAfter: GherkinExampleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          ...baseOutline.examples[0]!,
          rows: [
            { line: 22, cells: ['USD', 'free', 'case 1'] },
            { line: 23, cells: ['EUR', 'pro', 'case 2'] },
            { line: 24, cells: ['USD', 'enterprise', 'case 3'] },
          ],
        },
      ],
    };

    const outlines = {
      outlineCorrespondences: [
        baseCorrespondences.outlineCorrespondences[0]!,
        {
          id: 'outline-2',
          before: { path: 'features/refund.feature', line: 5 },
          after: { path: 'features/refund.feature', line: 5 },
        },
      ],
      blockCorrespondences: [
        baseCorrespondences.blockCorrespondences[0]!,
        { id: 'block-2', outlineId: 'outline-2', beforeExamplesLine: 10, afterExamplesLine: 10 },
      ],
    };
    const targets = [...baseTargets, { kind: 'issue' as const, identifier: 'acme/shop#43' }];

    const forward = analyzeGherkinExampleDomainContractions({
      before: [baseOutline, secondOutline],
      after: [firstAfter, secondAfter],
      authorizedTargets: targets,
      inventoryComplete: true,
      ...outlines,
    });
    const reversed = analyzeGherkinExampleDomainContractions({
      before: [secondOutline, baseOutline],
      after: [secondAfter, firstAfter],
      authorizedTargets: [...targets].reverse(),
      inventoryComplete: true,
      outlineCorrespondences: [...outlines.outlineCorrespondences].reverse(),
      blockCorrespondences: [...outlines.blockCorrespondences].reverse(),
    });

    expect(reversed).toEqual(forward);
  });
});
