import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinDocStringBindings,
  GHERKIN_DOCSTRING_BINDINGS_VERSION,
  type GherkinDocStringBindingOutline,
} from '../src/gherkin-docstring-bindings.js';

const validMultilineOutline: GherkinDocStringBindingOutline = {
  path: 'features/notifications.feature',
  line: 8,
  name: 'sends a multiline payload',
  references: [{ kind: 'issue', identifier: 'acme/notify#12' }],
  steps: [
    {
      line: 9,
      placeholders: ['channel'],
      docString: {
        status: 'parsed',
        line: 10,
        endLine: 15,
        placeholders: [
          { name: 'recipient', line: 12 },
          { name: 'template', line: 13 },
        ],
      },
    },
  ],
  examples: [
    {
      line: 17,
      name: 'email notifications',
      references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-10' }],
      headers: ['channel', 'recipient', 'template'],
      rows: [
        { line: 19, cells: ['email', 'alice@example.invalid', 'welcome-v1'] },
        { line: 20, cells: ['email', 'bob@example.invalid', 'receipt-v2'] },
      ],
    },
  ],
};

describe('gherkin doc string bindings', () => {
  it('binds a valid multiline doc string argument without emitting text or example values', () => {
    const outlineWithSecretFields = {
      ...validMultilineOutline,
      steps: [
        {
          ...validMultilineOutline.steps[0]!,
          text: 'When I send on <channel> with payload',
          docString: {
            ...validMultilineOutline.steps[0]!.docString!,
            content: '{"to":"<recipient>","template":"<template>","secret":"RAW_DOC_BODY"}',
          },
        },
      ],
    } as unknown as GherkinDocStringBindingOutline;

    const result = analyzeGherkinDocStringBindings({
      outlines: [outlineWithSecretFields],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/notify#12', body: 'PRIVATE ISSUE BODY' } as never,
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-10' },
      ],
      inventoryComplete: true,
    });

    expect(result.version).toBe(GHERKIN_DOCSTRING_BINDINGS_VERSION);
    expect(result.bindingStatus).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.unboundByBlock).toEqual([]);
    expect(result.gaps).toEqual([]);
    expect(result.usableRows).toHaveLength(2);
    expect(result.usableRows.every((row) => row.evidenceLevel === 'model_inferred')).toBe(true);
    expect(
      result.usableRows.map((row) => [row.examplesLine, row.rowLine, row.examplesName]),
    ).toEqual([
      [17, 19, 'email notifications'],
      [17, 20, 'email notifications'],
    ]);
    expect(result.coverage.targets).toEqual([
      expect.objectContaining({
        kind: 'issue',
        identifier: 'acme/notify#12',
        status: 'referenced',
        gaps: [],
      }),
      expect.objectContaining({
        kind: 'project_requirement',
        identifier: 'acme/roadmap/REQ-10',
        status: 'referenced',
        gaps: [],
      }),
    ]);
    expect(result.correlation.resolved).toHaveLength(4);
    expect(result.correlation.resolved.every((r) => r.evidenceLevel === 'model_inferred')).toBe(
      true,
    );

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('RAW_DOC_BODY');
    expect(serialized).not.toContain('When I send on');
    expect(serialized).not.toContain('PRIVATE ISSUE BODY');
    expect(serialized).not.toContain('alice@example.invalid');
    expect(serialized).not.toContain('bob@example.invalid');
    expect(serialized).not.toContain('welcome-v1');
    expect(serialized).not.toContain('receipt-v2');
    expect(serialized).not.toMatch(/\b(executed|passed|failed|verified)\b/i);
  });

  it('deduplicates repeated placeholders across steps and doc string lines', () => {
    const outline: GherkinDocStringBindingOutline = {
      path: 'features/audit.feature',
      line: 4,
      name: 'repeats doc string placeholders',
      references: [{ kind: 'issue', identifier: 'acme/audit#3' }],
      steps: [
        {
          line: 5,
          placeholders: ['actor', 'actor'],
          docString: {
            status: 'parsed',
            line: 6,
            endLine: 11,
            placeholders: [
              { name: 'actor', line: 8 },
              { name: 'eventId', line: 9 },
              { name: 'eventId', line: 10 },
            ],
          },
        },
        {
          line: 12,
          placeholders: [],
          docString: {
            status: 'parsed',
            line: 13,
            endLine: 16,
            placeholders: [{ name: 'eventId', line: 15 }],
          },
        },
      ],
      examples: [
        {
          line: 18,
          name: 'missing both',
          headers: ['other'],
          rows: [{ line: 20, cells: ['x'] }],
        },
      ],
    };

    const result = analyzeGherkinDocStringBindings({
      outlines: [outline],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/audit#3' }],
      inventoryComplete: true,
    });

    expect(result.bindingStatus).toBe('complete');
    expect(result.usableRows).toEqual([]);
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'missing_placeholder_binding',
        examplesLine: 18,
        placeholder: 'actor',
        stepLines: [5],
        docStringLines: [8],
        placeholderSources: ['step', 'doc_string'],
        evidenceLevel: 'model_inferred',
      }),
      expect.objectContaining({
        code: 'missing_placeholder_binding',
        examplesLine: 18,
        placeholder: 'eventId',
        stepLines: [5, 12],
        docStringLines: [9, 10, 15],
        placeholderSources: ['doc_string'],
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(result.unboundByBlock).toEqual([
      {
        path: 'features/audit.feature',
        outlineLine: 4,
        examplesLine: 18,
        scenario: 'repeats doc string placeholders',
        examplesName: 'missing both',
        unbound: [
          {
            name: 'actor',
            stepLines: [5],
            docStringLines: [8],
            sources: ['step', 'doc_string'],
          },
          {
            name: 'eventId',
            stepLines: [5, 12],
            docStringLines: [9, 10, 15],
            sources: ['doc_string'],
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.coverage.targets[0]?.status).toBe('uninstantiable');
  });

  it('reports unbound names when headers are present only in a sibling block', () => {
    const outline: GherkinDocStringBindingOutline = {
      ...validMultilineOutline,
      examples: [
        {
          line: 17,
          name: 'complete sibling',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-10' }],
          headers: ['channel', 'recipient', 'template'],
          rows: [{ line: 19, cells: ['email', 'alice@example.invalid', 'welcome'] }],
        },
        {
          line: 24,
          name: 'missing template sibling',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-11' }],
          headers: ['channel', 'recipient'],
          rows: [{ line: 26, cells: ['sms', '+10000000000'] }],
        },
      ],
    };

    const result = analyzeGherkinDocStringBindings({
      outlines: [outline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/notify#12' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-10' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-11' },
      ],
      inventoryComplete: true,
    });

    expect(result.bindingStatus).toBe('complete');
    expect(result.usableRows).toHaveLength(1);
    expect(result.usableRows[0]).toMatchObject({
      examplesLine: 17,
      rowLine: 19,
      examplesName: 'complete sibling',
    });
    expect(result.unboundByBlock).toEqual([
      {
        path: 'features/notifications.feature',
        outlineLine: 8,
        examplesLine: 24,
        scenario: 'sends a multiline payload',
        examplesName: 'missing template sibling',
        unbound: [
          {
            name: 'template',
            stepLines: [9],
            docStringLines: [13],
            sources: ['doc_string'],
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const byId = new Map(result.coverage.targets.map((t) => [t.identifier, t]));
    expect(byId.get('acme/notify#12')?.status).toBe('referenced');
    expect(byId.get('acme/notify#12')?.gaps).toHaveLength(1);
    expect(byId.get('acme/roadmap/REQ-10')?.status).toBe('referenced');
    expect(byId.get('acme/roadmap/REQ-10')?.gaps).toEqual([]);
    expect(byId.get('acme/roadmap/REQ-11')?.status).toBe('uninstantiable');
  });

  it('tracks different examples blocks for one outline with independent unbound reporting', () => {
    const outline: GherkinDocStringBindingOutline = {
      ...validMultilineOutline,
      examples: [
        {
          line: 17,
          name: 'email complete',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-10' }],
          headers: ['channel', 'recipient', 'template'],
          rows: [
            { line: 19, cells: ['email', 'a@example.invalid', 't1'] },
            { line: 20, cells: ['email', 'b@example.invalid', 't2'] },
          ],
        },
        {
          line: 25,
          name: 'webhook missing recipient',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-11' }],
          headers: ['channel', 'template'],
          rows: [{ line: 27, cells: ['webhook', 't3'] }],
        },
        {
          line: 31,
          name: 'push missing channel and template',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-12' }],
          headers: ['recipient'],
          rows: [{ line: 33, cells: ['device-1'] }],
        },
      ],
    };

    const result = analyzeGherkinDocStringBindings({
      outlines: [outline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/notify#12' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-10' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-11' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-12' },
      ],
      inventoryComplete: true,
    });

    expect(result.usableRows.map((row) => [row.examplesLine, row.rowLine])).toEqual([
      [17, 19],
      [17, 20],
    ]);
    expect(
      result.unboundByBlock.map((b) => [b.examplesLine, b.unbound.map((u) => u.name)]),
    ).toEqual([
      [25, ['recipient']],
      [31, ['channel', 'template']],
    ]);

    const byId = new Map(result.coverage.targets.map((t) => [t.identifier, t]));
    expect(byId.get('acme/roadmap/REQ-10')?.status).toBe('referenced');
    expect(byId.get('acme/roadmap/REQ-11')?.status).toBe('uninstantiable');
    expect(byId.get('acme/roadmap/REQ-12')?.status).toBe('uninstantiable');
  });

  it('ignores literal angle brackets when the caller omits them from doc string placeholders', () => {
    const outline: GherkinDocStringBindingOutline = {
      path: 'features/xml.feature',
      line: 5,
      name: 'sends literal xml',
      references: [{ kind: 'issue', identifier: 'acme/xml#1' }],
      steps: [
        {
          line: 6,
          placeholders: [],
          docString: {
            status: 'parsed',
            line: 7,
            endLine: 11,
            placeholders: [],
          },
        },
      ],
      examples: [
        {
          line: 13,
          headers: ['label'],
          rows: [{ line: 15, cells: ['<literal>'] }],
        },
      ],
    };

    const result = analyzeGherkinDocStringBindings({
      outlines: [outline],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/xml#1' }],
      inventoryComplete: true,
    });

    expect(result.bindingStatus).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.unboundByBlock).toEqual([]);
    expect(result.usableRows).toHaveLength(1);
    expect(result.coverage.targets[0]?.status).toBe('referenced');
    expect(JSON.stringify(result)).not.toContain('<literal>');
  });

  it('keeps missing doc string parse information distinct from a successful binding', () => {
    const unavailableOutline: GherkinDocStringBindingOutline = {
      path: 'features/unparsed.feature',
      line: 10,
      name: 'has unparsed doc string',
      references: [{ kind: 'issue', identifier: 'acme/notify#99' }],
      steps: [
        {
          line: 11,
          placeholders: ['channel'],
          docString: {
            status: 'unavailable',
            line: 12,
            reason: 'missing_placeholders',
          },
        },
      ],
      examples: [
        {
          line: 18,
          name: 'looks complete without doc string info',
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-UNPARSED' }],
          headers: ['channel'],
          rows: [{ line: 20, cells: ['email'] }],
        },
      ],
    };

    const result = analyzeGherkinDocStringBindings({
      outlines: [validMultilineOutline, unavailableOutline],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/notify#12' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-10' },
        { kind: 'issue', identifier: 'acme/notify#99' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-UNPARSED' },
      ],
      inventoryComplete: true,
    });

    expect(result.bindingStatus).toBe('unavailable');
    expect(result.usableRows.every((row) => row.path === 'features/notifications.feature')).toBe(
      true,
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'doc_string_parse_unavailable',
        path: 'features/unparsed.feature',
        outlineLine: 10,
        examplesLine: null,
        rowLine: null,
        stepLines: [11],
        docStringLine: 12,
        reason: 'missing_placeholders',
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const byId = new Map(result.coverage.targets.map((t) => [t.identifier, t]));
    expect(byId.get('acme/notify#12')?.status).toBe('referenced');
    expect(byId.get('acme/roadmap/REQ-10')?.status).toBe('referenced');
    expect(byId.get('acme/notify#99')?.status).toBe('unavailable');
    expect(byId.get('acme/roadmap/REQ-UNPARSED')?.status).toBe('unavailable');
  });

  it('produces identical output regardless of input ordering', () => {
    const forward: GherkinDocStringBindingOutline = {
      ...validMultilineOutline,
      steps: [
        {
          line: 9,
          placeholders: ['channel'],
          docString: {
            status: 'parsed',
            line: 10,
            endLine: 15,
            placeholders: [
              { name: 'recipient', line: 12 },
              { name: 'template', line: 13 },
            ],
          },
        },
      ],
      examples: [
        {
          line: 17,
          name: 'alpha',
          headers: ['channel', 'recipient', 'template'],
          rows: [
            { line: 19, cells: ['email', 'a@example.invalid', 't1'] },
            { line: 20, cells: ['email', 'b@example.invalid', 't2'] },
          ],
        },
        {
          line: 25,
          name: 'beta',
          headers: ['channel'],
          rows: [{ line: 27, cells: ['sms'] }],
        },
      ],
    };

    const reordered: GherkinDocStringBindingOutline = {
      ...forward,
      steps: [
        {
          line: 9,
          placeholders: ['channel'],
          docString: {
            status: 'parsed',
            line: 10,
            endLine: 15,
            placeholders: [
              { name: 'template', line: 13 },
              { name: 'recipient', line: 12 },
            ],
          },
        },
      ],
      examples: [
        forward.examples[1]!,
        {
          ...forward.examples[0]!,
          rows: [...forward.examples[0]!.rows].reverse(),
        },
      ],
    };

    const a = analyzeGherkinDocStringBindings({
      outlines: [forward],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/notify#12' }],
      inventoryComplete: true,
    });
    const b = analyzeGherkinDocStringBindings({
      outlines: [reordered],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/notify#12' }],
      inventoryComplete: true,
    });

    expect(b).toEqual(a);
  });

  it('rejects malformed or unbounded inputs', () => {
    expect(() =>
      analyzeGherkinDocStringBindings({
        outlines: [{ ...validMultilineOutline, path: '../escape.feature' }],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin doc string bindings input');

    expect(() =>
      analyzeGherkinDocStringBindings({
        outlines: [
          {
            ...validMultilineOutline,
            steps: [
              {
                line: 9,
                docString: {
                  status: 'parsed',
                  line: 12,
                  endLine: 10,
                  placeholders: [],
                },
              },
            ],
          },
        ],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin doc string bindings input');

    expect(() =>
      analyzeGherkinDocStringBindings({
        outlines: [
          {
            ...validMultilineOutline,
            steps: [
              {
                line: 9,
                docString: {
                  status: 'parsed',
                  line: 10,
                  placeholders: Array.from({ length: 10001 }, (_, idx) => ({
                    name: `p${idx}`,
                    line: 11,
                  })),
                },
              },
            ],
          },
        ],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin doc string bindings input');

    expect(() =>
      analyzeGherkinDocStringBindings({
        outlines: [
          {
            ...validMultilineOutline,
            steps: [
              {
                line: 9,
                docString: {
                  status: 'broken' as never,
                  line: 10,
                  placeholders: [],
                } as never,
              },
            ],
          },
        ],
        authorizedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin doc string bindings input');
  });
});
