import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinOutlineTitleBindings,
  GHERKIN_OUTLINE_TITLE_BINDINGS_VERSION,
  type GherkinOutlineTitleBindingOutline,
} from '../src/gherkin-outline-title-bindings.js';

const baseOutline: GherkinOutlineTitleBindingOutline = {
  path: 'features/billing.feature',
  line: 10,
  name: 'charges an order for <tenant>',
  titlePlaceholders: ['tenant'],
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
      name: 'complete bindings',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
      headers: ['tenant', 'currency', 'amount'],
      rows: [
        { line: 22, cells: ['NORTH', 'USD', '10.00'] },
        { line: 23, cells: ['SOUTH', 'EUR', '25.50'] },
      ],
    },
  ],
};

describe('gherkin outline title bindings', () => {
  it('marks requirements as referenced when title and step placeholders are all bound', () => {
    const result = analyzeGherkinOutlineTitleBindings({
      outlines: [baseOutline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42', source: 'issue-link' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1', source: 'project-field' },
      ],
      inventoryComplete: true,
    });

    expect(result.version).toBe(GHERKIN_OUTLINE_TITLE_BINDINGS_VERSION);
    expect(result.diagnostics).toEqual([]);
    expect(result.gaps).toEqual([]);
    expect(result.titleBlockedRows).toEqual([]);
    expect(result.usableRows).toHaveLength(2);
    expect(result.usableRows.every((row) => row.evidenceLevel === 'model_inferred')).toBe(true);
    expect(result.coverage.targets.map((t) => [t.identifier, t.status, t.source])).toEqual([
      ['acme/shop#42', 'referenced', 'issue-link'],
      ['acme/roadmap/REQ-1', 'referenced', 'project-field'],
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('NORTH');
    expect(serialized).not.toContain('SOUTH');
    expect(serialized).not.toContain('10.00');
    expect(serialized).not.toMatch(/\b(executed|passed|failed|verified|ran)\b/i);
  });

  it('flags a title-only parameter missing from an examples block and retains affected references', () => {
    const outline: GherkinOutlineTitleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          line: 20,
          name: 'missing tenant',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-TITLE' }],
          headers: ['currency', 'amount'],
          rows: [
            { line: 22, cells: ['USD', '10.00'] },
            { line: 23, cells: ['EUR', '25.50'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinOutlineTitleBindings({
      outlines: [outline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42', source: 'issue-link' },
        {
          kind: 'project_requirement',
          identifier: 'acme/roadmap/REQ-TITLE',
          source: 'project-field',
        },
      ],
      inventoryComplete: true,
    });

    expect(result.usableRows).toEqual([]);
    expect(result.titleBlockedRows).toHaveLength(2);
    expect(result.titleBlockedRows[0]).toEqual({
      path: 'features/billing.feature',
      outlineLine: 10,
      examplesLine: 20,
      rowLine: 22,
      scenario: 'charges an order for <tenant>',
      examplesName: 'missing tenant',
      references: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-TITLE' },
      ],
      missingTitlePlaceholders: ['tenant'],
      affectedAuthorizedReferences: [
        { kind: 'issue', identifier: 'acme/shop#42', source: 'issue-link' },
        {
          kind: 'project_requirement',
          identifier: 'acme/roadmap/REQ-TITLE',
          source: 'project-field',
        },
      ],
      evidenceLevel: 'model_inferred',
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'missing_placeholder_binding',
        path: 'features/billing.feature',
        outlineLine: 10,
        examplesLine: 20,
        rowLine: null,
        placeholder: 'tenant',
        titleLine: 10,
        sources: ['title'],
        affectedAuthorizedReferences: [
          { kind: 'issue', identifier: 'acme/shop#42', source: 'issue-link' },
          {
            kind: 'project_requirement',
            identifier: 'acme/roadmap/REQ-TITLE',
            source: 'project-field',
          },
        ],
        evidenceLevel: 'model_inferred',
      }),
    ]);

    expect(result.gaps.every((g) => g.titleBlockedRowCount === 2 && g.usableRowCount === 0)).toBe(
      true,
    );
    expect(result.gaps.every((g) => g.sources?.join(',') === 'title')).toBe(true);
    expect(result.coverage.targets.map((t) => [t.identifier, t.status])).toEqual([
      ['acme/shop#42', 'uninstantiable'],
      ['acme/roadmap/REQ-TITLE', 'uninstantiable'],
    ]);
    expect(JSON.stringify(result)).not.toContain('10.00');
  });

  it('merges diagnostics for placeholders repeated across title and steps without duplicating', () => {
    const outline: GherkinOutlineTitleBindingOutline = {
      path: 'features/auth.feature',
      line: 5,
      name: '<role> manages <role> settings',
      titlePlaceholders: ['role', 'role'],
      references: [{ kind: 'issue', identifier: 'acme/auth#7' }],
      steps: [
        {
          line: 6,
          text: 'Given <role> signs in',
          placeholders: ['role'],
        },
        {
          line: 7,
          text: 'Then <role> sees settings',
          placeholders: ['role', 'role'],
        },
      ],
      examples: [
        {
          line: 12,
          name: 'missing role',
          headers: ['other'],
          rows: [{ line: 14, cells: ['SECRET_CELL_VALUE'] }],
        },
      ],
    };

    const result = analyzeGherkinOutlineTitleBindings({
      outlines: [outline],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/auth#7', source: 'issue-link' }],
      inventoryComplete: true,
    });

    expect(result.usableRows).toEqual([]);
    expect(result.titleBlockedRows).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'missing_placeholder_binding',
      placeholder: 'role',
      titleLine: 5,
      stepLines: [6, 7],
      sources: ['title', 'step'],
      affectedAuthorizedReferences: [
        { kind: 'issue', identifier: 'acme/auth#7', source: 'issue-link' },
      ],
      evidenceLevel: 'model_inferred',
    });
    expect(result.gaps[0]).toMatchObject({
      identifier: 'acme/auth#7',
      codes: ['missing_placeholder_binding'],
      sources: ['title', 'step'],
      usableRowCount: 0,
      titleBlockedRowCount: 0,
    });
    expect(result.coverage.targets[0]?.status).toBe('uninstantiable');
    expect(JSON.stringify(result)).not.toContain('SECRET_CELL_VALUE');
  });

  it('validates sibling blocks with different headers independently', () => {
    const outline: GherkinOutlineTitleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          line: 20,
          name: 'has title header',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-OK' }],
          headers: ['tenant', 'currency', 'amount'],
          rows: [{ line: 22, cells: ['NORTH', 'USD', '10.00'] }],
        },
        {
          line: 30,
          name: 'lacks title header',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-MISS' }],
          headers: ['currency', 'amount'],
          rows: [{ line: 32, cells: ['EUR', '25.00'] }],
        },
      ],
    };

    const result = analyzeGherkinOutlineTitleBindings({
      outlines: [outline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42', source: 'issue-link' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-OK', source: 'project-field' },
        {
          kind: 'project_requirement',
          identifier: 'acme/roadmap/REQ-MISS',
          source: 'project-field',
        },
      ],
      inventoryComplete: true,
    });

    expect(result.usableRows.map((r) => [r.examplesLine, r.rowLine])).toEqual([[20, 22]]);
    expect(result.titleBlockedRows.map((r) => [r.examplesLine, r.rowLine])).toEqual([[30, 32]]);

    const byId = new Map(result.coverage.targets.map((t) => [t.identifier, t]));
    expect(byId.get('acme/shop#42')?.status).toBe('referenced');
    expect(byId.get('acme/shop#42')?.gaps).toHaveLength(1);
    expect(byId.get('acme/shop#42')?.gaps[0]).toMatchObject({
      examplesLine: 30,
      titleBlockedRowCount: 1,
    });
    expect(byId.get('acme/roadmap/REQ-OK')?.status).toBe('referenced');
    expect(byId.get('acme/roadmap/REQ-OK')?.gaps).toEqual([]);
    expect(byId.get('acme/roadmap/REQ-MISS')?.status).toBe('uninstantiable');
    expect(byId.get('acme/roadmap/REQ-MISS')?.gaps[0]?.sources).toEqual(['title']);
  });

  it('matches title placeholder names case-sensitively', () => {
    const outline: GherkinOutlineTitleBindingOutline = {
      ...baseOutline,
      name: 'charges for <Tenant>',
      titlePlaceholders: ['Tenant'],
      examples: [
        {
          line: 20,
          headers: ['tenant', 'currency', 'amount'],
          rows: [{ line: 22, cells: ['NORTH', 'USD', '10.00'] }],
        },
      ],
    };

    const result = analyzeGherkinOutlineTitleBindings({
      outlines: [outline],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/shop#42' }],
      inventoryComplete: true,
    });

    expect(result.usableRows).toEqual([]);
    expect(result.titleBlockedRows).toHaveLength(1);
    expect(result.titleBlockedRows[0]?.missingTitlePlaceholders).toEqual(['Tenant']);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'missing_placeholder_binding',
      placeholder: 'Tenant',
      sources: ['title'],
    });
    expect(result.coverage.targets[0]?.status).toBe('uninstantiable');
  });

  it('excludes ragged rows via existing validation and reports only otherwise usable rows as title-blocked', () => {
    const outline: GherkinOutlineTitleBindingOutline = {
      ...baseOutline,
      examples: [
        {
          line: 20,
          name: 'mixed rows missing title binding',
          headers: ['currency', 'amount'],
          rows: [
            { line: 22, cells: ['USD', '10.00'] },
            { line: 23, cells: ['EUR'] },
            { line: 24, cells: ['GBP', '5.00', 'extra'] },
            { line: 25, cells: ['CAD', '12.00'] },
          ],
        },
      ],
    };

    const result = analyzeGherkinOutlineTitleBindings({
      outlines: [outline],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/shop#42', source: 'issue-link' }],
      inventoryComplete: true,
    });

    expect(result.usableRows).toEqual([]);
    expect(result.titleBlockedRows.map((r) => r.rowLine)).toEqual([22, 25]);
    expect(result.diagnostics.map((d) => [d.code, d.rowLine])).toEqual([
      ['missing_placeholder_binding', null],
      ['ragged_row', 23],
      ['ragged_row', 24],
    ]);
    expect(result.gaps[0]).toMatchObject({
      codes: ['missing_placeholder_binding', 'ragged_row'],
      sources: ['title'],
      usableRowCount: 0,
      titleBlockedRowCount: 2,
    });
  });

  it('keeps literal angle brackets in titles separate from parsed tokens', () => {
    const outline: GherkinOutlineTitleBindingOutline = {
      path: 'features/compare.feature',
      line: 10,
      name: 'renders <tag> when x < y for <tenant>',
      titlePlaceholders: ['tenant'],
      references: [{ kind: 'issue', identifier: 'acme/shop#50' }],
      steps: [
        {
          line: 11,
          text: 'Given response contains <span> and <currency>',
          placeholders: ['currency'],
        },
      ],
      examples: [
        {
          line: 20,
          headers: ['tenant', 'currency'],
          rows: [{ line: 22, cells: ['ACME', 'USD'] }],
        },
      ],
    };

    const result = analyzeGherkinOutlineTitleBindings({
      outlines: [outline],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/shop#50' }],
      inventoryComplete: true,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.titleBlockedRows).toEqual([]);
    expect(result.usableRows).toHaveLength(1);
    expect(result.coverage.targets[0]?.status).toBe('referenced');
  });

  it('handles empty and incomplete inventories and ambiguous targets deterministically', () => {
    const emptyComplete = analyzeGherkinOutlineTitleBindings({
      outlines: [],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/shop#99' }],
      inventoryComplete: true,
    });
    expect(emptyComplete.coverage.targets[0]?.status).toBe('unreferenced');

    const emptyIncomplete = analyzeGherkinOutlineTitleBindings({
      outlines: [],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/shop#99' }],
      inventoryComplete: false,
    });
    expect(emptyIncomplete.coverage.targets[0]?.status).toBe('unknown');

    const ambiguous = analyzeGherkinOutlineTitleBindings({
      outlines: [baseOutline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42', source: 'issue-link' },
        { kind: 'issue', identifier: 'acme/shop#42', source: 'project-field' },
      ],
      inventoryComplete: true,
    });
    expect(ambiguous.coverage.targets.every((t) => t.status === 'ambiguous')).toBe(true);
    expect(ambiguous.coverage.targets[0]?.candidates).toHaveLength(2);
    expect(ambiguous.correlation.resolved).toEqual([]);
    expect(ambiguous.correlation.ambiguous).toHaveLength(2);
  });

  it('produces identical output regardless of input ordering', () => {
    const forward: GherkinOutlineTitleBindingOutline = {
      ...baseOutline,
      titlePlaceholders: ['region', 'tenant'],
      examples: [
        {
          line: 20,
          name: 'first',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
          headers: ['currency', 'amount'],
          rows: [
            { line: 22, cells: ['USD', '10'] },
            { line: 23, cells: ['EUR', '20'] },
          ],
        },
        {
          line: 30,
          name: 'second',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-2' }],
          headers: ['tenant', 'currency', 'amount'],
          rows: [{ line: 32, cells: ['NORTH', 'GBP', '30'] }],
        },
      ],
    };

    const reordered: GherkinOutlineTitleBindingOutline = {
      ...forward,
      titlePlaceholders: ['tenant', 'region'],
      examples: [
        forward.examples[1]!,
        {
          ...forward.examples[0]!,
          rows: [...forward.examples[0]!.rows].reverse(),
        },
      ],
    };

    const targets = [
      { kind: 'issue' as const, identifier: 'acme/shop#42', source: 'issue-link' },
      { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1', source: 'a' },
      { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-2', source: 'b' },
    ];

    const a = analyzeGherkinOutlineTitleBindings({
      outlines: [forward],
      authorizedTargets: targets,
      inventoryComplete: true,
    });
    const b = analyzeGherkinOutlineTitleBindings({
      outlines: [reordered],
      authorizedTargets: [...targets].reverse(),
      inventoryComplete: true,
    });

    expect(b).toEqual(a);
  });

  it('strips extra target fields and rejects malformed or unbounded inputs', () => {
    const result = analyzeGherkinOutlineTitleBindings({
      outlines: [
        {
          ...baseOutline,
          examples: [
            {
              line: 20,
              headers: ['currency', 'amount'],
              rows: [{ line: 22, cells: ['USD', '10'] }],
            },
          ],
        },
      ],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42', body: 'PRIVATE BODY' } as never,
      ],
      inventoryComplete: true,
    });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');

    expect(() =>
      analyzeGherkinOutlineTitleBindings({
        outlines: [{ ...baseOutline, titlePlaceholders: [''] }],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin outline title bindings input');

    expect(() =>
      analyzeGherkinOutlineTitleBindings({
        outlines: [{ ...baseOutline, titlePlaceholders: 'tenant' as never }],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin outline title bindings input');

    expect(() =>
      analyzeGherkinOutlineTitleBindings({
        outlines: [
          {
            ...baseOutline,
            titlePlaceholders: Array.from({ length: 10001 }, (_, idx) => `p${idx}`),
          },
        ],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin outline title bindings input');

    expect(() =>
      analyzeGherkinOutlineTitleBindings({
        outlines: [{ ...baseOutline, path: '../escape.feature' }],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin example bindings input');
  });
});
